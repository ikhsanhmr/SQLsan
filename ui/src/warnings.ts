// Peringatan server (SHOW WARNINGS) untuk hasil yang baru dijalankan.
//
// Sebelum ini peringatan tidak pernah sampai ke layar: GROUP_CONCAT yang
// dipotong di group_concat_max_len (1.024 byte di MySQL) kembali sebagai data
// yang tampak utuh, dan pengguna tidak punya cara mengetahui ada yang hilang.
// Teks di sini murni, jadi bisa diuji tanpa server dan tanpa jendela.

export type ServerWarning = { level: string; code: number; message: string };

/** Ringkasan sependek mungkin untuk chip: kosong kalau tidak ada peringatan. */
export function warningSummary(warnings: ServerWarning[] | undefined): string {
  const n = warnings?.length ?? 0;
  if (n === 0) return "";
  return n === 1 ? "1 server warning" : `${n} server warnings`;
}

/**
 * Satu baris per peringatan, dengan kode dan teks asli server. Peringatan
 * pemotongan GROUP_CONCAT diberi satu kalimat tambahan: pesan server-nya
 * ("Row 1 was cut by GROUP_CONCAT()") tidak menyebut bahwa hasilnya tidak
 * lengkap, dan itu justru hal yang perlu diketahui pengguna.
 */
export function warningLines(warnings: ServerWarning[] | undefined): string[] {
  if (!warnings || warnings.length === 0) return [];
  const lines = warnings.map((w) => {
    const level = w.level ? `${w.level} ` : "";
    return `${level}${w.code}: ${w.message}`.trim();
  });
  if (warnings.some((w) => /cut by group_concat/i.test(w.message))) {
    lines.push(
      "The list in that column is incomplete: the server cut it at group_concat_max_len. Raise that session variable, or aggregate in the application.",
    );
  }
  return lines;
}
