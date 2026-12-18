// Blocker: paging dan edit baris tidak boleh memakai SQL/tabel yang salah.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const main = readFileSync(resolve(__dirname, "../main.ts"), "utf8");

describe("keamanan grid", () => {
  it("paging memakai SQL yang dieksekusi grid, bukan isi editor", () => {
    const paging = main.slice(main.indexOf("async function runCurrent"), main.indexOf("async function exportTable"));
    expect(paging).toMatch(/grid\.currentSql\(\)/);
    expect(paging).not.toMatch(/editor\.activeSql\(\)[\s\S]*page/);
  });

  it("paging tidak mengaku sudah dikonfirmasi", () => {
    const paging = main.slice(main.indexOf("async function runCurrent"), main.indexOf("async function exportTable"));
    expect(paging).toMatch(/runQuery\(executed, page, grid\.getPageSize\(\), 20000, false\)/);
  });

  it("tabel untuk edit baris tidak diambil dari pohon objek", () => {
    expect(main).not.toMatch(/table \?\? state\.currentTable/);
    expect(main).toMatch(/const targetTable = table \?\? ""/);
  });
});

describe("kombo read-only", () => {
  it("kombo disinkronkan dengan setelan koneksi", () => {
    expect(main).toMatch(/function syncReadOnlyCombo\(\)/);
    expect(main).toMatch(/editOption\.disabled = state\.readOnly/);
    expect(main).toMatch(/syncReadOnlyCombo\(\);\n\s*renderQueryTabs\(\);/);
  });
});
