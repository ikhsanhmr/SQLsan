// SQLsan - kerangka aplikasi. Tata letak mengikuti acuan SQLyog yang dicatat di
// docs/ui-sqlyog-reference.md: bilah judul, bilah menu, bilah alat + kombo database,
// tab koneksi, panel kiri (filter + pohon objek), panel kanan (tab Query di atas,
// tab hasil di bawah), bilah status berbagian.
import { api, inTauri, type ConnectionConfig, type DatabaseInfo } from "./api";
import { initTheme } from "./theme";
import { confirmDialog, el, errorModal, modal, toast } from "./dialogs";
import { SqlEditor, ensureEditorTab } from "./editor";
import { createUpdaterControl } from "./features/updater";

// Modul dialog dimuat saat dipakai: startup hanya memuat shell + editor.
const adminMod = () => import("./features/admin");
const backupMod = () => import("./features/backup");
const designerMod = () => import("./features/designer");
const toolsMod = () => import("./features/tools");
const prefsMod = () => import("./features/preferences");

import { renderTree, showDdl } from "./features/browse";
import { connectionDialog, renderConnectionList } from "./features/connections";
import { formatSql, statementCount } from "./format";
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
};

function tbBtn(path: string, title: string, fn: () => void | Promise<void>) {
  const b = el("button", { class: "tb-btn", title });
  b.innerHTML = path;
  b.onclick = () => void fn();
  return b;
}

const titleText = el("span", { text: "SQLsan" });
const titlebar = el("div", { class: "titlebar" }, [
  titleText,
  el("div", { class: "titlebar-right" }, [createUpdaterControl()]),
]);

const menuNames = ["File", "Edit", "Favorites", "Database", "Table", "Others", "Tools", "Window", "Help"];
const menubar = el("div", { class: "menubar" });
for (const name of menuNames) {
  const b = el("button", { text: name });
  b.onclick = () => openMenu(name);
  menubar.append(b);
}

const dbCombo = el("select", { class: "db-combo", title: "Active database" }) as HTMLSelectElement;
dbCombo.onchange = () => {
  state.currentDb = dbCombo.value;
  refreshTree();
  updateTitle();
  // SQL-01: ganti database harus benar-benar menjalankan USE di sesi server,
  // supaya query tanpa kualifikasi memakai database yang dipilih.
  if (state.connected && inTauri()) {
    void api.useDatabase(state.currentDb).catch((e) => errorModal("Failed to switch database", e));
  }
};

const toolbar = el("div", { class: "toolbar" }, [
  tbBtn(icons.connect, "New connection", () => connectionDialog(null, refreshConnections)),
  el("span", { class: "sep" }),
  tbBtn(icons.run, "Execute query (F9)", () => runCurrent(true)),
  tbBtn(icons.stop, "Cancel running query", async () => {
    try {
      await api.cancelQuery(editor.activeTab()?.id);
      setStatus("Cancel request sent.");
    } catch (e) {
      errorModal("Cannot cancel", e);
    }
  }),
  el("span", { class: "sep" }),
  tbBtn(icons.format, "Format SQL in the active tab", () => {
    const sql = editor.activeSql();
    if (!sql.trim()) return toast("Editor is empty.", "err");
    editor.setSql(formatSql(sql));
  }),
  tbBtn(icons.history, "Query history", () => historyDialog()),
  tbBtn(icons.export, "Export results", () => exportCurrent()),
  el("span", { class: "sep" }),
  tbBtn(icons.table, "Table designer", () => {
    if (!state.currentDb) return toast("Select a database first.", "err");
    void void designerMod().then((m) => m.designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree()));
  }),
  tbBtn(icons.backup, "Backup (SQL dump)", () => void backupMod().then((m) => m.dumpDialog(state.databases))),
  tbBtn(icons.restore, "Restore / execute script", () => void backupMod().then((m) => m.restoreDialog(() => refreshTree()))),
  tbBtn(icons.import, "Import CSV", () => void backupMod().then((m) => m.importCsvDialog(state.databases, state.currentDb, state.currentTable))),
  el("span", { class: "sep" }),
  tbBtn(icons.user, "Users & privileges", () => void adminMod().then((m) => m.usersDialog())),
  tbBtn(icons.process, "Process list", () => void adminMod().then((m) => m.processListDialog())),
  tbBtn(icons.variable, "Server variables", () => void adminMod().then((m) => m.variablesDialog())),
  el("span", { class: "sep" }),
  tbBtn(icons.explain, "EXPLAIN & profiler", () => {
    const sql = editor.activeSql().trim();
    if (!sql) return toast("No SQL in the editor.", "err");
    void void toolsMod().then((m) => m.explainDialog(sql));
  }),
  tbBtn(icons.builder, "Query builder", () => void toolsMod().then((m) => m.builderDialog(state.databases, state.currentDb, (s) => editor.setSql(s)))),
  tbBtn(icons.erd, "Diagram ER", () => {
    if (!state.currentDb) return toast("Select a database first.", "err");
    void void toolsMod().then((m) => m.erdDialog(state.currentDb));
  }),
  tbBtn(icons.sync, "Compare & sync schema/data", () => void toolsMod().then((m) => m.syncDialog(state.databases, state.connections, state.currentDb))),
  tbBtn(icons.clock, "Scheduled backups", () => void toolsMod().then((m) => m.scheduleDialog(state.connections, state.currentDb))),
  el("span", { class: "sep" }),
  dbCombo,
  tbBtn(icons.refresh, "Reload database list", () => void refreshDatabases()),
  tbBtn(icons.about, "About SQLsan", () => about()),
]);

