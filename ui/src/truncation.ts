// N18: hasil yang dipotong batas baris harus diberitahukan, dan pengguna harus
// punya cara mengambil sisanya (halaman berikutnya atau ekspor yang mengalir
// langsung dari server).

export type TruncationInfo = {
  /** Pesan yang ditampilkan di bilah hasil; kosong berarti tidak dipotong. */
  message: string;
  /** Benar bila pengguna bisa menjelajah sisa baris dengan paging. */
  canPage: boolean;
};

export function truncationInfo(truncated: boolean, shownRows: number, pageSize: number): TruncationInfo {
  if (!truncated) return { message: "", canPage: false };
  const shown = shownRows.toLocaleString("en-US");
  return {
    message:
      `Showing the first ${shown} rows: the query returned more. ` +
      "Export streams every row from the server. To browse the rest here, turn on row paging.",
    canPage: pageSize === 0,
  };
}
