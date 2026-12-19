// Jendela harus bisa diubah ukuran, dan penanda merek harus ikon aplikasi yang
// sama dengan ikon jendela - bukan karakter huruf. Uji ini mengunci keduanya.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const conf = JSON.parse(readFileSync(resolve(__dirname, "../../../src-tauri/tauri.conf.json"), "utf8")) as {
  app?: { windows?: { width?: number; height?: number; minWidth?: number; minHeight?: number; resizable?: boolean }[] };
};
const mainSrc = readFileSync(resolve(__dirname, "../main.ts"), "utf8");
const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");
const tabsSrc = readFileSync(resolve(__dirname, "../query-tabs.ts"), "utf8");

describe("jendela utama", () => {
  const win = conf.app?.windows?.[0] ?? {};

  it("bisa diubah ukuran secara eksplisit", () => {
    expect(win.resizable).toBe(true);
  });

  it("ukuran minimum 900x620 dan ukuran bawaan tidak membesar", () => {
    // 480 px tidak cukup: isi aplikasi setinggi 636 px pada lebar 900, sehingga
    // bilah status grid dan sebagian besar baris berada di luar jendela.
    expect(win.minWidth).toBe(900);
    expect(win.minHeight).toBe(620);
    expect(win.width).toBe(1280);
    expect(win.height).toBe(800);
  });
});

describe("penanda merek", () => {
  it("memakai ikon aplikasi, bukan karakter kotak", () => {
    expect(mainSrc).toContain('class: "brand-mark", src: appIcon');
    expect(mainSrc).not.toContain('text: "▤"');
  });

  it("ikon tab query memakai aset yang sama", () => {
    expect(tabsSrc).toContain('class: "ico tab-ico", src: iconSrc');
  });
});

describe("bilah tab query", () => {
  it("tab digulir di wadahnya sendiri, di luar tombol tambah dan tombol alat", () => {
    expect(css).toMatch(/\.qtabs-scroll\s*\{[^}]*overflow-x:\s*auto/);
    expect(css).toMatch(/\.qtabs\s*\{[^}]*overflow:\s*hidden/);
    // Tab masuk ke wadah gulir; tombol tambah dan alat tetap di .qtabs.
    expect(tabsSrc).toContain("strip.append(tab)");
    expect(tabsSrc).toContain("host.append(strip)");
    expect(tabsSrc).toContain("host.append(add, builder, designer)");
  });

  it("tombol tambah dan tombol alat tidak ikut menyusut", () => {
    expect(css).toMatch(/\.qtab-add, \.qtab-tool\s*\{[^}]*flex:\s*0 0 22px/);
  });
});

describe("tinggi panel editor", () => {
  it("punya lantai yang wajar untuk jendela kecil", () => {
    const min = mainSrc.match(/const EDITOR_MIN = (\d+);/);
    expect(min, "EDITOR_MIN harus ada").toBeTruthy();
    expect(Number(min![1])).toBeGreaterThanOrEqual(120);
  });

  it("lantai editor tumbuh mulus, tanpa ambang tinggi jendela", () => {
    // Dulu ada `window.innerHeight <= 720` yang membuat panel hasil melompat
    // dari 260 px ke 68% ruang, sehingga editor mengecil saat jendela dibesarkan.
    expect(mainSrc).not.toMatch(/innerHeight\s*<=\s*720/);
    expect(mainSrc).toMatch(/const EDITOR_SHARE = 0\.\d+;/);
    expect(mainSrc).toContain("usable * EDITOR_SHARE");
  });

  it("konstanta baris data yang dijanjikan tetap 3 dan dipakai anggaran", () => {
    expect(mainSrc).toMatch(/const MIN_DATA_ROWS = (\d+);/);
    expect(Number(mainSrc.match(/const MIN_DATA_ROWS = (\d+);/)![1])).toBe(3);
    expect(mainSrc).toContain("MIN_DATA_ROWS * rowHeight()");
  });
});
