// Peringatan charset bawaan server: muncul untuk latin1, tidak muncul untuk
// utf8mb4, dan kalimatnya menyebut langkah berikutnya.
import { describe, expect, it } from "vitest";

import { charsetWarning } from "../server-charset";

describe("charsetWarning", () => {
  it("memperingatkan charset server yang bukan utf8mb4", () => {
    const pesan = charsetWarning("latin1");
    expect(pesan).toContain("latin1");
    // Akibatnya disebut, bukan hanya keadaannya.
    expect(pesan?.toLowerCase()).toContain("emoji");
    // Langkah berikutnya: pakai utf8mb4 atau minta administrator mengubahnya.
    expect(pesan).toContain("utf8mb4");
    expect(pesan?.toLowerCase()).toContain("administrator");
  });

  it("tidak memperingatkan untuk utf8mb4 dan variannya", () => {
    expect(charsetWarning("utf8mb4")).toBeNull();
    expect(charsetWarning("UTF8MB4")).toBeNull();
    expect(charsetWarning(" utf8mb4_general_ci ")).toBeNull();
  });

  it("charset kosong tidak menghasilkan peringatan palsu", () => {
    expect(charsetWarning("")).toBeNull();
    expect(charsetWarning(null)).toBeNull();
    expect(charsetWarning(undefined)).toBeNull();
  });

  it("menyebut nama charset lain apa adanya", () => {
    expect(charsetWarning("utf8mb3")).toContain("utf8mb3");
    expect(charsetWarning("gbk")).toContain("gbk");
  });
});
