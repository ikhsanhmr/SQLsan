// Format SQL sederhana: huruf besar untuk kata kunci, baris baru di klausa utama.
// Ini bukan pretty-printer penuh; tujuannya membuat query panjang mudah dibaca.

const KEYWORDS = [
  "SELECT", "FROM", "WHERE", "INNER JOIN", "LEFT JOIN", "RIGHT JOIN", "JOIN",
  "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "VALUES", "SET",
  "INSERT INTO", "UPDATE", "DELETE FROM", "UNION ALL", "UNION", "ON", "AND", "OR",
  "AS", "DISTINCT", "INTO", "CREATE TABLE", "ALTER TABLE", "DROP TABLE",
];

const BREAK_BEFORE = [
  "SELECT", "FROM", "WHERE", "INNER JOIN", "LEFT JOIN", "RIGHT JOIN", "JOIN",
  "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "VALUES", "SET", "UNION ALL", "UNION",
];

function segments(sql: string): { text: string; literal: boolean }[] {
  const out: { text: string; literal: boolean }[] = [];
  let buf = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    // F22: komentar diperlakukan sebagai segmen literal. Tanpa ini, Format SQL
    // mengubah "UPDATE t SET a=1 -- where id=5" menjadi WHERE yang AKTIF.
    if (c === "-" && sql[i + 1] === "-" && /[\s]/.test(sql[i + 2] ?? " ")) {
      if (buf) out.push({ text: buf, literal: false });
      buf = "";
      let com = "";
      while (i < sql.length && sql[i] !== "\n") com += sql[i++];
      out.push({ text: com, literal: true });
      continue;
    }
    if (c === "#") {
      if (buf) out.push({ text: buf, literal: false });
      buf = "";
      let com = "";
      while (i < sql.length && sql[i] !== "\n") com += sql[i++];
      out.push({ text: com, literal: true });
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      if (buf) out.push({ text: buf, literal: false });
      buf = "";
      let com = "/*";
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) com += sql[i++];
      com += "*/";
      i += 2;
      out.push({ text: com, literal: true });
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      if (buf) out.push({ text: buf, literal: false });
      buf = "";
      const quote = c;
      let lit = c;
      i++;
      while (i < sql.length) {
        lit += sql[i];
        if (sql[i] === "\\" && quote !== "`" && i + 1 < sql.length) {
          lit += sql[i + 1];
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out.push({ text: lit, literal: true });
      continue;
    }
    buf += c;
    i++;
  }
  if (buf) out.push({ text: buf, literal: false });
  return out;
}

export function formatSql(sql: string, indent = "  "): string {
  const parts = segments(sql);
  let text = parts
    .map((p) => {
      if (p.literal) return p.text;
      let t = p.text.replace(/\s+/g, " ");
      for (const kw of KEYWORDS) {
        const re = new RegExp(`\\b${kw.replace(/ /g, "\\s+")}\\b`, "gi");
        t = t.replace(re, kw);
      }
      return t;
    })
    .join("");
  text = text.trim();
  for (const kw of BREAK_BEFORE) {
    const re = new RegExp(`\\s+${kw.replace(/ /g, "\\s+")}\\b`, "g");
    text = text.replace(re, `\n${kw}`);
  }
  const out: string[] = [];
  text.split("\n").forEach((line, idx) => {
    const l = line.trim();
    if (idx === 0) {
      out.push(l);
      return;
    }
    const isClause = BREAK_BEFORE.some((kw) => l.startsWith(kw));
    out.push(isClause ? l : indent + l);
  });
  return out.join("\n");
}

/// Pisahkan script menjadi pernyataan, menghormati string, kutip balik, dan komentar.
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = "";
  let i = 0;
  const push = () => {
    const t = buf.trim();
    if (t) out.push(t);
    buf = "";
  };
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      buf += c;
      i++;
      while (i < sql.length) {
        buf += sql[i];
        if (sql[i] === "\\") {
          buf += sql[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            buf += sql[i + 1];
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (c === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") buf += sql[i++];
      continue;
    }
    if (c === "/" && next === "*") {
      buf += "/*";
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) buf += sql[i++];
      buf += "*/";
      i += 2;
      continue;
    }
    if (c === ";") {
      push();
      i++;
      continue;
    }
    buf += c;
    i++;
  }
  push();
  return out;
}

export function statementCount(sql: string): number {
  return splitSqlStatements(sql).length;
}
