// Backup (SQL dump), restore, impor CSV — semuanya dengan pilihan file.
import { open, save } from "@tauri-apps/plugin-dialog";
import { api, type DatabaseInfo } from "../api";
import { confirmDialog, el, errorModal, modal, toast } from "../dialogs";

function dbSelect(databases: DatabaseInfo[]): HTMLSelectElement {
  const sel = el("select") as HTMLSelectElement;
  for (const d of databases) {
    sel.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
  }
  return sel;
}

export function dumpDialog(databases: DatabaseInfo[]) {
  const db = dbSelect(databases);
  const withCreate = el("input", { type: "checkbox" }) as HTMLInputElement;
  withCreate.checked = true;
  const withData = el("input", { type: "checkbox" }) as HTMLInputElement;
  withData.checked = true;
  const withTriggers = el("input", { type: "checkbox" }) as HTMLInputElement;
  withTriggers.checked = true;
  const batch = el("input", { type: "number", value: "200" }) as HTMLInputElement;
  const body = el("div", { class: "form" }, [
    el("label", { class: "field" }, [el("span", { text: "Database" }), db]),
    el("label", { class: "check" }, [withCreate, el("span", { text: "Include structure (CREATE)" })]),
    el("label", { class: "check" }, [withData, el("span", { text: "Include data (INSERT)" })]),
    el("label", { class: "check" }, [withTriggers, el("span", { text: "Include triggers" })]),
    el("label", { class: "field" }, [el("span", { text: "Rows per INSERT" }), batch]),
    el("p", {
      class: "hint",
      text: "Procedures, functions and events are not included in this version of the dump (see README).",
    }),
  ]);
  modal({
    title: "Backup database (SQL dump)",
    body,
    buttons: [
      { label: "Cancel" },
      {
        label: "Choose file & start",
        primary: true,
        onClick: async () => {
          const path = await save({
            defaultPath: `${db.value}.sql`,
            filters: [{ name: "SQL", extensions: ["sql"] }],
          });
          if (!path) return;
          const opts = {
            database: db.value,
            tables: [],
            include_create: withCreate.checked,
            include_data: withData.checked,
            include_triggers: withTriggers.checked,
            row_batch: Number(batch.value) || 200,
          };
          try {
            let st;
            try {
              st = await api.dump(path, opts, false);
            } catch (e) {
              if (!String(e).includes("already exists")) throw e;
              if (!(await confirmDialog("File already exists", `Overwrite ${path}?`, true))) return;
              st = await api.dump(path, opts, true);
            }
            toast(`Backup finished: ${st.tables} objects, ${st.rows} rows, ${(st.bytes / 1024).toFixed(1)} KB.`);
          } catch (e) {
            errorModal("Backup failed", e);
          }
        },
      },
    ],
  });
}

export function restoreDialog(onDone: () => void) {
  const body = el("div", { class: "form" }, [
    el("p", {
      class: "hint",
      text: "The .sql file runs as a script on the active connection. A SQLsan dump already contains its own USE database.",
    }),
  ]);
  modal({
    title: "Restore / run SQL script",
    body,
    buttons: [
      { label: "Cancel" },
      {
        label: "Choose file & run",
        primary: true,
        onClick: async () => {
          const path = await open({ multiple: false, filters: [{ name: "SQL", extensions: ["sql"] }] });
          if (!path || Array.isArray(path)) return;
          // Restore menjalankan DDL/DML dari berkas: konfirmasi dulu, lalu teruskan
          // flag itu ke backend (guard tetap memeriksa per pernyataan).
          const ok = await confirmDialog(
            "Run this script?",
            `The file will be executed on the current connection.\n\n${path}\n\nStatements in it can drop or overwrite data.`,
            true,
          );
          if (!ok) return false;
          try {
            const st = await api.restore(path, true);
            toast(`Restore finished: ${st.statements} statements, ${st.elapsed_ms} ms.`);
            onDone();
          } catch (e) {
            errorModal("Restore failed", e);
          }
        },
      },
    ],
  });
}

export function importCsvDialog(databases: DatabaseInfo[], db?: string, table?: string) {
  const dbSel = dbSelect(databases);
  if (db) dbSel.value = db;
  const tableInput = el("input", { type: "text", value: table ?? "" }) as HTMLInputElement;
  const header = el("input", { type: "checkbox" }) as HTMLInputElement;
  header.checked = true;
  const body = el("div", { class: "form" }, [
    el("label", { class: "field" }, [el("span", { text: "Database" }), dbSel]),
    el("label", { class: "field" }, [el("span", { text: "Target table" }), tableInput]),
    el("label", { class: "check" }, [header, el("span", { text: "First row contains column names" })]),
    el("p", {
      class: "hint",
      text: "All rows go in one transaction; if any row fails, everything is rolled back.",
    }),
  ]);
  modal({
    title: "Import CSV",
    body,
    buttons: [
      { label: "Cancel" },
      {
        label: "Choose file & import",
        primary: true,
        onClick: async () => {
          if (!tableInput.value.trim()) {
            toast("Table name is empty.", "err");
            return false;
          }
          const path = await open({ multiple: false, filters: [{ name: "CSV", extensions: ["csv", "txt"] }] });
          if (!path || Array.isArray(path)) return false;
          try {
            const st = await api.importCsv(path, dbSel.value, tableInput.value.trim(), header.checked);
            toast(`Import finished: ${st.rows} rows.`);
          } catch (e) {
            errorModal("Import failed", e);
          }
          return true;
        },
      },
    ],
  });
}
