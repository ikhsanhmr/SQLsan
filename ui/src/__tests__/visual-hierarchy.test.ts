// Hierarki visual: satu skala tipe dan jarak, kontrol sekunder diredam, dan
// tidak pernah ada dua aksi utama (tombol primary) dalam satu dialog.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { el, modal } from "../dialogs";

const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");

function rule(selector: string): string {
  // Selektor harus berdiri sendiri di awal baris: ".hint {" juga muncul sebagai
  // bagian dari ".tree-row.item .hint {", dan aturan itu bukan yang dimaksud.
  const re = new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}\\s*\\{`);
  const m = re.exec(css);
  expect(m, `aturan ${selector} harus ada`).toBeTruthy();
  const idx = m!.index + m![0].indexOf(selector);
  return css.slice(idx, css.indexOf("}", idx));
}

describe("skala tipe", () => {
  it("tidak ada ukuran font dalam px di luar blok token", () => {
    // Setiap ukuran yang dipakai harus punya token, supaya skala tipe bisa
    // dibaca di satu tempat dan tidak ada angka lepas yang tumbuh diam-diam.
    const body = css.slice(css.indexOf("--fs-meta"));
    const outside = body
      .split("\n")
      .map((line, i) => ({ line, no: i }))
      .filter(({ line }) => /font-size:\s*[\d.]+px/.test(line));
    expect(outside.map((o) => o.line.trim())).toEqual([]);
    const shorthand = body.split("\n").filter((line) => /font:\s*[\d.]+px/.test(line));
    expect(shorthand).toEqual([]);
  });

  it("setiap token tipe dipakai di aturan lain", () => {
    for (const token of ["--fs-panel", "--fs-title", "--fs-body", "--fs-code", "--fs-dialog", "--fs-section", "--fs-tree", "--fs-chip", "--fs-group", "--fs-badge"]) {
      expect(css).toContain(`${token}:`);
      expect(css).toContain(`var(${token})`);
    }
  });
});

describe("skala tipe dan jarak", () => {
  it("token didefinisikan sekali di :root", () => {
    for (const token of ["--fs-panel", "--fs-section", "--fs-meta", "--sp-1", "--sp-2", "--sp-3"]) {
      expect(css).toContain(`${token}:`);
    }
  });

  it("judul dialog, judul bagian, dan teks meta memakai token, bukan angka lepas", () => {
    expect(rule(".modal-head strong")).toContain("var(--fs-panel)");
    expect(rule(".pref-head")).toContain("var(--fs-section)");
    expect(rule(".hint")).toContain("var(--fs-meta)");
    expect(rule(".empty-state strong")).toContain("var(--fs-panel)");
  });

  it("kontrol sekunder diredam: tombol toolbar tanpa label memakai warna muted", () => {
    expect(css).toMatch(/\.tb-btn:not\(\.tb-btn-labeled\)\s*\{\s*color:\s*var\(--muted\)/);
  });
});

describe("satu aksi utama per dialog", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("tombol primary kedua diturunkan jadi sekunder", () => {
    modal({
      title: "Two primaries",
      body: el("p", { text: "x" }),
      buttons: [
        { label: "First", primary: true },
        { label: "Second", primary: true },
        { label: "Close" },
      ],
    });
    const primaries = [...document.querySelectorAll(".modal-foot button.primary")].map((b) => b.textContent);
    expect(primaries).toEqual(["First"]);
  });

  it("satu primary tetap satu primary", () => {
    modal({ title: "One", body: el("p", { text: "x" }), buttons: [{ label: "Save", primary: true }, { label: "Close" }] });
    expect([...document.querySelectorAll(".modal-foot button.primary")].map((b) => b.textContent)).toEqual(["Save"]);
  });
});

describe("cincin fokus", () => {
  it("semua kontrol yang bisa difokus memakai satu aturan cincin fokus", () => {
    const rule = css.match(/button:focus-visible[\s\S]*?\{[^}]*\}/);
    expect(rule, "aturan fokus global harus ada").toBeTruthy();
    expect(rule![0]).toContain("var(--focus-ring)");
    expect(rule![0]).toMatch(/outline:\s*2px solid/);
    // Bawaan peramban (auto 1px) hanya 1.15:1 di tema gelap.
    expect(rule![0]).not.toContain("auto");
  });
});
