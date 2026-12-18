import { describe, expect, it } from "vitest";

import { truncationInfo } from "../truncation";

describe("pemberitahuan hasil terpotong", () => {
  it("tidak ada pesan bila hasil tidak dipotong", () => {
    expect(truncationInfo(false, 200, 0).message).toBe("");
  });

  it("pesan menyebut jumlah baris dan cara mengambil sisanya", () => {
    const info = truncationInfo(true, 20000, 0);
    expect(info.message).toContain("20,000");
    expect(info.message).toContain("Export streams every row");
    expect(info.message).toContain("row paging");
  });

  it("tombol paging hanya ditawarkan saat paging sedang mati", () => {
    expect(truncationInfo(true, 20000, 0).canPage).toBe(true);
    expect(truncationInfo(true, 200, 500).canPage).toBe(false);
  });
});
