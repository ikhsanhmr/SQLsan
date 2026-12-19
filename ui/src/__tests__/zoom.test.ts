// Zoom: batas jelas, Ctrl+0 selalu kembali ke 100%, dan pilihan diingat.
import { beforeEach, describe, expect, it } from "vitest";

import { ZOOM_MAX, ZOOM_MIN, applyZoom, clampZoom, loadZoom } from "../zoom";

describe("zoom antarmuka", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.style.zoom = "";
  });

  it("tidak bisa naik melewati batas atas atau turun melewati batas bawah", () => {
    expect(clampZoom(5)).toBe(ZOOM_MAX);
    expect(clampZoom(0.1)).toBe(ZOOM_MIN);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it("menerapkan zoom ke seluruh dokumen dan mengingatnya", () => {
    applyZoom(1.2);
    expect(document.documentElement.style.zoom).toBe("1.2");
    expect(loadZoom()).toBe(1.2);
  });

  it("Ctrl+0 mengembalikan ke 100% setelah diperbesar sampai batas", () => {
    applyZoom(ZOOM_MAX);
    expect(document.documentElement.style.zoom).toBe(String(ZOOM_MAX));
    applyZoom(1);
    expect(document.documentElement.style.zoom).toBe("1");
    expect(loadZoom()).toBe(1);
  });

  it("nilai numerik di luar batas dijepit saat dibaca", () => {
    // Nilai seperti ini bisa masuk dari berkas lama atau suntingan tangan.
    localStorage.setItem("sqlsan.zoom", "3");
    expect(loadZoom()).toBe(1.4);
    localStorage.setItem("sqlsan.zoom", "0.1");
    expect(loadZoom()).toBe(0.8);
  });

  it("nilai tersimpan yang rusak jatuh ke 100%", () => {
    localStorage.setItem("sqlsan.zoom", "bukan angka");
    expect(loadZoom()).toBe(1);
  });
});
