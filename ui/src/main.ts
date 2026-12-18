// SQLsan - kerangka aplikasi. Tata letak mengikuti acuan SQLyog yang dicatat di
// docs/ui-sqlyog-reference.md: bilah judul, bilah menu, bilah alat + kombo database,
// tab koneksi, panel kiri (filter + pohon objek), panel kanan (tab Query di atas,
// tab hasil di bawah), bilah status berbagian.
import { api, inTauri, type ColumnInfo, type ConnectionConfig, type DatabaseInfo } from "./api";
import { initTheme } from "./theme";
import { confirmDialog, describeError, el, errorModal, modal, toast } from "./dialogs";
import { SqlEditor, ensureEditorTab } from "./editor";
import { createAutoUpdater } from "./features/auto-update";
import { createUpdaterControl } from "./features/updater";

// Modul dialog dimuat saat dipakai: startup hanya memuat shell + editor.
const adminMod = () => import("./features/admin");
const backupMod = () => import("./features/backup");
const designerMod = () => import("./features/designer");
const toolsMod = () => import("./features/tools");
const prefsMod = () => import("./features/preferences");

import { renderTree, showDdl } from "./features/browse";
import { connectionDialog, emptyConnection, renderConnectionList } from "./features/connections";
import { formatSql, statementCount } from "./format";
import { ResultGrid } from "./grid";
import { addEntry, clearHistory, listEntries } from "./history";
import { cellText, needsConfirmation } from "./lib";
import { largeExportMessage, planColumns, shouldWarnLargeExport, type ColumnPlan } from "./rowplan";
import { planStartup } from "./startup";
import { truncationInfo } from "./truncation";
import { applyReadOnlyCombo, editAllowedFromCombo } from "./readonly-combo";

type State = {
  connections: ConnectionConfig[];
  databases: DatabaseInfo[];
  server: string;
  currentDb: string;
  currentTable: string;
  readOnly: boolean;
  /** Pilihan pengguna pada kombo Read-Only/Editable; koneksi read-only selalu menang. */
  editAllowed: boolean;
  connectionId: string;
  connectionName: string;
  connected: boolean;
};

const state: State = {
  connections: [],
  databases: [],
  server: "",
  currentDb: "",
  currentTable: "",
  readOnly: false,
  editAllowed: true,
  connectionId: "",
  connectionName: "",
  connected: false,
};

initTheme();
const app = document.getElementById("app")!;
app.innerHTML = "";
if (!inTauri()) {
  app.append(
    el("div", { class: "banner" }, [
      el("span", { text: "Preview mode: the SQLsan backend is not attached. Run the desktop app to use any feature." }),
    ]),
  );
}

const icon = (body: string) =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3">${body}</svg>`;
const icons = {
  connect: icon('<path d="M2 8h7M9 5l3 3-3 3"/><circle cx="12.5" cy="8" r="2.2"/>'),
  save: icon('<path d="M3 2h8l2 2v10H3z"/><path d="M5 2v4h5V2"/>'),
  run: icon('<path d="M4 3l9 5-9 5z" fill="#2b7a3f" stroke="#2b7a3f"/>'),
  stop: icon('<rect x="4" y="4" width="8" height="8" fill="#a11" stroke="#a11"/>'),
  format: icon('<path d="M2 4h12M2 8h8M2 12h10"/>'),
  history: icon('<circle cx="8" cy="8" r="5.5"/><path d="M8 4.5V8l3 2"/>'),
  export: icon('<path d="M8 2v8M5 7l3 3 3-3"/><path d="M2 13h12"/>'),
  table: icon('<rect x="2" y="3" width="12" height="10"/><path d="M2 6.5h12M6 6.5V13"/>'),
  backup: icon('<path d="M3 4h10v9H3z"/><path d="M6 4V2h4v2"/><path d="M8 7v4M6 9l2 2 2-2"/>'),
  restore: icon('<path d="M3 4h10v9H3z"/><path d="M8 11V7M6 9l2-2 2 2"/>'),
  import: icon('<path d="M8 2v7M5 6l3 3 3-3"/><rect x="2" y="11" width="12" height="3"/>'),
  user: icon('<circle cx="8" cy="5.5" r="2.5"/><path d="M3 13c0-2.5 2.2-4 5-4s5 1.5 5 4"/>'),
  process: icon('<path d="M2 12l3-6 3 3 2-4 4 7z"/>'),
  variable: icon('<circle cx="8" cy="8" r="2"/><path d="M8 1v3M8 12v3M1 8h3M12 8h3"/>'),
  explain: icon('<path d="M2 3h5v3H2zM9 3h5v3H9zM5.5 6v3h5V6M2 9h5v3H2zM9 9h5v3H9z"/>'),
  builder: icon('<rect x="2" y="3" width="12" height="10"/><path d="M2 6h12M5 6v7"/>'),
  erd: icon('<rect x="1.5" y="2" width="6" height="4"/><rect x="8.5" y="9" width="6" height="4"/><path d="M4.5 6v5h4"/>'),
  sync: icon('<path d="M3 6a5 5 0 019-1M13 10a5 5 0 01-9 1"/><path d="M12 3v2.5H9.5M4 13v-2.5h2.5"/>'),
  clock: icon('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.5l2.5 1.5"/>'),
  update: icon('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v5M5.8 8.2 8 10.4l2.2-2.2"/>'),
  about: icon('<circle cx="8" cy="8" r="5.5"/><path d="M8 7v4M8 5.2v.6"/>'),
  refresh: icon('<path d="M13 8a5 5 0 11-1.8-3.8"/><path d="M13 2.5V6h-3.5"/>'),
  trash: icon('<path d="M3 4h10M6.5 4V2.5h3V4M4.5 4l.6 9h5.8l.6-9"/>'),
};

type IconName = keyof typeof icons;

// Hanya nama ikon yang diterima, dan markup-nya selalu diambil dari konstanta di
// atas: tidak ada teks dari luar yang bisa masuk ke innerHTML.
function tbBtn(name: IconName, title: string, fn: () => void | Promise<void>) {
  const b = el("button", { type: "button", class: "tb-btn", title });
  b.innerHTML = icons[name];
  b.onclick = () => void fn();
  return b;
}

const titleText = el("span", { text: "SQLsan" });

