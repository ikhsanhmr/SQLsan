// Bar debug internal: hanya tampil kalau debug diminta secara eksplisit.
// Build rilis tidak pernah menampilkannya karena VITE_SQLSAN_DEBUG tidak diisi
// dan import.meta.env.DEV bernilai false.
const env = (import.meta as unknown as { env?: Record<string, unknown> }).env ?? {};

import { loadPrefs } from "./prefs";

export function debugEnabled(): boolean {
  // Preferensi pengguna: satu-satunya jalan membuka bilah ini di build rilis.
  if (loadPrefs().showDebugBar) return true;
  if (env.VITE_SQLSAN_DEBUG === "1" || env.VITE_SQLSAN_DEBUG === true) return true;
  if (env.DEV && typeof location !== "undefined" && new URLSearchParams(location.search).has("debug")) return true;
  return false;
}

/**
 * Baris debug di dasar jendela: scenario, judul, dan penanda trace database.
 * Mengembalikan null di build rilis, jadi pemanggil tidak perlu memeriksa lagi.
 */
/// main.ts mendaftarkan pemasang bilah; dialog Preferences memakainya supaya
/// pilihan itu langsung berlaku tanpa menyalakan ulang aplikasi.
let mounter: ((on: boolean) => void) | null = null;

export function setDebugBarMounter(fn: (on: boolean) => void): void {
  mounter = fn;
}

export function applyDebugBarPref(on: boolean): void {
  mounter?.(on);
}

export function createDebugBar(lines: () => string[]): HTMLElement | null {
  if (!debugEnabled()) return null;
  const bar = document.createElement("div");
  bar.className = "debugbar";
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-label", "Debug information");
  const paint = () => {
    bar.textContent = lines().join(" | ");
  };
  paint();
  return bar;
}
