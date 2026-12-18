// Impor CSV: pilih berkas, lihat pratinjau, petakan kolom ke kolom tabel,
// lalu masukkan. Semua baris masuk dalam satu transaksi (batal semua kalau
// satu gagal) kecuali pengguna memilih untuk melanjutkan baris yang berhasil.
import { api, type ColumnInfo, type DatabaseInfo } from "../api";
import {
  decodeCsvBytes,
  detectDelimiter,
  defaultMapping,
  duplicateTargets,
  normalizeRows,
  parseCsv,
  summarizeImport,
  type ImportFailure,
  type Mapping,
} from "../csv";
import { el, errorModal, modal, toast } from "../dialogs";
import { rawErrorText } from "../errors";
import type { Cell } from "../lib";

const PREVIEW_ROWS = 8;
/** Di atas ini, satu transaksi besar diberi peringatan lebih dulu. */
const BIG_IMPORT = 5000;
/** Batas keras: berkas dibaca di UI, jadi jumlah barisnya harus tetap wajar. */
const MAX_IMPORT = 20000;

function dbSelect(databases: DatabaseInfo[], initial?: string): HTMLSelectElement {
  const sel = el("select", { "aria-label": "Database" }) as HTMLSelectElement;
  for (const d of databases) sel.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
  if (initial && databases.some((d) => d.name === initial)) sel.value = initial;
  return sel;
}

function cellOf(raw: string, typeName: string, emptyIsNull: boolean): Cell {
  const value = raw.trim();
  if (value === "" && emptyIsNull) return { t: "null" };
  if (/INT|YEAR/.test(typeName) && /^-?\d+$/.test(value)) return { t: "int", v: Number(value) };
  if (/DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL/.test(typeName) && value !== "" && Number.isFinite(Number(value))) {
    return { t: "float", v: Number(value) };
  }
  return { t: "text", v: raw };
}

