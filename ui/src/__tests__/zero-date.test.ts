import { describe, expect, it } from "vitest";

import { hasZeroDate, ZERO_DATE_NOTICE } from "../zero-date";

describe("tanggal nol pada baris yang disimpan", () => {
  it("mengenali 0000-00-00 dan 0000-00-00 00:00:00", () => {
    expect(hasZeroDate([{ t: "text", v: "0000-00-00" }])).toBe(true);
    expect(hasZeroDate([{ t: "text", v: "0000-00-00 00:00:00" }])).toBe(true);
  });

  it("tidak menandai tanggal biasa, teks lain, atau angka", () => {
    expect(hasZeroDate([{ t: "text", v: "2026-02-01" }])).toBe(false);
    expect(hasZeroDate([{ t: "text", v: "0000-00-000" }])).toBe(false);
    expect(hasZeroDate([{ t: "int", v: 0 }])).toBe(false);
    expect(hasZeroDate([])).toBe(false);
  });

  it("pesannya menyebut kedua server dan bahwa perubahan sudah tersimpan", () => {
    expect(ZERO_DATE_NOTICE).toContain("MariaDB");
    expect(ZERO_DATE_NOTICE).toContain("MySQL 8");
    expect(ZERO_DATE_NOTICE).toContain("saved");
  });
});
