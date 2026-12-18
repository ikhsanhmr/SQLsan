// Bar debug internal: hanya tampil kalau debug diminta secara eksplisit.
// Build rilis tidak pernah menampilkannya karena VITE_SQLSAN_DEBUG tidak diisi
// dan import.meta.env.DEV bernilai false.
const env = (import.meta as unknown as { env?: Record<string, unknown> }).env ?? {};

export function debugEnabled(): boolean {
  if (env.VITE_SQLSAN_DEBUG === "1" || env.VITE_SQLSAN_DEBUG === true) return true;
  if (env.DEV && typeof location !== "undefined" && new URLSearchParams(location.search).has("debug")) return true;
  return false;
}

/**
 * Baris debug di dasar jendela: scenario, judul, dan penanda trace database.
 * Mengembalikan null di build rilis, jadi pemanggil tidak perlu memeriksa lagi.
 */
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
