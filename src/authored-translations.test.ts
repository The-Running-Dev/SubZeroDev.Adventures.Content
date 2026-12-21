import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AUTHORED_FILE,
  authoredBureaucracy,
} from "../scripts/export-authored-translations.js";

describe("authored translations", () => {
  it("the committed Bulgarian JSON matches its TypeScript source", () => {
    const committed = readFileSync(
      new URL(`../${AUTHORED_FILE}`, import.meta.url),
      "utf8",
    );
    expect(committed).toBe(authoredBureaucracy());
  });
});
