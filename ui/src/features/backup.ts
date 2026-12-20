// Backup (SQL dump), restore, impor CSV — semuanya dengan pilihan file.
import { api, type DatabaseInfo } from "../api";
import { zeroDateNotice } from "../backup-warning";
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
          const path = await api.pickSavePath("Save the backup as", `${db.value}.sql`);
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
              if (!(await confirmDialog("File already exists", `Overwrite ${path}?`, true, "Overwrite file"))) return;
              st = await api.dump(path, opts, true);
            }
            toast(`Backup finished: ${st.tables} objects, ${st.rows} rows, ${(st.bytes / 1024).toFixed(1)} KB.`);
            const nol = zeroDateNotice(st.zero_date_rows);
            if (nol) toast(nol, "warn");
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
  // Flag untuk tombol yang hanya tetap terbuka kalau aksinya gagal.
  let selesai = false;
  modal({
    title: "Run SQL script",
    body,
    buttons: [
      { label: "Cancel" },
      {
        label: "Choose file & run",
        primary: true,
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: () => !selesai,
        onClick: async () => {
          const path = await api.pickOpenPath("Choose the SQL script to run");
          if (!path) return;
          // Run script menjalankan DDL/DML dari berkas: konfirmasi dulu, lalu teruskan
          // flag itu ke backend (guard tetap memeriksa per pernyataan).
          const ok = await confirmDialog(
            "Run this script?",
            `The file will be executed on the current connection.\n\n${path}\n\nStatements in it can drop or overwrite data.`,
            true,
            "Run SQL file…",
          );
          if (!ok) return;
          try {
            const st = await api.restore(path, true);
            toast(`Script finished: ${st.statements} statements, ${st.elapsed_ms} ms.`);
            onDone();
          } catch (e) {
            errorModal("Script failed", e);
          }
              selesai = true;
            },
            },
    ],
  });
}
