// Fungsi murni (tanpa DOM) supaya bisa diuji dengan vitest.

export type Cell =
  | { t: "null" }
  | { t: "int"; v: number }
  | { t: "u_int"; v: number }
  | { t: "float"; v: number }
  | { t: "text"; v: string }
  | { t: "blob"; v: string }
  | { t: "unsupported"; v: string };

export function cellText(c: Cell): string {
  switch (c.t) {
    case "null":
      return "";
    case "int":
    case "u_int":
      return String(c.v);
    case "float":
      return Number.isInteger(c.v) ? c.v.toFixed(1) : String(c.v);
    case "text":
    case "blob":
    case "unsupported":
      return c.v;
  }
}

export function isNull(c: Cell): boolean {
  return c.t === "null";
}

/** Tinggi baris grid, satu-satunya sumber (dipakai CSS lewat --row-h). */
export const ROW_HEIGHT = 26;

export type ColumnMeta = { name: string; type_name: string; nullable: boolean; table: string; org_table: string };

/**
 * Tabel asal hasil query, hanya kalau semua kolom berasal dari satu tabel yang sama.
 * Hasil gabungan, subquery, atau kolom hitungan (tanpa nama tabel) mengembalikan null,
 * sehingga edit/hapus baris dimatikan daripada menebak tabel yang salah.
 */
export function resultTable(
  columns: ColumnMeta[],
  database: string,
): { database: string; table: string } | null {
  if (!database || columns.length === 0) return null;
  const tables = new Set<string>();
  for (const c of columns) {
    const name = (c.table || c.org_table || "").trim();
    if (!name) return null;
    tables.add(name);
  }
  if (tables.size !== 1) return null;
  return { database, table: [...tables][0] };
}
export type ResultSet = {
  columns: ColumnMeta[];
  rows: Cell[][];
  rows_affected: number;
  last_insert_id: number;
  elapsed_ms: number;
  truncated: boolean;
  sql: string;
  database: string;
};

export type SortSpec = { column: number; descending: boolean };

export function sortRows(rows: Cell[][], sort: SortSpec | null): Cell[][] {
  if (!sort) return rows;
  const copy = rows.slice();
  copy.sort((a, b) => {
    const x = a[sort.column];
    const y = b[sort.column];
    const xn = isNull(x);
    const yn = isNull(y);
    if (xn && yn) return 0;
    if (xn) return 1; // NULL selalu di bawah
    if (yn) return -1;
    const num = (c: Cell) => (c.t === "int" || c.t === "u_int" || c.t === "float" ? c.v : null);
    const nx = num(x);
    const ny = num(y);
    let cmp: number;
    if (nx !== null && ny !== null) {
      cmp = nx === ny ? 0 : nx < ny ? -1 : 1;
    } else {
      cmp = cellText(x).localeCompare(cellText(y), "id", { numeric: true, sensitivity: "base" });
    }
    return sort.descending ? -cmp : cmp;
  });
  return copy;
}

export function filterRows(rows: Cell[][], text: string): Cell[][] {
  const q = text.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => r.some((c) => cellText(c).toLowerCase().includes(q)));
}

/** Baris yang perlu dirender untuk scroll virtual. */
export function visibleRange(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  total: number,
  overscan = 5,
): { start: number; end: number } {
  if (rowHeight <= 0 || total <= 0) return { start: 0, end: 0 };
  const first = Math.floor(scrollTop / rowHeight);
  const visible = Math.ceil(viewportHeight / rowHeight);
  const start = Math.max(0, first - overscan);
  const end = Math.min(total, first + visible + overscan);
  return { start, end };
}

/** Total halaman untuk paginasi hasil. */
export function pageCount(totalRows: number, pageSize: number): number {
  if (pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(totalRows / pageSize));
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** Escape untuk atribut HTML. */
export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** SQL yang butuh konfirmasi (cermin aturan di crate sqlsan-db). */
/**
 * True bila teks SQL benar-benar menghapus objek atau baris. Dipakai untuk warna
 * bahaya di dialog: INSERT/UPDATE/ALTER yang menambah tidak boleh tampil merah.
 */
export function destructiveSql(sql: string): boolean {
  const stripped = sql
    .replace(/--[^\n]*/g, " ")
    .replace(/#[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''");
  if (/\b(DROP|TRUNCATE)\b/i.test(stripped)) return true;
  return /\bDELETE\b/i.test(stripped) && !/\bWHERE\b/i.test(stripped);
}

export function needsConfirmation(sql: string): string[] {
  const reasons: string[] = [];
  const stripped = sql
    .replace(/--[^\n]*/g, " ")
    .replace(/#[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''")
    .replace(/"(?:[^"\\]|\\.|"")*"/g, '""');
  for (const stmt of stripped.split(";")) {
    const t = stmt.trim().toUpperCase();
    if (!t) continue;
    if (t.startsWith("DROP")) reasons.push("DROP removes objects permanently");
    else if (t.startsWith("TRUNCATE")) reasons.push("TRUNCATE empties the whole table");
    else if (t.startsWith("DELETE") && !/\bWHERE\b/.test(t))
      reasons.push("DELETE without WHERE removes every row");
    else if (t.startsWith("UPDATE") && !/\bWHERE\b/.test(t))
      reasons.push("UPDATE without WHERE changes every row");
  }
  return Array.from(new Set(reasons));
}

export type ErdNode = { name: string; x: number; y: number; columns: string[] };
export type ErdEdge = { from: string; to: string; label: string };

/** Susun diagram ER sederhana dari daftar tabel dan foreign key. */
export function buildErd(
  tables: { name: string; columns: string[] }[],
  fks: { table: string; ref_table: string; columns: string[] }[],
  width = 240,
  height = 120,
): { nodes: ErdNode[]; edges: ErdEdge[] } {
  const cols = Math.max(1, Math.ceil(Math.sqrt(tables.length)));
  const nodes = tables.map((t, i) => ({
    name: t.name,
    x: 40 + (i % cols) * width,
    y: 40 + Math.floor(i / cols) * height,
    columns: t.columns,
  }));
  const edges = fks.map((f) => ({
    from: f.table,
    to: f.ref_table,
    label: f.columns.join(","),
  }));
  return { nodes, edges };
}

export function erdSize(nodes: ErdNode[]): { width: number; height: number } {
  let w = 0;
  let h = 0;
  for (const n of nodes) {
    w = Math.max(w, n.x + 200);
    h = Math.max(h, n.y + 90);
  }
  return { width: w + 40, height: h + 40 };
}