const connTabs = el("div", { class: "conn-tabs" });
const connList = el("div", { class: "conn-list" });
const filterInput = el("input", { type: "text", placeholder: "Filter (Ctrl+Shift+B)" }) as HTMLInputElement;
filterInput.oninput = () => refreshTree(filterInput.value);
const tree = el("div", { class: "tree" });
const sidebar = el("aside", { class: "sidebar" }, [
  connList,
  el("div", { class: "filter-row" }, [el("span", { text: "Filter" }), filterInput]),
  tree,
]);

const editor = new SqlEditor();
ensureEditorTab(editor);
const grid = new ResultGrid({
  onPage: (p) => void runCurrent(false, p),
  getEditable: () => !state.readOnly,
  database: "",
  table: "",
  keyColumns: [],
});

const queryTabs = el("div", { class: "qtabs" });
const resultTabs = el("div", { class: "rtabs" });
const hintLine = el("div", {
  class: "hint-line",
  text: "Ctrl+Enter or F9: run query  ·  Ctrl+Space: autocomplete  ·  double-click a cell to edit (needs a primary key)",
});

const readOnlyCombo = el("select", { class: "combo", title: "Allow row editing?" }) as HTMLSelectElement;
for (const [v, l] of [["readonly", "Read-Only"], ["edit", "Editable"]])
  readOnlyCombo.append(el("option", { value: v, text: l }) as HTMLOptionElement);
// S5: kombo harus mengikuti setelan koneksi, dan koneksi read-only tidak boleh
// bisa "dibuat editable" dari toolbar.
function syncReadOnlyCombo() {
  const editOption = readOnlyCombo.querySelector('option[value="edit"]') as HTMLOptionElement | null;
  if (editOption) editOption.disabled = state.readOnly;
  readOnlyCombo.value = state.readOnly ? "readonly" : readOnlyCombo.value;
  readOnlyCombo.title = state.readOnly
    ? "This connection is read-only; editing is disabled in the connection settings."
    : "Allow row editing?";
  grid.setEditable(!state.readOnly && readOnlyCombo.value === "edit");
}

readOnlyCombo.onchange = () => {
  if (state.readOnly) {
    readOnlyCombo.value = "readonly";
    toast("This connection is read-only. Change it in the connection settings.", "err");
    return;
  }
  grid.setEditable(readOnlyCombo.value === "edit");
  setStatus(readOnlyCombo.value === "edit" ? "Grid is editable (primary key required)." : "Grid is read-only.");
};

const firstRow = el("input", { type: "number", class: "num", value: "1" }) as HTMLInputElement;
const rowLimit = el("input", { type: "number", class: "num", value: "200" }) as HTMLInputElement;
firstRow.onchange = () => void runCurrent(false, Math.max(1, Number(firstRow.value) || 1));
rowLimit.onchange = () => {
  grid.setPageSize(Math.max(1, Number(rowLimit.value) || 200));
  void runCurrent(true);
};

const limitRowsToggle = el("input", { type: "checkbox" }) as HTMLInputElement;
limitRowsToggle.checked = true;
limitRowsToggle.onchange = () => {
  grid.setPageSize(limitRowsToggle.checked ? Math.max(1, Number(rowLimit.value) || 200) : 0);
  if (state.currentDb || state.currentTable) void runCurrent(true);
};

