// Peringatan server: hasil dengan peringatan harus terlihat, hasil tanpa
// peringatan tidak boleh memunculkan apa pun.
import { describe, expect, it } from "vitest";

import { warningLines, warningSummary } from "../warnings";

describe("peringatan server", () => {
  it("GROUP_CONCAT yang dipotong memunculkan peringatan dan menyebut pemotongan", () => {
    const warnings = [
      { level: "Warning", code: 1260, message: "Row 1 was cut by GROUP_CONCAT()" },
    ];
    expect(warningSummary(warnings)).toBe("1 server warning");
    const baris = warningLines(warnings);
    // Kode dan teks server apa adanya.
    expect(baris[0]).toBe("Warning 1260: Row 1 was cut by GROUP_CONCAT()");
    // Ditambah satu kalimat yang menyebut akibatnya: daftarnya tidak lengkap.
    expect(baris.join(" ")).toMatch(/incomplete/i);
    expect(baris.join(" ")).toContain("group_concat_max_len");
  });

  it("hasil tanpa peringatan tidak memunculkan panel", () => {
    expect(warningSummary([])).toBe("");
    expect(warningLines([])).toEqual([]);
    expect(warningSummary(undefined)).toBe("");
    expect(warningLines(undefined)).toEqual([]);
  });

  it("beberapa peringatan dihitung dan disebut satu per satu", () => {
    const warnings = [
      { level: "Warning", code: 1265, message: "Data truncated for column 'harga' at row 2" },
      { level: "Note", code: 1051, message: "Unknown table 'x'" },
    ];
    expect(warningSummary(warnings)).toBe("2 server warnings");
    const baris = warningLines(warnings);
    expect(baris).toHaveLength(2);
    expect(baris[0]).toContain("1265");
    expect(baris[1]).toBe("Note 1051: Unknown table 'x'");
    // Kalimat pemotongan hanya muncul kalau memang ada pemotongan GROUP_CONCAT.
    expect(baris.join(" ")).not.toContain("group_concat_max_len");
  });
});
