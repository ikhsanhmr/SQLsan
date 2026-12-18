// Menyalin hasil grid: satu sel, satu baris, atau banyak baris sebagai CSV/JSON/INSERT.
import type { Cell } from "./lib";
import { cellText, isNull } from "./lib";

export type CopyFormat = "csv" | "json" | "insert";

function csvField(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(columns: string[], rows: Cell[][]): string {
  const lines = [columns.map(csvField).join(",")];
  for (const r of rows) lines.push(r.map((c) => csvField(isNull(c) ? "" : cellText(c))).join(","));
  return lines.join("\r\n") + "\r\n";
}

function jsonValue(c: Cell): unknown {
  if (c.t === "null") return null;
  if (c.t === "int" || c.t === "u_int" || c.t === "float") return c.v;
  return c.v;
}

/** Kunci JSON yang unik: nama kembar diberi akhiran _2, _3, ... supaya tidak ada kolom hilang. */
export function uniqueKeys(columns: string[]): string[] {
  const seen = new Map<string, number>();
  return columns.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : `${name}_${count}`;
  });
}

export function toJson(columns: string[], rows: Cell[][]): string {
  // Object.fromEntries akan membuang kolom kembar (SELECT a.id, b.id), jadi
  // kuncinya dibuat unik lebih dulu.
  const keys = uniqueKeys(columns);
  return JSON.stringify(rows.map((r) => Object.fromEntries(keys.map((key, i) => [key, jsonValue(r[i])]))), null, 2);
}

/** Nilai SQL: angka tanpa kutip, teks dengan kutip tunggal yang di-escape. */
export function quoteSqlValue(c: Cell): string {
  if (c.t === "null") return "NULL";
  if (c.t === "int" || c.t === "u_int" || c.t === "float") return String(c.v);
  return `'${c.v.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}

function ident(name: string): string {
  return "`" + name.replace(/`/g, "``") + "`";
}

export function toInsert(table: string, columns: string[], rows: Cell[][]): string {
  // Tanpa nama database, jangan menulis identifier kosong (``.`produk`).
  const parts = table.split(".").filter((part) => part !== "");
  const target = parts.length ? parts.map(ident).join(".") : ident(table);
  const cols = columns.map(ident).join(", ");
  return rows.map((r) => `INSERT INTO ${target} (${cols}) VALUES (${r.map(quoteSqlValue).join(", ")});`).join("\n");
}

/** Format apa pun menjadi teks siap tempel. */
export function rowsToText(format: CopyFormat, table: string, columns: string[], rows: Cell[][]): string {
  if (format === "csv") return toCsv(columns, rows);
  if (format === "json") return toJson(columns, rows);
  return toInsert(table, columns, rows);
}

/** Clipboard dengan cadangan execCommand untuk webview yang menolak API baru. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* jatuh ke cara lama */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand?.("copy") ?? false;
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
