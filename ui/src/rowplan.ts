// Perencanaan dialog "Add row": kolom mana yang wajib, mana yang boleh NULL,
// dan kolom mana yang biarkan dipilih server (auto_increment).
// Dipisah dari main.ts supaya bisa diuji tanpa DOM.
import type { ColumnInfo } from "./api";

export type ColumnPlan = {
  name: string;
  typeName: string;
  autoIncrement: boolean;
  notNull: boolean;
  hasDefault: boolean;
  /** NOT NULL tanpa default: pengguna wajib mengisi nilai. */
  required: boolean;
  /** Kotak NULL hanya dicentang untuk kolom yang memang boleh NULL. */
  preselectNull: boolean;
  hint: string;
};

export function planColumns(columns: { name: string; type_name: string }[], info: ColumnInfo[]): ColumnPlan[] {
  return columns.map((col) => {
    const meta = info.find((c) => c.name === col.name);
    const autoIncrement = !!meta && /auto_increment/i.test(meta.extra);
    const notNull = !!meta && !meta.nullable;
    const hasDefault = !!meta && (meta.default !== null || autoIncrement);
    const required = notNull && !hasDefault;
    const hint = autoIncrement
      ? " auto increment (leave blank to let the server choose)"
      : required
        ? " required (NOT NULL, no default)"
        : notNull
          ? " NOT NULL (has a default)"
          : "";
    return {
      name: col.name,
      typeName: col.type_name,
      autoIncrement,
      notNull,
      hasDefault,
      required,
      preselectNull: !notNull,
      hint,
    };
  });
}

/** Peringatan ukuran sebelum seluruh isi tabel diekspor. */
export const LARGE_EXPORT_ROWS = 100_000;

/// Keadaan kotak nilai saat kotak NULL berubah. Satu sumber aturan supaya dialog
/// tidak bisa menampilkan teks yang tidak akan dikirim: saat NULL dicentang, kotak
/// nilai dimatikan dan teksnya disimpan untuk dikembalikan bila centang dilepas.
export type NullBoxState = { disableInput: boolean; clearInput: boolean; restoreInput: boolean };

export function nullBoxState(nullChecked: boolean, notNullColumn: boolean, inputDisabled: boolean): NullBoxState {
  const nullOn = nullChecked && !notNullColumn;
  if (nullOn && !inputDisabled) return { disableInput: true, clearInput: true, restoreInput: false };
  if (!nullOn && inputDisabled) return { disableInput: false, clearInput: false, restoreInput: true };
  return { disableInput: false, clearInput: false, restoreInput: false };
}

export function shouldWarnLargeExport(approx: number | null): boolean {
  return approx !== null && approx >= LARGE_EXPORT_ROWS;
}

export function largeExportMessage(db: string, table: string, approx: number): string {
  return `Table ${db}.${table} has about ${approx.toLocaleString("en-US")} rows. The whole table is loaded into the grid before it is written to a file, so this can take a while and use a lot of memory. Continue?`;
}