// Unduhan pembaruan berjalan sendiri di latar belakang; pemasangan menunggu
// tombol Install now dan ditahan selama ada kueri berjalan.
let updaterControl: ReturnType<typeof createUpdaterControl> | null = null;
let announcedUpdate: string | null = null;
const autoUpdater = createAutoUpdater({
  isBusy: async () => {
    if (!inTauri()) return false;
    try {
      return await api.appBusy();
    } catch {
      // Tidak bisa dipastikan: pemasangan ditahan.
      return true;
    }
  },
  onState: (snapshot) => {
    updaterControl?.render(snapshot);
    if (snapshot.phase === "ready" && snapshot.version !== null && announcedUpdate !== snapshot.version) {
      announcedUpdate = snapshot.version;
      toast(`SQLsan ${snapshot.version} is downloaded and ready to install. Open the update button in the title bar.`);
    }
  },
});
updaterControl = createUpdaterControl(autoUpdater);

const titlebar = el("div", { class: "titlebar" }, [
  titleText,
  el("div", { class: "titlebar-right" }, [updaterControl.element]),
]);

// UI-28: menu Favorites tidak pernah berisi apa pun, jadi dihapus.
const menuNames = ["File", "Edit", "Database", "Table", "Others", "Tools", "Window", "Help"];
const menubar = el("div", { class: "menubar" });
for (const name of menuNames) {
  const b = el("button", { type: "button", text: name });
  b.onclick = () => openMenu(name);
  menubar.append(b);
}

const dbCombo = el("select", { class: "db-combo", title: "Active database" }) as HTMLSelectElement;
dbCombo.onchange = () => {
  state.currentDb = dbCombo.value;
  state.currentTable = "";
  refreshTree(filterInput.value);
  updateTitle();
  // SQL-01: ganti database harus benar-benar menjalankan USE di sesi server,
  // supaya query tanpa kualifikasi memakai database yang dipilih.
  if (state.connected && inTauri()) {
    void api.useDatabase(state.currentDb).catch((e) => errorModal("Failed to switch database", e));
  }
};

const toolbar = el("div", { class: "toolbar" }, [
  tbBtn("connect", "New connection", () => connectionDialog(null, refreshConnections)),
  el("span", { class: "sep" }),
  tbBtn("run", "Execute query (F9)", () => runCurrent(true)),
  tbBtn("stop", "Cancel running query", async () => {
    try {
      await api.cancelQuery(editor.activeTab()?.id);
      setStatus("Cancel request sent.");
    } catch (e) {
      errorModal("Cannot cancel", e);
    }
  }),
  el("span", { class: "sep" }),
  tbBtn("format", "Format SQL in the active tab", () => {
    const sql = editor.activeSql();
    if (!sql.trim()) return toast("Editor is empty.", "err");
    editor.setSql(formatSql(sql));
  }),
  tbBtn("history", "Query history", () => historyDialog()),
  tbBtn("export", "Export results", () => exportCurrent()),
  el("span", { class: "sep" }),
  tbBtn("table", "Table designer", () => {
    if (!state.currentDb) return toast("Select a database first.", "err");
    void designerMod().then((m) => m.designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree()));
  }),
  tbBtn("backup", "Backup (SQL dump)", () => void backupMod().then((m) => m.dumpDialog(state.databases))),
  tbBtn("restore", "Restore / execute script", () => void backupMod().then((m) => m.restoreDialog(() => refreshTree()))),
  tbBtn("import", "Import CSV", () => void backupMod().then((m) => m.importCsvDialog(state.databases, state.currentDb, state.currentTable))),
  el("span", { class: "sep" }),
  tbBtn("user", "Users & privileges", () => void adminMod().then((m) => m.usersDialog())),
  tbBtn("process", "Process list", () => void adminMod().then((m) => m.processListDialog())),
  tbBtn("variable", "Server variables", () => void adminMod().then((m) => m.variablesDialog())),
  el("span", { class: "sep" }),
  tbBtn("explain", "EXPLAIN & profiler", () => {
    const sql = editor.activeSql().trim();
    if (!sql) return toast("No SQL in the editor.", "err");
    void toolsMod().then((m) => m.explainDialog(sql));
  }),
  tbBtn("builder", "Query builder", () => void toolsMod().then((m) => m.builderDialog(state.databases, state.currentDb, (s) => editor.setSql(s)))),
  tbBtn("erd", "Diagram ER", () => {
    if (!state.currentDb) return toast("Select a database first.", "err");
    void toolsMod().then((m) => m.erdDialog(state.currentDb));
  }),
  tbBtn("sync", "Compare & sync schema/data", () => void toolsMod().then((m) => m.syncDialog(state.databases, state.connections, state.currentDb))),
  tbBtn("clock", "Scheduled backups", () => void toolsMod().then((m) => m.scheduleDialog(state.connections, state.currentDb))),
  el("span", { class: "sep" }),
  dbCombo,
  tbBtn("refresh", "Reload database list", () => void refreshDatabases()),
  tbBtn("about", "About SQLsan", () => about()),
]);

const connTabs = el("div", { class: "conn-tabs" });
const connList = el("div", { class: "conn-list" });
const filterInput = el("input", {
  type: "text",
  placeholder: "Filter databases (Ctrl+Shift+B)",
  "aria-label": "Filter databases",
}) as HTMLInputElement;
filterInput.oninput = () => refreshTree(filterInput.value);
const tree = el("div", { class: "tree", role: "tree" });
const sidebar = el("aside", { class: "sidebar" }, [
  connList,
  el("div", { class: "filter-row" }, [el("span", { text: "Filter" }), filterInput]),
  tree,
]);

const editor = new SqlEditor();
const grid = new ResultGrid({
  onPage: (p) => void runCurrent(false, p),
  getEditable: () => !state.readOnly && state.editAllowed,
  onSelectionChange: () => syncDeleteButton(),
  keyColumns: (db, table) => api.keyColumns(db, table),
});

const queryTabs = el("div", { class: "qtabs", role: "tablist", "aria-label": "Query tabs" });
const resultTabs = el("div", { class: "rtabs", role: "tablist", "aria-label": "Result panels" });
const hintLine = el("div", {
  class: "hint-line",
  text: "Ctrl+Enter or F9: run query  ·  Ctrl+Space: autocomplete  ·  double-click a cell to edit (needs a primary key)  ·  Esc then Tab leaves the editor",
});

const editorEmpty = el("div", { class: "empty-state editor-empty" }, [
  el("strong", { text: "No query tab open" }),
  el("span", { text: "Press ＋ in the tab strip, or Window ▸ New query tab." }),
]);
editor.root.append(editorEmpty);

const readOnlyCombo = el("select", { class: "combo", title: "Allow row editing?" }) as HTMLSelectElement;
for (const [v, l] of [["readonly", "Read-Only"], ["edit", "Editable"]])
  readOnlyCombo.append(el("option", { value: v, text: l }) as HTMLOptionElement);

