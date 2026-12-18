// Kombo database tidak boleh disetel ke nilai yang tidak punya <option>.
import { beforeEach, describe, expect, it } from "vitest";

import { SERVER_DEFAULT_LABEL, applyDatabaseSelection } from "../db-combo";

function combo(...names: string[]): HTMLSelectElement {
  const sel = document.createElement("select");
  for (const n of names) sel.append(new Option(n, n));
  document.body.append(sel);
  return sel;
}

describe("kombo database", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("memilih database yang sudah ada tanpa menambah opsi", () => {
    const sel = combo("demo", "produksi");
    applyDatabaseSelection(sel, "produksi");
    expect(sel.value).toBe("produksi");
    expect(sel.options.length).toBe(2);
  });

  it("menambahkan opsi kalau database belum ada di kombo", () => {
    const sel = combo("demo");
    applyDatabaseSelection(sel, "baru");
    expect(sel.value).toBe("baru");
    expect([...sel.options].map((o) => o.value)).toEqual(["demo", "baru"]);
  });

  it("nilai kosong menjadi pilihan jujur, bukan kombo tanpa pilihan aktif", () => {
    const sel = combo("demo", "produksi");
    applyDatabaseSelection(sel, "");
    expect(sel.value).toBe("");
    expect(sel.selectedIndex).toBeGreaterThanOrEqual(0);
    expect(sel.options[sel.selectedIndex].text).toBe(SERVER_DEFAULT_LABEL);
  });

  it("tidak menggandakan pilihan (server default) saat dipanggil berulang", () => {
    const sel = combo("demo");
    applyDatabaseSelection(sel, "");
    applyDatabaseSelection(sel, "");
    expect([...sel.options].filter((o) => o.value === "")).toHaveLength(1);
    expect(sel.value).toBe("");
  });

  it("kembali ke database nyata setelah pilihan (server default)", () => {
    const sel = combo("demo");
    applyDatabaseSelection(sel, "");
    applyDatabaseSelection(sel, "demo");
    expect(sel.value).toBe("demo");
    expect([...sel.options].filter((o) => o.value === "")).toHaveLength(1);
  });
});
