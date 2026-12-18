// Setiap kelas CSS yang dipakai kode harus punya definisi di style.css.
// Ini menutup cacat "kelas dipakai tapi tak pernah ditata" (mis. conn-row, theme-row).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const css = readFileSync(join(root, "style.css"), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__") continue;
      walk(full, out);
    } else if (name.endsWith(".ts")) out.push(full);
  }
  return out;
}

// Kelas milik CodeMirror dan utilitas peramban: bukan tanggung jawab style.css.
const EXTERNAL = [/^cm-/, /^tok-/, /^ͼ/, /^cm$/, /^CodeMirror/];

function usedClasses(): Map<string, string> {
  const used = new Map<string, string>();
  for (const file of walk(root)) {
    const src = readFileSync(file, "utf8");
    const patterns = [/class:\s*[`"']([^`"']+)[`"']/g, /classList\.(?:add|remove|toggle)\(\s*["']([^"']+)["']/g];
    for (const re of patterns) {
      for (const m of src.matchAll(re)) {
        // hanya bagian literal dari template yang dihitung; kelas di dalam
        // ${...} (mis. " selected") juga dipakai di tempat lain yang literal
        const cleaned = m[1].split("${")[0].replace(/[{}]/g, " ");
        for (const token of cleaned.split(/\s+/)) {
          if (!/^[a-z][a-z0-9-]*$/.test(token)) continue;
          if (EXTERNAL.some((r) => r.test(token))) continue;
          used.set(token, file.replace(root + "/", ""));
        }
      }
    }
  }
  return used;
}

function definedClasses(): Set<string> {
  const defined = new Set<string>();
  for (const m of css.matchAll(/\.([a-z][a-z0-9-]*)/g)) defined.add(m[1]);
  return defined;
}

describe("kelas CSS", () => {
  it("semua kelas yang dipakai kode punya definisi", () => {
    const defined = definedClasses();
    const missing = [...usedClasses().entries()]
      .filter(([name]) => !defined.has(name))
      .map(([name, file]) => `${name} (${file})`);
    expect(missing, `kelas tanpa definisi: ${missing.join(", ")}`).toEqual([]);
  });

  it("tidak ada text-transform yang mengubah huruf nama objek", () => {
    // N2: nama tabel MySQL case-sensitive; memaksa huruf besar membuat "orders"
    // tampil sebagai ORDERS dan menyesatkan saat menyalin nama.
    expect(css).not.toMatch(/text-transform:\s*uppercase/);
  });

  it("kelas yang dulu hilang kini didefinisikan", () => {
    const defined = definedClasses();
    for (const name of ["conn-list", "conn-row", "conn-main", "tree-db", "tree-section", "obj", "stack", "theme-list", "theme-row", "grid-spacer"]) {
      expect(defined.has(name), `kelas ${name} belum didefinisikan`).toBe(true);
    }
  });
});
