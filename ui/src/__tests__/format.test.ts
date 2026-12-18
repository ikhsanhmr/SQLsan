import { describe, expect, it } from "vitest";
import { formatSql, statementCount } from "../format";
import { addEntry, clearHistory, listEntries } from "../history";

describe("formatSql", () => {
  it("membesarkan kata kunci dan memecah klausa", () => {
    const out = formatSql("select id, nama from barang where harga > 1000 order by nama");
    const lines = out.split("\n");
    expect(lines[0]).toBe("SELECT id, nama");
    expect(lines[1]).toBe("FROM barang");
    expect(lines[2]).toBe("WHERE harga > 1000");
    expect(lines[3]).toBe("ORDER BY nama");
  });

  it("tidak mengubah isi string", () => {
    const out = formatSql("select * from t where nama = 'select from where'");
    expect(out).toContain("'select from where'");
  });

  it("tidak merusak tanda kutip ganda", () => {
    const out = formatSql('select "nama" from t');
    expect(out).toContain('"nama"');
  });

  it("menghitung jumlah pernyataan", () => {
    expect(statementCount("SELECT 1; SELECT 2;")).toBe(2);
    expect(statementCount("   ")).toBe(0);
  });
});

describe("riwayat query", () => {
  it("menyimpan, membaca, dan menghapus", () => {
    clearHistory("conn-test");
    addEntry("conn-test", { sql: "SELECT 1", at: 1, ok: true, ms: 5 });
    addEntry("conn-test", { sql: "SELECT 2", at: 2, ok: true, ms: 7 });
    const list = listEntries("conn-test");
    expect(list.length).toBe(2);
    expect(list[0].sql).toBe("SELECT 2");
    clearHistory("conn-test");
    expect(listEntries("conn-test").length).toBe(0);
  });

  it("tidak menyimpan duplikat berurutan", () => {
    clearHistory("conn-dup");
    addEntry("conn-dup", { sql: "SELECT 1", at: 1, ok: true, ms: 5 });
    addEntry("conn-dup", { sql: "SELECT 1", at: 2, ok: true, ms: 9 });
    const list = listEntries("conn-dup");
    expect(list.length).toBe(1);
    expect(list[0].ms).toBe(9);
  });
});

describe("splitSqlStatements", () => {
  it("titik koma di dalam string tidak memecah pernyataan", async () => {
    const { splitSqlStatements } = await import("../format");
    const parts = splitSqlStatements("INSERT INTO t VALUES ('a;b'); SELECT 1;");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain("'a;b'");
  });

  it("komentar dengan titik koma diabaikan", async () => {
    const { splitSqlStatements } = await import("../format");
    const parts = splitSqlStatements("SELECT 1; -- komentar; lanjut\nSELECT 2;");
    expect(parts).toHaveLength(2);
  });

  it("kutip balik dan kutip ganda dihormati", async () => {
    const { splitSqlStatements } = await import("../format");
    const parts = splitSqlStatements("SELECT `a;b`, \"c;d\" FROM t; SELECT 2");
    expect(parts).toHaveLength(2);
  });

  it("kutip yang di-escape tidak menutup string", async () => {
    const { splitSqlStatements } = await import("../format");
    const parts = splitSqlStatements("SELECT 'it''s; fine'; SELECT 2;");
    expect(parts).toHaveLength(2);
  });
});

describe("formatSql tidak mengaktifkan SQL yang dikomentari", () => {
  it("komentar baris dengan -- tetap komentar", async () => {
    const { formatSql } = await import("../format");
    const out = formatSql("UPDATE t SET a = 1 -- where id = 5");
    expect(out).toContain("-- where id = 5");
    expect(out).not.toMatch(/\nWHERE/i);
  });

  it("komentar # tetap komentar", async () => {
    const { formatSql } = await import("../format");
    const out = formatSql("DELETE FROM t # limit 1");
    expect(out).toContain("# limit 1");
    expect(out).not.toMatch(/\nLIMIT/);
  });

  it("komentar blok tidak diubah isinya", async () => {
    const { formatSql } = await import("../format");
    const out = formatSql("SELECT 1 /* select from where */");
    expect(out).toContain("/* select from where */");
  });

  it("kata kunci asli tetap diformat", async () => {
    const { formatSql } = await import("../format");
    const out = formatSql("select a from t where b = 1");
    expect(out).toMatch(/SELECT/);
    expect(out).toMatch(/\nFROM/);
    expect(out).toMatch(/\nWHERE/);
  });
});
