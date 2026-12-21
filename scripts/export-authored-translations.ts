/**
 * Writes translations/authored/bulgaria-bureaucracy.bg.json from the authored TypeScript
 * sources, so the JSON `translate` reads cannot drift from them.
 *
 *   npm run export:authored
 */

import { mkdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildBulgariaBureaucracyCampaign } from "../src/campaigns/bulgaria-bureaucracy.js";
import {
  buildBulgariaBureaucracyCampaignBG,
  bulgariaBureaucracyCatalogBG,
} from "../src/campaigns/bulgaria-bureaucracy.bg.js";

export const AUTHORED_FILE =
  "translations/authored/bulgaria-bureaucracy.bg.json";

export function authoredBureaucracy(): string {
  const en = buildBulgariaBureaucracyCampaign();
  const bg = buildBulgariaBureaucracyCampaignBG();
  if (!en.ok || !en.value || !bg.ok || !bg.value)
    throw new Error("expected both Bureaucracy locales to build");

  const english = en.value.strings;
  // Text identical to English is untranslated, not authored.
  const entries = Object.fromEntries([
    ...[...bg.value.strings].filter(([key, text]) => english.get(key) !== text),
    ["$catalog.title", bulgariaBureaucracyCatalogBG.title],
    ["$catalog.description", bulgariaBureaucracyCatalogBG.description],
  ]);
  const document = {
    $comment:
      "Generated from src/campaigns/bulgaria-bureaucracy.bg.ts by `npm run export:authored`. Do not edit. Entries identical to English are left out.",
    origin: "authored",
    entries,
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const out = path.join(root, AUTHORED_FILE);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, authoredBureaucracy());
  console.log(`Wrote ${AUTHORED_FILE}`);
}
