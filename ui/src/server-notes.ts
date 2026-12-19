import { el, modal } from "./dialogs";

/// P2-11: perbedaan server yang bisa membuat pengguna salah membaca hasilnya.
/// Ditulis di dalam aplikasi, bukan hanya di README, karena pengguna menabraknya
/// saat menjalankan kueri.
export const SERVER_NOTES: { title: string; body: string }[] = [
  {
    title: "A wrong JSON path returns NULL on MariaDB, an error on MySQL",
    body:
      "On MySQL 8 a bad JSON path (for example '$.tidak_ada') raises an error, so you know the path is wrong. " +
      "On MariaDB the same query returns an empty cell instead. An empty JSON cell on MariaDB is therefore not proof that the data is missing: check the path first. " +
      "Use JSON_EXTRACT/JSON_UNQUOTE with a path you have verified, and remember that the ->> operator exists only on MySQL.",
  },
  {
    title: "Zero dates (0000-00-00) do not survive a move to MySQL",
    body:
      "MariaDB stores 0000-00-00; MySQL 8 rejects it unless NO_ZERO_DATE is off. A backup made on MariaDB can therefore fail to restore on MySQL. " +
      "SQLsan warns you when a row you save or a backup you write contains a zero date, and the dump turns NO_ZERO_DATE off for its own restore session.",
  },
];

export function serverNotesDialog() {
  const body = el("div", { class: "server-notes" });
  for (const n of SERVER_NOTES) {
    body.append(el("h3", { text: n.title }), el("p", { text: n.body }));
  }
  modal({ title: "Server notes: MariaDB vs MySQL", body, buttons: [{ label: "Close" }] });
}
