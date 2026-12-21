/**
 * Translates the strings the published campaigns have no translation for, on this machine,
 * and writes them for review. Authored text always wins and is never sent.
 *
 *   npm run translate -- [options]
 *
 * Options
 *   --campaign <id>              only these campaigns; repeatable or comma-separated
 *                                (default: every campaign in manifest.json)
 *   --locale bg                  target language (default bg; only Bulgarian is supported)
 *   --backend codex|openai       codex: the Codex CLI and its existing sign-in (default)
 *                                openai: the API, with OPENAI_API_KEY
 *   --model gpt-6-sol            default gpt-6-sol
 *   --batch 20                   strings per request
 *   --keep <a,b>                 texts allowed to stay in English, besides the defaults
 *   --dry-run                    count what would be translated, send nothing
 *
 * Reads translations/authored/<id>.<locale>.json, writes
 * translations/generated/<id>.<locale>.json. It is incremental: an entry whose English
 * source has not changed is kept and not sent again. Exits 2 when any string in any
 * campaign was left untranslated.
 */

import { execSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  DEFAULT_KEEP,
  planCampaign,
  selectCampaigns,
  translateCampaign,
} from "./translation-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: {
    campaign: { type: "string", multiple: true, default: [] },
    locale: { type: "string", default: "bg" },
    backend: { type: "string", default: "codex" },
    model: { type: "string", default: "gpt-6-sol" },
    batch: { type: "string", default: "20" },
    keep: { type: "string", default: "" },
    "dry-run": { type: "boolean", default: false },
  },
});
const { locale, backend, model } = values;
const dryRun = values["dry-run"];
const batchSize = Number(values.batch);

// The prompt and the result check both assume Bulgarian.
if (locale !== "bg") throw new Error(`unsupported --locale ${locale}`);
if (!Number.isInteger(batchSize) || batchSize < 1)
  throw new Error("--batch must be a positive whole number");
// The model name reaches a shell on the codex path.
if (!/^[\w.:-]+$/.test(model)) throw new Error(`invalid --model ${model}`);

const list = (text) => text.split(",").filter(Boolean);
const keep = new Set([...DEFAULT_KEEP, ...list(values.keep)]);

const instructions = `You translate text for a satirical text adventure from English to Bulgarian.
Rules:
- Translate meaning, not words. Keep each joke working: keep its setup, its repetition and its punchline.
- Instructions to the player must stay clear about what the player has to do or notice.
- Address the player formally (Вие) and consistently. Avoid wording that assigns the player a gender.
- Translate titles and headings too. Keep only these unchanged: ${[...keep].join(", ")}.
- Text in curly braces, such as {first_take}, is a placeholder. Copy each one exactly, as many times as the source has it; never translate or drop it. You may move it where Bulgarian grammar needs it.
- Keep line breaks and paragraphs. Add no commentary.
Answer only with JSON: {"translations": [{"id": "...", "text": "..."}]}, one entry per input, same ids.`;

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["translations"],
  properties: {
    translations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "text"],
        properties: { id: { type: "string" }, text: { type: "string" } },
      },
    },
  },
};

const input = (batch) =>
  JSON.stringify(batch.map(({ id, text }) => ({ id, text })));

function runCodex(args, stdin, cwd) {
  return new Promise((done, fail) => {
    // On Windows `codex` is a .cmd shim, which only starts through a shell. The arguments
    // are fixed flags, a checked model name and temp paths, never campaign text.
    const command = ["codex", ...args.map((value) => `"${value}"`)].join(" ");
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0
        ? done()
        : fail(new Error(`codex exited ${code}: ${stderr.slice(-400)}`)),
    );
    child.stdin.end(stdin);
  });
}

async function viaCodex(batch) {
  const dir = mkdtempSync(join(tmpdir(), "translate-"));
  try {
    const schemaFile = join(dir, "schema.json");
    const outFile = join(dir, "last.json");
    writeFileSync(schemaFile, JSON.stringify(schema));
    await runCodex(
      [
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "-C",
        dir,
        "-m",
        model,
        "--output-schema",
        schemaFile,
        "-o",
        outFile,
        "-",
      ],
      `${instructions}\n\nInput:\n${input(batch)}`,
      dir,
    );
    return JSON.parse(readFileSync(outFile, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function viaOpenAI(batch) {
  const response = await fetch(
    `${process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1"}/chat/completions`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: input(batch) },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: "translations", strict: true, schema },
        },
      }),
    },
  );
  if (!response.ok)
    throw new Error(
      `openai ${response.status}: ${(await response.text()).slice(0, 300)}`,
    );
  const body = await response.json();
  return JSON.parse(body.choices[0].message.content);
}

const translate =
  backend === "openai" ? viaOpenAI : backend === "codex" ? viaCodex : null;
if (!translate) throw new Error(`unknown --backend ${backend}`);

const ids = values.campaign.flatMap(list);
// An empty value (an unset shell variable) must not widen the run to every campaign.
if (values.campaign.length > 0 && ids.length === 0)
  throw new Error("--campaign needs a campaign id");
const campaigns = selectCampaigns(root, ids);

// A backend that cannot run at all would otherwise fail once per string.
if (!dryRun) {
  if (backend === "codex") execSync("codex --version", { stdio: "ignore" });
  else if (!process.env.OPENAI_API_KEY)
    throw new Error("set OPENAI_API_KEY for --backend openai");
}

let totalTodo = 0;
let totalCharacters = 0;
let totalTranslated = 0;
let totalFailed = 0;
let brokenCampaigns = 0;

for (const entry of campaigns) {
  try {
    const plan = planCampaign(root, entry, locale);
    const characters = plan.todo.reduce((n, item) => n + item.text.length, 0);
    totalTodo += plan.todo.length;
    totalCharacters += characters;
    console.log(
      `${plan.id} -> ${locale}: ${plan.authoredCount} authored, ${Object.keys(plan.kept).length} already generated, ${plan.todo.length} to translate (${characters} characters)`,
    );
    if (dryRun) continue;

    const { translated, failed } = await translateCampaign(plan, {
      translate,
      keep,
      batchSize,
      model,
      backend,
      log: console.log,
    });
    totalTranslated += translated;
    totalFailed += failed.length;
    if (failed.length > 0) {
      console.log(`  ${failed.length} left in English:`);
      for (const { key, problem } of failed)
        console.log(`    ${key}: ${problem}`);
    }
  } catch (error) {
    brokenCampaigns += 1;
    console.error(`${entry.id}: ${error.stack ?? error}`);
  }
}

console.log(
  dryRun
    ? `Total: ${campaigns.length} campaigns, ${totalTodo} strings to translate (${totalCharacters} characters)`
    : `Total: ${campaigns.length} campaigns, ${totalTranslated} translated, ${totalFailed} left in English, ${brokenCampaigns} campaigns failed`,
);
if (totalFailed > 0) process.exitCode = 2;
if (brokenCampaigns > 0) process.exitCode = 1;
