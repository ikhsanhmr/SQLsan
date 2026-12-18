import { describe, expect, it } from "vitest";

import { truncationInfo } from "../truncation";

describe("pemberitahuan hasil terpotong", () => {
  it("tidak ada pesan bila hasil tidak dipotong", () => {
    expect(truncationInfo(false, 200, false).message).toBe("");
    expect(truncationInfo(false, 200, true).message).toBe("");
  });

  it("pesan menyebut jumlah baris dan cara mengambil sisanya", () => {
    const info = truncationInfo(true, 20000, false);
    expect(info.message).toContain("20,000");
    expect(info.message).toContain("Export streams every row");
    expect(info.message).toContain("Page results");
    expect(info.canPage).toBe(true);
  });

  it("kueri yang punya LIMIT sendiri tidak ditawari paging", () => {
    const info = truncationInfo(true, 20000, true);
    expect(info.canPage).toBe(false);
    expect(info.message).toContain("its own LIMIT");
    expect(info.message).toContain("Export streams every row");
  });
});
