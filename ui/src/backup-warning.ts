/// Peringatan setelah backup: tanggal nol (0000-00-00) tidak portabel.
///
/// MariaDB menyimpannya, MySQL 8 menolaknya kecuali NO_ZERO_DATE dimatikan.
/// Dump sudah mematikan pemeriksaan itu untuk sesi restore, tetapi pengguna
/// tetap perlu tahu bahwa barisnya ada di dalam berkas.
export function zeroDateNotice(rows: number): string | null {
  if (!Number.isFinite(rows) || rows <= 0) return null;
  return `${rows} row(s) in this backup contain a zero date (0000-00-00). MariaDB accepts them; MySQL 8 needs NO_ZERO_DATE off, which this dump sets during restore.`;
}
