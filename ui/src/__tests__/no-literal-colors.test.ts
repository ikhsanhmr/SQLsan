// Penjaga: warna TIDAK boleh ditulis sebagai literal di dalam aturan CSS.
// Semua warna harus lewat variabel tema supaya contrast.test.ts benar-benar
// menguji apa yang tampil di layar (ini akar bug tema Dark sebelumnya).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");

// blok definisi variabel (:root ... ) boleh berisi literal hex
function withoutRootBlocks(source: string): string {
  return source.replace(/:root[^{]*\{[^}]*\}/g, "");
}

describe("warna literal di CSS", () => {
  it("tidak ada hex literal di luar blok :root", () => {
    const body = withoutRootBlocks(css);
    const hits: string[] = [];
    for (const m of body.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
      const line = body.slice(0, m.index ?? 0).split("\n").length;
      hits.push(`baris ${line}: ${m[0]}`);
    }
    expect(hits, `warna literal ditemukan: ${hits.join(", ")}`).toEqual([]);
  });

  it("tidak ada rgb()/hsl() literal di luar blok :root", () => {
    const body = withoutRootBlocks(css);
    const hits = [...body.matchAll(/\b(rgba?|hsla?)\(/g)].map((m) => m[0]);
    expect(hits, `fungsi warna literal: ${hits.join(", ")}`).toEqual([]);
  });

  it("judul dialog memakai variabel tema, bukan gradien tetap", () => {
    const rule = css.slice(css.indexOf(".modal-head"), css.indexOf("}", css.indexOf(".modal-head")));
    expect(rule).toMatch(/var\(--modal-head-a\)/);
    expect(rule).toMatch(/var\(--modal-head-b\)/);
  });
});
