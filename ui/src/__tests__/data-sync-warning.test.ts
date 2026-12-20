import { describe, expect, it } from "vitest";
import { dataSyncSummary, dataSyncTruncationWarning } from "../features/tools";
import type { DataDiff } from "../api";

const utuh: DataDiff = {
  table: "pesanan",
  key_columns: ["id"],
  only_in_source: ["1"],
  only_in_target: ["2"],
  different: [],
  rows_compared: 2,
  truncated: false,
  limit: 20000,
  script: "-- Data sync for table pesanan\nINSERT ...",
};

describe("data sync: hasil terpotong", () => {
  it("tidak memberi peringatan saat bacaan lengkap", () => {
    expect(dataSyncTruncationWarning(utuh)).toBeNull();
  });

  it("menyebut batasnya, apa artinya, dan bahwa DELETE/INSERT dilewati", () => {
    const w = dataSyncTruncationWarning({ ...utuh, truncated: true });
    expect(w).not.toBeNull();
    expect(w).toContain("20000-row limit");
    expect(w).toContain("incomplete");
    expect(w).toContain("never read");
    expect(w).toContain("DELETEs and INSERTs");
  });

  it("menyebut batas yang benar-benar dipakai, bukan angka tetap", () => {
    expect(dataSyncTruncationWarning({ ...utuh, truncated: true, limit: 500 })).toContain(
      "500-row limit",
    );
  });

  it("ringkasan tidak memuat kata non-Inggris dan menyebut batas", () => {
    const s = dataSyncSummary(utuh);
    expect(s).toContain("Rows compared: 2");
    expect(s).toContain("limit 20000 per side");
    expect(s).toContain("Different: 0");
    expect(s).not.toContain("Berbeda");
  });
});
