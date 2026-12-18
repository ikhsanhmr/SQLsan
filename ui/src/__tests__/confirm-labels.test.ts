// Judul dan label tombol konfirmasi harus menyebut tindakannya, dan warna bahaya
// hanya untuk pernyataan yang benar-benar merusak.
import { describe, expect, it } from "vitest";

import { destructiveSql } from "../lib";

describe("destructiveSql", () => {
  it("menghapus objek atau baris = merusak", () => {
    for (const sql of [
      "DROP TABLE t",
      "TRUNCATE TABLE t",
      "DELETE FROM t",
      "ALTER TABLE t DROP COLUMN a",
      "ALTER TABLE t DROP INDEX i",
      "delete from t",
    ]) {
      expect(destructiveSql(sql), sql).toBe(true);
    }
  });

  it("menambah/mengubah tanpa menghapus = tidak merusak", () => {
    for (const sql of [
      "ALTER TABLE t ADD COLUMN a INT",
      "ALTER TABLE t MODIFY COLUMN a BIGINT",
      "INSERT INTO t (a) VALUES (1)",
      "UPDATE t SET a = 1 WHERE id = 2",
      "DELETE FROM t WHERE id = 2",
      "INSERT INTO t (a) VALUES ('DROP TABLE x')",
      "UPDATE t SET a = 1 -- DROP TABLE x",
    ]) {
      expect(destructiveSql(sql), sql).toBe(false);
    }
  });
});
