// Validasi desain tabel: nama/tipe kolom, duplikat, index, dan foreign key.
import { describe, expect, it } from "vitest";
import { validateDesign } from "../features/designer";
import type { TableDesign } from "../api";

const base = (): TableDesign => ({
  database: "app_db",
  name: "users",
  columns: [
    { name: "id", data_type: "BIGINT", nullable: false, default: null, auto_increment: true, comment: "", charset: null, collation: null },
    { name: "email", data_type: "VARCHAR(255)", nullable: true, default: null, auto_increment: false, comment: "", charset: null, collation: null },
  ],
  indexes: [{ name: "PRIMARY", columns: ["id"], kind: "primary" }],
  foreign_keys: [],
  engine: "InnoDB",
  charset: "utf8mb4",
  collation: "utf8mb4_unicode_ci",
  comment: "",
});

describe("validateDesign", () => {
  it("menerima desain yang wajar", () => {
    expect(validateDesign(base())).toEqual([]);
  });

  it("collation wajib dan hanya boleh nama yang sah", () => {
    const kosong = base();
    kosong.collation = "  ";
    expect(validateDesign(kosong).some((p) => /collation is required/.test(p))).toBe(true);

    const aneh = base();
    aneh.collation = "utf8mb4_unicode_ci; DROP TABLE x";
    expect(validateDesign(aneh).some((p) => /only letters, digits, and underscore/.test(p))).toBe(true);

    // Collation portabel diterima tanpa keluhan.
    expect(validateDesign(base())).toEqual([]);
  });

  it("menolak nama tabel kosong dan tanpa kolom", () => {
    const d = base();
    d.name = "  ";
    d.columns = [];
    const problems = validateDesign(d);
    expect(problems.some((p) => /Table name/.test(p))).toBe(true);
    expect(problems.some((p) => /at least one column/.test(p))).toBe(true);
  });

  it("menolak kolom tanpa nama atau tipe", () => {
    const d = base();
    d.columns[1].name = "";
    d.columns[0].data_type = "";
    const problems = validateDesign(d);
    expect(problems.some((p) => /needs a name/.test(p))).toBe(true);
    expect(problems.some((p) => /needs a data type/.test(p))).toBe(true);
  });

  it("menolak nama kolom duplikat", () => {
    const d = base();
    d.columns[1].name = "ID";
    expect(validateDesign(d).some((p) => /Duplicate column/.test(p))).toBe(true);
  });

  it("menolak index ke kolom yang tidak ada", () => {
    const d = base();
    d.indexes.push({ name: "idx_email", columns: ["nope"], kind: "index" });
    expect(validateDesign(d).some((p) => /unknown column nope/.test(p))).toBe(true);
  });

  it("menolak foreign key tanpa tabel tujuan", () => {
    const d = base();
    d.foreign_keys.push({ name: "fk_user", columns: ["id"], ref_table: "", ref_columns: ["id"], on_update: "NO ACTION", on_delete: "NO ACTION" });
    expect(validateDesign(d).some((p) => /referenced table/.test(p))).toBe(true);
  });
});
