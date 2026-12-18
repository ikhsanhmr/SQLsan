// Perubahan baris untuk impor CSV. Fungsi murni supaya aturan "baris kosong
// jadi NULL atau string kosong" bisa diuji, termasuk uji integrasi yang
// menghitung baris sungguhan di server.
import type { RowEdit } from "./api";
import type { Mapping } from "./csv";
import type { Cell } from "./lib";

/** Satu sel: kosong jadi NULL kalau diminta, angka kalau tipe kolomnya angka. */
export function cellOf(raw: string, typeName: string, emptyIsNull: boolean): Cell {
  const value = raw.trim();
  if (value === "" && emptyIsNull) return { t: "null" };
  if (/INT|YEAR/.test(typeName) && /^-?\d+$/.test(value)) return { t: "int", v: Number(value) };
  if (/DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL/.test(typeName) && value !== "" && Number.isFinite(Number(value))) {
    return { t: "float", v: Number(value) };
  }
  return { t: "text", v: raw };
}

export type InsertOptions = {
  database: string;
  table: string;
  /** Baris data saja: baris nama kolom sudah dibuang pemanggil. */
  rows: string[][];
  /** Kolom sumber yang punya kolom tujuan. */
  mapping: Mapping[];
  emptyIsNull: boolean;
  /** Tipe kolom tujuan, untuk memilih int/float/text. */
  typeOf: (target: string) => string;
};

/** Satu edit INSERT per baris data; jumlahnya sama dengan baris yang dilaporkan. */
export function buildInsertEdits(opts: InsertOptions): RowEdit[] {
  return opts.rows.map((r) => ({
    database: opts.database,
    table: opts.table,
    kind: "insert" as const,
    key: [] as [string, Cell][],
    values: opts.mapping.map(
      (m) => [m.target, cellOf(r[m.source] ?? "", opts.typeOf(m.target), opts.emptyIsNull)] as [string, Cell],
    ),
  }));
}
