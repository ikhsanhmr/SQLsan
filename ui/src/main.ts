// SQLsan — kerangka aplikasi dan penghubung UI ke backend.
import { api, inTauri, type ConnectionConfig, type DatabaseInfo } from "./api";
import { confirmDialog, el, errorModal, modal, toast } from "./dialogs";
import { SqlEditor } from "./editor";
import { processListDialog, usersDialog, variablesDialog } from "./features/admin";
import { dumpDialog, importCsvDialog, restoreDialog } from "./features/backup";
import { renderTree, showDdl } from "./features/browse";
import { connectionDialog, renderConnectionList } from "./features/connections";
import { designTableDialog } from "./features/designer";
import { builderDialog, dataSyncDialog, erdDialog, explainDialog, scheduleDialog, syncDialog } from "./features/tools";
import { formatSql } from "./format";
import { ResultGrid } from "./grid";
import { addEntry, clearHistory, listEntries } from "./history";
import { needsConfirmation } from "./lib";

type State = {
  connections: ConnectionConfig[];
  databases: DatabaseInfo[];
  server: string;
  currentDb: string;
  currentTable: string;
  readOnly: boolean;
};

const state: State & { connectionId: string } = {
  connections: [],
  databases: [],
  server: "",
  currentDb: "",
  currentTable: "",
  readOnly: false,
  connectionId: "",
};

const app = document.getElementById("app")!;
app.innerHTML = "";

if (!inTauri()) {
  app.append(
    el("div", { class: "banner" }, [
      el("strong", { text: "Mode pratinjau: backend SQLsan tidak tersambung. " }),
      el("span", {
        text: "Halaman ini hanya tampilan. Jalankan aplikasi desktop (tauri dev atau installer Windows) untuk memakai fitur apa pun.",
      }),
    ]),
  );
}

const statusBar = el("div", { class: "statusbar" });
const connList = el("div", { class: "conn-list" });
const tree = el("div", { class: "tree" });
const dbSelect = el("select", { class: "db-select", title: "Database aktif" }) as HTMLSelectElement;
const editor = new SqlEditor();
const grid = new ResultGrid({ onPage: () => void runCurrent(false), getEditable: () => !state.readOnly, database: "", table: "", keyColumns: [] });

function setStatus(text: string) {
  statusBar.textContent = text;
}

function toolbarButton(label: string, title: string, fn: () => void | Promise<void>) {
  const b = el("button", { text: label, title });
  b.onclick = () => void fn();
  return b;
}

const toolbar = el("div", { class: "toolbar" }, [
  toolbarButton("Koneksi", "Tambah koneksi baru", () => connectionDialog(null, refreshConnections)),
  toolbarButton("Jalankan", "Jalankan SQL aktif (Ctrl+Enter)", () => runCurrent(true)),
  toolbarButton("Format", "Rapikan SQL di tab aktif", () => {
    const sql = editor.activeSql();
    if (!sql.trim()) return toast("Editor kosong.", "err");
    editor.setSql(formatSql(sql));
  }),
  toolbarButton("Riwayat", "Riwayat query koneksi ini", () => historyDialog()),
  toolbarButton("Batalkan", "Batalkan query yang berjalan", async () => {
    try {
      await api.cancelQuery();
      setStatus("Permintaan pembatalan dikirim.");
    } catch (e) {
      errorModal("Tidak bisa membatalkan", e);
    }
  }),
  el("span", { class: "sep" }),
  toolbarButton("Ekspor", "Ekspor hasil query", () => exportCurrent()),
  toolbarButton("Desain tabel", "Desain tabel (tahap 2)", () => {
    if (!state.currentDb) return toast("Pilih database dulu.", "err");
    void designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree());
  }),
  toolbarButton("Backup", "SQL dump", () => dumpDialog(state.databases)),
  toolbarButton("Restore", "Jalankan script SQL", () => restoreDialog(() => refreshTree())),
  toolbarButton("Impor CSV", "Impor CSV ke tabel", () => importCsvDialog(state.databases, state.currentDb, state.currentTable)),
  el("span", { class: "sep" }),
  toolbarButton("User", "User & hak akses", () => usersDialog()),
  toolbarButton("Proses", "Process list", () => processListDialog()),
  toolbarButton("Variabel", "Variabel server", () => variablesDialog()),
  el("span", { class: "sep" }),
  toolbarButton("EXPLAIN", "EXPLAIN & profiler", () => {
    const sql = editor.activeSql().trim();
    if (!sql) return toast("Tidak ada SQL di editor.", "err");
    void explainDialog(sql);
  }),
  toolbarButton("Builder", "Query builder visual", () =>
    builderDialog(state.databases, state.currentDb, (sql) => editor.setSql(sql)),
  ),
  toolbarButton("ERD", "Diagram ER", () => {
    if (!state.currentDb) return toast("Pilih database dulu.", "err");
    void erdDialog(state.currentDb);
  }),
  toolbarButton("Sinkron", "Bandingkan & sinkronkan schema/data", () =>
    syncDialog(state.databases, state.connections, state.currentDb),
  ),
  toolbarButton("Jadwal", "Backup terjadwal", () => scheduleDialog(state.connections, state.currentDb)),
  toolbarButton("Tentang", "Info aplikasi", () => about()),
]);

