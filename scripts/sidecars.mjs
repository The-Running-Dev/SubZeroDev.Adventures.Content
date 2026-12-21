/**
 * Builds the translation sidecars this repo publishes, one per campaign and language that
 * has any translation, from translations/authored/ (wins) and translations/generated/.
 *
 * The shape is `TranslationSidecar` from SubZeroDev.Adventures, `packages/translate`, which
 * reads them. Each entry records the identity of the English it was made from, so the player
 * shows English rather than a translation of text that has since changed.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { MANIFEST_FILE } from "./published.mjs";
import {
  checkPlaceholders,
  sourceStrings,
  textIdentity,
} from "./translation-lib.mjs";

export const LOCALES = ["bg"];

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/**
 * One campaign's entries. A generated entry whose English has changed is dropped. A broken
 * authored entry throws: it is someone's text, and dropping it silently would hide it.
 */
function campaignEntries(root, campaign, id, locale) {
  const source = sourceStrings(campaign);
  const load = (kind) => {
    const path = join(root, "translations", kind, `${id}.${locale}.json`);
    return existsSync(path) ? readJson(path) : { entries: {} };
  };
  const entries = {};

  for (const [key, raw] of Object.entries(load("generated").entries)) {
    const english = source[key];
    if (english === undefined || raw.source !== textIdentity(english)) continue;
    if (!checkPlaceholders(english, raw.text).ok) continue;
    entries[key] = { text: raw.text, origin: "machine", source: raw.source };
  }

  const authored = load("authored");
  for (const [key, raw] of Object.entries(authored.entries)) {
    const english = source[key];
    if (english === undefined)
      throw new Error(`${id}.${locale} authored ${key}: no such key`);
    const value = typeof raw === "string" ? { text: raw } : raw;
    for (const variant of [value, ...(value.variants ?? [])]) {
      // A variant has already put words in place of the tokens named in `when`.
      const fixed = Object.keys(variant.when ?? {});
      const expected = fixed.reduce(
        (text, name) => text.replaceAll(`{${name}}`, ""),
        english,
      );
      const check = checkPlaceholders(expected, variant.text);
      if (!check.ok)
        throw new Error(`${id}.${locale} authored ${key}: ${check.reason}`);
    }
    entries[key] = {
      ...value,
      origin: authored.origin,
      source: textIdentity(english),
    };
  }
  return entries;
}

/** `[{ file, sidecar }]` for everything that has at least one entry. */
export function buildSidecars(root) {
  const manifest = readJson(join(root, MANIFEST_FILE));
  const sidecars = [];
  for (const locale of LOCALES) {
    const byId = new Map(
      manifest.campaigns.map((entry) => [
        entry.id,
        campaignEntries(
          root,
          readJson(join(root, entry.file)),
          entry.id,
          locale,
        ),
      ]),
    );
    // A player composes an attached module into its host and then looks every string up in
    // the host's sidecar. The module's catalog card stays its own.
    for (const { hostCampaignId, include } of manifest.attachments ?? []) {
      const host = byId.get(hostCampaignId);
      for (const [key, value] of Object.entries(
        byId.get(include.ref.id) ?? {},
      )) {
        if (host && !key.startsWith("$catalog.")) host[key] ??= value;
      }
    }
    for (const { id, version } of manifest.campaigns) {
      const entries = byId.get(id);
      if (Object.keys(entries).length === 0) continue;
      sidecars.push({
        file: `translations/${id}.${locale}.json`,
        sidecar: {
          formatVersion: 1,
          sourceLocale: "en",
          targetLocale: locale,
          content: { id, version },
          entries,
        },
      });
    }
  }
  return sidecars;
}
