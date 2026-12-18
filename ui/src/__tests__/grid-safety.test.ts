// Blocker: paging dan edit baris tidak boleh memakai SQL/tabel yang salah.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { applyReadOnlyCombo, editAllowedFromCombo } from "../readonly-combo";

const main = readFileSync(resolve(__dirname, "../main.ts"), "utf8");

describe("keamanan grid", () => {
  it("paging memakai SQL yang dieksekusi grid, bukan isi editor", () => {
    const paging = main.slice(main.indexOf("async function runCurrent"), main.indexOf("async function exportTable"));
    expect(paging).toMatch(/grid\.currentSql\(\)/);
    expect(paging).not.toMatch(/editor\.activeSql\(\)[\s\S]*page/);
  });

  it("paging tidak mengaku sudah dikonfirmasi", () => {
    const paging = main.slice(main.indexOf("async function runCurrent"), main.indexOf("async function exportTable"));
    expect(paging).toMatch(/runQuery\(executed, page, grid\.getPageSize\(\), 20000, false/);
  });

  it("tabel untuk edit baris tidak diambil dari pohon objek", () => {
    expect(main).not.toMatch(/table \?\? state\.currentTable/);
    expect(main).toMatch(/const targetTable = table \?\? ""/);
  });
});

describe("kombo read-only", () => {
  // Uji perilaku, bukan urutan baris di berkas: logikanya ada di readonly-combo.ts
  // dan dipanggil dari main.ts, jadi urutan pemanggilan di bootstrap tidak dikunci.
  const combo = () => {
    const sel = document.createElement("select");
    for (const [v, l] of [["readonly", "Read-Only"], ["edit", "Editable"]]) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = l;
      sel.append(o);
    }
    document.body.append(sel);
    return sel;
  };

  it("koneksi read-only mengunci pilihan Editable dan mematikan edit grid", () => {
    const sel = combo();
    const setEditable = vi.fn();
    applyReadOnlyCombo(sel, { readOnly: true, editAllowed: true }, setEditable);
    expect(sel.querySelector('option[value="edit"]')!.hasAttribute("disabled")).toBe(true);
    expect(sel.value).toBe("readonly");
    expect(sel.title).toContain("read-only");
    expect(setEditable).toHaveBeenCalledWith(false);
  });

  it("koneksi biasa mengikuti pilihan editable pengguna", () => {
    const sel = combo();
    const setEditable = vi.fn();
    applyReadOnlyCombo(sel, { readOnly: false, editAllowed: true }, setEditable);
    expect(sel.querySelector('option[value="edit"]')!.hasAttribute("disabled")).toBe(false);
    expect(sel.value).toBe("edit");
    expect(setEditable).toHaveBeenCalledWith(true);

    applyReadOnlyCombo(sel, { readOnly: false, editAllowed: false }, setEditable);
    expect(sel.value).toBe("readonly");
    expect(setEditable).toHaveBeenLastCalledWith(false);
  });

  it("pilihan kombo diterjemahkan ke editAllowed", () => {
    expect(editAllowedFromCombo("edit")).toBe(true);
    expect(editAllowedFromCombo("readonly")).toBe(false);
  });

  it("main.ts memakai modul itu, bukan salinan logika sendiri", () => {
    expect(main).toMatch(/applyReadOnlyCombo\(readOnlyCombo, state/);
    expect(main).not.toMatch(/editOption\.disabled = state\.readOnly/);
  });
});