const resultToolbar = el("div", { class: "result-toolbar" }, [
  tbBtn(icons.refresh, "Re-run query", () => runCurrent(true)),
  tbBtn(icons.export, "Export results", () => exportCurrent()),
  tbBtn(icons.table, "Delete selected rows", () => grid.deleteSelected()),
  el("span", { class: "sep" }),
  readOnlyCombo,
  limitRowsToggle,
  el("label", {}, [el("span", { text: "First row" }), firstRow]),
  el("label", {}, [el("span", { text: "of rows" }), rowLimit]),
  el("span", { class: "sep" }),
  tbBtn(icons.explain, "EXPLAIN & profiler", () => void toolsMod().then((m) => m.explainDialog(editor.activeSql()))),
  tbBtn(icons.sync, "Sync data of this table", () =>
    state.currentTable
        ? void toolsMod().then((m) => m.dataSyncDialog(state.currentTable as string, state.currentDb, state.connections))
        : toast("Select a table in the left panel first.", "err"),
  ),
]);

const topPane = el("div", { class: "pane pane-top" }, [queryTabs, hintLine, editor.root]);
const bottomPane = el("div", { class: "pane pane-bottom" }, [resultTabs, resultToolbar, grid.root]);
const main = el("main", { class: "main" }, [
  el("div", { class: "split" }, [topPane, el("div", { class: "splitter" }), bottomPane]),
]);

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

function renderQueryTabs() {
  queryTabs.innerHTML = "";
  const active = editor.activeTab();
  const mk = (label: string, isActive: boolean, fn?: () => void) => {
    const t = el("div", { class: `qtab${isActive ? " active" : ""}` });
    t.append(el("span", { class: "ico", text: "▤" }), el("span", { text: label }));
    if (fn) t.onclick = fn;
    return t;
  };
  const tabs = editor.tabsList();
  if (!tabs.length) {
    queryTabs.append(mk("Query", true));
  }
  for (const t of tabs) {
    queryTabs.append(mk(t.title, t.id === active?.id, () => editor.activate(t.id)));
  }
  queryTabs.append(mk("Query Builder", false, () => void toolsMod().then((m) => m.builderDialog(state.databases, state.currentDb, (s) => editor.setSql(s)))));
  queryTabs.append(
    mk("Schema Designer", false, () => void designerMod().then((m) => m.designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree()))),
  );
  const add = el("button", { class: "qtab-add", text: "＋", title: "New query tab" });
  add.onclick = () => {
    editor.addTab(`Query ${editor.tabsList().length + 1}`);
    renderQueryTabs();
  };
  queryTabs.append(add);
}

