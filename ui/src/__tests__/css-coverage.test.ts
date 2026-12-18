// UI-29: setiap kelas yang dipakai komponen harus punya selektor di style.css,
// kalau tidak komponennya tampil berantakan tanpa ketahuan.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(__dirname, "..");
const css = readFileSync(join(src, "style.css"), "utf8");

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : tsFiles(p);
    return e.name.endsWith(".ts") ? [p] : [];
  });
}

function usedClasses(): Set<string> {
  const out = new Set<string>();
  for (const file of tsFiles(src)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/class:\s*"([^"]+)"/g)) {
      for (const c of m[1].split(/\s+/)) if (c) out.add(c);
    }
    for (const m of text.matchAll(/class:\s*`([^`$]*)`/g)) {
      for (const c of m[1].split(/\s+/)) if (c) out.add(c);
    }
  }
  return out;
}

describe("cakupan CSS", () => {
  it("semua kelas yang dipakai punya selektor", () => {
    const used = [...usedClasses()];
    const missing = used.filter((c) => !new RegExp(`\\.${c}(?![\\w-])`).test(css));
    expect(missing, `kelas tanpa CSS: ${missing.join(", ")}`).toEqual([]);
  });
});
