/**
 * The parts of `translate` that need no model: which campaigns to run, what is missing,
 * whether a result is acceptable, and what gets written.
 *
 * `textIdentity`, `placeholders` and `checkPlaceholders` are twins of the functions in
 * SubZeroDev.Adventures, `packages/translate/src/core/index.ts`. The sidecar builder there
 * compares `source` identities made here, so the two copies must stay byte-compatible.
 * `translate.test.mjs` pins outputs computed from the Adventures copy.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { MANIFEST_FILE } from "./published.mjs";

/** A stable, non-cryptographic fingerprint (cyrb53). Detects staleness, resists nothing. */
export function textIdentity(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0))
    .toString(16)
    .padStart(14, "0");
}

const PLACEHOLDER = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

/** `{name}` tokens in order of appearance, repeats included. */
export function placeholders(text) {
  return Array.from(text.matchAll(PLACEHOLDER), (match) => match[1]);
}

function multiset(names) {
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

/** A translation may reorder tokens but must keep each exactly as often as the source does. */
export function checkPlaceholders(source, translated) {
  const want = multiset(placeholders(source));
  const have = multiset(placeholders(translated));
  for (const [name, count] of want) {
    const got = have.get(name) ?? 0;
    if (got === 0) return { ok: false, reason: `missing {${name}}` };
    if (got !== count)
      return {
        ok: false,
        reason: `{${name}} appears ${got} times, expected ${count}`,
      };
  }
  for (const name of have.keys()) {
    if (!want.has(name)) return { ok: false, reason: `unexpected {${name}}` };
  }
  return { ok: true };
}

/** Names that are meant to stay as they are, in any language. */
export const DEFAULT_KEEP = [
  "SubZeroDev.Adventures",
  "Adventures",
  "SubZeroDev",
  "HDMI 2",
];

/** Why a result cannot be used, or null when it can. */
export function verdict(source, text, keep) {
  if (typeof text !== "string" || text.trim() === "") return "empty";
  const tokens = checkPlaceholders(source, text);
  if (!tokens.ok) return tokens.reason;
  if (keep.has(source.trim())) return null;
  // Text with no letters of its own (a time, a lone placeholder) has nothing to translate.
  if (!/\p{L}/u.test(source.replace(PLACEHOLDER, ""))) return null;
  if (text.trim() === source.trim()) return "came back unchanged in English";
  if (!/\p{Script=Cyrillic}/u.test(text)) return "no Bulgarian in the result";
  return null;
}

/** Catalog fields are not in `strings`; they get `$catalog.*` keys. */
export function sourceStrings(campaign) {
  return {
    ...campaign.strings,
    "$catalog.title": campaign.strings[campaign.campaign.titleKey],
    "$catalog.description": campaign.catalog?.description,
    "$catalog.duration": campaign.catalog?.duration,
    "$catalog.contentNotice": campaign.catalog?.contentNotice,
  };
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** The manifest's campaigns, in its order, narrowed to `ids` when any are given. */
export function selectCampaigns(root, ids = []) {
  const { campaigns } = readJson(join(root, MANIFEST_FILE));
  if (ids.length === 0) return campaigns;
  const known = campaigns.map((entry) => entry.id);
  const unknown = ids.filter((id) => !known.includes(id));
  if (unknown.length > 0)
    throw new Error(
      `unknown campaign: ${unknown.join(", ")}. Valid ids: ${known.join(", ")}`,
    );
  return campaigns.filter((entry) => ids.includes(entry.id));
}

/** What one campaign already has and what still needs translating. */
export function planCampaign(root, entry, locale) {
  const campaign = readJson(join(root, entry.file));
  const file = `${entry.id}.${locale}.json`;
  const authoredPath = join(root, "translations", "authored", file);
  const outPath = join(root, "translations", "generated", file);
  const authored = existsSync(authoredPath)
    ? readJson(authoredPath).entries
    : {};
  const previous = existsSync(outPath) ? readJson(outPath).entries : {};

  const kept = {};
  const todo = [];
  for (const [key, text] of Object.entries(sourceStrings(campaign))) {
    if (typeof text !== "string" || text.trim() === "") continue;
    if (Object.hasOwn(authored, key)) continue;
    const before = previous[key];
    if (before && before.source === textIdentity(text)) kept[key] = before;
    else todo.push({ id: key, text });
  }

  return {
    id: entry.id,
    version: entry.version,
    locale,
    outPath,
    authoredCount: Object.keys(authored).length,
    previousCount: Object.keys(previous).length,
    kept,
    todo,
  };
}

function writeGenerated(plan, results, { model, backend }) {
  const entries = Object.fromEntries(
    Object.entries({ ...plan.kept, ...results }).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  );
  mkdirSync(dirname(plan.outPath), { recursive: true });
  const document = {
    $comment: `Machine translation of ${plan.id} ${plan.version} into ${plan.locale} by ${model} (${backend}). Not reviewed. Authored text in translations/authored/${plan.id}.${plan.locale}.json wins.`,
    origin: "machine",
    model,
    entries,
  };
  writeFileSync(plan.outPath, `${JSON.stringify(document, null, 2)}\n`);
}

/**
 * Translates a plan's missing strings with `translate(batch)`. A string that fails is
 * retried once on its own. The file is rewritten after every batch, so an interrupted run
 * keeps what it already paid for. Returns what was translated and what was left out.
 */
export async function translateCampaign(
  plan,
  { translate, keep, batchSize, model, backend, log = () => {} },
) {
  const results = {};
  const failed = [];

  async function attempt(batch) {
    try {
      const answer = await translate(batch);
      const texts = new Map(
        (answer.translations ?? []).map((t) => [t.id, t.text]),
      );
      return batch.map((item) => ({
        item,
        text: texts.get(item.id),
        problem: verdict(item.text, texts.get(item.id), keep),
      }));
    } catch (error) {
      return batch.map((item) => ({
        item,
        problem: String(error.message ?? error),
      }));
    }
  }

  const accept = (item, text) => {
    results[item.id] = { text, source: textIdentity(item.text) };
  };

  for (let i = 0; i < plan.todo.length; i += batchSize) {
    const batch = plan.todo.slice(i, i + batchSize);
    const retry = [];
    for (const { item, text, problem } of await attempt(batch)) {
      if (problem) retry.push(item);
      else accept(item, text);
    }
    for (const item of retry) {
      const [{ text, problem }] = await attempt([item]);
      if (problem) failed.push({ key: item.id, problem });
      else accept(item, text);
    }
    writeGenerated(plan, results, { model, backend });
    log(
      `  ${Math.min(i + batchSize, plan.todo.length)}/${plan.todo.length} (${retry.length} retried)`,
    );
  }

  // Nothing to send, but entries may have gone away (removed key, now authored).
  if (
    plan.todo.length === 0 &&
    Object.keys(plan.kept).length !== plan.previousCount
  )
    writeGenerated(plan, results, { model, backend });

  return { translated: Object.keys(results).length, failed };
}
