// N18: hasil yang dipotong batas baris harus diberitahukan, dan pengguna harus
// punya cara mengambil sisanya (halaman berikutnya atau ekspor yang mengalir
// langsung dari server).

export type TruncationInfo = {
  /** Pesan yang ditampilkan di bilah hasil; kosong berarti tidak dipotong. */
  message: string;
  /** Benar bila pengguna bisa menjelajah sisa baris dengan paging. */
  canPage: boolean;
};

export function truncationInfo(truncated: boolean, shownRows: number, ownLimit: boolean): TruncationInfo {
  if (!truncated) return { message: "", canPage: false };
  const shown = shownRows.toLocaleString("en-US");
  if (ownLimit) {
    // kueri sudah membatasi barisnya sendiri, jadi paging tidak akan menambah apa pun
    return {
      message:
        `Showing ${shown} rows: the query returned more, but its own LIMIT caps the result, ` +
        "so paging cannot show the rest. Export streams every row from the server.",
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
