// Uji kejujuran pesan grid: klaim "saved"/"deleted" hanya kalau ada baris yang
// benar-benar berubah, cakupan pencarian disebut apa adanya, dan tombol halaman
// berikutnya tidak pernah menjadi janji kosong.
import { beforeEach, describe, expect, it, vi } from "vitest";

let applyEditResult = 0;
let applyBatchResult = { statements: [] as string[], affected: 0 };
const applyEdit = vi.fn(async () => applyEditResult);
const applyBatch = vi.fn(async () => applyBatchResult);
const previewEdit = vi.fn(async () => "UPDATE `app_db`.`users` SET `email` = 'x' WHERE `id` = 1");
vi.mock("../api", () => ({
  api: {
    previewEdit: () => previewEdit(),
    applyEdit: () => applyEdit(),
    applyBatch: () => applyBatch(),
  },
}));

import { ResultGrid } from "../grid";
import type { ResultSet } from "../api";
import type { Cell } from "../lib";

const text = (v: string): Cell => ({ t: "text", v });
const num = (v: number): Cell => ({ t: "int", v });

function result(rows: Cell[][], extra: Partial<ResultSet> = {}): ResultSet {
  return {
    columns: [
      { name: "id", type_name: "BIGINT", nullable: false, table: "users", org_table: "users" },
      { name: "email", type_name: "VARCHAR", nullable: true, table: "users", org_table: "users" },
    ],
    rows,
    rows_affected: 0,
    last_insert_id: 0,
    elapsed_ms: 3,
    truncated: false,
    pageable: true,
    sql: "SELECT id, email FROM users",
    database: "app_db",
    ...extra,
  };
}

async function makeGrid(rs: ResultSet) {
  const onPage = vi.fn();
  const grid = new ResultGrid({
    onPage,
    getEditable: () => true,
    keyColumns: async () => ["id"],
  });
  document.body.append(grid.root);
  grid.setResult(rs);
  await new Promise((r) => setTimeout(r, 0));
  return { grid, onPage };
}

const clickButton = (label: string) => {
  const btn = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find(
    (b) => b.textContent === label,
  );
  expect(btn, `tombol ${label} harus ada`).toBeTruthy();
  btn!.click();
};

const nextBtn = () => document.querySelector<HTMLButtonElement>('.pager button[title="Next page"]')!;

describe("pesan simpan/hapus mengikuti jumlah baris terpengaruh", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    applyEdit.mockClear();
    applyBatch.mockClear();
    previewEdit.mockClear();
    applyEditResult = 0;
    applyBatchResult = { statements: [], affected: 0 };
  });

  it("UPDATE yang mengenai 0 baris tidak mengaku tersimpan", async () => {
    const { grid, onPage } = await makeGrid(result([[num(1), text("a@example.com")]]));
    const cell = document.querySelectorAll<HTMLElement>(".grid-body .grid-cell.editable")[0];
    cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const input = document.querySelector<HTMLInputElement>(".modal input")!;
    input.value = "baru@example.com";
    clickButton("Preview & save");
    await new Promise((r) => setTimeout(r, 0));
    clickButton("Save row");
    await new Promise((r) => setTimeout(r, 0));

    expect(applyEdit).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("No rows changed");
    expect(document.body.textContent).not.toContain("Changes saved.");
    // data disegarkan supaya pengguna melihat keadaan terbaru
    expect(onPage).toHaveBeenCalled();
    grid.clear();
  });

  it("UPDATE yang mengenai satu baris tetap mengaku tersimpan", async () => {
    applyEditResult = 1;
    const { grid } = await makeGrid(result([[num(1), text("a@example.com")]]));
    const cell = document.querySelectorAll<HTMLElement>(".grid-body .grid-cell.editable")[0];
    cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    document.querySelector<HTMLInputElement>(".modal input")!.value = "baru@example.com";
    clickButton("Preview & save");
    await new Promise((r) => setTimeout(r, 0));
    clickButton("Save row");
    await new Promise((r) => setTimeout(r, 0));
    expect(document.body.textContent).toContain("Changes saved.");
    expect(document.body.textContent).not.toContain("No rows changed");
    grid.clear();
  });

  it("hapus 0 baris tidak mengaku terhapus", async () => {
    const { grid, onPage } = await makeGrid(result([[num(1), text("a@example.com")]]));
    const check = document.querySelector<HTMLInputElement>(".grid-body .grid-cell.check input")!;
    check.click();
    await new Promise((r) => setTimeout(r, 0));
    // deleteSelected menunggu dialog konfirmasi: jalankan tanpa await, lalu klik
    const pending = grid.deleteSelected();
    await new Promise((r) => setTimeout(r, 0));
    clickButton("Delete row");
    await pending;
    await new Promise((r) => setTimeout(r, 0));

    expect(applyEdit).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("No rows deleted");
    expect(document.body.textContent).not.toContain("Row deleted.");
    expect(onPage).toHaveBeenCalled();
    grid.clear();
  });
});

describe("tombol halaman berikutnya", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("mati kalau halaman ini tidak penuh", async () => {
    const { grid } = await makeGrid(result([[num(1), text("a@example.com")]]));
    expect(nextBtn().disabled).toBe(true);
    grid.clear();
  });

  it("hidup kalau halaman penuh dan kueri bisa dipaginasi", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => [num(i + 1), text(`u${i}@example.com`)]);
    const { grid } = await makeGrid(result(rows));
    expect(nextBtn().disabled).toBe(false);
    grid.clear();
  });

  it("tetap mati kalau kueri punya LIMIT sendiri", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => [num(i + 1), text(`u${i}@example.com`)]);
    const { grid } = await makeGrid(result(rows, { pageable: false }));
    expect(nextBtn().disabled).toBe(true);
    grid.clear();
  });
});

describe("cakupan pencarian disebut apa adanya", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("placeholder menyebut baris yang sudah dimuat", async () => {
    const { grid } = await makeGrid(result([[num(1), text("a@example.com")]]));
    const search = document.querySelector<HTMLInputElement>(".grid-status input[type='search']")!;
    expect(search.placeholder).toBe("Search loaded rows…");
    expect(search.title).toContain("loaded so far");
    grid.clear();
  });

  it("pesan kosong tidak berpura-pura seluruh hasil sudah dicari", async () => {
    const { grid } = await makeGrid(result([[num(1), text("a@example.com")]]));
    const search = document.querySelector<HTMLInputElement>(".grid-status input[type='search']")!;
    search.value = "zzz";
    search.dispatchEvent(new Event("input"));
    const box = document.querySelector<HTMLElement>(".grid-norows")!;
    expect(box.textContent).toContain('No loaded row matches "zzz".');
    expect(box.textContent).toContain("only look at the rows loaded so far");
    expect(box.textContent).toContain("Load 200 more");
    grid.clear();
  });
});
