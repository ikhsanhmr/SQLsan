// Uji perilaku grid yang dulu salah: pilihan setelah sortir, kotak cari yang stabil,
// dan tabel tujuan edit yang diambil dari metadata kolom hasil.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ResultGrid } from "../grid";
import type { ResultSet } from "../api";
import type { Cell } from "../lib";

const text = (v: string): Cell => ({ t: "text", v });
const num = (v: number): Cell => ({ t: "int", v });

function result(columns: [string, string][], rows: Cell[][], table: string): ResultSet {
  return {
    columns: columns.map(([name, type_name]) => ({ name, type_name, nullable: true, table, org_table: table })),
    rows,
    rows_affected: 0,
    last_insert_id: 0,
    elapsed_ms: 5,
    truncated: false,
    sql: "SELECT ...",
    database: "app_db",
  };
}

const usersResult = () =>
  result(
    [
      ["id", "BIGINT"],
      ["email", "VARCHAR"],
    ],
    [
      [num(3), text("c@example.com")],
      [num(1), text("a@example.com")],
      [num(2), text("b@example.com")],
    ],
    "users",
  );

function makeGrid() {
  const onPage = vi.fn();
  const grid = new ResultGrid({
    onPage,
    getEditable: () => true,
    keyColumns: async () => ["id"],
  });
  document.body.append(grid.root);
  return grid;
}

const rows = () => [...document.querySelectorAll<HTMLElement>(".grid-body .grid-row")];
const headerCells = () => [...document.querySelectorAll<HTMLElement>(".grid-head .grid-cell")];

describe("ResultGrid", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("memakai tabel hasil query, bukan tabel yang terakhir dibuka", () => {
    const grid = makeGrid();
    grid.setResult(usersResult());
    expect(grid.currentTable()).toBe("users");
    expect(grid.currentDatabase()).toBe("app_db");
  });

  it("mematikan edit bila hasil bukan dari satu tabel", () => {
    const grid = makeGrid();
    const rs = usersResult();
    rs.columns[1].table = "orders";
    rs.columns[1].org_table = "orders";
    grid.setResult(rs);
    expect(grid.currentTable()).toBe("");
    grid.deleteSelected();
    const pesan = document.querySelector(".toast")?.textContent ?? "";
    expect(pesan).toContain("from a result from one table");
    // Langkah berikutnya ikut disebut, bukan hanya bahwa tombolnya tidak bekerja.
    expect(pesan).toContain("Run a query that selects from one table");
  });

  it("mematikan edit bila ada kolom tanpa nama tabel (hasil hitungan)", () => {
    const grid = makeGrid();
    const rs = usersResult();
    rs.columns.push({ name: "total", type_name: "BIGINT", nullable: true, table: "", org_table: "" });
    grid.setResult(rs);
    expect(grid.currentTable()).toBe("");
  });

  it("mereset pilihan saat sortir berubah", async () => {
    const grid = makeGrid();
    grid.setResult(usersResult());
    await Promise.resolve();
    const cell = rows()[0].querySelector<HTMLElement>(".grid-cell[data-col='1']");
    cell?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(grid.hasSelection()).toBe(true);
    headerCells()
      .find((c) => c.textContent?.startsWith("email"))
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(grid.hasSelection()).toBe(false);
    expect(document.querySelector(".grid-row.selected")).toBeNull();
  });

  it("mereset pilihan saat filter berubah", () => {
    const grid = makeGrid();
    grid.setResult(usersResult());
    rows()[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(grid.hasSelection()).toBe(true);
    const filter = document.querySelector<HTMLInputElement>(".pager input[type=search]")!;
    filter.value = "a@";
    filter.dispatchEvent(new Event("input"));
    expect(grid.hasSelection()).toBe(false);
  });

  it("tidak membuat ulang kotak cari saat render (fokus tidak hilang)", () => {
    const grid = makeGrid();
    grid.setResult(usersResult());
    const filter = document.querySelector(".pager input[type=search]");
    filter?.dispatchEvent(new Event("focus"));
    (filter as HTMLInputElement).focus();
    (filter as HTMLInputElement).value = "a";
    filter?.dispatchEvent(new Event("input"));
    expect(document.querySelector(".pager input[type=search]")).toBe(filter);
    expect(document.activeElement).toBe(filter);
  });

  it("mengurutkan baris dan menandai aria-sort", () => {
    const grid = makeGrid();
    grid.setResult(usersResult());
    const emailHead = headerCells().find((c) => c.textContent?.startsWith("email"))!;
    emailHead.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(emailHead.getAttribute("aria-sort")).toBe("ascending");
    expect(emailHead.getAttribute("tabindex")).toBe("0");
    expect(rows()[0].textContent).toContain("a@example.com");
  });

  it("memberi label pada checkbox dan baris yang bisa difokus", () => {
    const grid = makeGrid();
    grid.setResult(usersResult());
    const chk = document.querySelector<HTMLInputElement>(".grid-body input[type=checkbox]");
    expect(chk?.getAttribute("aria-label")).toMatch(/Select row/);
    expect(rows()[0].getAttribute("tabindex")).toBe("0");
    expect(document.querySelector(".grid-head input[type=checkbox]")?.getAttribute("aria-label")).toBe("Select all rows");
  });

  it("melaporkan pilihan ke pemanggil (tombol Delete ikut aktif)", () => {
    const onChange = vi.fn();
    const grid = new ResultGrid({ onPage: vi.fn(), getEditable: () => true, keyColumns: async () => ["id"], onSelectionChange: onChange });
    document.body.append(grid.root);
    grid.setResult(usersResult());
    rows()[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith(1);
  });

  it("memakai SQL hasil grid untuk paginasi", () => {
    const grid = makeGrid();
    grid.setResult(usersResult());
    expect(grid.currentSql()).toBe("SELECT ...");
  });

  it("menampilkan keadaan kosong sebelum ada hasil", () => {
    const grid = makeGrid();
    expect(document.querySelector(".empty-state")?.textContent).toContain("No results yet");
    grid.setResult(usersResult());
    expect((document.querySelector(".empty-state") as HTMLElement).style.display).toBe("none");
  });
});

describe("keterangan kolom (P3-14)", () => {
  it("menyebut tipe persis server bila labelnya dinetralkan", async () => {
    const { columnTooltip } = await import("../grid");
    expect(columnTooltip({ name: "COUNT(*)", type_name: "number", server_type: "BIGINT" })).toBe(
      "COUNT(*) · number (BIGINT)",
    );
  });

  it("tidak mengulang tipe yang sama", async () => {
    const { columnTooltip } = await import("../grid");
    expect(columnTooltip({ name: "nama", type_name: "VARCHAR", server_type: "VARCHAR" })).toBe(
      "nama · VARCHAR",
    );
    expect(columnTooltip({ name: "nama", type_name: "VARCHAR" })).toBe("nama · VARCHAR");
  });
});
