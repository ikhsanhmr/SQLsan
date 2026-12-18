// Uji perilaku dialog Add row dan peringatan ekspor besar (N26, N27).
import { describe, expect, it } from "vitest";

import type { ColumnInfo } from "../api";
import { LARGE_EXPORT_ROWS, largeExportMessage, nullBoxState, planColumns, shouldWarnLargeExport } from "../rowplan";

const col = (name: string, type_name = "VARCHAR") => ({ name, type_name });

const info = (over: Partial<ColumnInfo>): ColumnInfo => ({
  name: "c",
  data_type: "varchar",
  column_type: "varchar(20)",
  nullable: true,
  default: null,
  extra: "",
  key: "",
  charset: null,
  collation: null,
  comment: "",
  position: 1,
  ...over,
});

describe("rencana kolom dialog Add row", () => {
  it("kolom NOT NULL tanpa default ditandai wajib dan tidak dicentang NULL", () => {
    const plans = planColumns([col("nama")], [info({ name: "nama", nullable: false })]);
    expect(plans[0].required).toBe(true);
    expect(plans[0].preselectNull).toBe(false);
    expect(plans[0].hint).toContain("required");
  });

  it("kolom NOT NULL yang punya default tidak wajib diisi", () => {
    const plans = planColumns([col("status")], [info({ name: "status", nullable: false, default: "baru" })]);
    expect(plans[0].required).toBe(false);
    expect(plans[0].preselectNull).toBe(false);
    expect(plans[0].hint).toContain("has a default");
  });

  it("kolom auto_increment tidak wajib diisi dan tidak dikirim saat kosong", () => {
    const plans = planColumns([col("id", "BIGINT")], [info({ name: "id", nullable: false, extra: "auto_increment" })]);
    expect(plans[0].autoIncrement).toBe(true);
    expect(plans[0].required).toBe(false);
    expect(plans[0].preselectNull).toBe(false);
    expect(plans[0].hint).toContain("auto increment");
  });

  it("kolom yang boleh NULL tetap dicentang NULL seperti sebelumnya", () => {
    const plans = planColumns([col("catatan")], [info({ name: "catatan", nullable: true })]);
    expect(plans[0].preselectNull).toBe(true);
    expect(plans[0].required).toBe(false);
    expect(plans[0].hint).toBe("");
  });

  it("tanpa metadata tabel, tidak ada kolom yang dipaksa wajib", () => {
    const plans = planColumns([col("apa_saja")], []);
    expect(plans[0].required).toBe(false);
    expect(plans[0].autoIncrement).toBe(false);
  });
});

describe("peringatan ekspor tabel besar", () => {
  it("baru memperingatkan mulai ambang", () => {
    expect(shouldWarnLargeExport(null)).toBe(false);
    expect(shouldWarnLargeExport(LARGE_EXPORT_ROWS - 1)).toBe(false);
    expect(shouldWarnLargeExport(LARGE_EXPORT_ROWS)).toBe(true);
    expect(shouldWarnLargeExport(5_000_000)).toBe(true);
  });

  it("pesannya menyebut tabel, perkiraan baris, dan akibatnya", () => {
    const msg = largeExportMessage("app_db", "pesanan", 250_000);
    expect(msg).toContain("app_db.pesanan");
    expect(msg).toContain("250,000");
    expect(msg).toContain("whole table");
  });
});

describe("kotak NULL mematikan kotak nilai (N28)", () => {
  it("mencentang NULL mematikan kotak nilai dan mengosongkannya", () => {
    const st = nullBoxState(true, false, false);
    expect(st).toEqual({ disableInput: true, clearInput: true, restoreInput: false });
  });

  it("melepas centang menyalakan kembali kotak nilai", () => {
    const st = nullBoxState(false, false, true);
    expect(st).toEqual({ disableInput: false, clearInput: false, restoreInput: true });
  });

  it("kolom NOT NULL tidak pernah mematikan kotak nilai", () => {
    expect(nullBoxState(true, true, false)).toEqual({ disableInput: false, clearInput: false, restoreInput: false });
  });

  it("tidak ada keadaan yang berubah dua kali", () => {
    // kotak sudah mati dan NULL masih dicentang: tidak ada aksi berulang
    expect(nullBoxState(true, false, true)).toEqual({ disableInput: false, clearInput: false, restoreInput: false });
    // kotak hidup dan NULL tidak dicentang: tidak ada aksi
    expect(nullBoxState(false, false, false)).toEqual({ disableInput: false, clearInput: false, restoreInput: false });
  });
});