// S5: kombo harus mengikuti setelan koneksi, dan koneksi read-only tidak boleh
// bisa "dibuat editable" dari toolbar. Logikanya ada di readonly-combo.ts supaya
// bisa diuji sebagai perilaku, bukan sebagai teks sumber.
function syncReadOnlyCombo() {
  applyReadOnlyCombo(readOnlyCombo, state, (editable) => grid.setEditable(editable));
}

readOnlyCombo.onchange = () => {
  if (state.readOnly) {
    syncReadOnlyCombo();
    toast("This connection is read-only. Change it in the connection settings.", "err");
    return;
  }
  state.editAllowed = editAllowedFromCombo(readOnlyCombo.value);
  syncReadOnlyCombo();
  setStatus(state.editAllowed ? "Grid is editable (a primary key is required)." : "Grid is read-only.");
};

const firstRow = el("input", { type: "number", class: "num", value: "1", "aria-label": "First row" }) as HTMLInputElement;
const rowLimit = el("input", { type: "number", class: "num", value: "200", "aria-label": "Rows per page" }) as HTMLInputElement;
firstRow.onchange = () => void runCurrent(false, Math.max(1, Number(firstRow.value) || 1));
rowLimit.onchange = () => {
  grid.setPageSize(Math.max(1, Number(rowLimit.value) || 200));
  void runCurrent(true);
};

const limitRowsToggle = el("input", { type: "checkbox", "aria-label": "Limit rows" }) as HTMLInputElement;
limitRowsToggle.checked = true;
limitRowsToggle.onchange = () => {
  grid.setPageSize(limitRowsToggle.checked ? Math.max(1, Number(rowLimit.value) || 200) : 0);
  if (state.connected) void runCurrent(true);
};

// N18: hasil yang dipotong batas baris diberitahukan di bilah hasil, dengan
// tombol untuk menjelajah sisanya lewat paging.
const truncationNote = el("span", { class: "hint truncation-note" });
truncationNote.style.display = "none";
const pageResultsButton = el("button", { type: "button", class: "tb-btn", text: "Page results" }) as HTMLButtonElement;
pageResultsButton.style.display = "none";
pageResultsButton.onclick = () => {
  // N18c: yang dijalankan adalah SQL yang menghasilkan grid ini, bukan isi editor
  // (tab bisa sudah diubah, dan isinya bisa SQL lain).
  const executed = grid.currentSql().trim();
  if (!executed) return toast("No query to page through.", "err");
  // paging dinyalakan lalu query yang sama dijalankan lagi dari halaman 1
  limitRowsToggle.checked = true;
  grid.setPageSize(Math.max(1, Number(rowLimit.value) || 200));
  pageResultsButton.style.display = "none";
  void runSql(executed);
};

function showTruncation(rs: { truncated: boolean; rows: unknown[]; own_limit?: boolean }) {
  const info = truncationInfo(rs.truncated, rs.rows.length, rs.own_limit === true);
  truncationNote.textContent = info.message;
  truncationNote.style.display = info.message ? "" : "none";
  pageResultsButton.style.display = info.canPage ? "" : "none";
}

/// N18a: pemberitahuan dan tombolnya harus hilang begitu hasilnya bukan milik grid.
function hideTruncation() {
  truncationNote.style.display = "none";
  pageResultsButton.style.display = "none";
}

const deleteButton = tbBtn("trash", "Delete selected rows", () => grid.deleteSelected());
const addRowButton = tbBtn("table", "Add row", () => void addRowDialog());
deleteButton.disabled = true;

const resultToolbar = el("div", { class: "result-toolbar" }, [
  tbBtn("refresh", "Re-run query", () => runCurrent(true)),
  tbBtn("export", "Export results", () => exportCurrent()),
  addRowButton,
  deleteButton,
  truncationNote,
  pageResultsButton,
  el("span", { class: "sep" }),
  readOnlyCombo,
  limitRowsToggle,
  el("label", {}, [el("span", { text: "First row" }), firstRow]),
  el("label", {}, [el("span", { text: "of rows" }), rowLimit]),
  el("span", { class: "sep" }),
  tbBtn("explain", "EXPLAIN & profiler", () => void toolsMod().then((m) => m.explainDialog(editor.activeSql()))),
  tbBtn("sync", "Sync data of this table", () =>
    state.currentTable
      ? void toolsMod().then((m) => m.dataSyncDialog(state.currentTable as string, state.currentDb, state.connections))
      : toast("Select a table in the left panel first.", "err"),
  ),
]);

const topPane = el("div", { class: "pane pane-top" }, [queryTabs, hintLine, editor.root]);
const bottomPane = el("div", { class: "pane pane-bottom" }, [resultTabs, resultToolbar, grid.root]);
const splitter = el("div", { class: "splitter", title: "Drag to resize the editor and results panes" });
const split = el("div", { class: "split" }, [topPane, splitter, bottomPane]);
const main = el("main", { class: "main" }, [split]);

const statusMessage = el("div", { class: "seg grow", text: "Ready." });
const statusExec = el("div", { class: "seg", text: "Exec: 0 sec" });
const statusTotal = el("div", { class: "seg", text: "Total: 0 sec" });
const statusRows = el("div", { class: "seg", text: "0 row(s)" });
const statusCursor = el("div", { class: "seg", text: "Ln 1, Col 1" });
const statusConn = el("div", { class: "seg right", text: "Connections: 0" });
const statusBar = el("div", { class: "statusbar" }, [
  statusMessage,
  statusExec,
  statusTotal,
  statusRows,
  statusCursor,
  statusConn,
]);

app.append(titlebar, menubar, toolbar, connTabs, el("div", { class: "body" }, [sidebar, main]), statusBar);

function setStatus(text: string) {
  statusMessage.textContent = text;
}

/// Versi aplikasi dari backend (env CARGO_PKG_VERSION); satu-satunya sumber.
let appVersion = "";

function updateTitle() {
  const cfg = state.connections.find((c) => c.id === state.connectionId);
  const who = state.connected
    ? `${state.connectionName}/${state.currentDb || "-"} - ${cfg?.user ?? ""}@${cfg?.host ?? ""}`
    : "not connected";
  const ver = appVersion ? ` ${appVersion}` : "";
  titleText.textContent = `SQLsan${ver} - [${who}]`;
  statusConn.textContent = `Connections: ${state.connected ? 1 : 0}`;
}

function newQueryTab() {
  editor.addTab(`Query ${editor.tabsList().length + 1}`);
  renderQueryTabs();
}

