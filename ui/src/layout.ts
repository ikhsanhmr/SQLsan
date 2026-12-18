// Susunan kerja terakhir: koneksi, tab yang terbuka, ukuran jendela, lebar kolom.
// Disimpan di localStorage supaya aplikasi terbuka tepat seperti saat ditutup.
export type LayoutTab = { title: string; sql: string };

export type Layout = {
  connectionId: string;
  database: string;
  tabs: LayoutTab[];
  activeTab: number;
  /** Tinggi panel hasil dalam piksel (0 = pakai tinggi bawaan). */
  splitHeight: number;
  /** Lebar kolom grid per nama kolom. */
  columnWidths: Record<string, number>;
  window: { width: number; height: number } | null;
};

const KEY = "sqlsan.layout";

export function emptyLayout(): Layout {
  return { connectionId: "", database: "", tabs: [], activeTab: 0, splitHeight: 0, columnWidths: {}, window: null };
}

export function loadLayout(): Layout {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyLayout();
    const parsed = JSON.parse(raw) as Partial<Layout>;
    return {
      connectionId: typeof parsed.connectionId === "string" ? parsed.connectionId : "",
      database: typeof parsed.database === "string" ? parsed.database : "",
      tabs: Array.isArray(parsed.tabs)
        ? parsed.tabs
            .filter((t) => t && typeof t.title === "string" && typeof t.sql === "string")
            .map((t) => ({ title: t.title, sql: t.sql }))
        : [],
      activeTab: Number.isFinite(parsed.activeTab) ? Number(parsed.activeTab) : 0,
      splitHeight: Number.isFinite(parsed.splitHeight) ? Number(parsed.splitHeight) : 0,
      columnWidths: parsed.columnWidths && typeof parsed.columnWidths === "object" ? { ...parsed.columnWidths } : {},
      window:
        parsed.window && Number(parsed.window.width) > 400 && Number(parsed.window.height) > 300
          ? { width: Number(parsed.window.width), height: Number(parsed.window.height) }
          : null,
    };
  } catch {
    return emptyLayout();
  }
}

let pending: ReturnType<typeof setTimeout> | null = null;

/** Simpan sebagian susunan; ditunda sebentar supaya tidak menulis di setiap ketikan. */
export function saveLayout(patch: Partial<Layout>, immediate = false): void {
  const write = () => {
    pending = null;
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...loadLayout(), ...patch }));
    } catch {
      /* kuota penuh: susunan tidak tersimpan, aplikasi tetap jalan */
    }
  };
  if (immediate) {
    if (pending) clearTimeout(pending);
    write();
    return;
  }
  if (pending) clearTimeout(pending);
  pending = setTimeout(write, 400);
}

export function clearLayout(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* abaikan */
  }
}
