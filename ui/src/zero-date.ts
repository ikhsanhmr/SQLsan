/// P2-8: nilai 0000-00-00 tidak portabel. MariaDB menerimanya, MySQL 8 menolak
/// kecuali NO_ZERO_DATE dimatikan. Penyimpanan tidak diblokir: pengguna diberi
/// tahu setelah berhasil menyimpan.
export const ZERO_DATE_NOTICE =
  "This row contains a zero date (0000-00-00). MariaDB accepts it; MySQL 8 needs NO_ZERO_DATE off. The change was saved.";

export function hasZeroDate(cells: unknown[]): boolean {
  return cells.some((c) => {
    const cell = c as { t?: string; v?: unknown };
    return (
      cell?.t === "text" && typeof cell.v === "string" && /^0000-00-00([ T]|$)/.test(cell.v)
    );
  });
}