// UI-11: semua tab editor tampil (dari tabsList), masing-masing bisa ditutup.
function renderQueryTabs() {
  queryTabs.innerHTML = "";
  const tabs = editor.tabsList();
  const activeId = editor.activeTab()?.id ?? "";
  for (const t of tabs) {
    const isActive = t.id === activeId;
    const tab = el("div", {
      class: `qtab${isActive ? " active" : ""}`,
      role: "tab",
      "aria-selected": String(isActive),
      title: t.title,
    });
    tab.append(el("span", { class: "ico", text: "▤" }), el("span", { class: "label", text: t.title + (t.dirty ? " •" : "") }));
    const x = el("button", { type: "button", class: "x", text: "✕", title: `Close ${t.title}` });
    x.onclick = (ev) => {
      ev.stopPropagation();
      editor.closeTab(t.id);
      renderQueryTabs();
    };
    tab.append(x);
    tab.onclick = () => {
      editor.activate(t.id);
      renderQueryTabs();
    };
    queryTabs.append(tab);
  }
  const add = el("button", { type: "button", class: "qtab-add", text: "＋", title: "New query tab" });
  add.onclick = newQueryTab;
  queryTabs.append(add);
  const builder = el("button", { type: "button", class: "qtab-tool", text: "⚙", title: "Query builder" });
  builder.onclick = () => void toolsMod().then((m) => m.builderDialog(state.databases, state.currentDb, (s) => editor.setSql(s)));
  const designerBtn = el("button", { type: "button", class: "qtab-tool", text: "▦", title: "Schema designer" });
  designerBtn.onclick = () =>
    void designerMod().then((m) => m.designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree()));
  queryTabs.append(builder, designerBtn);
  editor.root.classList.toggle("is-empty", tabs.length === 0);
}

// UI-23: strip tab hasil benar-benar berfungsi (bukan tab mati).
function renderResultTabs() {
  resultTabs.innerHTML = "";
  const items: { num: string; label: string; title: string; onClick?: () => void }[] = [
    { num: "1", label: "Result", title: "Query result grid" },
    {
      num: "2",
      label: "Profiler",
      title: "Open EXPLAIN & profiler",
      onClick: () => void toolsMod().then((m) => m.explainDialog(editor.activeSql())),
    },
    { num: "3", label: "Messages", title: "Open the session log", onClick: () => sessionLogDialog() },
    {
      num: "4",
      label: "Table Data",
      title: "Open the selected table",
      onClick: () =>
        state.currentTable
          ? void openTable(state.currentDb, state.currentTable)
          : toast("Select a table in the left panel first.", "err"),
    },
    { num: "5", label: "History", title: "Open query history", onClick: () => historyDialog() },
  ];
  for (const it of items) {
    const isActive = it.label === "Result";
    const t = el("button", {
      type: "button",
      class: `rtab${isActive ? " active" : ""}`,
      role: "tab",
      "aria-selected": String(isActive),
      title: it.title,
    });
    t.append(el("span", { class: "num", text: it.num }), el("span", { text: it.label }));
    t.onclick = it.onClick ?? (() => setStatus("Results are shown in the grid below."));
    resultTabs.append(t);
  }
}

function renderConnTabs() {
  connTabs.innerHTML = "";
  const current = state.connections.find((c) => c.id === state.connectionId);
  const tab = el("div", {
    class: `conn-tab${state.connected ? " active" : ""}${current?.read_only ? " production" : ""}`,
  });
  tab.append(el("span", { text: state.connected ? state.connectionName : "Not connected" }));
  const x = el("button", { type: "button", class: "x", text: "✕", title: "Disconnect" });
  x.onclick = async (ev) => {
    ev.stopPropagation();
    if (!state.connected) return;
    await disconnect();
  };
  tab.append(x);
  tab.onclick = () =>
    connectionDialog(current ?? null, refreshConnections, {
      wasConnectedId: state.connectionId ?? undefined,
      reconnect: (id) => connect(id),
    });
  connTabs.append(tab);
  const add = el("button", { type: "button", class: "conn-tab-add", text: "＋", title: "New connection" });
  add.onclick = () => connectionDialog(null, refreshConnections);
  connTabs.append(add);
}

/// N25: tombol Add row hanya aktif kalau hasilnya berasal dari satu tabel yang
/// kolomnya diketahui, supaya pengguna tidak mengisi dialog lalu ditolak.
function syncRowButtons() {
  syncDeleteButton();
  addRowButton.disabled = grid.columnMeta().length === 0 || !grid.currentTable();
}

function syncDeleteButton() {
  deleteButton.disabled = !grid.hasSelection();
}

editor.onRun = (sql) => void runSql(sql);
editor.onTabsChanged = () => renderQueryTabs();
// UI-22: Ln/Col dari kursor CodeMirror, bukan dari selection peramban.
editor.onCursor = (line, col) => {
  statusCursor.textContent = `Ln ${line}, Col ${col}`;
};

function openMenu(name: string) {
  document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
  const menu = el("div", { class: "ctxmenu", role: "menu" });
  const idx = menuNames.indexOf(name) + 1;
  const rect = (document.querySelector(`.menubar button:nth-child(${idx})`) as HTMLElement)?.getBoundingClientRect();
  if (rect) {
    menu.style.left = `${rect.left}px`;
    menu.style.top = `${rect.bottom}px`;
  }
  const item = (label: string, fn: () => void) => {
    const b = el("button", { type: "button", role: "menuitem", text: label });
    b.onclick = () => {
      menu.remove();
      fn();
    };
    menu.append(b);
  };
  if (name === "File") {
    item("New connection…", () => connectionDialog(null, refreshConnections));
    item("Disconnect", () => void disconnect());
  } else if (name === "Edit") {
    item("Format SQL", () => editor.setSql(formatSql(editor.activeSql())));
    item("Query history…", () => historyDialog());
  } else if (name === "Database") {
    item("Create table…", () => void designerMod().then((m) => m.designTableDialog(state.currentDb, null, () => refreshTree())));
    item("Backup database…", () => void backupMod().then((m) => m.dumpDialog(state.databases)));
    item("Restore…", () => void backupMod().then((m) => m.restoreDialog(() => refreshTree())));
  } else if (name === "Table") {
    item("Table designer…", () => void designerMod().then((m) => m.designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree())));
    item("Export table…", () => void exportTable(state.currentDb, state.currentTable));
    item("Import CSV…", () => void backupMod().then((m) => m.importCsvDialog(state.databases, state.currentDb, state.currentTable)));
    item("Sync data of this table…", () =>
      state.currentTable
        ? void toolsMod().then((m) => m.dataSyncDialog(state.currentTable, state.currentDb, state.connections))
        : toast("Select a table in the left panel first.", "err"),
    );
  } else if (name === "Others") {
    item("Users & privileges…", () => void adminMod().then((m) => m.usersDialog()));
    item("Process list…", () => void adminMod().then((m) => m.processListDialog()));
    item("Server variables…", () => void adminMod().then((m) => m.variablesDialog()));
  } else if (name === "Tools") {
    item("EXPLAIN & profiler…", () => void toolsMod().then((m) => m.explainDialog(editor.activeSql())));
    item("Query builder…", () => void toolsMod().then((m) => m.builderDialog(state.databases, state.currentDb, (s) => editor.setSql(s))));
    item("Diagram ER…", () => void toolsMod().then((m) => m.erdDialog(state.currentDb)));
    item("Compare schema…", () => void toolsMod().then((m) => m.syncDialog(state.databases, state.connections, state.currentDb)));
    item("Scheduled backups…", () => void toolsMod().then((m) => m.scheduleDialog(state.connections, state.currentDb)));
    item("Preferences…", () => void prefsMod().then((m) => m.preferencesDialog()));
  } else if (name === "Window") {
    item("New query tab", () => newQueryTab());
  } else {
    item("About SQLsan", () => about());
  }
  document.body.append(menu);
  const close = () => {
    menu.remove();
    document.removeEventListener("click", close);
  };
  setTimeout(() => document.addEventListener("click", close), 0);
}

