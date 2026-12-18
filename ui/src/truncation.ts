// N18: hasil yang dipotong batas baris harus diberitahukan, dan pengguna harus
// punya cara mengambil sisanya (halaman berikutnya atau ekspor yang mengalir
// langsung dari server).

export type TruncationInfo = {
  /** Pesan yang ditampilkan di bilah hasil; kosong berarti tidak dipotong. */
  message: string;
  /** Benar bila pengguna bisa menjelajah sisa baris dengan paging. */
  canPage: boolean;
};

export function truncationInfo(truncated: boolean, shownRows: number, pageable: boolean): TruncationInfo {
  if (!truncated) return { message: "", canPage: false };
  const shown = shownRows.toLocaleString("en-US");
  if (!pageable) {
    // backend sudah memutuskan kueri ini tidak bisa dipaginasi: LIMIT sendiri,
    // penguncian baris, atau bukan SELECT biasa
    return {
      message:
        `Showing ${shown} rows: the query returned more, but this statement cannot be paged ` +
        "(it has its own LIMIT, locks rows, or is not a plain SELECT). " +
        "Export streams every row from the server.",
      canPage: false,
    };
  }
  return {
    message:
      `Showing the first ${shown} rows: the query returned more. ` +
      "Export streams every row from the server. To browse the rest here, use Page results.",
    canPage: true,
  };
}
