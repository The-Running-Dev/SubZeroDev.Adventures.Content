import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_KEEP,
  planCampaign,
  selectCampaigns,
  textIdentity,
  translateCampaign,
  verdict,
} from "./translation-lib.mjs";

const keep = new Set(DEFAULT_KEEP);

describe("textIdentity", () => {
  // Computed from the twin in SubZeroDev.Adventures, packages/translate/src/core/index.ts.
  it("matches the Adventures copy", () => {
    expect(textIdentity("")).toBe("0bdcb81aee8d83");
    expect(textIdentity("The Bureaucracy")).toBe("00f59f97328c79");
    expect(textIdentity("Hello {name}, {name}!")).toBe("05e73521fa3e15");
    expect(textIdentity("Бюрокрацията")).toBe("06d7e819d1a97f");
  });
});

describe("verdict", () => {
  it("accepts Bulgarian that keeps its placeholders", () => {
    expect(verdict("Hello {name}", "Здравейте, {name}", keep)).toBeNull();
  });

  it("accepts kept names and text with no letters of its own", () => {
    expect(verdict("HDMI 2", "HDMI 2", keep)).toBeNull();
    expect(verdict("{count}", "{count}", keep)).toBeNull();
    expect(verdict("08:03", "08:03", keep)).toBeNull();
  });

  it.each([
    ["Hello", "", "empty"],
    ["Hello {name}", "Здравейте", "missing {name}"],
    ["Hello", "Здравейте {name}", "unexpected {name}"],
    ["{a} {a}", "{a}", "{a} appears 1 times, expected 2"],
    ["The Bureaucracy", "The Bureaucracy", "came back unchanged in English"],
    ["Hello", "Bonjour", "no Bulgarian in the result"],
  ])("rejects %j as %j", (source, text, reason) => {
    expect(verdict(source, text, keep)).toBe(reason);
  });
});

describe("campaign runs", () => {
  let root;
  const write = (path, value) =>
    writeFileSync(join(root, path), JSON.stringify(value));
  const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
  const campaign = (strings) => ({
    campaign: { id: "one", titleKey: "one.title" },
    catalog: { description: "A story" },
    strings,
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "translate-test-"));
    mkdirSync(join(root, "translations", "authored"), { recursive: true });
    write("manifest.json", {
      campaigns: [
        { id: "one", version: "1.0.0", file: "one.json" },
        { id: "two", version: "1.0.0", file: "two.json" },
      ],
    });
    write("one.json", campaign({ "one.title": "Title", "one.a": "First" }));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const sent = [];
  const translate = async (batch) => {
    sent.push(...batch.map((item) => item.id));
    return {
      translations: batch.map((item) => ({
        id: item.id,
        text:
          item.text === "Broken"
            ? item.text
            : `Превод ${textIdentity(item.text)}`,
      })),
    };
  };
  const run = async () => {
    sent.length = 0;
    const plan = planCampaign(root, selectCampaigns(root, ["one"])[0], "bg");
    return translateCampaign(plan, {
      translate,
      keep,
      batchSize: 2,
      model: "fake",
      backend: "fake",
    });
  };
  const generated = () => read("translations/generated/one.bg.json").entries;

  it("selects every manifest campaign in order, or only the ids asked for", () => {
    expect(selectCampaigns(root).map((entry) => entry.id)).toEqual([
      "one",
      "two",
    ]);
    expect(selectCampaigns(root, ["two"]).map((entry) => entry.id)).toEqual([
      "two",
    ]);
    expect(() => selectCampaigns(root, ["three"])).toThrow(
      "Valid ids: one, two",
    );
  });

  it("never sends authored text", async () => {
    write("translations/authored/one.bg.json", {
      entries: { "one.a": "Първо" },
    });
    await run();
    expect(sent).toEqual([
      "one.title",
      "$catalog.title",
      "$catalog.description",
    ]);
  });

  it("sends only what is new or has changed", async () => {
    await run();
    await run();
    expect(sent).toEqual([]);

    write("one.json", campaign({ "one.title": "Title", "one.a": "Changed" }));
    await run();
    expect(sent).toEqual(["one.a"]);
    expect(generated()["one.a"].source).toBe(textIdentity("Changed"));
  });

  it("drops entries whose key is gone, even with nothing to send", async () => {
    await run();
    write("one.json", campaign({ "one.title": "Title" }));
    await run();
    expect(sent).toEqual([]);
    expect(Object.keys(generated())).not.toContain("one.a");
  });

  it("retries a failure once alone, then leaves it out", async () => {
    write("one.json", campaign({ "one.title": "Title", "one.a": "Broken" }));
    const result = await run();
    expect(sent.filter((id) => id === "one.a")).toHaveLength(2);
    expect(result.failed).toEqual([
      { key: "one.a", problem: "came back unchanged in English" },
    ]);
    expect(Object.keys(generated())).not.toContain("one.a");
  });
});
