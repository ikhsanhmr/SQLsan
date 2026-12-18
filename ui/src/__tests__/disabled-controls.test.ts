// Kontrol nonaktif harus terlihat nonaktif: satu aturan global untuk semua
// kontrol, bukan tambalan per dialog. Uji ini membaca style.css dan gagal kalau
// aturan itu hilang atau kalau ada aturan yang mengembalikan kursor default.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const raw = readFileSync(resolve(__dirname, "../style.css"), "utf8");
// Komentar dibuang dulu: komentar sebelum selektor ikut terbaca sebagai bagian
// selektor dan membuat pencocokan gagal.
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

/** Semua aturan CSS sebagai pasangan { selector, body }. */
function rules(): { selector: string; body: string }[] {
  const out: { selector: string; body: string }[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push({ selector: m[1].trim(), body: m[2] });
  }
  return out;
}

describe("kontrol nonaktif", () => {
  it("ada satu aturan global untuk input, select, textarea, dan button", () => {
    const rule = rules().find(
      (r) =>
        r.selector.split(",").some((s) => /^input:disabled$/.test(s.trim())) &&
        r.selector.split(",").some((s) => /^select:disabled$/.test(s.trim())) &&
        r.selector.split(",").some((s) => /^textarea:disabled$/.test(s.trim())) &&
        r.selector.split(",").some((s) => /^button:disabled$/.test(s.trim())),
    );
    expect(rule, "tidak ada aturan global :disabled untuk keempat jenis kontrol").toBeTruthy();
    expect(rule!.body).toMatch(/opacity:\s*\.?[0-9]/);
    expect(rule!.body).toMatch(/cursor:\s*not-allowed/);
  });

  it("tidak ada aturan nonaktif yang mengembalikan kursor ke default", () => {
    // Hanya kontrol form. Tab (.rtab/.qtab) memang memakai cursor default dan
    // bukan kontrol yang bisa dipakai.
    const bad = rules()
      .filter((r) => /\b(input|select|textarea|button)\b/.test(r.selector) && /:disabled|\.disabled/.test(r.selector))
      .filter((r) => /cursor:\s*default/.test(r.body))
      .map((r) => r.selector);
    expect(bad).toEqual([]);
  });

  it("opacity kontrol nonaktif benar-benar berbeda dari yang aktif", () => {
    const rule = rules().find((r) => r.selector.split(",").some((s) => /^input:disabled$/.test(s.trim())));
    const value = Number((rule!.body.match(/opacity:\s*([0-9.]+)/) ?? [])[1]);
    expect(value).toBeGreaterThan(0);
    expect(value).toBeLessThanOrEqual(0.6);
  });
});