export function importCsvDialog(databases: DatabaseInfo[], db?: string, table?: string) {
  const dbSel = dbSelect(databases, db);
  const tableInput = el("input", { type: "text", value: table ?? "", placeholder: "table name", "aria-label": "Target table" }) as HTMLInputElement;
  const headerBox = el("input", { type: "checkbox", id: "csv-header" }) as HTMLInputElement;
  headerBox.checked = true;
  const nullBox = el("input", { type: "checkbox", id: "csv-null" }) as HTMLInputElement;
  nullBox.checked = true;
  const abortBox = el("input", { type: "checkbox", id: "csv-abort" }) as HTMLInputElement;
  abortBox.checked = true;
  const fileInput = el("input", { type: "file", accept: ".csv,.txt,text/csv", "aria-label": "CSV file" }) as HTMLInputElement;
  const fileName = el("span", { class: "hint", text: "No file chosen yet." });
  const previewHost = el("div", { class: "csv-preview" });
  const mapHost = el("div", { class: "csv-map" });
  const summary = el("p", { class: "hint", text: "Choose a CSV file to see a preview and map its columns." });

  let rows: string[][] = [];
  let fileLoaded = false;
  let header: string[] = [];
  let columns: ColumnInfo[] = [];
  let mapping: Mapping[] = [];

  const sourceNames = () => (headerBox.checked ? header : rows[0]?.map((_, i) => `Column ${i + 1}`) ?? []);
  const dataRows = () => (headerBox.checked ? rows.slice(1) : rows);

  async function loadColumns() {
    const tableName = tableInput.value.trim();
    columns = [];
    if (!tableName || !dbSel.value) return;
    try {
      columns = await api.columns(dbSel.value, tableName);
    } catch {
      // Mode pratinjau atau tabel belum ada: pakai nama kolom CSV sebagai tujuan.
      columns = [];
    }
    buildMapping();
  }

  function buildMapping() {
    const names = sourceNames();
    const targets = columns.length ? columns.map((c) => c.name) : names;
    // Tanpa nama yang cocok, kolom itu dilewati - bukan diarahkan ke kolom pertama.
    mapping = defaultMapping(names, targets);
    renderMapping();
    renderPreview();
  }

  function renderMapping() {
    mapHost.innerHTML = "";
    const names = sourceNames();
    if (!names.length) return;
    const tableName = tableInput.value.trim();
    if (!tableName) {
      mapHost.append(el("p", { class: "hint", text: "Type the target table name to map columns." }));
      return;
    }
    if (!columns.length) {
      mapHost.append(
        el("p", {
          class: "hint",
          text: `Columns of ${tableName} could not be read. The CSV column names are used as target columns.`,
        }),
      );
    }
    const head = el("div", { class: "csv-map-head" }, [
      el("span", { text: "CSV column" }),
      el("span", { text: "Target column" }),
      el("span", { text: "Sample" }),
    ]);
    mapHost.append(head);
    names.forEach((name, i) => {
      const sel = el("select", { "aria-label": `Target column for ${name}` }) as HTMLSelectElement;
      sel.append(el("option", { value: "", text: "Skip this column" }) as HTMLOptionElement);
      const options = columns.length ? columns.map((c) => c.name) : names;
      for (const t of options) sel.append(el("option", { value: t, text: t }) as HTMLOptionElement);
      sel.value = mapping[i]?.target ?? "";
      sel.onchange = () => {
        mapping[i] = { source: i, target: sel.value };
        renderPreview();
      };
      const sample = dataRows()[0]?.[i] ?? "";
      mapHost.append(
        el("div", { class: "csv-map-row" }, [
          el("span", { class: "mono", text: name || `Column ${i + 1}` }),
          sel,
          el("span", { class: "hint", text: sample.length > 32 ? `${sample.slice(0, 32)}…` : sample }),
        ]),
      );
    });
  }

  function renderPreview() {
    previewHost.innerHTML = "";
    const rowsShown = dataRows().slice(0, PREVIEW_ROWS);
    // Ringkasan dihitung sebelum pratinjau: berkas tanpa baris data tetap harus
    // mengatakannya, bukan meninggalkan kotak kosong tanpa keterangan.
    const total = dataRows().length;
    summary.textContent =
      total === 0
        ? headerBox.checked
          ? "0 data row(s) in the file: only the column-name row was found. Nothing to import."
          : "0 data row(s) in the file. Nothing to import."
        : `${total} data row(s) in the file, ${mapping.filter((m) => m.target).length} column(s) mapped. ` +
          `Showing the first ${Math.min(PREVIEW_ROWS, total)}.`;
    if (!rowsShown.length) return;
    const mapped = mapping.filter((m) => m.target);
    const table = el("table", { class: "preview" });
    const thead = el("thead");
    const headRow = el("tr");
    headRow.append(el("th", { text: "#" }));
    for (const m of mapped) {
      const name = sourceNames()[m.source] ?? `Column ${m.source + 1}`;
      headRow.append(el("th", { text: `${name} → ${m.target}` }));
    }
    thead.append(headRow);
    const tbody = el("tbody");
    rowsShown.forEach((r, i) => {
      const tr = el("tr");
      tr.append(el("td", { class: "num", text: String(i + 1) }));
      for (const m of mapped) tr.append(el("td", { text: r[m.source] ?? "" }));
      tbody.append(tr);
    });
    table.append(thead, tbody);
    previewHost.append(table);
  }

  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    fileName.textContent = file.name;
    try {
      // Dibaca sebagai byte lalu di-decode ketat: berkas non-UTF-8 ditolak
      // dengan pesan, tidak diganti karakter rusak diam-diam.
      const text = decodeCsvBytes(await file.arrayBuffer(), file.name);
      const delimiter = detectDelimiter(text);
      rows = parseCsv(text, delimiter);
      fileLoaded = true;
      if (!rows.length) {
        // Berkas tanpa satu pun baris data: katakan apa adanya, jangan
        // menawarkan impor 0 baris.
        summary.textContent =
          text.length === 0
            ? "The file is empty."
            : "The file has no data rows: every line is empty or only spaces.";
        previewHost.innerHTML = "";
        mapHost.innerHTML = "";
        return;
      }
      const width = Math.max(...rows.map((r) => r.length));
      rows = normalizeRows(rows, width);
      header = rows[0];
      await loadColumns();
      buildMapping();
    } catch (e) {
      errorModal("Could not read the CSV file", e);
    }
  };

  headerBox.onchange = () => buildMapping();
  tableInput.onchange = () => void loadColumns();
  dbSel.onchange = () => void loadColumns();
  nullBox.onchange = () => renderPreview();
  abortBox.onchange = () => renderPreview();

  const body = el("div", { class: "form" }, [
    el("div", { class: "csv-top" }, [
      el("label", { class: "field" }, [el("span", { text: "Database" }), dbSel]),
      el("label", { class: "field" }, [el("span", { text: "Target table" }), tableInput]),
    ]),
    el("div", { class: "field" }, [el("span", { text: "CSV file" }), el("div", { class: "csv-file" }, [fileInput, fileName])]),
    el("label", { class: "check" }, [headerBox, el("span", { text: "First row contains column names" })]),
    el("label", { class: "check" }, [nullBox, el("span", { text: "Empty field means NULL" })]),
    el("label", { class: "check" }, [abortBox, el("span", { text: "Cancel everything if one row fails (one transaction)" })]),
    el("div", { class: "csv-grid" }, [
      el("div", { class: "csv-col" }, [el("h3", { class: "pref-head", text: "Column mapping" }), mapHost]),
      el("div", { class: "csv-col" }, [el("h3", { class: "pref-head", text: "Preview" }), previewHost, summary]),
    ]),
  ]);

  modal({
    title: "Import CSV",
    wide: true,
    body,
    buttons: [
      { label: "Cancel" },
      {
        label: "Import",
        primary: true,
        onClick: async (close) => {
          const tableName = tableInput.value.trim();
          if (!tableName) {
            toast("Target table is empty.", "err");
            return false;
          }
          if (!fileLoaded) {
            toast("Choose a CSV file first.", "err");
            return false;
          }
          const data = dataRows();
          // Berkas tanpa baris data tidak bisa diperbaiki dengan memetakan
          // kolom, jadi dikatakan lebih dulu.
          if (!data.length) {
            toast("This file has no data rows to import.", "err");
            return false;
          }
          const mapped = mapping.filter((m) => m.target);
          if (!mapped.length) {
            toast("Map at least one column.", "err");
            return false;
          }
          const double = duplicateTargets(mapping);
          if (double.length) {
            toast(`Two source columns point at "${double[0]}". Give each target one source column, or skip one.`, "err");
            return false;
          }
          if (data.length > MAX_IMPORT) {
            toast(
              `This file has ${data.length} rows. The dialog imports up to ${MAX_IMPORT} rows at a time; split the file and import the parts.`,
              "err",
            );
            return false;
          }
          if (abortBox.checked && data.length > BIG_IMPORT) {
            toast(`Importing ${data.length} rows in one transaction. This can take a while.`, "err");
          }
          const typeOf = (name: string) => columns.find((c) => c.name === name)?.column_type ?? "";
          const edits = data.map((r) => ({
            database: dbSel.value,
            table: tableName,
            kind: "insert" as const,
            key: [] as [string, Cell][],
            values: mapped.map((m) => [m.target, cellOf(r[m.source] ?? "", typeOf(m.target), nullBox.checked)] as [string, Cell]),
          }));
          try {
            if (abortBox.checked) {
              // Satu panggilan batch = satu transaksi di backend: satu gagal,
              // semuanya di-ROLLBACK.
              let affected = 0;
              try {
                affected = (await api.applyBatch(edits)).affected;
              } catch (e) {
                throw new Error(`${rawErrorText(e)}\n\nAll ${edits.length} row(s) were rolled back. The table is unchanged.`);
              }
              // Jumlah baris dari server, bukan dari niat perintahnya. Kalau
              // server melaporkan lebih banyak baris daripada yang dikirim,
              // itu pertanda ada yang tidak beres: laporkan apa adanya, jangan
              // diratakan menjadi kalimat yang masuk akal.
              if (affected === edits.length) {
                toast(`${affected} row(s) imported in one transaction.`);
              } else if (affected > edits.length) {
                toast(
                  `The server reported ${affected} affected rows for the ${edits.length} row(s) sent. ` +
                    `More rows changed than this file contains; check the table before trusting the count.`,
                  "err",
                );
              } else {
                toast(`${affected} of ${edits.length} row(s) imported in one transaction.`, "err");
              }
            } else {
              let done = 0;
              const failures: ImportFailure[] = [];
              for (let i = 0; i < edits.length; i++) {
                try {
                  await api.applyEdit(edits[i]);
                  done++;
                } catch (e) {
                  // Nomor baris mengikuti posisi di berkas, bukan jumlah baris
                  // yang sudah berhasil, supaya dua kegagalan tidak tertukar.
                  failures.push({ row: i + 1, message: rawErrorText(e) });
                }
              }
              toast(summarizeImport(done, failures), failures.length ? "err" : "ok");
            }
            close();
          } catch (e) {
            errorModal("Import failed", e, {
              context: abortBox.checked
                ? "Every row was rolled back, so the table is unchanged."
                : "Rows imported before the failure are already in the table.",
            });
            return false;
          }
          return true;
        },
      },
    ],
  });
}
