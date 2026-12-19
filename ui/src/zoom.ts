// Zoom antarmuka.
//
// WebView2 punya zoom bawaan (Ctrl+roda), tetapi tidak ada jalan kembali ke
// 100%: pengguna bisa memperbesar sampai antarmuka tidak terpakai dan tidak
// punya tombol untuk memperkecil lagi. Zoom di sini milik aplikasi: batasnya
// jelas, Ctrl+0 selalu mengembalikan ke 100%, dan pilihannya diingat.

const KEY = "sqlsan.zoom";
export const ZOOM_MIN = 0.8;
export const ZOOM_MAX = 1.4;
export const ZOOM_STEP = 0.1;

/** Batasi nilai zoom ke rentang yang masih membuat antarmuka terpakai. */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  const stepped = Math.round(value * 10) / 10;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, stepped));
}

/** Terapkan zoom ke seluruh jendela (termasuk dialog dan editor). */
export function applyZoom(value: number): number {
  const z = clampZoom(value);
  document.documentElement.style.zoom = String(z);
  try {
    localStorage.setItem(KEY, String(z));
  } catch {
    // Penyimpanan tidak tersedia: zoom berlaku untuk sesi ini.
  }
  return z;
}

export function loadZoom(): number {
  try {
    const raw = Number(localStorage.getItem(KEY));
    return raw ? clampZoom(raw) : 1;
  } catch {
    return 1;
  }
}

/**
 * Pasang pintasan zoom: Ctrl+= memperbesar, Ctrl+- memperkecil, Ctrl+0 kembali
 * ke 100%. Ditangkap di fase capture dan selalu mencegah bawaan peramban,
 * supaya Ctrl+0 benar-benar menormalkan seluruh jendela walau fokus ada di
 * editor atau di dalam dialog.
 */
export function initZoom(): () => void {
  applyZoom(loadZoom());
  const onKey = (ev: KeyboardEvent) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
    const key = ev.key;
    if (key === "0") {
      ev.preventDefault();
      ev.stopPropagation();
      applyZoom(1);
      return;
    }
    if (key === "=" || key === "+") {
      ev.preventDefault();
      ev.stopPropagation();
      applyZoom(clampZoom(loadZoom() + ZOOM_STEP));
      return;
    }
    if (key === "-" || key === "_") {
      ev.preventDefault();
      ev.stopPropagation();
      applyZoom(clampZoom(loadZoom() - ZOOM_STEP));
    }
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
