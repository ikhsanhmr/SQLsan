// Isian query builder menjadi QuerySpec: yang diuji adalah isian yang lengkap
// berubah menjadi spec yang benar, dan isian yang belum lengkap ditolak dengan
// kalimat yang menyebut kolomnya (bukan galat SQL dari server).
import { describe, expect, it } from "vitest";

import { buildSpec, parseColumns, type BuilderForm } from "../features/builder-spec";

function form(patch: Partial<BuilderForm> = {}): BuilderForm {
  return {
    database: "app_db",
    table: "users",
    columns: "",
    distinct: false,
    filters: [],
    joins: [],
    order: [],
    limit: "100",
    offset: "",
    ...patch,
  };
}

describe("parseColumns", () => {
  it("memisah koma, membuang spasi dan bagian kosong", () => {
    expect(parseColumns(" id , nama ,, ")).toEqual(["id", "nama"]);
    expect(parseColumns("   ")).toEqual([]);
  });
});

describe("buildSpec", () => {
  it("tabel kosong ditolak dengan langkah yang jelas", () => {
    const hasil = buildSpec(form({ table: "  " }));
    expect(hasil.error).toContain("Pick a table first");
    expect(hasil.spec).toBeUndefined();
  });

  it("banyak filter, banyak order, DISTINCT, LIMIT, dan OFFSET ikut terbawa", () => {
    const hasil = buildSpec(
      form({
        columns: "id, nama",
        distinct: true,
        filters: [
          { column: "nama", op: "like", value: "an", value2: "", raw: false },
          { column: "umur", op: "gt", value: "17", value2: "", raw: true },
          { column: "kota", op: "is_null", value: "", value2: "", raw: false },
        ],
        order: [
          { column: "nama", descending: false },
          { column: "id", descending: true },
        ],
        limit: "50",
        offset: "100",
      }),
    );
    expect(hasil.error).toBeUndefined();
    expect(hasil.spec).toMatchObject({
      database: "app_db",
      table: "users",
      columns: ["id", "nama"],
      distinct: true,
      limit: 50,
      offset: 100,
    });
    expect(hasil.spec?.filters).toHaveLength(3);
    expect(hasil.spec?.filters[1]).toMatchObject({ column: "umur", op: "gt", value: "17", raw: true });
    // Operator NULL tidak butuh nilai, jadi tidak ditolak.
    expect(hasil.spec?.filters[2]).toMatchObject({ column: "kota", op: "is_null" });
    expect(hasil.spec?.order).toEqual([
      { column: "nama", descending: false },
      { column: "id", descending: true },
    ]);
  });

  it("filter yang butuh nilai tetapi kosong ditolak dengan nama kolomnya", () => {
    const hasil = buildSpec(
      form({ filters: [{ column: "nama", op: "eq", value: "  ", value2: "", raw: false }] }),
    );
    expect(hasil.error).toBe("The filter on \"nama\" needs a value, or remove that filter.");
  });

  it("JOIN hanya dibuat kalau ketiga isiannya ada", () => {
    const sebagian = buildSpec(
      form({ joins: [{ table: "orders", left_column: "users.id", right_column: "", kind: "inner" }] }),
    );
    expect(sebagian.error).toContain("A join needs a table");

    const lengkap = buildSpec(
      form({ joins: [{ table: "orders", left_column: "users.id", right_column: "orders.user_id", kind: "left" }] }),
    );
    expect(lengkap.error).toBeUndefined();
    expect(lengkap.spec?.joins).toEqual([
      { table: "orders", left_column: "users.id", right_column: "orders.user_id", kind: "left" },
    ]);
  });

  it("LIMIT dan OFFSET kosong berarti tidak dipasang, bukan nol", () => {
    const hasil = buildSpec(form({ limit: "", offset: " " }));
    expect(hasil.error).toBeUndefined();
    expect(hasil.spec?.limit).toBeNull();
    expect(hasil.spec?.offset).toBeNull();
  });

  it("angka yang bukan bilangan bulat ditolak sebelum kueri dibuat", () => {
    expect(buildSpec(form({ limit: "-1" })).error).toContain("LIMIT must be a whole number");
    expect(buildSpec(form({ offset: "1.5" })).error).toContain("OFFSET must be a whole number");
  });

  it("baris filter dan join yang dibiarkan kosong tidak ikut ke spec", () => {
    const hasil = buildSpec(
      form({
        filters: [{ column: "  ", op: "eq", value: "x", value2: "", raw: false }],
        joins: [{ table: "", left_column: "", right_column: "", kind: "inner" }],
      }),
    );
    expect(hasil.error).toBeUndefined();
    expect(hasil.spec?.filters).toEqual([]);
    expect(hasil.spec?.joins).toEqual([]);
  });
});