async function refreshConnections() {
  try {
    state.connections = await api.listConnections();
  } catch (e) {
    state.connections = [];
    if (inTauri()) errorModal("Failed to load connections", e);
  }
  renderConnTabs();
  renderConnectionList(
    connList,
    state.connections,
    (id) => void connect(id),
    (c) =>
      connectionDialog(c, refreshConnections, {
        wasConnectedId: state.connectionId ?? undefined,
        reconnect: (id) => connect(id),
      }),
    async (c) => {
      if (!(await confirmDialog("Delete connection", `Delete connection "${c.name}"?`, true))) return;
      try {
        await api.deleteConnection(c.id);
      } catch (e) {
        errorModal("Failed to delete connection", e);
        return;
      }
      toast("Connection deleted.");
      refreshConnections();
    },
  );
}

/// Bersihkan tampilan setelah sesi berakhir: putus koneksi biasa, atau sambung
/// ulang yang gagal. Semua state yang bergantung pada sesi ikut direset.
function clearConnectionView() {
  state.connected = false;
  state.databases = [];
  state.currentDb = "";
  state.currentTable = "";
  state.readOnly = false;
  state.editAllowed = true;
  state.connectionId = "";
  state.connectionName = "";
  state.server = "";
  tree.innerHTML = "";
  dbCombo.innerHTML = "";
  grid.clear();
  hideTruncation();
  syncRowButtons();
  syncReadOnlyCombo();
  statusRows.textContent = "0 row(s)";
  renderConnTabs();
  updateTitle();
}

/// N23: satu-satunya jalan menyambung. Dipakai tombol koneksi DAN dialog simpan
/// koneksi, supaya seluruh state (readOnly, editAllowed, daftar database, kombo,
/// pohon objek, kombo Read-Only) selalu ikut disegarkan.
async function connect(id: string): Promise<boolean> {
  setStatus("Connecting…");
  try {
    const res = await api.connect(id);
    applyConnected(res, id, state.connections.find((c) => c.id === id) ?? null);
    return true;
  } catch (e) {
    // tampilan tidak boleh tetap terlihat "tersambung" padahal sesinya gagal
    clearConnectionView();
    setStatus("Connection failed.");
    errorModal("Connection failed", describeError(e));
    return false;
  }
}

/// Terapkan hasil sambungan ke seluruh tampilan. Dipakai `connect()` dan jalur
/// koneksi dari argumen baris perintah.
function applyConnected(
  res: { server: { version: string }; databases: DatabaseInfo[] },
  id: string,
  cfg: ConnectionConfig | null,
) {
  state.databases = res.databases;
  state.server = res.server.version;
  state.readOnly = cfg?.read_only ?? false;
  state.editAllowed = true;
  state.connectionId = id;
  state.connectionName = cfg?.name ?? "connection";
  state.connected = true;
  dbCombo.innerHTML = "";
  for (const d of res.databases) dbCombo.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
  const firstUser = res.databases.find(
    (d) => !["information_schema", "performance_schema", "mysql", "sys"].includes(d.name),
  );
  state.currentDb = firstUser?.name ?? res.databases[0]?.name ?? "";
  state.currentTable = "";
  dbCombo.value = state.currentDb;
  refreshTree(filterInput.value);
  renderConnTabs();
  updateTitle();
  setStatus(`Connected to ${res.server.version}`);
  ensureEditorTab(editor);
  syncReadOnlyCombo();
  renderQueryTabs();
  renderResultTabs();
  syncRowButtons();
}

/// Koneksi dari argumen baris perintah (dipakai tombol "Open in SQLsan" di Larasan).
/// Tanpa --password-file, dialog koneksi dibuka dengan kolom yang sudah terisi,
/// bukan gagal diam-diam.
async function startupFromCommandLine() {
  let req: Awaited<ReturnType<typeof api.startupRequest>> = null;
  try {
    req = await api.startupRequest();
  } catch {
    return; // mode pratinjau atau backend lama
  }
  const plan = planStartup(req);
  if (plan.kind === "none") return;
  if (plan.kind === "prefill") {
    const cfg = {
      ...emptyConnection(),
      host: plan.host,
      port: plan.port,
      user: plan.user,
      default_database: plan.database,
    };
    connectionDialog(cfg, refreshConnections);
    setStatus("Connection details came from the command line. Enter the password to connect.");
    return;
  }
  setStatus("Connecting…");
  try {
    const res = await api.startupConnect();
    // peringatan dari backend (mis. izin berkas sandi) harus terlihat, bukan senyap
    if (res.warning) toast(res.warning, "err");
    const info = await api.sessionInfo();
    applyConnected(res, info?.connection.id ?? "cli", info?.connection ?? null);
  } catch (e) {
    setStatus("Connection failed.");
    errorModal("Connection from the command line failed", describeError(e));
  }
}

/// UI-22: disconnect membersihkan pohon, kombo database, dan grid sekaligus.
async function disconnect() {
  try {
    if (inTauri()) await api.disconnect();
  } catch (e) {
    errorModal("Disconnect failed", e);
  }
  clearConnectionView();
  await refreshConnections();
  setStatus("Disconnected.");
}

async function refreshDatabases() {
  try {
    state.databases = await api.listDatabases();
    dbCombo.innerHTML = "";
    for (const d of state.databases) dbCombo.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
    dbCombo.value = state.currentDb;
    refreshTree(filterInput.value);
  } catch (e) {
    errorModal("Failed to load databases", e);
  }
}