const sidebar = el("aside", { class: "sidebar" }, [
  el("div", { class: "panel-title", text: "Koneksi" }),
  connList,
  el("div", { class: "panel-title", text: "Objek" }),
  dbSelect,
  tree,
]);

const main = el("main", { class: "main" }, [editor.root, grid.root]);
app.append(toolbar, el("div", { class: "body" }, [sidebar, main]), statusBar);

editor.onRun = (sql) => {
  void runSql(sql);
};

dbSelect.onchange = () => {
  state.currentDb = dbSelect.value;
  refreshTree();
};

grid.setHandlers({
  onPage: () => void runCurrent(false),
  getEditable: () => !state.readOnly,
  database: "",
  table: "",
  keyColumns: [],
});

function setContext(db: string, table: string, keyColumns: string[]) {
  grid.setHandlers({
    onPage: (page) => void runCurrent(false, page),
    getEditable: () => !state.readOnly,
    database: db,
    table,
    keyColumns,
  });
}

async function refreshConnections() {
  try {
    state.connections = await api.listConnections();
  } catch (e) {
    state.connections = [];
    if (inTauri()) errorModal("Gagal memuat koneksi", e);
  }
  renderConnectionList(
    connList,
    state.connections,
    (id) => void connect(id),
    (c) => connectionDialog(c, refreshConnections),
    async (c) => {
      if (!(await confirmDialog("Hapus koneksi", `Hapus koneksi "${c.name}"? Password di Credential Manager ikut dihapus.`, true)))
        return;
      await api.deleteConnection(c.id);
      toast("Koneksi dihapus.");
      refreshConnections();
    },
  );
}

async function connect(id: string) {
  setStatus("Menyambung…");
  try {
    const res = await api.connect(id);
    state.databases = res.databases;
    state.server = `${res.server.version}`;
    state.readOnly = state.connections.find((c) => c.id === id)?.read_only ?? false;
    state.connectionId = id;
    dbSelect.innerHTML = "";
    for (const d of res.databases) {
      dbSelect.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
    }
    const firstUser = res.databases.find((d) => !["information_schema", "performance_schema", "mysql", "sys"].includes(d.name));
    state.currentDb = firstUser?.name ?? res.databases[0]?.name ?? "";
    dbSelect.value = state.currentDb;
    refreshTree();
    setStatus(`Tersambung: ${res.server.version} · ${state.currentDb}`);
    if (!editor.activeTab()) editor.addTab("query 1");
  } catch (e) {
    setStatus("Gagal menyambung.");
    errorModal("Gagal menyambung", e);
  }
}

function refreshTree() {
  renderTree(tree, state.databases.map((d) => d.name), {
    openTable: (db, table) => void openTable(db, table),
    showDdl: (db, name, kind) => void showDdl(db, name, kind),
    designTable: (db, table) => void designTableDialog(db, table, () => refreshTree()),
    exportTable: (db, table) => void exportTable(db, table),
    importCsv: (db, table) => importCsvDialog(state.databases, db, table),
  });
}

async function openTable(db: string, table: string) {
  state.currentDb = db;
  state.currentTable = table;
  editor.addTab(table, `SELECT * FROM \`${db}\`.\`${table}\` LIMIT 200;`);
  await runSql(`SELECT * FROM \`${db}\`.\`${table}\` LIMIT 200;`, db, table);
}

async function runSql(sql: string, db?: string, table?: string) {
  const reasons = needsConfirmation(sql);
  if (reasons.length) {
    if (!(await confirmDialog("Konfirmasi pernyataan berbahaya", reasons.join("\n") + "\n\n" + sql, true))) return;
  }
  const targetDb = db ?? state.currentDb;
  const targetTable = table ?? state.currentTable;
  try {
    if (targetDb) await api.sessionInfo();
    const rs = await api.runQuery(sql, 1, grid.getPageSize(), 20000, reasons.length > 0);
    const keys = targetTable && targetDb ? await api.keyColumns(targetDb, targetTable) : [];
    setContext(targetDb, targetTable, keys);
    grid.setPage(1);
    grid.setResult(rs);
    addEntry(state.connectionId || "tanpa-koneksi", { sql, at: Date.now(), ok: true, ms: rs.elapsed_ms });
    setStatus(`${rs.rows.length} baris · ${rs.elapsed_ms} ms${rs.truncated ? " · dipotong" : ""}`);
  } catch (e) {
    setStatus("Query gagal.");
    errorModal("Query gagal", e);
  }
}

