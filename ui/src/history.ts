// Riwayat query per koneksi, disimpan di localStorage (bukan di server).

export type HistoryEntry = { sql: string; at: number; ok: boolean; ms: number };

const KEY = "sqlsan.history";
const LIMIT = 200;

function readAll(): Record<string, HistoryEntry[]> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(data: Record<string, HistoryEntry[]>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* kuota penuh: riwayat dilewati, bukan menggagalkan query */
  }
}

/// F26: jangan simpan nilai sensitif ke localStorage. Password pada CREATE USER /
/// SET PASSWORD / ALTER USER disensor sebelum disimpan; kalimat perintahnya tetap ada.
export function redactSensitive(sql: string): string {
  return sql
    .replace(/(IDENTIFIED\s+(?:WITH\s+[\w]+\s+)?BY\s*)'(?:[^'\\]|\\.|'')*'/gi, "$1'***'")
    .replace(/(IDENTIFIED\s+(?:WITH\s+[\w]+\s+)?BY\s*)"(?:[^"\\]|\\.)*"/gi, '$1"***"')
    .replace(/(PASSWORD\s*(?:\(|=)\s*)'(?:[^'\\]|\\.|'')*'/gi, "$1'***'")
    .replace(/(PASSWORD\s*(?:\(|=)\s*)"(?:[^"\\]|\\.)*"/gi, '$1"***"');
}

export function addEntry(connection: string, entry: HistoryEntry, limit = LIMIT): void {
  const all = readAll();
  const list = all[connection] ?? [];
  const trimmed = redactSensitive(entry.sql).trim();
  if (!trimmed) return;
  entry = { ...entry, sql: trimmed };
  const last = list[0];
  if (!last || last.sql.trim() !== trimmed) list.unshift(entry);
  else list[0] = entry;
  all[connection] = list.slice(0, limit);
  writeAll(all);
}

export function listEntries(connection: string): HistoryEntry[] {
  return readAll()[connection] ?? [];
}

export function clearHistory(connection: string): void {
  const all = readAll();
  delete all[connection];
  writeAll(all);
}