const SQL_KEYWORDS = [
  "SELECT", "FROM", "WHERE", "JOIN", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "GROUP BY", "ORDER BY",
  "HAVING", "LIMIT", "OFFSET", "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM", "CREATE TABLE",
  "ALTER TABLE", "DROP TABLE", "TRUNCATE", "EXPLAIN", "ANALYZE", "SHOW", "USE", "AS", "ON", "AND", "OR",
  "NOT", "NULL", "IS NULL", "COUNT", "SUM", "AVG", "MIN", "MAX", "DISTINCT", "UNION", "CASE", "WHEN",
];

/// Autocomplete: kata kunci SQL + semua tabel/kolom yang sudah diketahui.
function completions(): string[] {
  const names = new Set<string>(SQL_KEYWORDS);
  for (const d of state.databases) names.add(d.name);
  // nama tabel/procedure/trigger dari pohon objek yang sedang terbuka
  for (const row of Array.from(document.querySelectorAll(".tree-row.item"))) {
    const first = (row.textContent ?? "").trim().split(/\s+/)[0];
    if (first && /^[A-Za-z_][\w$]*$/.test(first)) names.add(first);
  }
  // kolom hasil query yang sedang tampil
  for (const cell of Array.from(document.querySelectorAll(".grid-row.head-row .grid-cell"))) {
    const name = (cell.getAttribute("title") ?? "").split(" · ")[0];
    if (name && name !== "#") names.add(name);
  }
  return [...names].sort();
}

/// UI-13: filter pohon menyembunyikan seluruh grup database, bukan hanya judulnya.
function applyTreeFilter(filter: string) {
  const q = filter.trim().toLowerCase();
  for (const group of Array.from(tree.querySelectorAll<HTMLElement>(".tree-db"))) {
    const label = (group.querySelector(".tree-row.db")?.textContent ?? "").toLowerCase();
    group.style.display = !q || label.includes(q) ? "" : "none";
  }
}

function refreshTree(filter = "") {
  renderTree(tree, state.databases.map((d) => d.name), {
    openTable: (db, table) => void openTable(db, table),
    showDdl: (db, name, kind) => void showDdl(db, name, kind),
    designTable: (db, table) => void designerMod().then((m) => m.designTableDialog(db, table, () => refreshTree())),
    exportTable: (db, table) => void exportTable(db, table),
    importCsv: (db, table) => void backupMod().then((m) => m.importCsvDialog(state.databases, db, table)),
  });
  applyTreeFilter(filter);
}

