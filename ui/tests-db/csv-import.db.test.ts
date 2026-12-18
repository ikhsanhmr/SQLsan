// Uji integrasi impor CSV: membuat tabel sungguhan, menjalankan edit hasil
// impor, lalu menghitung baris dengan SELECT COUNT(*). Yang diuji adalah
// pengurai dan pembentuk edit yang dipakai dialog (src/csv.ts, src/csv-edits.ts),
// bukan salinan logikanya.
//
// Dijalankan di CI pada job "Tes database (MySQL 8 + MariaDB 10.11)":
//   SQLSAN_TEST_MYSQL="127.0.0.1:3306:sqlsan:sqlsan_pw" \
//     npx vitest run --config vitest.db.config.ts
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { defaultMapping, normalizeRows, parseCsv } from "../src/csv";
import { buildInsertEdits } from "../src/csv-edits";
import type { Cell } from "../src/lib";

const env = process.env.SQLSAN_TEST_MYSQL;
if (!env) {
  throw new Error(
    "SQLSAN_TEST_MYSQL wajib diisi (host:port:user:password). Uji ini menghitung baris di server " +
      "sungguhan; tanpa server ia tidak boleh lulus diam-diam.",
  );
}
const [host, port, user, password] = env.split(":");
const DATABASE = "sqlsan_csv_test";

function mysql(q: string, db = DATABASE): string {
  return execFileSync("mysql", [`-h${host}`, `-P${port}`, `-u${user}`, `-p${password}`, "-N", "-B", db, "-e", q], {
    encoding: "utf8",
  }).trim();
}

mysql(`CREATE DATABASE IF NOT EXISTS ${DATABASE}`, "mysql");

/** SQL literal dari sel hasil impor, sama seperti yang dikirim backend. */
function literal(c: Cell): string {
  if (c.t === "null") return "NULL";
  if (c.t === "text" || c.t === "blob") return `'${String(c.v).replace(/'/g, "''")}'`;
  return String(c.v);
}

/** Jalankan impor untuk satu berkas, kembalikan jumlah edit dan baris di tabel. */
function importInto(table: string, ddl: string, columns: string[], text: string, hasHeader: boolean, emptyIsNull = true) {
  const raw = parseCsv(text);
  const width = raw.length ? Math.max(...raw.map((r) => r.length)) : 0;
  const rows = normalizeRows(raw, width);
  const header = hasHeader ? (rows[0] ?? []) : columns;
  const data = hasHeader ? rows.slice(1) : rows;
  const mapping = defaultMapping(header, columns).filter((m) => m.target);
  const edits = buildInsertEdits({
    database: DATABASE,
    table,
    rows: data,
    mapping,
    emptyIsNull,
    typeOf: () => "",
  });
  mysql(`DROP TABLE IF EXISTS ${table}`);
  mysql(ddl);
  if (edits.length) {
    const values = edits.map((e) => `(${e.values.map(([, c]) => literal(c)).join(", ")})`).join(", ");
    mysql(`INSERT INTO ${table} (${columns.join(", ")}) VALUES ${values}`);
  }
  const count = Number(mysql(`SELECT COUNT(*) FROM ${table}`));
  const rowsBack = mysql(`SELECT ${columns.join(", ")} FROM ${table}`).split("\n").filter((l) => l !== "");
  return { edits: edits.length, count, rowsBack };
}

describe("impor CSV ke server sungguhan", () => {
  it("satu kolom dengan baris kosong di tengah: 3 baris masuk (x, NULL, y)", () => {
    const r = importInto("csv_one", "CREATE TABLE csv_one (nama VARCHAR(20) NULL)", ["nama"], "nama\nx\n\ny\n", true);
    expect(r.edits).toBe(3);
    expect(r.count).toBe(3);
    expect(r.rowsBack).toEqual(["x", "NULL", "y"]);
  });

  it("satu kolom tanpa header, baris kosong di tengah: tetap 3 baris", () => {
    const r = importInto("csv_one_nh", "CREATE TABLE csv_one_nh (nama VARCHAR(20) NULL)", ["nama"], "x\n\ny\n", false);
    expect(r.edits).toBe(3);
    expect(r.count).toBe(3);
  });

  it("dua kolom dengan baris kosong di tengah: 2 baris, bukan baris NULL palsu", () => {
    const r = importInto(
      "csv_two",
      "CREATE TABLE csv_two (id INT NULL, nama VARCHAR(20) NULL)",
      ["id", "nama"],
      "id,nama\n1,a\n\n2,b\n",
      true,
    );
    expect(r.edits).toBe(2);
    expect(r.count).toBe(2);
    expect(r.rowsBack).toEqual(["1\ta", "2\tb"]);
  });

  it("berkas hanya header: 0 edit, 0 baris", () => {
    const r = importInto(
      "csv_two_h",
      "CREATE TABLE csv_two_h (id INT NULL, nama VARCHAR(20) NULL)",
      ["id", "nama"],
      "id,nama\n",
      true,
    );
    expect(r.edits).toBe(0);
    expect(r.count).toBe(0);
  });
});
