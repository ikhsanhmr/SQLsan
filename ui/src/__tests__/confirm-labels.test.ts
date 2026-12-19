// Judul dan label tombol konfirmasi harus menyebut tindakannya, dan warna bahaya
// hanya untuk pernyataan yang benar-benar merusak.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { destructiveSql } from "../lib";

/** Semua berkas .ts di ui/src (kecuali tes). */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__") continue;
      sourceFiles(p, out);
    } else if (name.endsWith(".ts")) {
      out.push(p);
    }
  }
  return out;
}

/**
 * Argumen tingkat atas dari pemanggilan yang mulai di `open` (indeks kurung buka).
 * Sadar-string: koma di dalam "..." / '...' / `...` tidak memisahkan argumen.
 */
function callArgs(src: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      current += c;
      if (c === "\\") {
        current += src[i + 1] ?? "";
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      current += c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      depth++;
      if (depth === 1) continue; // kurung buka pemanggilan itu sendiri
      current += c;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        args.push(current.trim());
        return args;
      }
      current += c;
      continue;
    }
    if (c === "," && depth === 1) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += c;
  }
  args.push(current.trim());
  return args;
}

/** Label harfiah yang ada di sumber (untuk pemeriksaan di bawah). */
function labelsIn(src: string): string[] {
  const out: string[] = [];
  const needle = "confirmDialog(";
  let at = src.indexOf(needle);
  while (at !== -1) {
    const open = at + needle.length - 1;
    const args = callArgs(src, open);
    // Semua string harfiah di argumen label (termasuk di dalam ternary).
    const raw = args[3] ?? "";
    for (const m of raw.matchAll(/["'`]([^"'`]*)["'`]/g)) out.push(m[1]);
    at = src.indexOf(needle, open + 1);
  }
  return out;
}

/** Dialog yang labelnya hilang, kosong, atau "Continue". */
function unlabeled(sources: { name: string; text: string }[]): string[] {
  const offenders: string[] = [];
  for (const { name, text } of sources) {
    const needle = "confirmDialog(";
    let at = text.indexOf(needle);
    while (at !== -1) {
      const open = at + needle.length - 1;
      const args = callArgs(text, open);
      const label = args[3] ?? "";
      const bad = args.length < 4 || label === "" || /^["'`]{2}$/.test(label) || /^["'`]Continue["'`]$/.test(label);
      if (bad) offenders.push(`${name}: ${label || "(tidak ada label)"}`);
      at = text.indexOf(needle, open + 1);
    }
  }
  return offenders;
}

describe("label tombol konfirmasi", () => {
  const files = sourceFiles(resolve(__dirname, ".."));

  it("setiap confirmDialog punya label yang menyebut akibatnya", () => {
    const sources = files.map((f) => ({ name: f.replace(resolve(__dirname, ".."), "src"), text: readFileSync(f, "utf8") }));
    // Gagal di sini berarti ada dialog yang tombolnya akan tampil "Continue"
    // atau kosong: label wajib dan harus menyebut akibatnya.
    expect(unlabeled(sources)).toEqual([]);
  });

  it("pemeriksa itu benar-benar menangkap dialog tanpa label", () => {
    // Bukti bahwa tes di atas tidak lolos diam-diam: tiga bentuk pelanggaran.
    const bad = [
      { name: "tanpa-label.ts", text: 'confirmDialog("Hapus", "yakin?", true);' },
      { name: "kosong.ts", text: 'confirmDialog("Hapus", "yakin?", true, "");' },
      { name: "continue.ts", text: 'confirmDialog("Hapus", "yakin?", true, "Continue");' },
      { name: "benar.ts", text: 'confirmDialog("Hapus", "yakin?", true, "Delete row");' },
    ];
    expect(unlabeled(bad)).toEqual([
      "tanpa-label.ts: (tidak ada label)",
      'kosong.ts: ""',
      'continue.ts: "Continue"',
    ]);
  });

  it("label yang dipakai memang menyebut tindakan", () => {
    const labels = new Set<string>();
    for (const file of files) for (const l of labelsIn(readFileSync(file, "utf8"))) labels.add(l);
    // Label harfiah yang diketahui (label dari variabel/template diperiksa tes di atas).
    for (const expected of ["Delete row", "Run statement", "Apply changes", "Run sync", "Overwrite file", "Run SQL file…", "Drop columns", "Rename column", "Run anyway", "Delete connection", "Clear history", "Kill process", "Export table"]) {
      expect(labels.has(expected), `label "${expected}" hilang`).toBe(true);
    }
    // "Continue" sebagai label sudah ditolak oleh pemeriksa di atas.
  });
});
