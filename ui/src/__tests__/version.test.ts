// S-UI-08: versi aplikasi hanya boleh datang dari backend (app_info).
// Tes ini gagal kalau ada string versi yang ditulis mati di UI.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const main = readFileSync(resolve(__dirname, "../main.ts"), "utf8");

describe("sumber versi aplikasi", () => {
  it("tidak ada versi literal di main.ts", () => {
    const matches = main.match(/SQLsan\s+\d+\.\d+(\.\d+)?/g) ?? [];
    expect(matches, `versi ditulis mati: ${matches.join(", ")}`).toEqual([]);
  });

  it("judul memakai appVersion dari app_info", () => {
    expect(main).toMatch(/appVersion\s*=\s*info\.version/);
    expect(main).toMatch(/`SQLsan\$\{ver\} - \[\$\{who\}\]`/);
  });
});
