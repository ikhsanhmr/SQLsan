// Isian dialog query builder menjadi QuerySpec.
//
// Susunan spec dan pembuatan SQL ada di mesin (crates/sqlsan-db/src/builder.rs):
// DISTINCT, banyak filter, JOIN, banyak ORDER BY, LIMIT, dan OFFSET semuanya
// sudah didukung di sana. Berkas ini hanya mengubah isian menjadi spec, dan
// menolak isian yang tidak lengkap SEBELUM kueri dibuat, supaya pesan yang
// muncul menyebut kolomnya, bukan galat SQL dari server.
import type { QuerySpec } from "../api";

export type BuilderFilterRow = {
  column: string;
  op: string;
  value: string;
  value2: string;
  raw: boolean;
};

export type BuilderJoinRow = {
  table: string;
  left_column: string;
  right_column: string;
  kind: "inner" | "left";
};

export type BuilderOrderRow = { column: string; descending: boolean };

export type BuilderForm = {
  database: string;
  table: string;
  /** Kolom dipisah koma; kosong berarti semua kolom. */
  columns: string;
  distinct: boolean;
  filters: BuilderFilterRow[];
  joins: BuilderJoinRow[];
  order: BuilderOrderRow[];
  limit: string;
  offset: string;
};

export type BuilderResult = { spec: QuerySpec; error?: undefined } | { spec?: undefined; error: string };

/** Operator yang butuh nilai. Sama dengan FilterOp::needs_value di mesin. */
const NEEDS_VALUE = new Set(["eq", "ne", "gt", "gte", "lt", "lte", "like", "in"]);

export function parseColumns(text: string): string[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Angka kosong berarti tidak dipasang; selain itu harus bilangan bulat >= 0. */
type CountResult = { value: number | null; error?: undefined } | { value?: undefined; error: string };

function parseCount(label: string, text: string): CountResult {
  const trimmed = text.trim();
  if (trimmed === "") return { value: null };
  if (!/^\d+$/.test(trimmed)) {
    return { error: `${label} must be a whole number, or empty to leave it out.` };
  }
  return { value: Number(trimmed) };
}

export function buildSpec(form: BuilderForm): BuilderResult {
  const table = form.table.trim();
  if (!table) return { error: "Pick a table first: the query needs one table to read from." };

  const filters: QuerySpec["filters"] = [];
  for (const row of form.filters) {
    const column = row.column.trim();
    if (!column) continue;
    if (NEEDS_VALUE.has(row.op) && row.value.trim() === "") {
      return { error: `The filter on "${column}" needs a value, or remove that filter.` };
    }
    filters.push({
      column,
      op: row.op,
      value: row.value,
      value2: row.value2,
      raw: row.raw,
    });
  }

  const joins: QuerySpec["joins"] = [];
  for (const row of form.joins) {
    const joinTable = row.table.trim();
    const left = row.left_column.trim();
    const right = row.right_column.trim();
    if (!joinTable && !left && !right) continue;
    if (!joinTable || !left || !right) {
      return {
        error: "A join needs a table, the column in the first table, and the column in the joined table. Fill all three or remove the join.",
      };
    }
    joins.push({ table: joinTable, left_column: left, right_column: right, kind: row.kind });
  }

  const order: QuerySpec["order"] = [];
  for (const row of form.order) {
    const column = row.column.trim();
    if (!column) continue;
    order.push({ column, descending: row.descending });
  }

  const limit = parseCount("LIMIT", form.limit);
  if (limit.error !== undefined) return { error: limit.error };
  const offset = parseCount("OFFSET", form.offset);
  if (offset.error !== undefined) return { error: offset.error };

  return {
    spec: {
      database: form.database,
      table,
      columns: parseColumns(form.columns),
      distinct: form.distinct,
      filters,
      joins,
      order,
      limit: limit.value ?? null,
      offset: offset.value ?? null,
    },
  };
}
