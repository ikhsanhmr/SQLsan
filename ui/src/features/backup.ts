// Backup (SQL dump), restore, impor CSV — semuanya dengan pilihan file.
import { open, save } from "@tauri-apps/plugin-dialog";
import { api, type DatabaseInfo } from "../api";
import { el, errorModal, modal, toast } from "../dialogs";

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
    el("label", { class: "check" }, [withCreate, el("span", { text: "Sertakan struktur (CREATE)" })]),
    el("label", { class: "check" }, [withData, el("span", { text: "Sertakan data (INSERT)" })]),
    el("label", { class: "check" }, [withTriggers, el("span", { text: "Sertakan trigger" })]),
    el("label", { class: "field" }, [el("span", { text: "Baris per INSERT" }), batch]),
    el("p", {
      class: "hint",
      text: "Procedure, function, dan event belum ikut di dump versi ini (lihat README).",
    }),
  ]);
  modal({
    title: "Backup database (SQL dump)",
    body,
    buttons: [
      { label: "Batal" },
      {
        label: "Pilih file & mulai",
        primary: true,
        onClick: async () => {
          const path = await save({
            defaultPath: `${db.value}.sql`,
            filters: [{ name: "SQL", extensions: ["sql"] }],
          });
          if (!path) return;
          try {
            const st = await api.dump(path, {
              database: db.value,
              tables: [],
              include_create: withCreate.checked,
              include_data: withData.checked,
              include_triggers: withTriggers.checked,
              row_batch: Number(batch.value) || 200,
            });
            toast(`Backup selesai: ${st.tables} objek, ${st.rows} baris, ${(st.bytes / 1024).toFixed(1)} KB.`);
          } catch (e) {
            errorModal("Backup gagal", e);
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
      text: "File .sql dijalankan sebagai script pada koneksi aktif. Dump SQLsan sudah memuat USE database-nya sendiri.",
    }),
  ]);
  modal({
    title: "Restore / jalankan script SQL",
    body,
    buttons: [
      { label: "Batal" },
      {
        label: "Pilih file & jalankan",
        primary: true,
        onClick: async () => {
          const path = await open({ multiple: false, filters: [{ name: "SQL", extensions: ["sql"] }] });
          if (!path || Array.isArray(path)) return;
          try {
            const st = await api.restore(path);
            toast(`Restore selesai: ${st.statements} pernyataan, ${st.elapsed_ms} ms.`);
            onDone();
          } catch (e) {
            errorModal("Restore gagal", e);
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
    el("label", { class: "field" }, [el("span", { text: "Tabel tujuan" }), tableInput]),
    el("label", { class: "check" }, [header, el("span", { text: "Baris pertama adalah nama kolom" })]),
    el("p", {
      class: "hint",
      text: "Semua baris masuk dalam satu transaksi; kalau ada yang gagal, semuanya dibatalkan.",
    }),
  ]);
  modal({
    title: "Impor CSV",
    body,
    buttons: [
      { label: "Batal" },
      {
        label: "Pilih file & impor",
        primary: true,
        onClick: async () => {
          if (!tableInput.value.trim()) {
            toast("Nama tabel belum diisi.", "err");
            return false;
          }
          const path = await open({ multiple: false, filters: [{ name: "CSV", extensions: ["csv", "txt"] }] });
          if (!path || Array.isArray(path)) return false;
          try {
            const st = await api.importCsv(path, dbSel.value, tableInput.value.trim(), header.checked);
            toast(`Impor selesai: ${st.rows} baris.`);
          } catch (e) {
            errorModal("Impor gagal", e);
          }
          return true;
        },
      },
    ],
  });
}
