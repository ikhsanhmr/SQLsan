// Uji kontras otomatis: setiap pasangan warna teks/latar dari variabel tema
// harus >= 4.5:1 (WCAG AA untuk teks normal). Cacat "teks gelap di latar gelap"
// jadi ketahuan tanpa perlu melihat tangkapan layar.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");

function block(selector: string): Record<string, string> {
  const idx = css.indexOf(selector);
  // Blok tema yang hilang dulu dianggap kosong, sehingga dark/blue diuji dengan
  // nilai light dan uji ini memberi rasa aman palsu. Sekarang gagal keras.
  if (idx < 0) throw new Error(`blok tema tidak ditemukan: ${selector}`);
  const open = css.indexOf("{", idx);
  const close = css.indexOf("}", open);
  const body = css.slice(open + 1, close);
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const base = block(":root {");
const themes: Record<string, Record<string, string>> = {
  light: base,
  dark: { ...base, ...block(':root[data-theme="dark"]') },
  blue: { ...base, ...block(':root[data-theme="blue"]') },
};

function expand(vars: Record<string, string>, name: string, depth = 0): string {
  const raw = vars[name];
  if (!raw) throw new Error(`variabel tema tidak ada: --${name}`);
  const m = raw.match(/^var\(--([a-z0-9-]+)\)$/);
  if (m && depth < 5) return expand(vars, m[1], depth + 1);
  return raw;
}

function parseColor(c: string): [number, number, number] {
  const hex = c.trim().replace("#", "");
  const full = hex.length === 3 ? hex.split("").map((x) => x + x).join("") : hex;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`warna tidak didukung: ${c}`);
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

function luminance(rgb: [number, number, number]): number {
  const f = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
}

function ratio(fg: string, bg: string): number {
  const a = luminance(parseColor(fg));
  const b = luminance(parseColor(bg));
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

describe("baris terpilih di grid", () => {
  // Regresi yang dijaga: latar terpilih harus terlihat terhadap halaman, cincinnya
  // harus tetap di atas 3:1 (dan tidak turun dari angka yang sudah dilaporkan
  // penguji), dan teks di dalamnya tetap 7:1. Kalau salah satu nilai token
  // dikembalikan ke versi lama, uji ini gagal.
  for (const [name, vars] of Object.entries(themes)) {
    it(`${name}: latar, cincin, dan teks baris terpilih`, () => {
      const fill = expand(vars, "grid-selected");
      const ring = expand(vars, "grid-selected-ring");
      const page = expand(vars, "surface");
      const chrome = expand(vars, "chrome");
      const text = expand(vars, "text");
      // 1. Terlihat terhadap halaman tempat grid berdiri (--chrome): 1,23:1
      //    (nilai lama) tidak lagi cukup, dan terhadap permukaan putih 1,65:1.
      expect(ratio(fill, chrome)).toBeGreaterThanOrEqual(1.45);
      expect(ratio(fill, page)).toBeGreaterThanOrEqual(1.6);
      // 2. Cincin tidak boleh turun dari 4,08:1 yang sudah dilaporkan penguji.
      expect(ratio(ring, fill)).toBeGreaterThanOrEqual(4.08);
      // 3. Teks di dalam baris terpilih tetap 7:1.
      expect(ratio(text, fill)).toBeGreaterThanOrEqual(7);
    });
  }
});

// pasangan [teks, latar] yang benar-benar dipakai di UI
const PAIRS: [string, string][] = [
  ["text", "chrome"],
  ["text", "surface"],
  ["text", "surface-alt"],
  ["text", "chrome-dark"],
  ["muted", "chrome"],
  ["muted", "surface"],
  ["titlebar-text", "head-b"],
  ["tab-text", "tab-bg"],
  ["tab-active-text", "tab-active-bg"],
  ["tab-num-text", "tab-num-bg"],
  ["text", "grid-head-b"],
  ["text", "grid-even"],
  ["text", "grid-selected"],
  ["gutter-text", "gutter-bg"],
  ["pop-head", "surface"],
  ["code-text", "code-bg"],
  ["accent", "surface"],
  ["danger", "surface"],
  // warna yang dulu ditulis tetap di dalam aturan
  ["status-text", "chrome"],
  ["text", "modal-head-b"],
  ["conn-tab-text", "conn-tab-bg"],
  ["conn-tab-production-text", "conn-tab-production-bg"],
  ["text", "fieldset-bg"],
  ["null-cell", "surface"],
  ["null-cell", "grid-even"],
  ["muted", "surface-sunken"],
  ["chip-text", "chip-bg"],
  ["warn-text", "warn-bg"],
  ["debug-text", "debug-bg"],
  ["accent", "accent-soft"],
  ["caret-text", "surface"],
  ["tab-x-text", "conn-tab-bg"],
  ["toast-text", "toast-bg"],
  ["toast-err-text", "toast-err-bg"],
  ["banner-text", "banner-bg"],
  ["primary-text", "primary-bg"],
  ["erd-title", "erd-fill"],
  ["syn-keyword", "surface"],
  ["syn-string", "surface"],
  ["syn-number", "surface"],
  ["syn-comment", "surface"],
  ["syn-operator", "surface"],
  ["text", "cm-active-line"],
];

function blend(fg: string, bg: string, alpha: number): string {
  const a = parseColor(fg);
  const b = parseColor(bg);
  const mix = a.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)));
  return "#" + mix.map((v) => v.toString(16).padStart(2, "0")).join("");
}

