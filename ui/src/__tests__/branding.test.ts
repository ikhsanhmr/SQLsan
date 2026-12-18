// Rilis 0.1.5: exe SQLsan harus memuat LOKPROMEDIA seperti Larasan. Nilainya
// datang dari bundle.publisher dan bundle.copyright, yang dulu null.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const conf = JSON.parse(readFileSync(resolve(__dirname, "../../../src-tauri/tauri.conf.json"), "utf8")) as {
  bundle?: { publisher?: string | null; copyright?: string | null };
};

describe("branding di tauri.conf.json", () => {
  it("publisher terisi LOKPROMEDIA", () => {
    expect(conf.bundle?.publisher).toBe("LOKPROMEDIA");
  });

  it("copyright terisi LOKPROMEDIA", () => {
    expect(conf.bundle?.copyright).toBe("LOKPROMEDIA");
  });
});
