// Menerapkan filter grid ke kueri pengguna dengan membungkusnya sebagai tabel
// turunan. WHERE di luar selalu berbicara tentang kolom hasil, jadi alias,
// CAST, alias tabel, dan nama kolom apa pun sah tanpa menebak apa pun.
export type WrapResult = { ok: true; sql: string } | { ok: false; reason: string };

type Hit = { keyword: string; start: number };

const TWO_WORD = ["ORDER BY", "GROUP BY"];

/** Kata kunci tingkat atas, mengabaikan string, komentar, dan tanda kurung. */
export function scanTopLevel(sql: string): { hits: Hit[]; semicolons: number; first: string } {
  const hits: Hit[] = [];
  let semicolons = 0;
  let depth = 0;
  let first = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i++;
      while (i < sql.length) {
        if (sql[i] === "\\" && quote !== "`") {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      i++;
      continue;
    }
    if (ch === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (ch === "#") {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      continue;
    }
    if (ch === "(") {
      depth++;
      i++;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (ch === ";") {
      if (depth === 0) semicolons++;
      i++;
      continue;
    }
    if (depth === 0 && /[A-Za-z_]/.test(ch) && (i === 0 || !/[\w$]/.test(sql[i - 1]))) {
      const upper = sql.slice(i, i + 12).toUpperCase();
      const two = TWO_WORD.find((k) => upper.startsWith(k) && !/[\w$]/.test(sql[i + k.length] ?? ""));
      const one = ["WHERE", "HAVING", "LIMIT", "UNION", "SELECT", "INTO"].find(
        (k) => upper.startsWith(k) && !/[\w$]/.test(sql[i + k.length] ?? ""),
      );
      const keyword = two ?? one;
      if (keyword) {
        if (!first) first = keyword;
        hits.push({ keyword, start: i });
        i += keyword.length;
        continue;
      }
    }
    i++;
  }
  return { hits, semicolons, first };
}

/** Buang titik koma di ujung (dan spasi sesudahnya). */
export function stripTrailingSemicolons(sql: string): string {
  let out = sql.trimEnd();
  while (out.endsWith(";")) out = out.slice(0, -1).trimEnd();
  return out;
}

/** Pecah klausa grid menjadi bagian WHERE dan ORDER BY. */
export function splitClause(clause: string): { where: string; order: string } {
  const text = clause.trim();
  const at = text.search(/\bORDER BY\b/i);
  if (at < 0) return { where: text, order: "" };
  return { where: text.slice(0, at).trim(), order: text.slice(at).trim() };
}

/**
 * Bungkus kueri pengguna sebagai tabel turunan lalu terapkan filter di luarnya:
 *
 *   SELECT * FROM (
 *   <kueri pengguna>
 *   ) AS filtered
 *   WHERE <kondisi>
 *   ORDER BY <sortir>
 *
 * Kueri pengguna tidak diubah sama sekali: LIMIT, ORDER BY, dan GROUP BY miliknya
 * tetap di dalam. Baris baru sebelum ")" menutup komentar di ujung kueri supaya
 * tanda kurung penutup tidak ikut menjadi komentar.
 */
export function buildFilteredQuery(sql: string, clause: string): WrapResult {
  const body = stripTrailingSemicolons(sql);
  if (!body) return { ok: false, reason: "The editor is empty. Write a SELECT first." };
  const scan = scanTopLevel(body);
  if (scan.semicolons > 0) {
    return {
      ok: false,
      reason: "The editor holds more than one statement. Filter a single SELECT, then run the filter again.",
    };
  }
  if (scan.first !== "SELECT") {
    return {
      ok: false,
      reason: "Only a single SELECT can take a filter. Edit the SQL and add the condition yourself.",
    };
  }
  if (scan.hits.some((h) => h.keyword === "INTO")) {
    return {
      ok: false,
      reason: "This SELECT writes into a file or variable, so it cannot be wrapped. Add the condition in the SQL.",
    };
  }
  const { where, order } = splitClause(clause);
  const condition = where.replace(/^WHERE\s+/i, "").trim();
  if (!condition && !order) return { ok: true, sql: `${body};` };
  const lines = ["SELECT * FROM (", body, ") AS filtered"];
  if (condition) lines.push(`WHERE ${condition}`);
  if (order) lines.push(order);
  return { ok: true, sql: `${lines.join("\n")};` };
}

/** Nama kolom hasil yang muncul lebih dari sekali (tabel turunan menolak 1060). */
export function duplicateColumns(names: string[]): string[] {
  const seen = new Map<string, number>();
  for (const name of names) seen.set(name.toLowerCase(), (seen.get(name.toLowerCase()) ?? 0) + 1);
  return [...seen.entries()].filter(([, n]) => n > 1).map(([name]) => name);
}