async function openTable(db: string, table: string) {
  // Tab "Table Data" tidak boleh menghapus SQL yang belum dijalankan.
  if (editor.isDirty()) editor.addTab(table);
  state.currentDb = db;
  state.currentTable = table;
  dbCombo.value = db;
  updateTitle();
  // R3: identifier ber-backtick harus di-escape (nama tabel boleh mengandung `).
  const bt = (v: string) => v.replace(/`/g, "``");
  const sql = `SELECT * FROM \`${bt(db)}\`.\`${bt(table)}\` LIMIT 200;`;
  const existing = editor.tabsList().find((t) => t.title === table);
  if (existing) {
    editor.activate(existing.id);
    editor.setSql(sql);
  } else {
    editor.addTab(table, sql);
  }
  renderQueryTabs();
  await runSql(sql, db, table);
}

/// Log sesi: perintah yang dijalankan dan hasilnya, diambil dari riwayat per koneksi.
function sessionLogDialog() {
  const host = el("div", { class: "stack" });
  const entries = listEntries(state.connectionId || "no-connection");
  if (!entries.length) {
    host.append(el("p", { class: "hint", text: "No commands in this session yet." }));
  } else {
    const pre = el("pre", { class: "code" });
    pre.textContent = entries
      .map((e) => {
        const when = new Date(e.at).toLocaleTimeString();
        return `[${when}] ${e.ok ? "ok" : "failed"} ${e.ms} ms\n${e.sql}`;
      })
      .join("\n\n");
    host.append(pre);
  }
  host.append(el("p", { class: "hint", text: statusMessage.textContent ?? "" }));
  modal({ title: "Session log", body: host, wide: true, buttons: [{ label: "Close" }] });
}

async function runSql(sql: string, db?: string, table?: string) {
  // Backend adalah satu-satunya sumber aturan konfirmasi; versi klien hanya dipakai
  // di mode pratinjau (tanpa backend).
  let reasons: string[];
  if (inTauri()) {
    try {
      const verdict = await api.classify(sql);
      reasons = verdict.requires_confirmation ? verdict.reasons : [];
    } catch {
      reasons = needsConfirmation(sql);
    }
  } else {
    reasons = needsConfirmation(sql);
  }
  if (reasons.length) {
    if (!(await confirmDialog("Confirm destructive statement", reasons.join("\n") + "\n\n" + sql, true))) return;
  }
  const targetDb = db ?? state.currentDb;
  // BLOCKER: jangan memakai tabel yang kebetulan dipilih di pohon. Tabel untuk edit
  // baris diambil grid dari metadata kolom hasil; di sini hanya menandai tabel yang
  // memang dibuka lewat openTable(db, table).
  const targetTable = table ?? "";
  if (targetTable) state.currentTable = targetTable;
  const started = performance.now();
  try {
    // SQL-09: lebih dari satu pernyataan dijalankan berurutan lewat run_script;
    // MySQL menolak beberapa pernyataan dalam satu eksekusi biasa.
    if (statementCount(sql) > 1) {
      const results = await api.runScript(sql, reasons.length > 0, editor.activeTab()?.id);
      const last = results[results.length - 1];
      if (last) {
        grid.setPage(1);
        grid.setResult(last);
        syncRowButtons();
        if (last) showTruncation(last);
      }
      toast(`${results.length} statements executed.`);
      setStatus(`${results.length} statements executed.`);
      statusExec.textContent = `Exec: ${(last?.elapsed_ms ?? 0) / 1000} sec`;
      return;
    }
    const rs = await api.runQuery(sql, 1, grid.getPageSize(), 20000, reasons.length > 0, editor.activeTab()?.id);
    grid.setPage(1);
    grid.setResult(rs);
    syncRowButtons();
    firstRow.value = "1";
    addEntry(state.connectionId || "no-connection", { sql, at: Date.now(), ok: true, ms: rs.elapsed_ms });
    const total = performance.now() - started;
    statusExec.textContent = `Exec: ${(rs.elapsed_ms / 1000).toFixed(3)} sec`;
    statusTotal.textContent = `Total: ${(total / 1000).toFixed(3)} sec`;
    statusRows.textContent = `${rs.rows.length} row(s)${rs.truncated ? " (truncated)" : ""}`;
    showTruncation(rs);
    setStatus("Query batch completed successfully");
    editor.markClean();
    renderResultTabs();
  } catch (e) {
    // S6: hasil lama tidak boleh tampak seperti hasil query yang baru gagal.
    grid.markStale("last query failed");
    hideTruncation();
    setStatus("Query failed.");
    statusRows.textContent = "0 row(s)";
    errorModal("Query failed", e);
  }
}

async function runCurrent(resetPage: boolean, page?: number) {
  if (!resetPage && page) {
    // Halaman berikutnya HARUS memakai SQL yang benar-benar dieksekusi grid,
    // bukan isi editor saat ini (yang bisa sudah berubah atau berisi skrip lain),
    // dan tidak boleh mengaku sudah dikonfirmasi.
    const executed = grid.currentSql().trim();
    if (!executed) return toast("No query to page through.", "err");
    try {
      const rs = await api.runQuery(executed, page, grid.getPageSize(), 20000, false, editor.activeTab()?.id);
      grid.setPage(page);
      grid.setResult(rs);
      syncRowButtons();
      showTruncation(rs);
      firstRow.value = String(page);
      setStatus(`page ${page} · ${rs.rows.length} rows`);
    } catch (e) {
      // S6: hasil lama tidak boleh tampak seperti hasil query yang baru gagal.
      grid.markStale("last query failed");
      hideTruncation();
      errorModal("Query failed", e);
    }
    return;
  }
  const sql = editor.activeSql().trim();
  if (!sql) return toast("Editor is empty.", "err");
  await runSql(sql);
}

/// Perkiraan jumlah baris tabel dari information_schema (murah, tidak membaca tabel).
async function tableRowEstimate(db: string, table: string): Promise<number | null> {
  const esc = (v: string) => v.replace(/'/g, "''");
  try {
    const rs = await api.runQuery(
      `SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${esc(db)}' AND TABLE_NAME = '${esc(table)}'`,
      1,
      1,
      10,
      true,
    );
    const cell = rs.rows[0]?.[0];
    if (!cell || cell.t === "null") return null;
    const n = Number(cellText(cell));
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

async function exportTable(db: string, table: string) {
  if (!db || !table) return toast("Select a table first.", "err");
  const bt = (v: string) => v.replace(/`/g, "``");
  // N27: ekspor memuat seluruh tabel (N18). Untuk tabel besar, beri tahu dulu
  // ukurannya sebelum seluruh isi dialirkan ke grid dan ke berkas.
  const approx = await tableRowEstimate(db, table);
  if (shouldWarnLargeExport(approx)) {
    const ok = await confirmDialog("Export a large table", largeExportMessage(db, table, approx as number), false);
    if (!ok) return;
  }
  // N18: tanpa LIMIT — ekspor harus memuat SELURUH tabel, bukan 20000 baris pertama.
  await runSql(`SELECT * FROM \`${bt(db)}\`.\`${bt(table)}\`;`, db, table);
  await exportCurrent();
}

/// Dialog "Add row": satu input per kolom hasil, lalu INSERT lewat backend.
/// N20: tipe nilai mengikuti metadata kolom, dan NULL dibedakan dari string kosong.
async function addRowDialog() {
  const columns = grid.columnMeta();
  if (!columns.length) {
    toast("Run a query on a single table first.", "err");
    return;
  }
  const db = grid.currentDatabase();
  const table = grid.currentTable();
  if (!table) {
    toast("This result is not from a single table, so rows cannot be inserted.", "err");
    return;
  }
  // N26: nullability dan default diambil dari metadata tabel. Tanpa itu semua
  // kolom tercentang NULL, termasuk kolom NOT NULL yang pasti ditolak server.
  let info: ColumnInfo[] = [];
  try {
    info = await api.columns(db, table);
  } catch {
    info = [];
  }
  const plans = planColumns(columns, info);
  const rows = new Map<string, { input: HTMLInputElement; isNull: HTMLInputElement; plan: ColumnPlan }>();
  const body = el("div", { class: "form" });
  for (const plan of plans) {
    const t = plan.typeName.toUpperCase();
    const numeric = /INT|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL|YEAR/.test(t);
    const input = el("input", { type: numeric ? "number" : "text", placeholder: numeric ? "number" : "text" }) as HTMLInputElement;
    const isNull = el("input", { type: "checkbox", "aria-label": `Set ${plan.name} to NULL` }) as HTMLInputElement;
    // kolom NOT NULL tidak pernah boleh NULL, jadi kotaknya dimatikan dan tidak dicentang
    isNull.disabled = plan.notNull;
    isNull.checked = plan.preselectNull;
    rows.set(plan.name, { input, isNull, plan });
    body.append(
      el("label", { class: "field" }, [
        el("span", { text: `${plan.name} (${plan.typeName})` }),
        input,
        el("span", { class: "hint", text: plan.hint }),
        isNull,
      ]),
    );
  }
  body.append(
    el("p", {
      class: "hint",
      text: "Leave the NULL box unticked to send a value; an empty text box sends an empty string, not NULL.",
    }),
  );
  modal({
    title: "Add row",
    wide: true,
    body,
    buttons: [
      { label: "Cancel" },
      {
        label: "Insert",
        primary: true,
        onClick: async () => {
          const values: [string, { t: string; v?: string | number }][] = [];
          for (const plan of plans) {
            const { input, isNull } = rows.get(plan.name)!;
            if (isNull.checked && !isNull.disabled) {
              values.push([plan.name, { t: "null" }]);
              continue;
            }
            const raw = input.value;
            if (plan.required && raw.trim() === "") {
              toast(`Column ${plan.name} is NOT NULL, so it needs a value.`, "err");
              return false;
            }
            if (plan.autoIncrement && raw.trim() === "") {
              // biarkan server memilih nilainya: kolom ini tidak dikirim
              continue;
            }
            const t = plan.typeName.toUpperCase();
            if (/INT|YEAR/.test(t) && raw.trim() !== "" && Number.isFinite(Number(raw))) {
              values.push([plan.name, { t: "int", v: Number(raw) }]);
            } else if (/DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL/.test(t) && raw.trim() !== "") {
              values.push([plan.name, { t: "text", v: raw }]);
            } else {
              // string kosong tetap dikirim sebagai teks kosong, bukan NULL
              values.push([plan.name, { t: "text", v: raw }]);
            }
          }
          await grid.insertRow(values as never);
          return true;
        },
      },
    ],
  });
}

async function exportCurrent() {
  const sql = grid.currentSql() || editor.activeSql();
  if (!sql.trim()) return toast("No results to export.", "err");
  const fmt = el("select", { "aria-label": "Export format" }) as HTMLSelectElement;
  for (const [v, l] of [
    ["csv", "CSV"],
    ["json", "JSON"],
    ["sql_insert", "SQL (INSERT)"],
  ])
    fmt.append(el("option", { value: v, text: l }) as HTMLOptionElement);
  modal({
    title: "Export results",
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Format" }), fmt]),
      el("p", { class: "hint", text: "The file is written straight from the query result (streaming)." }),
    ]),
    buttons: [
      { label: "Cancel" },
      {
        label: "Choose file & export",
        primary: true,
        onClick: async () => {
          const ext = fmt.value === "csv" ? "csv" : fmt.value === "json" ? "json" : "sql";
          if (fmt.value === "sql_insert" && !grid.currentTable()) {
            toast("SQL INSERT export needs a result from a single table. Run a table query first.", "err");
            return;
          }
          const path = await api.pickSavePath("Export results to", `result.${ext}`);
          if (!path) return;
          const opts = {
            format: fmt.value as "csv" | "json" | "sql_insert",
            database: grid.currentDatabase() || state.currentDb,
            // S9: tabel HARUS dari hasil query (satu tabel), bukan dari pohon objek.
            // Query bebas (join/ad-hoc) tidak punya tabel tunggal → ekspor INSERT ditolak backend.
            table: grid.currentTable(),
            sql,
            csv_header: true,
            batch_rows: 200,
          };
          try {
            let st;
            try {
              st = await api.exportQuery(path, opts, false);
            } catch (e) {
              if (!describeError(e).includes("already exists")) throw e;
              if (!(await confirmDialog("File already exists", `Overwrite ${path}?`, true))) return;
              st = await api.exportQuery(path, opts, true);
            }
            toast(`Export finished: ${st.rows} rows, ${(st.bytes / 1024).toFixed(1)} KB.`);
            setStatus(`Export finished: ${st.rows} rows.`);
          } catch (e) {
            errorModal("Export failed", e);
          }
        },
      },
    ],
  });
}

function historyDialog() {
  const host = el("div", { class: "rows" });
  const entries = listEntries(state.connectionId || "no-connection");
  if (!entries.length) host.append(el("p", { class: "hint", text: "No history for this connection yet." }));
  for (const e of entries) {
    const r = el("div", { class: "drow" });
    const btn = el("button", { type: "button", text: new Date(e.at).toLocaleString() });
    btn.onclick = () => {
      editor.setSql(e.sql);
      toast("SQL inserted into the active tab.");
    };
    r.append(
      btn,
      el("span", { class: "mono", text: e.sql.replace(/\s+/g, " ").slice(0, 80) }),
      el("span", { class: "hint", text: `${e.ms} ms` }),
    );
    host.append(r);
  }
  modal({
    title: "History",
    wide: true,
    body: host,
    buttons: [
      { label: "Close" },
      {
        label: "Clear history",
        onClick: async () => {
          if (!(await confirmDialog("Clear history", "Clear all history for this connection?", true))) return false;
          clearHistory(state.connectionId || "no-connection");
          toast("History cleared.");
          return true;
        },
      },
    ],
  });
}

async function about() {
  let info = { version: appVersion || "-", os: "-", data_dir: "-", config_path: "-" };
  try {
    info = await api.appInfo();
    appVersion = info.version;
    updateTitle();
  } catch {
    /* mode pratinjau */
  }
  modal({
    title: "About SQLsan",
    body: el("div", { class: "form" }, [
      el("p", { text: `SQLsan ${info.version} - MIT license` }),
      el("p", { class: "hint", text: `System: ${info.os}` }),
      el("p", { class: "hint", text: `Data: ${info.data_dir}` }),
      el("p", { class: "hint", text: `Config: ${info.config_path}` }),
      el("p", {
        class: "hint",
        text: "Layout follows the public reference in docs/ui-sqlyog-reference.md. No SQLyog branded assets are used.",
      }),
    ]),
    buttons: [{ label: "Close" }],
  });
}

// UI-12: splitter benar-benar bisa ditarik untuk mengubah tinggi panel hasil.
let draggingSplit = false;
splitter.addEventListener("pointerdown", (ev) => {
  draggingSplit = true;
  splitter.classList.add("dragging");
  try {
    splitter.setPointerCapture((ev as PointerEvent).pointerId);
  } catch {
    /* pointer capture tidak wajib */
  }
  ev.preventDefault();
});
window.addEventListener("pointermove", (ev) => {
  if (!draggingSplit) return;
  const rect = split.getBoundingClientRect();
  const height = Math.min(rect.height - 90, Math.max(90, rect.bottom - ev.clientY));
  bottomPane.style.height = `${height}px`;
  // S4: tinggi tampak berubah, jadi grid harus dirender ulang (render virtual
  // menghitung baris terlihat dari clientHeight).
  grid.redraw();
});
window.addEventListener("pointerup", () => {
  if (!draggingSplit) return;
  draggingSplit = false;
  splitter.classList.remove("dragging");
});

// S4: jendela diubah ukurannya -> grid digambar ulang.
window.addEventListener("resize", () => grid.redraw());

window.addEventListener("keydown", (ev) => {
  if (ev.key === "F9") {
    ev.preventDefault();
    void runCurrent(true);
  }
  // UI-13: pintasan filter pohon (dulu hanya tertulis di placeholder).
  if (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "b") {
    ev.preventDefault();
    filterInput.focus();
    filterInput.select();
  }
});

editor.setCompletions(completions);

void refreshConnections();

// Pemeriksaan pembaruan pertama menyusul beberapa detik setelah jendela siap.
autoUpdater.start();

// Versi aplikasi diambil sekali saat start supaya judul jendela benar sejak awal.
if (inTauri()) {
  void api
    .appInfo()
    .then((i) => {
      appVersion = i.version;
      updateTitle();
    })
    .catch(() => {
      /* biarkan judul tanpa versi kalau backend belum siap */
    });
}
renderConnTabs();
renderResultTabs();
// Satu tab query siap dipakai sejak start, supaya pengguna bisa langsung menulis SQL.
ensureEditorTab(editor);
renderQueryTabs();
syncReadOnlyCombo();
syncRowButtons();
updateTitle();
setStatus(inTauri() ? "Ready. Choose a connection to start." : "Preview mode without backend.");
// Argumen baris perintah: sambung langsung, atau isi dialog koneksi.
void startupFromCommandLine();
