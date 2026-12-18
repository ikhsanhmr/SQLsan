// Preferensi aplikasi yang berlaku lintas sesi (localStorage).
// Dibaca sekali saat start; dialog Preferences menulis lewat savePrefs().
export type Prefs = {
  /** Sambung otomatis ke koneksi terakhir saat aplikasi dibuka. */
  autoConnect: boolean;
  /** Tampilkan bilah debug internal (untuk menelusuri masalah). */
  showDebugBar: boolean;
};

const KEY = "sqlsan.prefs";
const DEFAULTS: Prefs = { autoConnect: true, showDebugBar: false };

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    return {
      autoConnect: parsed.autoConnect !== false,
      showDebugBar: parsed.showDebugBar === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* kuota penuh: preferensi tidak tersimpan, aplikasi tetap jalan */
  }
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): Prefs {
  const next = { ...loadPrefs(), [key]: value };
  savePrefs(next);
  return next;
}
