// Menyusun klausa WHERE/ORDER BY dari filter dan sortir grid, tanpa menulis SQL manual.
export type WhereColumn = { name: string; type_name: string };
export type WhereSort = { column: number; descending: boolean } | null;

const NUMERIC = /INT|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL|YEAR|BIT/i;

export function quoteIdent(name: string): string {
  return "`" + name.replace(/`/g, "``") + "`";
}

function literal(v: string): string {
  return "'" + v.replace(/\\/g, "\\\\").replace(/'/g, "''") + "'";
}

/** Satu kotak filter: "10" pada kolom angka menjadi `col = 10`, teks menjadi LIKE. */
export function columnCondition(col: WhereColumn, raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const cmp = /^(>=|<=|<>|!=|>|<|=)\s*(.+)$/.exec(value);
  if (cmp) {
    const op = cmp[1] === "!=" ? "<>" : cmp[1];
    const rest = cmp[2].trim();
    const numeric = NUMERIC.test(col.type_name) && rest !== "" && Number.isFinite(Number(rest));
    return `${quoteIdent(col.name)} ${op} ${numeric ? rest : literal(rest)}`;
  }
  if (NUMERIC.test(col.type_name) && Number.isFinite(Number(value))) return `${quoteIdent(col.name)} = ${value}`;
  return `${quoteIdent(col.name)} LIKE ${literal(`%${value}%`)}`;
}

export type WhereInput = {
  columns: WhereColumn[];
  /** Filter per kolom, sejajar dengan columns. */
  filters: string[];
  /** Kotak filter global (cari di semua kolom teks). */
  global: string;
  sort: WhereSort;
};

export function buildWhere(input: WhereInput): string {
  const { columns, filters, global, sort } = input;
  const parts: string[] = [];
  columns.forEach((c, i) => {
    const cond = columnCondition(c, filters[i] ?? "");
    if (cond) parts.push(cond);
  });
  const search = global.trim();
  if (search) {
    const textLike = columns
      .filter((c) => !NUMERIC.test(c.type_name))
      .slice(0, 6)
      .map((c) => `${quoteIdent(c.name)} LIKE ${literal(`%${search}%`)}`);
    const anyLike = textLike.length
      ? textLike
      : columns.slice(0, 3).map((c) => `CAST(${quoteIdent(c.name)} AS CHAR) LIKE ${literal(`%${search}%`)}`);
    if (anyLike.length) parts.push(`(${anyLike.join(" OR ")})`);
  }
  const out: string[] = [];
  if (parts.length) out.push(`WHERE ${parts.join("\n  AND ")}`);
  const sorted = sort ? columns[sort.column] : undefined;
  if (sorted) out.push(`ORDER BY ${quoteIdent(sorted.name)}${sort?.descending ? " DESC" : " ASC"}`);
  return out.join("\n");
}
