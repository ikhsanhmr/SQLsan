// Uji dua temuan tinjauan: pesan "0 baris" tampil di dalam grid, dan dialog edit
// tidak bertumpuk dengan dialog pratinjau SQL.
import { beforeEach, describe, expect, it, vi } from "vitest";

const previewEdit = vi.fn(async () => "UPDATE `app_db`.`users` SET `email` = 'x' WHERE `id` = 1");
const applyEdit = vi.fn(async () => undefined);
vi.mock("../api", () => ({ api: { previewEdit: () => previewEdit(), applyEdit: () => applyEdit() } }));

import { ResultGrid } from "../grid";
import type { ResultSet } from "../api";
import type { Cell } from "../lib";

const text = (v: string): Cell => ({ t: "text", v });
const num = (v: number): Cell => ({ t: "int", v });

function result(rows: Cell[][]): ResultSet {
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
    sql: "SELECT id, email FROM users",
    database: "app_db",
  };
}

async function makeGrid(rs: ResultSet) {
  const grid = new ResultGrid({
    onPage: vi.fn(),
    getEditable: () => true,
    keyColumns: async () => ["id"],
  });
  document.body.append(grid.root);
  grid.setResult(rs);
  // tunggu loadKeys selesai supaya sel bisa diedit
  await new Promise((r) => setTimeout(r, 0));
  return grid;
}

describe("pesan 0 baris di dalam grid", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    previewEdit.mockClear();
    applyEdit.mockClear();
  });

  it("menampilkan pesan di dalam area grid, bukan bidang kosong", async () => {
    await makeGrid(result([]));
    const box = document.querySelector<HTMLElement>(".grid-scroll .grid-norows");
    expect(box).not.toBeNull();
    expect(box!.style.display).toBe("flex");
    expect(box!.textContent).toContain("The query returned 0 rows.");
    // kepala kolom tetap ada supaya pengguna tahu kolom apa yang dihasilkan
    expect(document.querySelectorAll(".grid-head .grid-cell").length).toBeGreaterThan(0);
  });

  it("pesan hilang lagi saat ada baris", async () => {
    const grid = await makeGrid(result([]));
    grid.setResult(result([[num(1), text("a@example.com")]]));
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector<HTMLElement>(".grid-norows")!.style.display).toBe("none");
    expect(document.querySelectorAll(".grid-body .grid-row").length).toBe(1);
  });

  it("menyebut kotak cari saat filter tidak menemukan apa pun", async () => {
    const grid = await makeGrid(result([[num(1), text("a@example.com")]]));
    const search = document.querySelector<HTMLInputElement>(".grid-status input[type='search']")!;
    search.value = "zzz";
    search.dispatchEvent(new Event("input"));
    const box = document.querySelector<HTMLElement>(".grid-norows")!;
    expect(box.style.display).toBe("flex");
    expect(box.textContent).toContain('No loaded row matches "zzz".');
    grid.clear();
  });
});

describe("dialog edit tidak bertumpuk", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    previewEdit.mockClear();
    applyEdit.mockClear();
  });

  it("dialog edit ditutup sebelum pratinjau SQL tampil", async () => {
    await makeGrid(result([[num(1), text("a@example.com")]]));
    const cell = document.querySelectorAll<HTMLElement>(".grid-body .grid-cell.editable")[0];
    cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(document.querySelectorAll(".overlay")).toHaveLength(1);
    expect(document.querySelector(".modal strong")?.textContent).toBe("Edit cell value");

    const save = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find(
      (b) => b.textContent === "Preview & save",
    )!;
    save.click();
    await new Promise((r) => setTimeout(r, 0));

    // hanya satu dialog: pratinjau SQL, bukan dua tumpuk
    expect(document.querySelectorAll(".overlay")).toHaveLength(1);
    expect(document.querySelector(".modal strong")?.textContent).toBe("Save this change?");
    expect(previewEdit).toHaveBeenCalledTimes(1);
    expect(applyEdit).not.toHaveBeenCalled();

    // tutup dialog pratinjau supaya tidak ada pengamat DOM yang tertinggal
    [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")]
      .find((b) => b.textContent === "Cancel")!
      .click();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelectorAll(".overlay")).toHaveLength(0);
  });
});