function renderResultTabs() {
  resultTabs.innerHTML = "";
  const items: [string, string, boolean][] = [
    ["1", "Result", true],
    ["2", "Profiler", true],
    ["3", "Messages", true],
    ["4", "Table Data", true],
    ["5", "History", true],
  ];
  for (const [num, label, enabled] of items) {
    const t = el("div", { class: `rtab${label === "Result" ? " active" : ""}${enabled ? "" : " disabled"}` });
    t.append(el("span", { class: "num", text: num }), el("span", { text: label }));
    if (label === "Profiler") t.onclick = () => void toolsMod().then((m) => m.explainDialog(editor.activeSql()));
    if (label === "History") t.onclick = () => historyDialog();
    if (label === "Table Data" && state.currentTable) t.onclick = () => void openTable(state.currentDb, state.currentTable);
    if (label === "Messages") t.onclick = () => sessionLogDialog();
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
  const x = el("button", { class: "x", text: "✕", title: "Disconnect" });
  x.onclick = async (ev) => {
    ev.stopPropagation();
    if (!state.connected) return;
    await api.disconnect();
    state.connected = false;
    state.databases = [];
    tree.innerHTML = "";
    dbCombo.innerHTML = "";
    renderConnTabs();
    updateTitle();
    setStatus("Disconnected.");
  };
  tab.append(x);
  tab.onclick = () => connectionDialog(current ?? null, refreshConnections);
  connTabs.append(tab);
  const add = el("button", { class: "conn-tab-add", text: "＋", title: "New connection" });
  add.onclick = () => connectionDialog(null, refreshConnections);
  connTabs.append(add);
}

editor.onRun = (sql) => void runSql(sql);
editor.onTabsChanged = () => renderQueryTabs();

function openMenu(name: string) {
  document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
  const menu = el("div", { class: "ctxmenu" });
  const idx = menuNames.indexOf(name) + 1;
  const rect = (document.querySelector(`.menubar button:nth-child(${idx})`) as HTMLElement)?.getBoundingClientRect();
  if (rect) {
    menu.style.left = `${rect.left}px`;
    menu.style.top = `${rect.bottom}px`;
  }
  const item = (label: string, fn: () => void) => {
    const b = el("button", { text: label });
    b.onclick = () => {
      menu.remove();
      fn();
    };
    menu.append(b);
  };
  if (name === "File") {
    item("New connection…", () => connectionDialog(null, refreshConnections));
    item("Disconnect", async () => {
      await api.disconnect();
      state.connected = false;
      renderConnTabs();
      updateTitle();
    });
  } else if (name === "Edit") {
    item("Format SQL", () => editor.setSql(formatSql(editor.activeSql())));
    item("Query history…", () => historyDialog());
  } else if (name === "Favorites") {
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
    item("New query tab", () => {
      editor.addTab(`Query ${editor.tabsList().length + 1}`);
      renderQueryTabs();
    });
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
    (c) => connectionDialog(c, refreshConnections),
    async (c) => {
      if (!(await confirmDialog("Delete connection", `Delete connection "${c.name}"?`, true))) return;
      await api.deleteConnection(c.id);
      toast("Connection deleted.");
      refreshConnections();
    },
  );
}

async function connect(id: string) {
  setStatus("Connecting…");
  try {
    const res = await api.connect(id);
    state.databases = res.databases;
    state.server = res.server.version;
    const cfg = state.connections.find((c) => c.id === id);
    state.readOnly = cfg?.read_only ?? false;
    state.connectionId = id;
    state.connectionName = cfg?.name ?? "connection";
    state.connected = true;
    dbCombo.innerHTML = "";
    for (const d of res.databases) dbCombo.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
    const firstUser = res.databases.find(
      (d) => !["information_schema", "performance_schema", "mysql", "sys"].includes(d.name),
    );
    state.currentDb = firstUser?.name ?? res.databases[0]?.name ?? "";
    dbCombo.value = state.currentDb;
    refreshTree();
    renderConnTabs();
    updateTitle();
    setStatus(`Connected to ${res.server.version}`);
    if (!editor.activeTab()) editor.addTab("Query 1");
    syncReadOnlyCombo();
    renderQueryTabs();
    renderResultTabs();
  } catch (e) {
    setStatus("Connection failed.");
    errorModal("Connection failed", e);
  }
}

async function refreshDatabases() {
  try {
    state.databases = await api.listDatabases();
    dbCombo.innerHTML = "";
    for (const d of state.databases) dbCombo.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
    dbCombo.value = state.currentDb;
    refreshTree();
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

function refreshTree(filter = "") {
  renderTree(tree, state.databases.map((d) => d.name), {
    openTable: (db, table) => void openTable(db, table),
    showDdl: (db, name, kind) => void showDdl(db, name, kind),
    designTable: (db, table) => void designerMod().then((m) => m.designTableDialog(db, table, () => refreshTree())),
    exportTable: (db, table) => void exportTable(db, table),
    importCsv: (db, table) => void backupMod().then((m) => m.importCsvDialog(state.databases, db, table)),
  });
  if (filter.trim()) {
    const q = filter.toLowerCase();
    for (const row of Array.from(tree.querySelectorAll(".tree-row.db"))) {
      const name = (row.textContent ?? "").toLowerCase();
      (row as HTMLElement).style.display = name.includes(q) ? "flex" : "none";
    }
  }
}

async function openTable(db: string, table: string) {
  state.currentDb = db;
  state.currentTable = table;
  dbCombo.value = db;
  updateTitle();
  editor.addTab(table, `SELECT * FROM \`${db}\`.\`${table}\` LIMIT 200;`);
  renderQueryTabs();
  await runSql(`SELECT * FROM \`${db}\`.\`${table}\` LIMIT 200;`, db, table);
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
  // BLOCKER: jangan memakai tabel yang kebetulan dipilih di pohon. Edit baris hanya
  // boleh aktif kalau grid dibuka lewat openTable(db, table) untuk tabel itu.
  const targetTable = table ?? "";
  const started = performance.now();
  try {
    // SQL-09: lebih dari satu pernyataan dijalankan berurutan lewat run_script;
    // MySQL menolak beberapa pernyataan dalam satu eksekusi biasa.
    if (statementCount(sql) > 1) {
      const results = await api.runScript(sql, reasons.length > 0, editor.activeTab()?.id);
      const last = results[results.length - 1];
      if (last) {
        grid.setHandlers({
          onPage: (p) => void runCurrent(false, p),
          getEditable: () => false,
          database: targetDb,
          table: "",
          keyColumns: [],
        });
        grid.setPage(1);
        grid.setResult(last);
      }
      toast(`${results.length} statements executed.`);
      setStatus(`${results.length} statements executed.`);
      statusExec.textContent = `Exec: ${(last?.elapsed_ms ?? 0) / 1000} sec`;
      return;
    }
    const rs = await api.runQuery(sql, 1, grid.getPageSize(), 20000, reasons.length > 0, editor.activeTab()?.id);
    const keys = targetTable && targetDb ? await api.keyColumns(targetDb, targetTable) : [];
    grid.setHandlers({
      onPage: (p) => void runCurrent(false, p),
      getEditable: () => !state.readOnly,
      database: targetDb,
      table: targetTable,
      keyColumns: keys,
    });
    grid.setPage(1);
    grid.setResult(rs);
    firstRow.value = "1";
    addEntry(state.connectionId || "no-connection", { sql, at: Date.now(), ok: true, ms: rs.elapsed_ms });
    const total = performance.now() - started;
    statusExec.textContent = `Exec: ${(rs.elapsed_ms / 1000).toFixed(3)} sec`;
    statusTotal.textContent = `Total: ${(total / 1000).toFixed(3)} sec`;
    statusRows.textContent = `${rs.rows.length} row(s)${rs.truncated ? " (dipotong)" : ""}`;
    setStatus("Query batch completed successfully");
    renderResultTabs();
  } catch (e) {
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
      firstRow.value = String(page);
      setStatus(`page ${page} · ${rs.rows.length} rows`);
    } catch (e) {
      errorModal("Query failed", e);
    }
    return;
  }
  const sql = editor.activeSql().trim();
  if (!sql) return toast("Editor is empty.", "err");
  await runSql(sql);
}

async function exportTable(db: string, table: string) {
  if (!db || !table) return toast("Select a table first.", "err");
  await runSql(`SELECT * FROM \`${db}\`.\`${table}\` LIMIT 20000;`, db, table);
  await exportCurrent();
}

async function exportCurrent() {
  const sql = grid.currentSql() || editor.activeSql();
  if (!sql.trim()) return toast("No results to export.", "err");
  const fmt = el("select") as HTMLSelectElement;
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
          const { save } = await import("@tauri-apps/plugin-dialog");
          const ext = fmt.value === "csv" ? "csv" : fmt.value === "json" ? "json" : "sql";
          const path = await save({ defaultPath: `result.${ext}` });
          if (!path) return;
          const opts = {
            format: fmt.value as "csv" | "json" | "sql_insert",
            database: grid.currentDatabase(),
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
              if (!String(e).includes("already exists")) throw e;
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
    const btn = el("button", { text: new Date(e.at).toLocaleString("id-ID") });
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
  let info = { version: "-", os: "-", data_dir: "-", config_path: "-" };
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

document.addEventListener("selectionchange", () => {
  const sel = window.getSelection();
  if (!sel || !sel.anchorNode) return;
  const hostEl = (sel.anchorNode.nodeType === 1 ? (sel.anchorNode as HTMLElement) : sel.anchorNode.parentElement)?.closest(
    ".cm-content",
  );
  if (!hostEl) return;
  const text = hostEl.textContent ?? "";
  const before = text.slice(0, sel.anchorOffset);
  const line = before.split("\n").length;
  const col = sel.anchorOffset - before.lastIndexOf("\n");
  statusCursor.textContent = `Ln ${line}, Col ${col}`;
});

window.addEventListener("keydown", (ev) => {
  if (ev.key === "F9") {
    ev.preventDefault();
    void runCurrent(true);
  }
  if (ev.key === "Delete" && document.activeElement?.classList.contains("grid-cell")) void grid.deleteSelected();
});

editor.setCompletions(completions);

void refreshConnections();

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
renderQueryTabs();
updateTitle();
setStatus(inTauri() ? "Ready. Choose a connection to start." : "Preview mode without backend.");
