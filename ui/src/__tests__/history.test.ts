// F26: riwayat tidak boleh menyimpan kata sandi ke localStorage.
import { beforeEach, describe, expect, it } from "vitest";

import { addEntry, listEntries, redactSensitive } from "../history";

describe("penyensoran riwayat", () => {
  it("IDENTIFIED BY disensor", () => {
    const out = redactSensitive("CREATE USER 'a'@'%' IDENTIFIED BY 'S3cret!'");
    expect(out).toContain("IDENTIFIED BY '***'");
    expect(out).not.toContain("S3cret!");
  });

  it("IDENTIFIED WITH plugin BY disensor", () => {
    const out = redactSensitive("CREATE USER 'a'@'%' IDENTIFIED WITH mysql_native_password BY 'p@ss'");
    expect(out).not.toContain("p@ss");
  });

  it("SET PASSWORD disensor", () => {
    const out = redactSensitive("SET PASSWORD FOR 'a'@'%' = PASSWORD('rahasia')");
    expect(out).not.toContain("rahasia");
  });

  it("pernyataan biasa tidak diubah", () => {
    const sql = "SELECT * FROM users WHERE nama = 'budi'";
    expect(redactSensitive(sql)).toBe(sql);
  });

  it("riwayat tersimpan sudah tersensor", () => {
    localStorage.clear();
    addEntry("c1", { sql: "CREATE USER 'x'@'%' IDENTIFIED BY 'topsecret'", at: 1, ok: true, ms: 1 });
    const stored = JSON.stringify(listEntries("c1"));
    expect(stored).not.toContain("topsecret");
    expect(stored).toContain("IDENTIFIED BY");
  });
});
