// N1: pager dan kotak pencarian harus tetap ada setelah render kosong maupun
// setelah ada hasil, dan kotak pencarian tidak boleh kehilangan fokus.
import { beforeEach, describe, expect, it } from "vitest";

import { ResultGrid } from "../grid";
import type { ResultSet } from "../api";

const rs: ResultSet = {
  columns: [
    { name: "id", type_name: "INT", nullable: false, table: "", org_table: "" },
    { name: "nama", type_name: "VARCHAR", nullable: true, table: "", org_table: "" },
  ],
  rows: Array.from({ length: 30 }, (_, i) => [
    { t: "int", v: i + 1 },
    { t: "text", v: `baris ${i + 1}` },
  ]),
  rows_affected: 0,
  last_insert_id: 0,
  elapsed_ms: 3,
  truncated: false,
  sql: "SELECT * FROM t",
  database: "toko",
} as unknown as ResultSet;

function makeGrid() {
  const grid = new ResultGrid({
    onPage: () => {},
    getEditable: () => false,
    keyColumns: async () => [],
  });
  document.body.append(grid.root);
  return grid;
}

describe("bilah status grid", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("pager dan kotak pencarian ada setelah hasil dimuat", () => {
    const grid = makeGrid();
    grid.setResult(rs);
    expect(document.querySelector(".pager")).not.toBeNull();
    expect(document.querySelector(".pager input[type=search]")).not.toBeNull();
    expect(document.querySelectorAll(".pager button").length).toBeGreaterThanOrEqual(2);
  });

  it("kotak pencarian tetap ada dan fokus setelah mengetik", () => {
    const grid = makeGrid();
    grid.setResult(rs);
    const input = document.querySelector(".pager input[type=search]") as HTMLInputElement;
    input.focus();
    input.value = "baris 1";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const after = document.querySelector(".pager input[type=search]") as HTMLInputElement;
    expect(after).not.toBeNull();
    expect(document.activeElement).toBe(after);
  });

  it("status kosong tidak menghapus pager", () => {
    const grid = makeGrid();
    grid.setResult(rs);
    grid.setResult({ ...rs, columns: [], rows: [] } as unknown as ResultSet);
    expect(document.querySelector(".pager input[type=search]")).not.toBeNull();
  });
});

describe("sortir per halaman", () => {
  it("penanda sortir per halaman ada di kepala kolom, bukan di bilah status", async () => {
    document.body.innerHTML = "";
    const grid = new ResultGrid({ onPage: () => {}, getEditable: () => false, keyColumns: async () => [] });
    document.body.append(grid.root);
    grid.setResult(rs);
    const header = document.querySelectorAll(".grid-head .grid-cell");
    // klik kepala kolom pertama (setelah kolom nomor & centang)
    (header[2] as HTMLElement).click();
    const sorted = document.querySelector(".grid-head .grid-cell.sorted") as HTMLElement;
    expect(sorted).not.toBeNull();
    // paging hidup (pageSize > 0), jadi penandanya harus terlihat di kepala kolom
    expect(sorted.className).toContain("sorted-paged");
    expect(sorted.title).toContain("sorted within this page only");
    expect(document.querySelector(".grid-status")?.textContent).not.toContain("sorted on this page only");
  });
});
