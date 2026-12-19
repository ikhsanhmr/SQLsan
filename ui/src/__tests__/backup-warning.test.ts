import { describe, expect, it } from "vitest";

import { zeroDateNotice } from "../backup-warning";

describe("peringatan tanggal nol setelah backup", () => {
  it("menyebut jumlah baris dan jalan keluarnya", () => {
    const pesan = zeroDateNotice(2);
    expect(pesan).toContain("2 row(s)");
    expect(pesan).toContain("0000-00-00");
    expect(pesan).toContain("NO_ZERO_DATE");
  });

  it("tidak memperingatkan kalau tidak ada tanggal nol", () => {
    expect(zeroDateNotice(0)).toBeNull();
    expect(zeroDateNotice(-1)).toBeNull();
    expect(zeroDateNotice(Number.NaN)).toBeNull();
  });
});
