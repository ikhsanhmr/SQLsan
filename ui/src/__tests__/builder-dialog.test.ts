// Dialog query builder: isian di layar benar-benar menjadi QuerySpec yang
// dikirim ke mesin, dan isian yang belum lengkap ditolak di dalam dialog
// (bukan oleh server).
import { beforeEach, describe, expect, it, vi } from "vitest";

const { buildQuery, loadObjects } = vi.hoisted(() => ({
  buildQuery: vi.fn(async (_spec: unknown) => "SELECT 1;"),
  loadObjects: vi.fn(async () => ({
    tables: [{ name: "users", kind: "table" }, { name: "orders", kind: "table" }],
    views: [],
    procedures: [],
    functions: [],
    triggers: [],
    events: [],
  })),
}));

vi.mock("../api", () => ({ api: { buildQuery, loadObjects } }));

import { builderDialog } from "../features/tools";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

function buttonByText(text: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll<HTMLButtonElement>(".modal button")].find(
    (b) => b.textContent?.trim() === text,
  );
  if (!btn) throw new Error(`tombol tidak ada: ${text}`);
  return btn;
}

describe("dialog query builder", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    buildQuery.mockClear();
    loadObjects.mockClear();
  });

  it("mengirim DISTINCT, banyak filter, join, order, limit, dan offset", async () => {
    const onSql = vi.fn();
    builderDialog([{ name: "app_db" } as never], "app_db", onSql);
    await flush();

    // Daftar tabel datang dari database, bukan diketik.
    const tableSel = document.querySelectorAll("select")[1] as HTMLSelectElement;
    expect([...tableSel.options].map((o) => o.value)).toContain("users");
    tableSel.value = "users";
    const columns = document.querySelectorAll("input[type=text]")[0] as HTMLInputElement;
    columns.value = "id, nama";
    const distinct = document.querySelectorAll("input[type=checkbox]")[0] as HTMLInputElement;
    distinct.checked = true;

    // Satu baris filter dan satu baris order sudah tersedia; tambah join.
    const filterCol = document.querySelectorAll("input[type=text]")[1] as HTMLInputElement;
    filterCol.value = "nama";
    const filterOp = document.querySelectorAll("select")[2] as HTMLSelectElement;
    filterOp.value = "like";
    const filterVal = document.querySelectorAll("input[type=text]")[2] as HTMLInputElement;
    filterVal.value = "an%";

    buttonByText("+ Joins").click();
    const joinRow = [...document.querySelectorAll(".drow")].find((r) => r.querySelectorAll("select").length === 2);
    const joinSelects = joinRow?.querySelectorAll("select") ?? [];
    (joinSelects[0] as HTMLSelectElement).value = "inner";
    (joinSelects[1] as HTMLSelectElement).value = "orders";
    const joinInputs = joinRow?.querySelectorAll("input[type=text]") ?? [];
    (joinInputs[0] as HTMLInputElement).value = "users.id";
    (joinInputs[1] as HTMLInputElement).value = "orders.user_id";

    buttonByText("Build SQL").click();
    await flush();

    expect(buildQuery).toHaveBeenCalledTimes(1);
    const spec = buildQuery.mock.calls[0]![0] as Record<string, unknown>;
    expect(spec).toMatchObject({
      database: "app_db",
      table: "users",
      columns: ["id", "nama"],
      distinct: true,
      limit: 100,
      offset: null,
    });
    expect(spec.filters).toEqual([{ column: "nama", op: "like", value: "an%", value2: "", raw: false }]);
    expect(spec.joins).toEqual([
      { table: "orders", left_column: "users.id", right_column: "orders.user_id", kind: "inner" },
    ]);
    expect(onSql).toHaveBeenCalledWith("SELECT 1;");
  });

  it("tabel yang belum dipilih ditolak di dalam dialog", async () => {
    builderDialog([{ name: "app_db" } as never], "app_db", vi.fn());
    await flush();
    buttonByText("Build SQL").click();
    await flush();
    expect(buildQuery).not.toHaveBeenCalled();
    const pesan = document.querySelector(".modal .danger")?.textContent ?? "";
    expect(pesan).toContain("Pick a table first");
    // Dialog tetap terbuka supaya yang kurang bisa langsung diperbaiki.
    expect(document.querySelector(".modal")).not.toBeNull();
  });
});
