import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildSidecars } from "./sidecars.mjs";
import { textIdentity } from "./translation-lib.mjs";

describe("buildSidecars", () => {
  let root;
  const write = (path, value) =>
    writeFileSync(join(root, path), JSON.stringify(value));
  const campaign = (id, strings) => ({
    campaign: { id, titleKey: `${id}.title` },
    catalog: {},
    strings,
  });
  const machine = (text, english) => ({ text, source: textIdentity(english) });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sidecars-test-"));
    mkdirSync(join(root, "translations", "authored"), { recursive: true });
    mkdirSync(join(root, "translations", "generated"), { recursive: true });
    write("manifest.json", {
      campaigns: [
        { id: "host", version: "1.2.0", file: "host.json" },
        { id: "module", version: "1.0.0", file: "module.json" },
      ],
      attachments: [
        { hostCampaignId: "host", include: { ref: { id: "module" } } },
      ],
    });
    write("host.json", campaign("host", { "host.title": "Host" }));
    write(
      "module.json",
      campaign("module", {
        "module.title": "Module",
        "module.a": "Hello {name}",
      }),
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const sidecar = (id) =>
    buildSidecars(root).find(
      (entry) => entry.file === `translations/${id}.bg.json`,
    )?.sidecar;

  it("publishes nothing when nothing is translated", () => {
    expect(buildSidecars(root)).toEqual([]);
  });

  it("lets authored text win and drops stale or broken machine text", () => {
    write("translations/generated/module.bg.json", {
      entries: {
        "module.title": machine("Машинно", "Module"),
        "module.a": machine("Здравейте", "Hello {name}"),
        "$catalog.title": machine("Старо", "Old title"),
      },
    });
    write("translations/authored/module.bg.json", {
      origin: "authored",
      entries: { "module.title": "Модул" },
    });
    expect(sidecar("module")).toEqual({
      formatVersion: 1,
      sourceLocale: "en",
      targetLocale: "bg",
      content: { id: "module", version: "1.0.0" },
      entries: {
        "module.title": {
          text: "Модул",
          origin: "authored",
          source: textIdentity("Module"),
        },
      },
    });
  });

  it("carries an attached module's strings, not its card, into the host", () => {
    write("translations/generated/module.bg.json", {
      entries: {
        "module.title": machine("Модул", "Module"),
        "$catalog.title": machine("Модул", "Module"),
      },
    });
    expect(Object.keys(sidecar("host").entries)).toEqual(["module.title"]);
  });

  it.each([
    [{ "module.gone": "Няма" }, "no such key"],
    [{ "module.a": "Здравейте" }, "missing {name}"],
  ])("refuses a broken authored entry %j", (entries, reason) => {
    write("translations/authored/module.bg.json", {
      origin: "authored",
      entries,
    });
    expect(() => buildSidecars(root)).toThrow(reason);
  });
});
