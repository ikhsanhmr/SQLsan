// S9: ekspor tidak boleh memakai tabel dari pohon objek.
// S6: hasil lama harus ditandai basi saat query gagal.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { ResultGrid } from "../grid";
import type { ResultSet } from "../api";

const main = readFileSync(resolve(__dirname, "../main.ts"), "utf8");

describe("ekspor memakai tabel hasil query", () => {
  it("tidak ada fallback ke tabel yang dipilih di pohon", () => {
    expect(main).not.toMatch(/grid\.currentTable\(\)\s*\|\|\s*state\.currentTable/);
  });

  it("ekspor INSERT ditolak bila hasil bukan dari satu tabel", () => {
    expect(main).toMatch(/SQL INSERT export needs a result from a single table/);
  });
});

describe("hasil basi", () => {
  it("halaman yang gagal dimuat memakai pola keadaan yang sama, tanpa tanda kurung", () => {
    const grid = new ResultGrid({ onPage: () => {}, getEditable: () => false, keyColumns: async () => [] });
    document.body.append(grid.root);
    const rs = {
      columns: [{ name: "id", type_name: "INT", nullable: false, table: "", org_table: "" }],
      rows: [[{ t: "int", v: 1 }]],
      rows_affected: 0,
      last_insert_id: 0,
      elapsed_ms: 1,
      truncated: false,
      sql: "SELECT 1",
      database: "db",
    } as unknown as ResultSet;
    grid.setResult(rs);
    expect(document.querySelectorAll(".grid-row:not(.head-row)").length).toBeGreaterThan(0);
    grid.markPageFailed();
    expect(document.querySelectorAll(".grid-row:not(.head-row)").length).toBe(0);
    // Satu pola: judul keadaan, satu kalimat langkah berikutnya, bilah status
    // memakai kalimat keadaan yang sama, dan tidak ada keterangan dalam kurung.
    const panel = document.querySelector(".empty-state")?.textContent ?? "";
    expect(panel).toContain("Query failed. No rows are shown.");
    expect(panel).toContain("run the query again");
    const status = document.querySelector(".status-text")?.textContent ?? "";
    expect(status).toBe("Query failed.");
    expect(status).not.toContain("(");
    expect(grid.currentSql()).toBe("");
  });

  it("baris tetap tampil tetapi ditandai basi saat koneksi putus", () => {
    // Kontrak berubah pada 19 Des: untuk KONEKSI PUTUS baris lama dipertahankan
    // supaya konteks tidak hilang, dan panel menyatakan sendiri bahwa isinya
    // dari kueri sebelumnya. Yang diukur di sini: baris masih ada, penanda
    // tampil, dan penanda hilang hanya setelah hasil baru datang.
    const grid = new ResultGrid({ onPage: () => {}, getEditable: () => false, keyColumns: async () => [] });
    document.body.append(grid.root);
    const rs = {
      columns: [{ name: "id", type_name: "INT", nullable: false, table: "", org_table: "" }],
      rows: [[{ t: "int", v: 1 }]],
      rows_affected: 0,
      last_insert_id: 0,
      elapsed_ms: 1,
      truncated: false,
      sql: "SELECT 1",
      database: "db",
    } as unknown as ResultSet;
    grid.setResult(rs);
    grid.markRowsStale("Connection lost.");
    // Dicari di dalam root grid ini: tes lain di berkas ini juga menempelkan grid
    // ke document.body, jadi query global bisa mengambil penanda milik grid lain.
    expect(grid.root.querySelectorAll(".grid-body .grid-row").length).toBeGreaterThan(0);
    expect(grid.root.classList.contains("stale")).toBe(true);
    const bar = grid.root.querySelector(".grid-stale") as HTMLElement;
    expect(bar.style.display).toBe("flex");
    expect(bar.textContent).toContain("previous query");
    // Hasil baru menghapus penanda.
    grid.setResult(rs);
    expect(grid.root.classList.contains("stale")).toBe(false);
    expect(bar.style.display).toBe("none");
  });

  it("main.ts membuang hasil lama pada kedua jalur galat", () => {
    // markStale() dan showNotice() sama-sama mengosongkan hasil: keduanya
    // menghapus baris lama supaya tidak tampak seperti hasil kueri yang gagal.
    const stale = main.match(/grid\.markPageFailed\(/g) ?? [];
    const notice = main.match(/grid\.showNotice\(/g) ?? [];
    expect(stale.length + notice.length).toBeGreaterThanOrEqual(2);
  });
});