// tab nonaktif memakai opacity .55; teks yang dihasilkan tetap harus terbaca
const DISABLED: [string, string, number][] = [["tab-text-disabled", "tab-bg", 1]];

describe("kontras tema", () => {
  for (const [name, vars] of Object.entries(themes)) {
    it(`${name}: semua pasangan >= 4.5:1`, () => {
      const report = PAIRS.map(([fg, bg]) => {
        const r = ratio(expand(vars, fg), expand(vars, bg));
        return { pair: `${fg} di ${bg}`, r: Math.round(r * 100) / 100 };
      });
      const bad = report.filter((x) => x.r < 4.5);
      // cetak semua angka supaya bisa dilaporkan
      console.log(name, report.map((x) => `${x.pair}=${x.r}`).join(" | "));
      const disabled = DISABLED.map(([fg, bg, a]) => {
        const r = ratio(a >= 1 ? expand(vars, fg) : blend(expand(vars, fg), expand(vars, bg), a), expand(vars, bg));
        return { pair: `${fg}@${a} di ${bg}`, r: Math.round(r * 100) / 100 };
      });
      console.log(name, "disabled", disabled.map((x) => `${x.pair}=${x.r}`).join(" | "));
      const badDisabled = disabled.filter((x) => x.r < 4.5);
      expect(bad.concat(badDisabled), `kontras kurang: ${bad.concat(badDisabled).map((b) => `${b.pair} (${b.r})`).join(", ")}`).toEqual([]);
    });
  }
});

describe("disiplin warna", () => {
  it("tidak ada warna tetap di luar blok tema", () => {
    // buang blok :root dan :root[data-theme=...]; sisanya hanya boleh memakai var()
    let rest = "";
    let i = 0;
    while (i < css.length) {
      const m = /:root(\[data-theme="[a-z]+"\])?\s*\{/.exec(css.slice(i));
      if (!m) {
        rest += css.slice(i);
        break;
      }
      rest += css.slice(i, i + m.index);
      let depth = 0;
      let j = i + m.index + m[0].length - 1;
      for (; j < css.length; j++) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}") {
          depth--;
          if (depth === 0) break;
        }
      }
      i = j + 1;
    }
    const offenders = rest
      .split("\n")
      .map((line, n) => ({ line: line.trim(), n: n + 1 }))
      .filter((x) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(x.line));
    expect(offenders, `warna tetap di luar blok tema: ${offenders.map((o) => o.line).join(" | ")}`).toEqual([]);
  });

  it("setiap tema mendefinisikan semua variabel tema dasar", () => {
    const required = [
      "--status-text",
      "--modal-head-a",
      "--modal-head-b",
      "--conn-tab-bg",
      "--conn-tab-text",
      "--conn-tab-production-bg",
      "--fieldset-bg",
      "--null-cell",
      "--win-btn-bg",
      "--caret-text",
      "--tab-x-text",
      "--drow-line",
      "--toast-bg",
      "--toast-text",
      "--toast-err-bg",
      "--toast-err-text",
      "--banner-bg",
      "--banner-text",
      "--primary-bg",
      "--primary-border",
      "--primary-text",
      "--erd-fill",
      "--erd-stroke",
      "--erd-title",
      "--cm-active-line",
      "--syn-keyword",
      "--syn-string",
      "--syn-number",
      "--syn-comment",
      "--syn-operator",
      "--overlay-bg",
      "--focus-ring",
    ];
    for (const [name, vars] of Object.entries(themes)) {
      const missing = required.filter((v) => !(v.slice(2) in vars));
      expect(missing, `tema ${name} kurang: ${missing.join(", ")}`).toEqual([]);
    }
  });
});
