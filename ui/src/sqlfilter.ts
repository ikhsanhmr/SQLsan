// Menyisipkan klausa filter ke dalam kueri yang sudah ada, di tempat yang benar:
// WHERE sebelum GROUP BY/HAVING/ORDER BY/LIMIT, dan digabung dengan AND kalau
// WHERE sudah ada. Bentuk yang tidak bisa dikenali dengan aman ditolak, bukan
// ditebak - tebakan menghasilkan 1064 yang membingungkan pengguna.
export type MergeResult =
  | { ok: true; sql: string; droppedOrderBy: boolean }
  | { ok: false; reason: string };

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
      const one = ["WHERE", "HAVING", "LIMIT", "UNION", "SELECT"].find(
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

function splitClause(clause: string): { where: string; order: string } {
  const text = clause.trim();
  const at = text.search(/\bORDER BY\b/i);
  if (at < 0) return { where: text, order: "" };
  return { where: text.slice(0, at).trim(), order: text.slice(at).trim() };
}

/**
 * Gabungkan klausa dari grid ("WHERE ... ORDER BY ...") ke dalam SQL pengguna.
 * Mengembalikan { ok: false, reason } kalau bentuk kuerinya tidak aman ditebak.
 */
export function mergeFilter(sql: string, clause: string): MergeResult {
  const trimmed = sql.trim().replace(/;+\s*$/, "").trim();
  if (!trimmed) return { ok: false, reason: "The editor is empty. Write a SELECT first." };
  const scan = scanTopLevel(trimmed);
  if (scan.semicolons > 0) {
    return {
      ok: false,
      reason: "The editor holds more than one statement. Filter a single SELECT, then run the filter again.",
    };
  }
  if (scan.first !== "SELECT") {
    return {
      ok: false,
      reason: "Only a single SELECT can take a filter automatically. Edit the SQL and add the condition yourself.",
    };
  }
  if (scan.hits.some((h) => h.keyword === "UNION")) {
    return {
      ok: false,
      reason: "This query uses UNION, so a filter would only apply to its last part. Add the condition in the SQL instead.",
    };
  }
  const { where: whereClause, order: orderClause } = splitClause(clause);
  const condition = whereClause.replace(/^WHERE\s+/i, "").trim();
  if (!condition && !orderClause) return { ok: true, sql: `${trimmed};`, droppedOrderBy: false };

  const at = (keyword: string) => scan.hits.find((h) => h.keyword === keyword)?.start ?? -1;
  const whereAt = at("WHERE");
  const orderAt = at("ORDER BY");
  const limitAt = at("LIMIT");

  // Urutan sisip: bagian yang lebih belakang dulu supaya posisi sebelumnya tetap sah.
  let out = trimmed;
  let droppedOrderBy = false;
  if (orderClause) {
    if (orderAt >= 0) {
      // ORDER BY pengguna dipertahankan; sortir grid hanya berlaku di layar.
      droppedOrderBy = true;
    } else {
      const pos = limitAt >= 0 ? limitAt : out.length;
      out = `${out.slice(0, pos).trimEnd()}\n${orderClause}\n${out.slice(pos)}`;
    }
  }
  if (condition) {
    // Posisi WHERE dihitung ulang: penyisipan ORDER BY di atas menggeser teks.
    const scan2 = scanTopLevel(out);
    const whereAt2 = scan2.hits.find((h) => h.keyword === "WHERE")?.start ?? -1;
    const anchor =
      scan2.hits.find((h) => ["GROUP BY", "HAVING", "ORDER BY", "LIMIT"].includes(h.keyword))?.start ?? out.length;
    if (whereAt2 >= 0) {
      // WHERE sudah ada: gabung dengan AND, jangan menambah WHERE kedua.
      const before = out.slice(0, anchor).trimEnd();
      const after = out.slice(anchor);
      out = `${before} AND (${condition})\n${after}`.replace(/\n\s*$/, "\n");
    } else {
      const before = out.slice(0, anchor).trimEnd();
      const after = out.slice(anchor);
      out = `${before}\nWHERE ${condition}\n${after}`.replace(/\n\s*$/, "\n");
    }
  }
  return { ok: true, sql: `${out.trimEnd().replace(/;+\s*$/, "")};`, droppedOrderBy };
}

/** Nama kolom yang muncul sebagai alias di daftar SELECT ("AS nama"). */
export function aliasedColumns(sql: string): string[] {
  const names: string[] = [];
  const re = /\bAS\s+(`[^`]+`|[A-Za-z_][\w$]*)/gi;
  for (const m of sql.matchAll(re)) {
    names.push(m[1].replace(/`/g, "").toLowerCase());
  }
  return names;
}