async function runCurrent(resetPage: boolean, page?: number) {
  const sql = editor.activeSql().trim();
  if (!sql) return toast("Editor kosong.", "err");
  if (!resetPage && page) {
    try {
      const rs = await api.runQuery(sql, page, grid.getPageSize(), 20000, true);
      grid.setPage(page);
      grid.setResult(rs);
      setStatus(`halaman ${page} · ${rs.rows.length} baris`);
    } catch (e) {
      errorModal("Query gagal", e);
    }
    return;
  }
  await runSql(sql);
}

async function exportTable(db: string, table: string) {
  await runSql(`SELECT * FROM \`${db}\`.\`${table}\` LIMIT 20000;`, db, table);
  await exportCurrent();
}

async function exportCurrent() {
  const sql = grid.currentSql() || editor.activeSql();
  if (!sql.trim()) return toast("Tidak ada hasil untuk diekspor.", "err");
  const fmt = el("select") as HTMLSelectElement;
  for (const [v, l] of [
    ["csv", "CSV"],
    ["json", "JSON"],
    ["sql_insert", "SQL (INSERT)"],
  ])
    fmt.append(el("option", { value: v, text: l }) as HTMLOptionElement);
  modal({
    title: "Ekspor hasil",
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Format" }), fmt]),
      el("p", { class: "hint", text: "File ditulis langsung dari hasil query (streaming, tidak menahan semua baris di memori)." }),
    ]),
    buttons: [
      { label: "Batal" },
      {
        label: "Pilih file & ekspor",
        primary: true,
        onClick: async () => {
          const { save } = await import("@tauri-apps/plugin-dialog");
          const ext = fmt.value === "csv" ? "csv" : fmt.value === "json" ? "json" : "sql";
          const path = await save({ defaultPath: `hasil.${ext}` });
          if (!path) return;
          try {
            const st = await api.exportQuery(path, {
              format: fmt.value as "csv" | "json" | "sql_insert",
              database: grid.currentDatabase(),
              table: grid.currentTable(),
              sql,
              csv_header: true,
              batch_rows: 200,
            });
            toast(`Ekspor selesai: ${st.rows} baris, ${(st.bytes / 1024).toFixed(1)} KB.`);
          } catch (e) {
            errorModal("Ekspor gagal", e);
          }
        },
      },
    ],
  });
}

function historyDialog() {
  const host = el("div", { class: "rows" });
  const entries = listEntries(state.connectionId || "tanpa-koneksi");
  if (!entries.length) host.append(el("p", { class: "hint", text: "Belum ada riwayat untuk koneksi ini." }));
  for (const e of entries) {
    const r = el("div", { class: "drow" });
    const btn = el("button", { text: new Date(e.at).toLocaleString("id-ID") });
    btn.onclick = () => {
      editor.setSql(e.sql);
      toast("SQL dimasukkan ke tab aktif.");
    };
    r.append(
      btn,
      el("span", { class: "mono", text: e.sql.replace(/\s+/g, " ").slice(0, 90) }),
      el("span", { class: "hint", text: `${e.ms} ms` }),
    );
    host.append(r);
  }
  modal({
    title: "Riwayat query",
    wide: true,
    body: host,
    buttons: [
      { label: "Tutup" },
      {
        label: "Hapus riwayat",
        onClick: async () => {
          if (!(await confirmDialog("Hapus riwayat", "Hapus seluruh riwayat koneksi ini?", true))) return false;
          clearHistory(state.connectionId || "tanpa-koneksi");
          toast("Riwayat dihapus.");
          return true;
        },
      },
    ],
  });
}

async function about() {
  let info = { version: "-", os: "-", data_dir: "-", config_path: "-" };
  try {
    info = await api.appInfo();
  } catch {
    /* mode pratinjau */
  }
  modal({
    title: "Tentang SQLsan",
    body: el("div", { class: "form" }, [
      el("p", { text: `SQLsan ${info.version} · lisensi MIT` }),
      el("p", { class: "hint", text: `Sistem: ${info.os}` }),
      el("p", { class: "hint", text: `Data: ${info.data_dir}` }),
      el("p", { class: "hint", text: `Konfigurasi: ${info.config_path}` }),
      el("p", {
        class: "hint",
        text: "Status fitur (teruji / belum) ada di README. Tidak ada tombol yang belum tersambung ke backend.",
      }),
    ]),
    buttons: [{ label: "Tutup" }],
  });
}

// pintasan papan ketik global
window.addEventListener("keydown", (ev) => {
  if (ev.key === "F9") {
    ev.preventDefault();
    void runCurrent(true);
  }
  if (ev.key === "Delete" && document.activeElement?.classList.contains("grid-cell")) {
    void grid.deleteSelected();
  }
});

void refreshConnections();
setStatus(inTauri() ? "Siap. Pilih koneksi untuk mulai." : "Mode pratinjau tanpa backend.");
