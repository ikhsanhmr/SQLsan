// Kueri tersimpan per koneksi, plus kueri terakhir yang dijalankan.
// Disimpan di localStorage seperti riwayat: tidak pernah dikirim ke server.
export type SavedQuery = { name: string; sql: string; at: number };

const SAVED_KEY = "sqlsan.saved-queries";
const LAST_KEY = "sqlsan.last-query";

type Store = Record<string, SavedQuery[]>;

function readStore(): Store {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

function writeStore(data: Store): void {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(data));
  } catch {
    /* kuota penuh: kueri tidak tersimpan */
  }
}

export function listSaved(connection: string): SavedQuery[] {
  return readStore()[connection] ?? [];
}

/** Simpan (atau timpa berdasarkan nama) satu kueri untuk koneksi ini. */
export function saveQuery(connection: string, name: string, sql: string, at = Date.now()): SavedQuery[] {
  const store = readStore();
  const list = store[connection] ?? [];
  const trimmed = name.trim();
  const i = list.findIndex((q) => q.name === trimmed);
  const entry: SavedQuery = { name: trimmed, sql, at };
  if (i >= 0) list[i] = entry;
  else list.unshift(entry);
  store[connection] = list;
  writeStore(store);
  return list;
}

export function deleteSaved(connection: string, name: string): SavedQuery[] {
  const store = readStore();
  const list = (store[connection] ?? []).filter((q) => q.name !== name);
  store[connection] = list;
  writeStore(store);
  return list;
}

export function setLastQuery(connection: string, sql: string): void {
  try {
    localStorage.setItem(`${LAST_KEY}.${connection}`, sql);
  } catch {
    /* abaikan */
  }
}

export function lastQuery(connection: string): string {
  try {
    return localStorage.getItem(`${LAST_KEY}.${connection}`) ?? "";
  } catch {
    return "";
  }
}
