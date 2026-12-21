// SQLsan - kerangka aplikasi. Tata letak mengikuti acuan SQLyog yang dicatat di
// docs/ui-sqlyog-reference.md: bilah judul, bilah menu, bilah alat + kombo database,
// tab koneksi, panel kiri (filter + pohon objek), panel kanan (tab Query di atas,
// tab hasil di bawah), bilah status berbagian.
import { listen } from "@tauri-apps/api/event";
import { api, inTauri, type ColumnInfo, type ConnectionConfig, type DatabaseInfo } from "./api";
import appIcon from "./assets/app-icon.png";
import { renderQueryTabStrip } from "./query-tabs";
import { initTheme } from "./theme";
import { initZoom } from "./zoom";
import { confirmDialog, describeError, el, errorModal, menuKeyboard, modal, placeMenu, promptDialog, toast } from "./dialogs";
import { applyDebugBarPref, createDebugBar, setDebugBarMounter } from "./debugbar";
import { isConnectionLost, setConnectionSettingsHandler, setSessionLogHandler } from "./errors";
import { withReconnectOnce } from "./reconnect";
import { loadLayout, saveLayout, type Layout } from "./layout";
import { buildFilteredQuery, duplicateColumns } from "./sqlfilter";
import { loadPrefs } from "./prefs";
import { lastQuery, listSaved, deleteSaved, saveQuery, setLastQuery } from "./saved-queries";
import { SqlEditor, ensureEditorTab } from "./editor";
import { createAutoUpdater } from "./features/auto-update";
import { createUpdaterControl } from "./features/updater";

/// Tab yang pembatalannya diminta pengguna. Server MySQL 8 tidak mengembalikan
/// galat saat kueri dibatalkan (hasilnya kosong tanpa pesan), jadi pembatalan
/// dicatat di sini dan hasilnya disebut "Query cancelled", bukan "finished".
const cancelRequested = new Set<string>();

function takeCancel(key: string | undefined): boolean {
  const k = key ?? "";
  if (!cancelRequested.has(k)) return false;
  cancelRequested.delete(k);
  return true;
}

// Modul dialog dimuat saat dipakai: startup hanya memuat shell + editor.
const adminMod = () => import("./features/admin");
const backupMod = () => import("./features/backup");
const designerMod = () => import("./features/designer");
const toolsMod = () => import("./features/tools");
const prefsMod = () => import("./features/preferences");

import { filterTree, renderTree, showDdl } from "./features/browse";
import { connectionDialog, emptyConnection, renderConnectionList, setLoadNotes } from "./features/connections";
import { formatSql, statementCount } from "./format";
import { ResultGrid, SINGLE_TABLE_INSERT } from "./grid";
import { addEntry, clearHistory, listEntries } from "./history";
import { cellText, needsConfirmation } from "./lib";
import { largeExportMessage, nullBoxState, planColumns, shouldWarnLargeExport, type ColumnPlan } from "./rowplan";
import { planStartup } from "./startup";
import { truncationInfo } from "./truncation";
import { charsetWarning } from "./server-charset";

import { warningLines, warningSummary } from "./warnings";
import { applyReadOnlyCombo, editAllowedFromCombo } from "./readonly-combo";
import { applyDatabaseSelection } from "./db-combo";

type State = {
  connections: ConnectionConfig[];
  databases: DatabaseInfo[];
  server: string;
  currentDb: string;
  /** Database yang dipakai sesi server tepat setelah connect (bawaan server).
   *  Dipakai saat USE gagal: kombo kembali ke sini, bukan ke nilai kosong. */
  sessionDb: string;
  currentTable: string;
  readOnly: boolean;
  /** Pilihan pengguna pada kombo Read-Only/Editable; koneksi read-only selalu menang. */
  editAllowed: boolean;
  connectionId: string;
  connectionName: string;
  connected: boolean;
};

/// Batas jendela, satu angka dengan tauri.conf.json (minWidth/minHeight).
const MIN_WINDOW_WIDTH = 900;
const MIN_WINDOW_HEIGHT = 620;

const state: State = {
  connections: [],
  databases: [],
  server: "",
  currentDb: "",
  sessionDb: "",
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
  star: icon('<path d="M8 2.2l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.5l4-.6z"/>'),
  replay: icon('<path d="M3.5 6.5h6.2a3.3 3.3 0 010 6.6H7"/><path d="M6 3.5L3 6.5l3 3"/>'),
  copy: icon('<rect x="5" y="5" width="8" height="9"/><path d="M11 5V2H3v9h2"/>'),
  filter: icon('<path d="M2 3h12l-4.6 5.4V13L6.6 11.5V8.4z"/>'),
  gear: icon('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.6v1.6M8 12.8v1.6M1.6 8h1.6M12.8 8h1.6M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1"/>'),
};

type IconName = keyof typeof icons;

/**
 * Tombol bilah alat. Hanya nama ikon dari konstanta yang diterima (markup tidak
 * pernah datang dari luar), dan setiap tombol punya title dan aria-label yang
 * sama. Aksi utama memakai label teks (Run, Stop, Export).
 */
function tbBtn(name: IconName, title: string, fn: (ev?: Event) => void | Promise<void>, label?: string) {
  const b = el("button", {
    type: "button",
    class: `tb-btn${label ? " tb-btn-labeled" : ""}`,
    title,
    "aria-label": title,
  });
  const ico = el("span", { class: "tb-ico" });
  ico.innerHTML = icons[name];
  b.append(ico);
  if (label) b.append(el("span", { class: "tb-text", text: label }));
  b.onclick = (ev) => void fn(ev);
  return b;
}

/** Satu kelompok ikon dengan label aksesibel; dipisah garis tipis di CSS. */
function tbGroup(name: string, items: HTMLElement[]): HTMLElement {
  return el("div", { class: "tb-group", role: "group", "aria-label": name }, [
    el("span", { class: "tb-group-label", text: name }),
    el("div", { class: "tb-row" }, items),
  ]);
}

// Penanda merek memakai ikon aplikasi yang sama dengan ikon jendela
// (src-tauri/icons), bukan karakter huruf: satu wajah untuk satu aplikasi.
const brandMark = el("img", { class: "brand-mark", src: appIcon, alt: "", width: "20", height: "20" });
const titleText = el("span", { class: "title", text: "SQLsan" });

// Unduhan dan pemasangan pembaruan berjalan sendiri di latar belakang. Tidak
// ada tombol pasang: pemasangan berjalan begitu unduhan siap dan keadaannya
// aman (tidak ada kueri berjalan, tidak ada isian belum disimpan).
let updaterControl: ReturnType<typeof createUpdaterControl> | null = null;
let announcedUpdate: string | null = null;
/** Tab dengan perubahan yang belum disimpan. Pemasangan menutup proses, jadi
 *  pekerjaan seperti itu harus disimpan dulu. */
function hasUnsavedTabs(): boolean {
  return editor.tabsList().some((t) => t.dirty);
}

const autoUpdater = createAutoUpdater({
  // Pemasangan menutup proses tanpa beforeunload; simpan susunan tab dulu.
  beforeInstall: () => persistTabs(),
  // Unduhan disimpan di folder data (backend) dan dipakai lagi pada pembukaan
  // berikutnya, dengan verifikasi tanda tangan ulang saat dibaca dari disk.
  cache: inTauri()
    ? {
        check: () => api.updateCheck(),
        fetch: () => api.updateFetch(),
        cached: () => api.updateCached(),
        install: (options) => api.updateInstallCached(options),
        discard: () => api.updateDiscard(),
      }
    : undefined,
  // Kegagalan pembaruan juga ditulis ke <data_dir>/logs/update.log lewat backend,
  // supaya laporan "pembaruan tidak pernah jalan" meninggalkan jejak yang bisa
  // diperiksa, bukan hanya baris console yang hilang saat jendela ditutup.
  logFailure: (message) => {
    if (inTauri()) void api.logUpdate(message).catch(() => {});
    else console.warn(`SQLsan: ${message}`);
  },
  isBusy: async () => {
    if (!inTauri()) return false;
    try {
      return await api.appBusy();
    } catch {
      // Tidak bisa dipastikan: pemasangan ditahan.
      return true;
    }
  },
  hasUnsavedInput: hasUnsavedTabs,
  // Jenis pemasangan dibaca dari biner oleh backend: MSI meminta izin Windows
  // (per-mesin), jadi pemasangannya menunggu aplikasi ditutup. NSIS tidak.
  installerKind: async () => {
    if (!inTauri()) return "unknown" as const;
    try {
      const kind = await api.updateInstallerKind();
      return kind === "msi" || kind === "nsis" ? kind : "unknown";
    } catch {
      return "unknown" as const;
    }
  },
  // Dua instance SQLsan bisa hidup bersamaan; klaim pemasangan lewat berkas
  // penanda di folder data supaya hanya satu yang menjalankan installer.
  claimInstall: (version) => (inTauri() ? api.updateInstallClaim(version) : Promise.resolve(true)),
  releaseInstall: () => (inTauri() ? api.updateInstallRelease() : Promise.resolve()),
  // Pemberitahuan singkat sebelum jendela hilang karena pemasangan.
  onNotice: (text) => toast(text, "ok", 4000),
  onState: (snapshot) => {
    updaterControl?.render(snapshot);
    if (snapshot.phase === "ready" && snapshot.version !== null && announcedUpdate !== snapshot.version) {
      announcedUpdate = snapshot.version;
      toast(
        snapshot.auto === "on-exit"
          ? `SQLsan ${snapshot.version} is downloaded and installs when you close SQLsan.`
          : `SQLsan ${snapshot.version} is downloaded and installs automatically.`,
      );
    }
    if (snapshot.phase === "blocked" && snapshot.version !== null) {
      toast(`SQLsan ${snapshot.version} could not be installed. The next version installs automatically.`, "warn");
    }
  },
});
updaterControl = createUpdaterControl(autoUpdater);

const titlebar = el("div", { class: "titlebar" }, [
  brandMark,
  titleText,
  el("div", { class: "titlebar-right" }, [updaterControl.element]),
]);

// Bilah judul di dalam jendela: seret dan klik-dua-kali, sama seperti bilah
// judul Windows. Dimuat hanya di dalam aplikasi; di peramban uji tidak ada
// jendela yang bisa diseret. Kontrol di dalam strip (tombol pembaruan, teks
// status) tidak ikut jadi bidang seret, jadi kliknya tetap sampai.
if (inTauri()) void import("./window-drag").then((m) => m.installWindowDrag(titlebar));

// UI-28: menu Favorites tidak pernah berisi apa pun, jadi dihapus.
const menuNames = ["File", "Edit", "Database", "Table", "Others", "Tools", "Window", "Help"];
const menubar = el("div", { class: "menubar" });
for (const name of menuNames) {
  const b = el("button", { type: "button", text: name });
  b.onclick = () => openMenu(name);
  menubar.append(b);
}

const dbCombo = el("select", { class: "db-combo", title: "Active database" }) as HTMLSelectElement;
/** Tooltip kombo database selalu menyebut nama penuh pilihan aktif: kombo
 *  memotong nama panjang, dan tanpa tooltip namanya tidak bisa dibaca utuh. */
function syncDbComboTitle() {
  const label = dbCombo.selectedOptions[0]?.text ?? "";
  dbCombo.title = label ? `Active database: ${label}` : "Active database";
}
dbCombo.onchange = () => {
  const previous = state.currentDb;
  const next = dbCombo.value;
  syncDbComboTitle();
  state.currentDb = next;
  state.currentTable = "";
  refreshTree(filterInput.value);
  updateTitle();
  // SQL-01: ganti database harus benar-benar menjalankan USE di sesi server.
  if (state.connected && inTauri()) void switchDatabase(next, previous);
};

/**
 * Pindah database di sesi server. Kalau USE gagal (database sudah dihapus, hak
 * dicabut), tampilan tidak boleh tetap mengaku di database itu: kombo, state,
 * dan judul dikembalikan ke database sebelumnya, dan galatnya ditampilkan.
 */
async function switchDatabase(next: string, previous: string): Promise<boolean> {
  try {
    await api.useDatabase(next);
    return true;
  } catch (e) {
    state.currentDb = previous;
    applyDatabaseSelection(dbCombo, previous);
  syncDbComboTitle();
    state.currentTable = "";
    refreshTree(filterInput.value);
    updateTitle();
    errorModal("Failed to switch database", e, {
      context: `The session is still on ${previous || "the server default database"}; queries without a database name run there.`,
    });
    return false;
  }
}

const toolbar = el("div", { class: "toolbar", role: "toolbar", "aria-label": "Main toolbar" });

const newConnBtn = tbBtn("connect", "New connection", () => connectionDialog(null, refreshConnections));
const runBtn = tbBtn("run", "Run the query in the active tab (F9)", () => runCurrent(true), "Run");
// Aksi utama aplikasi: satu-satunya tombol beraksen penuh di toolbar.
runBtn.classList.add("primary");
const stopBtn = tbBtn(
  "stop",
  "Stop the running query",
  async () => {
    const key = editor.activeTab()?.id ?? "";
    cancelRequested.add(key);
    stopBtn.disabled = true;
    try {
      await api.cancelQuery(editor.activeTab()?.id);
      // Permintaan pembatalan bukan hasil: server bisa butuh waktu menghentikan
      // kueri, jadi jangan mengaku sudah berhenti.
      setStatus("Cancelling… asked the server to stop the query; it may take a moment.");
      // Kalau server tidak menjawab, Stop tidak boleh mati selamanya: pengguna
      // harus bisa meminta batal lagi, bukan terjebak menunggu kueri yang tidak
      // berhenti.
      window.setTimeout(() => {
        if (!queryRunning) return;
        stopBtn.disabled = false;
        setStatus("Cancel requested. The server has not answered yet; press Stop again to ask again.");
      }, 5000);
    } catch (e) {
      cancelRequested.delete(key);
      stopBtn.disabled = false;
      setStatus("Cancel failed.");
      errorModal("Cannot cancel", e);
    }
  },
  "Stop",
);
/// Tombol yang hanya berguna saat ada kueri berjalan. Stop selalu aktif adalah
/// cacat keadaan: pengguna menekannya dan tidak terjadi apa pun.
let queryRunning = false;
/// Sedang mencoba menyambung: kueri, ekspor, dan batal tidak ada gunanya, dan
/// katalog keadaan meminta ketiganya nonaktif selama percobaan berjalan.
let connecting = false;

function setConnecting(active: boolean) {
  connecting = active;
  runBtn.disabled = active || queryRunning;
  stopBtn.disabled = active || !queryRunning;
  // Saat menyambung Export mati; ia hanya hidup lagi kalau kueri menghasilkan
  // baris (dinyalakan di jalur hasil kueri), bukan oleh sambungan.
  if (active) exportBtn.disabled = true;
}

/// Keadaan 1 katalog: tanpa koneksi tidak ada yang bisa dijalankan, dibatalkan,
/// atau diekspor. Tanpa ini Run dan Export tampak siap dipakai padahal tidak.
function setDisconnected(active: boolean) {
  if (!active) return;
  runBtn.disabled = true;
  stopBtn.disabled = true;
  exportBtn.disabled = true;
}

/// Keadaan 1 katalog dipasang di satu tempat: grid menyebut "Not connected",
/// bilah status "Not connected.", dan tombol yang tidak ada gunanya nonaktif.
/// Dipanggil setelah percobaan sambung otomatis selesai, bukan saat modul dimuat,
/// supaya sesi yang tersambung tidak tertimpa.
function showNotConnectedState() {
  grid.showNotice({
    title: "Not connected",
    body: "Choose a connection on the left, or create one. Rows appear here after you run a query.",
    status: "Not connected.",
    actionLabel: "New connection…",
    onAction: () => connectionDialog(null, refreshConnections),
  });
  setDisconnected(true);
  setStatus("Not connected.");
}

function setQueryRunning(running: boolean) {
  queryRunning = running;
  stopBtn.disabled = !running;
  runBtn.disabled = running || connecting;
}
setQueryRunning(false);

const formatBtn = tbBtn("format", "Format SQL in the active tab", () => {
  const sql = editor.activeSql();
  if (!sql.trim()) return toast("Editor is empty.", "err");
  editor.setSql(formatSql(sql));
});
const historyBtn = tbBtn("history", "Query history", () => historyDialog());
const savedBtn = tbBtn("star", "Saved queries for this connection", () => savedQueriesDialog());
const rerunBtn = tbBtn("replay", "Run the last query again", () => rerunLastQuery());
const designerBtn = tbBtn("table", "Table designer", () => {
  if (!state.currentDb) return toast("Select a database first.", "err");
  void designerMod().then((m) => m.designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree()));
});
const backupBtn = tbBtn("backup", "Backup (SQL dump)", () => void backupMod().then((m) => m.dumpDialog(state.databases)));
const restoreBtn = tbBtn("restore", "Run SQL file…", () =>
  void backupMod().then((m) => m.restoreDialog(() => refreshTree())),
);
const importBtn = tbBtn("import", "Import CSV", () => openImportCsv(state.databases, state.currentDb, state.currentTable));
const exportBtn = tbBtn("export", "Export the current result", () => exportCurrent(), "Export");
// Export butuh hasil, bukan hanya sambungan: sampai ada baris, tombolnya mati.
// Tanpa ini ia hidup sejak aplikasi dibuka dan menghasilkan berkas kosong.
exportBtn.disabled = true;
const usersBtn = tbBtn("user", "Users & privileges", () => void adminMod().then((m) => m.usersDialog()));
const processBtn = tbBtn("process", "Process list", () => void adminMod().then((m) => m.processListDialog()));
const variablesBtn = tbBtn("variable", "Server variables", () => void adminMod().then((m) => m.variablesDialog()));
const explainBtn = tbBtn("explain", "EXPLAIN & profiler", () => {
  const sql = editor.activeSql().trim();
  if (!sql) return toast("No SQL in the editor.", "err");
  void toolsMod().then((m) => m.explainDialog(sql));
});
const erdBtn = tbBtn("erd", "Diagram ER", () => {
  if (!state.currentDb) return toast("Select a database first.", "err");
  void toolsMod().then((m) => m.erdDialog(state.currentDb));
});
const refreshBtn = tbBtn("refresh", "Reload the database list", () => void refreshDatabases());
const aboutBtn = tbBtn("about", "About SQLsan", () => about());

const editConnBtn = tbBtn("gear", "Settings of the current connection", () => openCurrentConnectionSettings());
const copyBtn = tbBtn("copy", "Copy the selected rows as CSV, JSON, or SQL INSERT", (ev) =>
  openCopyMenu((ev?.currentTarget as HTMLElement) ?? copyBtn),
);

// Label kelompok ditulis kapital di sini (bukan lewat text-transform) supaya
// nama objek tidak pernah berubah hurufnya oleh CSS.
toolbar.append(
  tbGroup("CONNECTION", [newConnBtn, editConnBtn]),
  tbGroup("RUN", [runBtn, stopBtn]),
  tbGroup("QUERY", [formatBtn, historyBtn, savedBtn, rerunBtn]),
  tbGroup("TABLE", [designerBtn, backupBtn, restoreBtn, importBtn]),
  tbGroup("EXPORT", [exportBtn, copyBtn]),
  tbGroup("SERVER", [usersBtn, processBtn, variablesBtn]),
  tbGroup("ANALYSIS", [explainBtn, erdBtn]),
  el("div", { class: "tb-group tb-group-end" }, [dbCombo, refreshBtn, aboutBtn]),
);

const connTabs = el("div", { class: "conn-tabs" });
const connList = el("div", { class: "conn-list" });
const filterInput = el("input", {
  type: "search",
  // Sidebar bisa menyempit sampai 180 px: placeholder panjang terpotong di
  // ukuran itu, jadi teksnya pendek dan pintasannya pindah ke title.
  placeholder: "Search objects",
  title: "Search objects (Ctrl+Shift+B)",
  "aria-label": "Search objects",
}) as HTMLInputElement;
// Menyaring pohon yang sudah dirender, bukan membangun ulang: mengetik tidak
// boleh menutup database yang sedang dibuka.
filterInput.oninput = () => applyTreeFilter(filterInput.value);
const tree = el("div", { class: "tree", role: "tree" });
const sidebar = el("aside", { class: "sidebar" }, [
  connList,
  el("div", { class: "filter-row" }, [filterInput]),
  tree,
]);

const editor = new SqlEditor();
// Tombol Use as WHERE dibuat setelah grid, jadi pegangan ini dipakai handler grid.
let whereButtonEl: HTMLButtonElement | null = null;
function syncWhereButton() {
  if (whereButtonEl) whereButtonEl.disabled = !grid.canUseWhere();
}
const grid = new ResultGrid({
  // Keadaan Export diturunkan dari isi grid di satu tempat: hidup hanya kalau
  // ada baris hasil. Tanpa ini tiap jalur (galat, batal, 0 baris) harus ingat
  // mematikannya sendiri, dan jalur batal pernah lupa.
  onRowsChange: (count) => {
    exportBtn.disabled = count === 0 || queryRunning || connecting;
    const showPager = count > 0;
    fromNumLabel.style.display = showPager ? "" : "none";
    rowsNumLabel.style.display = showPager ? "" : "none";
  },
  onPage: (p) => void runCurrent(false, p),
  getEditable: () => !state.readOnly && state.editAllowed,
  onSelectionChange: () => syncDeleteButton(),
  keyColumns: (db, table) => api.keyColumns(db, table),
  onUseWhere: (clause) => applyWhereToEditor(clause),
  onLoadMore: () => void loadMoreRows(),
  onWidthsChanged: (widths) => saveLayout({ columnWidths: widths }),
  onFilterChange: () => syncWhereButton(),
  onRunRequest: () => void runCurrent(true),
});

const queryTabs = el("div", { class: "qtabs", role: "tablist", "aria-label": "Query tabs" });
const resultTabs = el("div", { class: "rtabs", role: "tablist", "aria-label": "Result panels" });
// Ln/Col pindah ke sudut panel editor (bilah status bawah dihapus).
const cursorChip = el("div", { class: "editor-status", text: "Ln 1, Col 1" });

const emptyNewTab = el("button", { type: "button", class: "empty-action", text: "New query tab" });
emptyNewTab.onclick = () => newQueryTab();
const editorEmpty = el("div", { class: "empty-state editor-empty" }, [
  el("strong", { text: "No query tab open" }),
  el("span", { text: "Create one to start typing SQL." }),
  emptyNewTab,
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
limitRowsToggle.onchange = async () => {
  if (!limitRowsToggle.checked) {
    // Tanpa batas baris, server diminta mengirim seluruh hasil. Itu bisa
    // menghabiskan memori untuk tabel besar, jadi minta persetujuan dulu.
    const ok = await confirmDialog(
      "Run without a row limit",
      "With the limit off, SQLsan asks the server for the whole result at once. On a large table that can take a long time and a lot of memory.\n\nKeep the limit and use Load 200 more instead?",
      true,
      "Run anyway",
    );
    if (!ok) {
      limitRowsToggle.checked = true;
      return;
    }
  }
  grid.setPageSize(limitRowsToggle.checked ? Math.max(1, Number(rowLimit.value) || 200) : 0);
  if (state.connected) void runCurrent(true);
};

// N18: hasil yang dipotong batas baris diberitahukan di bilah hasil, dengan
// tombol untuk menjelajah sisanya lewat paging.
const truncationNote = el("span", { class: "truncation-chip truncation-note" });
truncationNote.style.display = "none";

// Chip peringatan server: satu chip per hasil, diklik untuk melihat kode dan
// teks setiap peringatan. Tanpa ini GROUP_CONCAT yang dipotong tidak terlihat.
const warningChip = el("button", { type: "button", class: "truncation-chip warn-chip" });
warningChip.style.display = "none";
let warningList: string[] = [];
warningChip.onclick = () => {
  if (!warningList.length) return;
  modal({
    title: warningSummary(warningList.map((message, i) => ({ level: "", code: i, message }))),
    body: el("div", {}, [
      el("p", { class: "hint", text: "The server returned these warnings for the last statement." }),
      ...warningList.map((line) => el("p", { class: "err-detail", text: line })),
    ]),
    wide: true,
  });
};

function showWarnings(rs: { warnings?: { level: string; code: number; message: string }[] }) {
  warningList = warningLines(rs.warnings);
  const summary = warningSummary(rs.warnings);
  warningChip.textContent = summary;
  warningChip.title = warningList.join("\n");
  warningChip.style.display = summary ? "" : "none";
}

function hideWarnings() {
  warningList = [];
  warningChip.style.display = "none";
}
// Kalimat penuh untuk bilah lebar, label pendek saat bilah sempit (kalimat penuh
// tetap di tooltip). Satu elemen saja: tampil/tidaknya diputuskan di sini, bukan CSS.
let truncationMessage = "";
function truncationLabel(): string {
  if (!truncationMessage) return "";
  const mm = typeof window.matchMedia === "function" ? window.matchMedia : undefined;
  const narrow = typeof mm === "function" ? mm.call(window, "(max-width: 1100px)").matches : false;
  return narrow ? "Truncated" : truncationMessage;
}
/// Di tinggi rendah chip + tombol pindah ke bilah status supaya bilah alat tetap
/// satu baris dan baris data tidak habis.
function layoutTruncationBadge() {
  const statusBar = grid.root.querySelector(".grid-status");
  const low = window.innerHeight <= 560;
  if (low && statusBar) {
    if (truncationNote.parentElement !== statusBar) statusBar.append(truncationNote, pageResultsButton, warningChip);
  } else if (truncationNote.parentElement !== rtNoteGroup) {
    rtNoteGroup.append(truncationNote, pageResultsButton, warningChip);
  }
}

function refreshTruncationLabel() {
  if (!truncationMessage) return;
  truncationNote.textContent = truncationLabel();
}
window.addEventListener("resize", refreshTruncationLabel);
const pageResultsButton = el("button", { type: "button", class: "tb-btn page-results-btn", text: "Page results" }) as HTMLButtonElement;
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

function showTruncation(rs: { truncated: boolean; rows: unknown[]; pageable?: boolean }) {
  const info = truncationInfo(rs.truncated, rs.rows.length, rs.pageable === true);
  truncationMessage = info.message;
  truncationNote.textContent = truncationLabel();
  // Teks penuh tetap terbaca lewat tooltip saat bilah menyempitkannya.
  truncationNote.title = info.message;
  truncationNote.style.display = info.message ? "" : "none";
  pageResultsButton.style.display = info.canPage ? "" : "none";
  layoutTruncationBadge();
}

/// N18a: pemberitahuan dan tombolnya harus hilang begitu hasilnya bukan milik grid.
function hideTruncation() {
  hideWarnings();
  truncationMessage = "";
  truncationNote.style.display = "none";
  pageResultsButton.style.display = "none";
}

const deleteButton = tbBtn("trash", "Delete the selected rows", () => grid.deleteSelected());
const addRowButton = tbBtn("table", "Add a row to this table", () => void addRowDialog());
deleteButton.disabled = true;

const copyButton = tbBtn("copy", "Copy the selected rows", (ev?: Event) => {
  const btn = ev?.currentTarget as HTMLElement | undefined;
  openCopyMenu(btn ?? copyButton);
});
const whereButton = tbBtn("filter", "Write the active filters into the editor as WHERE", () => {
  const clause = grid.buildWhereClause();
  if (!clause) return toast("Set a filter or sort a column first.", "err");
  applyWhereToEditor(clause);
});
whereButtonEl = whereButton;
whereButton.disabled = true;

const rtNoteGroup = el("div", { class: "rt-group rt-note" });
// Kontrol halaman (From/Rows). Tampil hanya kalau grid punya baris: keadaan 0
// baris, galat, batal, dan tanpa koneksi tidak punya halaman yang bisa diatur,
// dan angka "1 / 200" di sana hanya menyesatkan.
const fromNumLabel = el("label", { class: "rt-num", title: "First row of the page" }, [
  el("span", { text: "From" }),
  firstRow,
]);
const rowsNumLabel = el("label", { class: "rt-num", title: "Rows per page" }, [
  el("span", { text: "Rows" }),
  rowLimit,
]);
const resultToolbar = el("div", { class: "result-toolbar" }, [
  el("div", { class: "rt-group" }, [
    tbBtn("refresh", "Run the query again", () => runCurrent(true), "Run again"),
    tbBtn("export", "Export the result to a file", () => exportCurrent(), "Export"),
    addRowButton,
    deleteButton,
    copyButton,
    whereButton,
  ]),
  rtNoteGroup,
  el("div", { class: "rt-group rt-end" }, [
    readOnlyCombo,
    limitRowsToggle,
    fromNumLabel,
    rowsNumLabel,
    tbBtn("explain", "EXPLAIN & profiler", () => void toolsMod().then((m) => m.explainDialog(editor.activeSql()))),
    tbBtn("sync", "Sync the data of this table", () =>
      state.currentTable
        ? void toolsMod().then((m) =>
            m.dataSyncDialog(state.currentTable as string, state.currentDb, state.connections, () => {
              // Baris di grid sudah berubah di server: pohon dan grid disegarkan.
              void refreshDatabases();
              void runCurrent(true);
            }),
          )
        : toast("Select a table in the left panel first.", "err"),
    ),
  ]),
]);

const topPane = el("div", { class: "pane pane-top" }, [queryTabs, editor.root, cursorChip]);
const bottomPane = el("div", { class: "pane pane-bottom" }, [resultTabs, resultToolbar, grid.root]);
const splitter = el("div", { class: "splitter", title: "Drag to resize the editor and results panes" });
const split = el("div", { class: "split" }, [topPane, splitter, bottomPane]);
const main = el("main", { class: "main" }, [split]);

// Tidak ada bilah status bawah: pesan singkat tampil di titlebar, jumlah baris
// di tab Hasil dan pager, Ln/Col di sudut editor.
const statusMessage = el("div", { class: "titlebar-status", text: "Ready." });
titlebar.insertBefore(statusMessage, titlebar.lastElementChild);

const debugBar = createDebugBar(() => [
  `scenario=${state.connected ? "table" : "startup"}`,
  `title=${titleText.textContent}`,
  `traceDb=${state.connected ? 1 : 0}`,
  `conn=${state.connectionId || "-"}`,
  `rows=${grid.rowCount()}`,
]);
const paintDebug = () => {
  if (debugBar) debugBar.textContent = [
    `scenario=${state.connected ? "table" : "startup"}`,
    `title=${titleText.textContent}`,
    `traceDb=${state.connected ? 1 : 0}`,
    `conn=${state.connectionId || "-"}`,
    `rows=${grid.rowCount()}`,
  ].join(" | ");
};

// Pegangan selebar 5 px untuk melebarkan panel kiri: nama database dan tabel
// yang panjang hanya terbaca utuh lewat tooltip kalau panelnya sempit.
const sideSplit = el("div", {
  class: "side-split",
  role: "separator",
  "aria-orientation": "vertical",
  "aria-label": "Resize the left panel",
  tabindex: "0",
  title: "Drag to resize the left panel",
});
{
  let startX = 0;
  let startW = 0;
  const clampWidth = (w: number) => {
    // Di jendela sempit panel kiri tidak boleh memakan lebih dari 120 px ruang
    // grid, jadi batas atasnya mengikuti lebar jendela.
    const max = window.innerWidth < 1000 ? 300 : 420;
    // Sama dengan min-width .sidebar: di bawah 200 px baris filter terpotong.
    return Math.max(200, Math.min(max, w));
  };
  sideSplit.addEventListener("pointerdown", (ev) => {
    startX = ev.clientX;
    startW = sidebar.getBoundingClientRect().width;
    sideSplit.setPointerCapture(ev.pointerId);
    sideSplit.classList.add("dragging");
  });
  sideSplit.addEventListener("pointermove", (ev) => {
    if (!sideSplit.hasPointerCapture(ev.pointerId)) return;
    const w = clampWidth(startW + (ev.clientX - startX));
    sidebar.style.width = `${w}px`;
    sidebar.style.flexBasis = `${w}px`;
  });
  const stopDrag = (ev: PointerEvent) => {
    if (sideSplit.hasPointerCapture(ev.pointerId)) sideSplit.releasePointerCapture(ev.pointerId);
    sideSplit.classList.remove("dragging");
  };
  sideSplit.addEventListener("pointerup", stopDrag);
  sideSplit.addEventListener("pointercancel", stopDrag);
  // Papan ketik: panah kiri/kanan menggeser pegangan.
  sideSplit.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    ev.preventDefault();
    const w = clampWidth(sidebar.getBoundingClientRect().width + (ev.key === "ArrowRight" ? 16 : -16));
    sidebar.style.width = `${w}px`;
    sidebar.style.flexBasis = `${w}px`;
  });
}
app.append(titlebar, menubar, toolbar, connTabs, el("div", { class: "body" }, [sidebar, sideSplit, main]));
if (debugBar) app.append(debugBar);
// Preferensi "Show debug bar" langsung berlaku tanpa menyalakan ulang aplikasi.
setDebugBarMounter((on) => {
  if (on && !debugBar) {
    const bar = createDebugBar(() => [
      `scenario=${state.connected ? "table" : "startup"}`,
      `title=${titleText.textContent}`,
      `traceDb=${state.connected ? 1 : 0}`,
      `conn=${state.connectionId || "-"}`,
      `rows=${grid.rowCount()}`,
    ]);
    if (bar) app.append(bar);
  } else if (!on) {
    document.querySelectorAll(".debugbar").forEach((n) => n.remove());
  }
});

function setStatus(text: string) {
  statusMessage.textContent = text;
  // Status dipotong elipsis kalau panjang; tooltip menjaga teks utuhnya terbaca.
  statusMessage.title = text;
}

/// Versi aplikasi dari backend (env CARGO_PKG_VERSION); satu-satunya sumber.
let appVersion = "";

function updateTitle() {
  const cfg = state.connections.find((c) => c.id === state.connectionId);
  const who = state.connected
    ? `${state.currentDb || "(server default)"} · ${cfg?.user ?? ""}@${cfg?.host ?? ""}:${cfg?.port ?? ""}`
    : "not connected";
  const ver = appVersion ? ` ${appVersion}` : "";
  titleText.textContent = `SQLsan${ver} · ${who}`;
  paintDebug();
}

function newQueryTab() {
  editor.addTab(`Query ${editor.tabsList().length + 1}`);
  renderQueryTabs();
}

// UI-11: semua tab editor tampil (dari tabsList), masing-masing bisa ditutup.
// Strukturnya ada di query-tabs.ts supaya bisa diuji tanpa aplikasi berjalan.
function renderQueryTabs() {
  const tabs = editor.tabsList();
  renderQueryTabStrip(
    queryTabs,
    tabs.map((t) => ({ id: t.id, title: t.title, dirty: t.dirty })),
    editor.activeTab()?.id ?? "",
    {
      activate: (id) => {
        editor.activate(id);
        renderQueryTabs();
      },
      close: (id) => {
        editor.closeTab(id);
        renderQueryTabs();
      },
      add: () => newQueryTab(),
      builder: () => void toolsMod().then((m) => m.builderDialog(state.databases, state.currentDb, (s) => editor.setSql(s))),
      designer: () => void designerMod().then((m) => m.designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree())),
    },
    appIcon,
  );
  editor.root.classList.toggle("is-empty", tabs.length === 0);
}

// UI-23: strip tab hasil benar-benar berfungsi (bukan tab mati).
function renderResultTabs() {
  resultTabs.innerHTML = "";
  const items: { num: string; label: string; title: string; count?: number; onClick?: () => void }[] = [
    { num: "1", label: "Result", title: "Query result grid", count: grid.rowCount() },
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
    if (it.count) t.append(el("span", { class: "rtab-count", text: String(it.count) }));
    t.onclick =
      it.onClick ??
      (() => {
        setStatus("Results are shown in the grid below.");
        // Fokus ikut pindah ke panel hasil: tanpa ini Tab berikutnya kembali ke
        // tempat yang tidak terduga dari sudut pandang pengguna papan ketik.
        grid.focus();
      });
    resultTabs.append(t);
  }
}

function renderConnTabs() {
  connTabs.innerHTML = "";
  const current = state.connections.find((c) => c.id === state.connectionId);
  const tab = el("div", {
    class: `conn-tab${state.connected ? " active" : ""}${current?.read_only ? " production" : ""}`,
  });
  // Label tab koneksi: satu baris dengan elipsis, dan nama penuh di title.
  // Tanpa ini, satu nama panjang melipat tab jadi tiga baris dan menambah
  // tinggi bilah tab 32 px.
  const connLabel = state.connected ? state.connectionName : "Not connected";
  tab.setAttribute("title", connLabel);
  tab.append(el("span", { class: "conn-tab-label", text: connLabel, title: connLabel }));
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
editor.onTabsChanged = () => {
  renderQueryTabs();
  persistTabs();
};
// Tab yang ditutup tidak boleh menahan koneksi servernya: satu tab memakai satu
// koneksi tetap selama hidupnya, jadi tutup tab berarti lepas koneksi itu.
editor.onTabClosed = (id) => void api.releaseTab(id);
// UI-22: Ln/Col dari kursor CodeMirror, bukan dari selection peramban.
editor.onCursor = (line, col) => {
  cursorChip.textContent = `Ln ${line}, Col ${col}`;
};

function openMenu(name: string) {
  document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
  const menu = el("div", { class: "ctxmenu", role: "menu" });
  const idx = menuNames.indexOf(name) + 1;
  const rect = (document.querySelector(`.menubar button:nth-child(${idx})`) as HTMLElement)?.getBoundingClientRect();
  const atX = rect ? rect.left : 4;
  const atY = rect ? rect.bottom : 4;
  const item = (label: string, fn: () => void) => {
    const b = el("button", { type: "button", role: "menuitem", text: label });
    b.onclick = () => {
      // Fokus kembali ke pembuka SEBELUM aksi berjalan: kalau aksi membuka
      // dialog, dialog mencatat pembuka menu sebagai pemilik fokus, sehingga
      // Escape mengembalikan fokus ke tombol menu - bukan ke item menu yang
      // sudah dihapus.
      document.querySelector<HTMLElement>(`.menubar button:nth-child(${idx})`)?.focus();
      menu.remove();
      fn();
    };
    menu.append(b);
  };
  if (name === "File") {
    item("New connection…", () => connectionDialog(null, refreshConnections));
    item("Connection settings…", () => openCurrentConnectionSettings());
    item("Disconnect", () => void disconnect());
  } else if (name === "Edit") {
    item("Format SQL", () => editor.setSql(formatSql(editor.activeSql())));
    item("Query history…", () => historyDialog());
    item("Saved queries…", () => savedQueriesDialog());
    item("Run the last query again", () => rerunLastQuery());
  } else if (name === "Database") {
    item("Create table…", () => void designerMod().then((m) => m.designTableDialog(state.currentDb, null, () => refreshTree())));
    item("Backup database…", () => void backupMod().then((m) => m.dumpDialog(state.databases)));
    item("Run script…", () => void backupMod().then((m) => m.restoreDialog(() => refreshTree())));
  } else if (name === "Table") {
    item("Table designer…", () => void designerMod().then((m) => m.designTableDialog(state.currentDb, state.currentTable || null, () => refreshTree())));
    item("Export table…", () => void exportTable(state.currentDb, state.currentTable));
    item("Import CSV…", () => openImportCsv(state.databases, state.currentDb, state.currentTable));
    item("Sync data of this table…", () =>
      state.currentTable
        ? void toolsMod().then((m) =>
            m.dataSyncDialog(state.currentTable, state.currentDb, state.connections, () => {
              void refreshDatabases();
              void runCurrent(true);
            }),
          )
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
    item(
      "Compare schema…",
      () =>
        void toolsMod().then((m) =>
          m.syncDialog(state.databases, state.connections, state.currentDb, () => {
            // Schema di server sudah berubah: pohon objek disegarkan.
            void refreshDatabases();
          }),
        ),
    );
    item("Scheduled backups…", () => void toolsMod().then((m) => m.scheduleDialog(state.connections, state.currentDb)));
    item("Preferences…", () => void prefsMod().then((m) => m.preferencesDialog()));
  } else if (name === "Window") {
    item("New query tab", () => newQueryTab());
  } else {
    // P2-11: perbedaan server dijelaskan di dalam aplikasi, di tempat pengguna
    // bisa menemukannya saat hasilnya membingungkan.
    item("Server notes (MariaDB vs MySQL)…", () =>
      void import("./server-notes").then((m) => m.serverNotesDialog()),
    );
    item("About SQLsan", () => about());
  }
  placeMenu(menu, atX, atY);
  const opener = document.querySelector<HTMLElement>(`.menubar button:nth-child(${idx})`);
  const close = () => {
    menu.remove();
    document.removeEventListener("click", close);
  };
  // Menu harus bisa dipakai tanpa tetikus: fokus masuk ke item pertama, panah
  // berpindah item, Escape menutup dan mengembalikan fokus ke tombol menu.
  menuKeyboard(menu, opener, close);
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
      if (!(await confirmDialog("Delete connection", `Delete connection "${c.name}"?`, true, "Delete connection"))) return;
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
/// `keepRows` dipakai saat koneksi putus: baris terakhir tetap di layar sebagai
/// konteks, tetapi ditandai basi, karena isinya bukan angka sekarang.
function clearConnectionView(keepRows = false) {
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
  if (!keepRows) grid.clear();
  hideTruncation();
  syncRowButtons();
  syncReadOnlyCombo();
  renderConnTabs();
  updateTitle();
}

/// Terapkan hasil sambungan ke seluruh tampilan. Dipakai `connect()` dan jalur
/// koneksi dari argumen baris perintah.
/** Peringatan charset terakhir yang sudah ditampilkan, supaya tidak berulang. */
let lastCharsetNote = "";

function applyConnected(
  res: {
    server: {
      version: string;
      flavor?: "my_sql" | "maria_db";
      charset?: string;
      ssh_fingerprint?: string | null;
    };
    databases: DatabaseInfo[];
  },
  id: string,
  cfg: ConnectionConfig | null,
  preferredDb = "",
) {
  state.databases = res.databases;
  state.server = res.server.version;
  // Charset bawaan server bukan utf8mb4: peringatkan sekali per sambungan,
  // karena tabel buatan skrip pengguna akan mewarisi charset itu.
  const charsetNote = charsetWarning(res.server.charset);
  if (charsetNote && charsetNote !== lastCharsetNote) {
    lastCharsetNote = charsetNote;
    toast(charsetNote, "err");
  }
  state.readOnly = cfg?.read_only ?? false;
  state.editAllowed = true;
  state.connectionId = id;
  state.connectionName = cfg?.name ?? "connection";
  state.connected = true;
  // Sambungan pertama lewat tunnel memakai kepercayaan-saat-pertama: pengguna
  // diberi tahu sidik jari host key yang baru dipercaya, bukan dibiarkan menebak.
  const fp = res.server.ssh_fingerprint;
  if (fp) toast(`SSH host key trusted: ${fp}. A changed key will be refused.`, "warn");
  dbCombo.innerHTML = "";
  for (const d of res.databases) dbCombo.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
  const firstUser = res.databases.find(
    (d) => !["information_schema", "performance_schema", "mysql", "sys"].includes(d.name),
  );
  // Sambung ulang memakai database yang sama; sambungan baru memakai database
  // pengguna pertama yang bukan skema sistem.
  state.currentDb =
    (preferredDb && res.databases.some((d) => d.name === preferredDb) ? preferredDb : "") ||
    firstUser?.name ||
    res.databases[0]?.name ||
    "";
  state.currentTable = "";
  // Sesi baru dimulai di database bawaan koneksi. Kalau USE ke database pilihan
  // gagal, inilah keadaan yang benar: kombo kembali ke sini, bukan ke nilai kosong.
  state.sessionDb = cfg?.default_database ?? "";
  applyDatabaseSelection(dbCombo, state.currentDb);
  syncDbComboTitle();
  refreshTree(filterInput.value);
  renderConnTabs();
  updateTitle();
  // Nama koneksi dan host disebut: dengan dua koneksi, versi saja tidak
  // memberi tahu server mana yang sedang dipakai.
  const flavor = res.server.flavor === "maria_db" ? "MariaDB" : "MySQL";
  setStatus(`Connected to ${state.connectionName || "this connection"} (${cfg?.host ?? "?"}) · ${flavor} ${res.server.version}`);
  ensureEditorTab(editor);
  syncReadOnlyCombo();
  renderQueryTabs();
  renderResultTabs();
  syncRowButtons();
  // Tata letak baru selesai berubah (pohon, tab, panel); hitung tinggi panel.
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(fitPanes);
  else fitPanes();
}

/// Koneksi dari argumen baris perintah (dipakai tombol "Open in SQLsan" di Larasan).
/// Tanpa --password-file, dialog koneksi dibuka dengan kolom yang sudah terisi,
/// bukan gagal diam-diam.
async function startupFromCommandLine(): Promise<boolean> {
  let req: Awaited<ReturnType<typeof api.startupRequest>> = null;
  try {
    req = await api.startupRequest();
  } catch {
    return false; // mode pratinjau atau backend lama
  }
  const plan = planStartup(req);
  if (plan.kind === "none") return false;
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
    return true;
  }
  setStatus("Connecting…");
  try {
    const res = await api.startupConnect();
    // peringatan dari backend (mis. izin berkas sandi) harus terlihat, bukan senyap
    if (res.warning) toast(res.warning, "err");
    const info = await api.sessionInfo();
    applyConnected(res, info?.connection.id ?? "cli", info?.connection ?? null);
    return true;
  } catch (e) {
    setStatus("Connection failed.");
    errorModal("Connection from the command line failed", e);
    return true; // jangan menimpa dengan sambung otomatis ke koneksi terakhir
  }
}

/// N23: satu-satunya jalan menyambung. Dipakai tombol koneksi DAN dialog simpan
/// koneksi, supaya seluruh state (readOnly, editAllowed, daftar database, kombo,
/// pohon objek, kombo Read-Only) selalu ikut disegarkan.
async function connect(id: string, opts: { quiet?: boolean; keepDatabase?: boolean } = {}): Promise<boolean> {
  const previousDb = opts.keepDatabase ? state.currentDb : "";
  // Keadaan 2 katalog: bilah status menyebut tujuan sambungan, bukan "Connecting…"
  // tanpa nama; dengan beberapa koneksi, nama itulah yang dibutuhkan pengguna.
  const target = state.connections.find((c) => c.id === id);
  if (!opts.quiet) setStatus(`Connecting to ${target?.name ?? "this connection"}…`);
  setConnecting(true);
  try {
    const res = await api.connect(id);
    applyConnected(res, id, state.connections.find((c) => c.id === id) ?? null, previousDb);
    saveLayout({ connectionId: id, database: state.currentDb }, true);
    if (previousDb && previousDb === state.currentDb && inTauri()) {
      // Sambung ulang: sesi baru harus memakai database yang sama seperti tadi.
      // Gagal di sini bukan diam-diam: sesi baru mulai di skema default server.
      void switchDatabase(state.currentDb, state.sessionDb);
    }
    setConnecting(false);
    return true;
  } catch (e) {
    // tampilan tidak boleh tetap terlihat "tersambung" padahal sesinya gagal.
    // Baris hasil terakhir dipertahankan (dan ditandai basi oleh pemanggil)
    // supaya konteks tidak hilang; yang dilepas hanya status sambungan.
    const cfg = state.connections.find((c) => c.id === id);
    clearConnectionView(grid.rowCount() > 0);
    setStatus("Connection failed.");
    if (!opts.quiet) {
      errorModal("Connection failed", e, {
        context: cfg ? `Trying ${cfg.name}: ${cfg.user}@${cfg.host}:${cfg.port}.` : "The connection could not be opened.",
        consequence: state.connected
          ? "The previous session is still open; queries keep running on it."
          : "No session is open now, so no query can run until a connection succeeds.",
        retry: () => void connect(id, opts),
      });
    }
    setConnecting(false);
    return false;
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
  showNotConnectedState();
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
  filterTree(tree, filter);
}

function refreshTree(filter = "") {
  renderTree(tree, state.databases.map((d) => d.name), {
    openTable: (db, table) => void openTable(db, table),
    showDdl: (db, name, kind) => void showDdl(db, name, kind),
    designTable: (db, table) => void designerMod().then((m) => m.designTableDialog(db, table, () => refreshTree())),
    newTable: (db) => void designerMod().then((m) => m.designTableDialog(db, null, () => refreshTree())),
    exportTable: (db, table) => void exportTable(db, table),
    importCsv: (db, table) => openImportCsv(state.databases, db, table),
  });
  applyTreeFilter(filter || filterInput.value);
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
  // Merah hanya untuk pernyataan yang benar-benar merusak; INSERT multi-baris
  // minta konfirmasi tetapi tidak menghapus apa pun.
  let danger = false;
  if (inTauri()) {
    try {
      const verdict = await api.classify(sql);
      reasons = verdict.requires_confirmation ? verdict.reasons : [];
      danger = verdict.destructive === true;
    } catch {
      reasons = needsConfirmation(sql);
      danger = reasons.length > 0;
    }
  } else {
    reasons = needsConfirmation(sql);
    danger = reasons.length > 0;
  }
  if (reasons.length) {
    if (!(await confirmDialog("Confirm statement", reasons.join("\n") + "\n\n" + sql, danger, "Run statement"))) return;
  }
  const targetDb = db ?? state.currentDb;
  // BLOCKER: jangan memakai tabel yang kebetulan dipilih di pohon. Tabel untuk edit
  // baris diambil grid dari metadata kolom hasil; di sini hanya menandai tabel yang
  // memang dibuka lewat openTable(db, table).
  const targetTable = table ?? "";
  if (targetTable) state.currentTable = targetTable;
  const started = performance.now();
  setQueryRunning(true);
  try {
    // SQL-09: lebih dari satu pernyataan dijalankan berurutan lewat run_script;
    // MySQL menolak beberapa pernyataan dalam satu eksekusi biasa.
    if (statementCount(sql) > 1) {
      const results = await withReconnect(() => api.runScript(sql, reasons.length > 0, editor.activeTab()?.id));
      const last = results[results.length - 1];
      if (last) {
        grid.setPage(1);
        grid.setResult(last);
        syncRowButtons();
        if (last) showTruncation(last);
        fitPanes();
      }
      toast(`${results.length} statements executed.`);
      setStatus(`${results.length} statements executed.`);
        return;
    }
    const rs = await withReconnect(() =>
      api.runQuery(sql, 1, grid.getPageSize(), 20000, reasons.length > 0, editor.activeTab()?.id),
    );
    grid.setPage(1);
    grid.setResult(rs);
    syncRowButtons();
    firstRow.value = "1";
    exportBtn.disabled = rs.rows.length === 0;
    const pageSize = grid.getPageSize();
    // Kueri yang membatasi barisnya sendiri tidak bisa ditambah lewat paging:
    // backend tidak menempelkan OFFSET saat SQL sudah punya LIMIT, jadi tombolnya
    // hanya akan mengambil ulang baris yang sama (duplikat).
    grid.setQueryLimit(rs.pageable !== true);
    grid.setLoadMore(pageSize > 0 && rs.rows.length >= pageSize && rs.pageable === true, `Load ${pageSize} more`);
    setLastQuery(state.connectionId || "no-connection", sql);
    addEntry(state.connectionId || "no-connection", { sql, at: Date.now(), ok: true, ms: rs.elapsed_ms });
    const total = performance.now() - started;
    if (takeCancel(editor.activeTab()?.id)) {
      hideTruncation();
      grid.showNotice({
        title: "Query cancelled.",
        body: "No rows are shown. The statement was stopped before it finished.",
        status: "Query cancelled.",
        actionLabel: "Run again",
        onAction: () => void runSql(sql, db, table),
      });
      setStatus("Query cancelled.");
      return;
    }
    setStatus(`Query finished in ${(total / 1000).toFixed(2)} s.`);
    showTruncation(rs);
    showWarnings(rs);
    // Panel hasil baru saja mendapat kepala kolom, bilah filter, dan chip
    // peringatan; tinggi tetapnya berubah, jadi anggaran panel dihitung ulang
    // supaya tiga baris data benar-benar muat.
    fitPanes();
    paintDebug();
    editor.markClean();
    renderResultTabs();
  } catch (e) {
    // Pembatalan punya jalurnya sendiri: tidak ada dialog galat, karena pengguna
    // sendiri yang meminta kueri berhenti. MariaDB mengembalikan galat 1317,
    // MySQL 8 tidak mengembalikan apa pun; keduanya harus berbunyi sama.
    if (takeCancel(editor.activeTab()?.id)) {
      hideTruncation();
      grid.showNotice({
        title: "Query cancelled.",
        body: "No rows are shown. The statement was stopped before it finished.",
        status: "Query cancelled.",
        actionLabel: "Run again",
        onAction: () => void runSql(sql, db, table),
      });
      setStatus("Query cancelled.");
      return;
    }
    // Koneksi putus berbeda dari kueri yang salah: baris lama DIPERTAHANKAN
    // tetapi ditandai basi, karena konteksnya masih berguna dan pengguna tidak
    // boleh membaca angka lama sebagai angka sekarang. Penandanya hilang hanya
    // setelah kueri baru berhasil (grid.setResult).
    if (isConnectionLost(e) && grid.rowCount() > 0) {
      exportBtn.disabled = true;
      grid.markRowsStale("Connection lost.");
      hideTruncation();
      setStatus("Connection lost.");
      errorModal("Connection lost", e, {
        context: "The connection dropped while this statement was running.",
        consequence:
          "The rows on screen come from the previous query. Reconnect and run the query again to get current rows.",
        retry: () => void runSql(sql, db, table),
        reconnect: () => void connect(state.connectionId || "", { keepDatabase: true }),
      });
      return;
    }
    // S6: hasil lama tidak boleh tampak seperti hasil query yang baru gagal.
    // Katalog keadaan 4: blok grid menyebut sebabnya, dan dialog galat yang
    // sudah muncul memuat tindakannya, jadi blok ini tanpa tombol.
    exportBtn.disabled = true;
    grid.showNotice({
      title: "Query failed. No rows are shown.",
      body: "The rows you saw before came from an earlier query and were cleared.",
      status: "Query failed.",
    });
    hideTruncation();
    setStatus("Query failed.");
    // Kalimat akibat diturunkan dari keadaan grid yang sebenarnya, bukan dari
    // asumsi: jalur lain bisa saja mempertahankan baris lama.
    const cleared = grid.rowCount() === 0;
    errorModal("Query failed", e, {
      context: "Running this statement failed.",
      consequence: cleared
        ? "The grid is empty now: nothing on screen comes from this statement."
        : "The rows still shown are from an earlier query, not from this one.",
      retry: () => void runSql(sql, db, table),
      // Koneksi terputus: tindakan yang paling dicari adalah menyambung lagi,
      // jadi tombol utama dialog ini "Reconnect", bukan pengaturan koneksi.
      reconnect: isConnectionLost(e) ? () => void connect(state.connectionId || "", { keepDatabase: true }) : undefined,
    });
    // Koneksi terputus dan sambung ulang gagal: keadaan ini punya tombolnya sendiri.
    if (isConnectionLost(e)) {
      grid.showNotice({
        title: "Connection lost. No rows are shown.",
        body: "The rows you saw before came from an earlier query and were cleared. Reconnect, then run the query again.",
        status: "Connection lost.",
        actionLabel: "Reconnect",
        onAction: () => {
          if (state.connectionId) void connect(state.connectionId, { keepDatabase: true });
        },
      });
      setStatus("Connection lost.");
    }
  } finally {
    setQueryRunning(false);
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
      const rs = await withReconnect(() =>
        api.runQuery(executed, page, grid.getPageSize(), 20000, false, editor.activeTab()?.id),
      );
      grid.setPage(page);
      grid.setResult(rs);
      syncRowButtons();
      showTruncation(rs);
    showWarnings(rs);
      firstRow.value = String(page);
      const size = grid.getPageSize();
      grid.setQueryLimit(rs.pageable !== true);
      grid.setLoadMore(size > 0 && rs.rows.length >= size && rs.pageable === true, `Load ${size} more`);
      setStatus(`page ${page} · ${rs.rows.length} rows`);
    } catch (e) {
      // S6: hasil lama tidak boleh tampak seperti hasil query yang baru gagal.
      grid.markPageFailed();
      hideTruncation();
      const cleared = grid.rowCount() === 0;
      errorModal("Query failed", e, {
        context: `Loading page ${page} failed.`,
        consequence: cleared
          ? "The grid is empty now: the rows from the previous page are gone."
          : "The rows still shown are from the previous page, not from this one.",
        retry: () => void runCurrent(false, page),
      });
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
    const ok = await confirmDialog("Export a large table", largeExportMessage(db, table, approx as number), false, "Export table");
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
    toast(SINGLE_TABLE_INSERT, "err");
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
    // Kotak yang mati tanpa alasan terlihat seperti kotak yang rusak: sebutkan
    // kenapa kolom ini tidak bisa NULL.
    if (plan.notNull) isNull.title = `${plan.name} is NOT NULL, so it cannot be set to NULL.`;
    isNull.checked = plan.preselectNull;
    // N28: saat NULL dicentang, kotak nilai dimatikan dan teksnya disimpan. Tanpa
    // ini teks tetap terlihat di kotak padahal yang dikirim NULL, dan pengguna
    // wajar mengira teksnya tersimpan.
    const syncNullBox = () => {
      const state = nullBoxState(isNull.checked, plan.notNull, input.disabled);
      if (state.disableInput) {
        input.dataset.stash = input.value;
        input.value = "";
        input.disabled = true;
        input.placeholder = "NULL";
      } else if (state.restoreInput) {
        input.disabled = false;
        input.value = input.dataset.stash ?? "";
        delete input.dataset.stash;
        input.placeholder = numeric ? "number" : "text";
      }
    };
    isNull.onchange = syncNullBox;
    syncNullBox();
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
      text: "Ticking NULL turns that column's value box off. Leave it unticked to send a value; an empty text box sends an empty string, not NULL.",
    }),
  );
  // Flag untuk tombol yang hanya tetap terbuka kalau aksinya gagal.
  let selesai = false;
  modal({
    title: "Add row",
    wide: true,
    body,
    buttons: [
      { label: "Cancel" },
      {
        label: "Insert",
        primary: true,
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: () => !selesai,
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
              return;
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
          selesai = true;
          return;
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
      el("p", {
        class: "hint",
        text:
          "The query runs again when you export, so the file reflects the data at that moment. " +
          "Without ORDER BY the rows may come out in a different order than in the grid, and rows changed since then are written as they are now. " +
          "The row count comes from that run.",
      }),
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
              if (!(await confirmDialog("File already exists", `Overwrite ${path}?`, true, "Overwrite file"))) return;
              st = await api.exportQuery(path, opts, true);
            }
            toast(`Export finished: ${st.rows} rows written by the export run, ${(st.bytes / 1024).toFixed(1)} KB.`);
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
  // Flag untuk tombol yang hanya tetap terbuka kalau aksinya gagal.
  let selesai = false;
  modal({
    title: "History",
    wide: true,
    body: host,
    buttons: [
      { label: "Close" },
      {
        label: "Clear history",
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: () => !selesai,
        onClick: async () => {
          if (!(await confirmDialog("Clear history", "Clear all history for this connection?", true, "Clear history"))) return;
          clearHistory(state.connectionId || "no-connection");
          toast("History cleared.");
          selesai = true;
          return;
            },
    },
    ],
  });
}

/// Tulis klausa filter ke editor: menambah ke SQL yang ada, atau menjadi isi
/// editor kalau masih kosong.
function applyWhereToEditor(clause: string) {
  const current = editor.activeSql();
  if (!current.trim()) {
    editor.setSql(`${clause};\n`);
    renderQueryTabs();
    persistTabs();
    toast("Filter written into the editor. Run it with F9.");
    return;
  }
  // Kolom hasil dengan nama kembar tanpa alias akan ditolak MySQL (1060) saat
  // dibungkus, jadi pengguna diberi tahu lebih dulu, bukan dibiarkan menebak.
  const dupes = duplicateColumns(grid.columnNames());
  if (dupes.length) {
    toast(
      `This result has more than one column named "${dupes[0]}". Give them different aliases (AS ...) in the query, run it again, then use the filter.`,
      "err",
      9000,
    );
    return;
  }
  // Bungkus kueri pengguna sebagai tabel turunan: WHERE di luar selalu berbicara
  // tentang kolom hasil, jadi alias dan nama kolom apa pun sah.
  const wrapped = buildFilteredQuery(current, clause);
  if (!wrapped.ok) {
    toast(wrapped.reason, "err", 9000);
    return;
  }
  editor.setSql(`${wrapped.sql}\n`);
  renderQueryTabs();
  persistTabs();
  toast("Filter written into the editor. Run it with F9.");
}

/// Menu salin: CSV, JSON, atau INSERT untuk baris yang dipilih.
function openCopyMenu(anchor: HTMLElement) {
  document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
  const menu = el("div", { class: "ctxmenu", role: "menu" });
  const rect = anchor.getBoundingClientRect();
  const atX = rect.left;
  const atY = rect.bottom + 2;
  const add = (label: string, fn: () => void) => {
    const b = el("button", { type: "button", role: "menuitem", text: label });
    b.onclick = () => {
      menu.remove();
      fn();
    };
    menu.append(b);
  };
  add("Copy as CSV", () => void grid.copyRows("csv"));
  add("Copy as JSON", () => void grid.copyRows("json"));
  add("Copy as SQL INSERT", () => void grid.copyRows("insert"));
  placeMenu(menu, atX, atY);
  const close = () => {
    menu.remove();
    document.removeEventListener("click", close);
  };
  menuKeyboard(menu, anchor, close);
  setTimeout(() => document.addEventListener("click", close), 0);
}

/// Ambil halaman berikutnya lalu tambahkan ke grid (bukan menggantinya).
async function loadMoreRows() {
  const sql = grid.currentSql().trim();
  const size = grid.getPageSize();
  if (!sql || size <= 0) return;
  const page = grid.pageNumber() + 1;
  // Jangan menyebut rentang nomor baris: halaman terakhir bisa berisi lebih sedikit.
  setStatus(`Loading the next ${size} rows…`);
  try {
    const rs = await withReconnect(() =>
      api.runQuery(sql, page, size, 20000, false, editor.activeTab()?.id),
    );
    grid.appendResult(rs);
    grid.setPage(page);
    grid.setQueryLimit(rs.pageable !== true);
    grid.setLoadMore(rs.rows.length >= size && rs.pageable === true, `Load ${size} more`);
    renderResultTabs();
    setStatus(`Showing ${grid.rowCount()} rows so far.`);
  } catch (e) {
    grid.setLoadMore(true, `Load ${size} more`);
    errorModal("Could not load more rows", e, { context: "The rows already shown are kept." });
  }
}

/// Jalankan ulang kueri terakhir pada koneksi ini.
function rerunLastQuery() {
  const sql = lastQuery(state.connectionId || "no-connection");
  if (!sql.trim()) return toast("No previous query for this connection yet.", "err");
  editor.setSql(sql);
  void runSql(sql);
}

/// Kueri tersimpan per koneksi.
function savedQueriesDialog() {
  const conn = state.connectionId || "no-connection";
  const list = el("div", { class: "rows" });
  const body = el("div", { class: "stack" }, [list]);
  const render = () => {
    list.innerHTML = "";
    const items = listSaved(conn);
    if (!items.length) {
      list.append(
        el("p", {
          class: "hint",
          text: "No saved queries for this connection yet. Write a query, then choose Save current query.",
        }),
      );
      return;
    }
    for (const q of items) {
      const row = el("div", { class: "drow" });
      const load = el("button", { type: "button", class: "link", text: q.name, title: `Load ${q.name} into the editor` });
      load.onclick = () => {
        editor.setSql(q.sql);
        toast(`Loaded ${q.name}.`);
      };
      const run = el("button", { type: "button", text: "Run", title: `Run ${q.name}` });
      run.onclick = () => {
        editor.setSql(q.sql);
        void runSql(q.sql);
      };
      const del = el("button", { type: "button", class: "icon", text: "✕", title: `Delete ${q.name}` });
      del.onclick = () => {
        deleteSaved(conn, q.name);
        render();
      };
      row.append(load, el("span", { class: "mono", text: q.sql.replace(/\s+/g, " ").slice(0, 90) }), run, del);
      list.append(row);
    }
  };
  render();
  modal({
    title: "Saved queries",
    wide: true,
    body,
    buttons: [
      { label: "Close" },
      {
        label: "Save current query",
        primary: true,
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: true,
        onClick: async () => {
          const sql = editor.activeSql().trim();
          if (!sql) {
            toast("The editor is empty.", "err");
            return;
          }
          const name = await promptDialog("Save query", "Name for this query", `Query ${listSaved(conn).length + 1}`);
          if (!name) return;
          saveQuery(conn, name.trim(), sql);
          render();
          toast(`Saved ${name}.`);
          return;
        },
      },
    ],
  });
}

function openImportCsv(databases: DatabaseInfo[], db?: string, table?: string) {
  void import("./features/csv-import").then((m) => m.importCsvDialog(databases, db, table));
}

/// Simpan isi tab editor dan tab aktif untuk sesi berikutnya.
function persistTabs() {
  const tabs = editor.tabsList();
  saveLayout({
    tabs: tabs.map((t) => ({ title: t.title, sql: t.view.state.doc.toString() })),
    activeTab: Math.max(0, tabs.findIndex((t) => t.id === editor.activeTab()?.id)),
  });
}

/// Jalankan aksi; kalau koneksi putus, sambung ulang sekali lalu ulangi.
/// Perilakunya ada di ./reconnect supaya bisa diuji tanpa memuat aplikasi.
async function withReconnect<T>(fn: () => Promise<T>): Promise<T> {
  return withReconnectOnce({
    run: fn,
    isLost: isConnectionLost,
    canReconnect: () => inTauri() && Boolean(state.connectionId),
    reconnect: () => connect(state.connectionId, { quiet: true }),
    onStatus: (message) => {
      setStatus(message);
      // Koneksi putus: baris yang masih tampil berasal dari kueri sebelumnya dan
      // tidak boleh dibaca sebagai angka sekarang. Penandanya dilepas hanya oleh
      // hasil kueri baru (grid.setResult), bukan oleh sambungan yang pulih.
      if (message.startsWith("Connection lost")) {
        grid.markRowsStale("Connection lost.");
      }
    },
  });
}


/// Dialog pengaturan untuk koneksi yang sedang dipakai (target tombol
/// "Open connection settings" di dialog galat).
function openCurrentConnectionSettings() {
  const current = state.connections.find((c) => c.id === state.connectionId) ?? null;
  connectionDialog(current, refreshConnections, {
    wasConnectedId: state.connectionId || undefined,
    reconnect: (id) => connect(id, { keepDatabase: true }),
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

/// Satu sumber anggaran tinggi panel: dipakai fitPanes dan splitter, bukan
/// angka-angka tersebar. CSS tidak punya lantai tinggi sendiri.
/// Lantai panel editor tumbuh bersama jendela, tanpa ambang yang melompat:
/// 120 px di jendela minimum, 34% ruang di jendela besar.
const EDITOR_MIN = 120;
const EDITOR_MAX = 260;
const EDITOR_SHARE = 0.34;
// Lantai panel hasil dihitung, bukan ditebak: tinggi tetap panel (strip tab, bilah
// alat, kepala kolom + baris filter, bilah status) ditambah baris data.
const RESULT_CHROME_FALLBACK = 184; // hasil ukur saat panel hasil belum ada di DOM
const MIN_DATA_ROWS = 3;

function rowHeight(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--row-h").trim();
  const px = parseFloat(raw);
  return Number.isFinite(px) && px > 0 ? px : 26;
}

/** Tinggi bagian panel hasil yang tidak ikut bergulir, diukur dari DOM. */
function resultChromeHeight(): number {
  // .grid-head sudah memuat baris filter, jadi jangan dijumlah dua kali.
  const parts = [".rtabs", ".result-toolbar", ".grid-head", ".grid-status"];
  let total = 0;
  for (const sel of parts) {
    const node = document.querySelector(sel) as HTMLElement | null;
    if (!node) continue;
    const h = node.getBoundingClientRect().height;
    if (h > 0) total += h;
  }
  return total > 0 ? total : RESULT_CHROME_FALLBACK;
}

function bottomMin(): number {
  // +4: garis panel dan pembulatan subpiksel, supaya baris ketiga tidak terpotong.
  return Math.round(resultChromeHeight() + MIN_DATA_ROWS * rowHeight() + 4);
}
const SPLITTER_H = 6;

/** Lantai panel editor untuk ruang yang tersedia; naik mulus, tanpa ambang. */
function editorMinFor(usable: number): number {
  return Math.max(EDITOR_MIN, Math.min(EDITOR_MAX, Math.round(usable * EDITOR_SHARE)));
}

function paneBudget(total: number, preferredBottom: number): { top: number; bottom: number } {
  const usable = Math.max(0, total - SPLITTER_H);
  const minBottom = bottomMin();
  const editorMin = editorMinFor(usable);
  // Panel hasil tidak boleh melebihi ruang yang menyisakan lantai editor.
  const maxBottom = Math.max(0, usable - editorMin);
  // Tanpa pilihan pengguna: 66% ruang untuk panel hasil, sisanya editor.
  const fallback = Math.round(usable * (1 - EDITOR_SHARE));
  let bottom = preferredBottom > 0 ? preferredBottom : fallback;
  // Hormati minimum panel hasil selama masih muat; kalau tidak muat, panel hasil
  // mendapat sisa ruang setelah lantai editor, bukan angka minimum yang bohong.
  bottom = Math.max(bottom, Math.min(minBottom, maxBottom));
  bottom = Math.min(bottom, maxBottom);
  return { top: usable - bottom, bottom };
}

/// Terapkan anggaran ke kedua panel dan minta CodeMirror mengukur ulang.
function applyPaneHeights(preferredBottom: number) {
  // total = ruang untuk dua panel saja: padding .split dan splitter dikurangi.
  const total = split.clientHeight - 12 - SPLITTER_H;
  if (total <= 0) return;
  const { top, bottom } = paneBudget(total, preferredBottom);
  topPane.style.height = `${top}px`;
  bottomPane.style.height = `${bottom}px`;
  const strip = queryTabs.getBoundingClientRect().height || 32;
  const hostH = Math.max(56, Math.round(top - strip - 6));
  editor.hostEl().style.height = `${hostH}px`;
  editor.measure();
  grid.redraw();
}

/// Tinggi panel dihitung ulang dari ukuran jendela: saat start, setelah susunan
/// dipulihkan, dan setiap jendela diubah ukurannya.
// Tinggi yang benar-benar dipilih pengguna (dari susunan tersimpan atau tarikan
// splitter). Bukan tinggi yang sedang tampil, karena itu berasal dari CSS.
let preferredBottom = loadLayout().splitHeight;

function fitPanes() {
  applyPaneHeights(preferredBottom);
}

let fitTimer: number | null = null;
window.addEventListener("resize", () => {
  if (fitTimer !== null) window.clearTimeout(fitTimer);
  fitTimer = window.setTimeout(() => {
    fitTimer = null;
    fitPanes();
  }, 120);
});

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
  // Klik menunjuk tinggi yang diinginkan; anggaran yang memutuskan batasnya.
  const desired = Math.round(rect.bottom - ev.clientY - 6);
  applyPaneHeights(desired);
});
window.addEventListener("pointerup", () => {
  if (!draggingSplit) return;
  draggingSplit = false;
  splitter.classList.remove("dragging");
  preferredBottom = Math.round(bottomPane.getBoundingClientRect().height);
  saveLayout({ splitHeight: preferredBottom }, true);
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

// Sambung otomatis ke koneksi terakhir, lalu kembalikan susunan kerja terakhir.
async function bootstrap() {
  await refreshConnections();
  // Argumen baris perintah (mis. "Open in SQLsan" dari Larasan) didahulukan:
  // sambung otomatis ke koneksi terakhir tidak boleh menimpanya.
  const fromCommandLine = await startupFromCommandLine();
  if (!fromCommandLine) {
    const layout = loadLayout();
    const prefs = loadPrefs();
    if (prefs.autoConnect && layout.connectionId && state.connections.some((c) => c.id === layout.connectionId)) {
      setStatus(`Connecting to ${state.connections.find((c) => c.id === layout.connectionId)?.name ?? "the last connection"}…`);
      const ok = await connect(layout.connectionId, { quiet: true });
      if (ok) {
        restoreLayout(layout);
        setStatus("Connected to the last connection. Esc or Window ▸ Disconnect to close it.");
      } else {
        setStatus("Could not reconnect to the last connection. Pick a connection on the left.");
      }
    }
    void restoreWindowSize(layout);
  }
  // Keadaan 1 katalog dipasang setelah semua percobaan sambung selesai, supaya
  // sesi yang berhasil tidak tertimpa "Not connected".
  if (!state.connected) showNotConnectedState();
  // Pengaturan yang diperbaiki saat memuat diberitahukan sekali, sebagai toast:
  // pengguna yang koneksinya tiba-tiba memakai port lain berhak tahu.
  if (inTauri()) {
    try {
      const notes = await api.loadNotes();
      setLoadNotes(notes);
      // Daftar koneksi digambar sebelum catatan ini ada, jadi digambar ulang
      // supaya ikon peringatan di barisnya muncul.
      if (notes.length > 0) await refreshConnections();
      if (notes.length > 0) {
        const shown = notes.slice(0, 3).join("; ");
        const rest = notes.length > 3 ? ` (+${notes.length - 3} more)` : "";
        toast(`Connection settings were repaired: ${shown}${rest}`, "warn");
      }
    } catch {
      // Catatan hanya keterangan; kegagalannya tidak boleh menghalangi start.
    }
  }
}

/// Kembalikan susunan kerja: database, tab, tinggi panel hasil, lebar kolom.
function restoreLayout(layout: Layout) {
  if (layout.database && state.databases.some((d) => d.name === layout.database)) {
    state.currentDb = layout.database;
    dbCombo.value = layout.database;
    if (inTauri()) void switchDatabase(layout.database, state.sessionDb);
  }
  if (layout.tabs.length) {
    for (const t of [...editor.tabsList()]) editor.closeTab(t.id);
    layout.tabs.forEach((t) => editor.addTab(t.title, t.sql));
    const active = editor.tabsList()[layout.activeTab];
    if (active) editor.activate(active.id);
    renderQueryTabs();
  }
  preferredBottom = layout.splitHeight;
  grid.setColumnWidths(layout.columnWidths);
  fitPanes();
  updateTitle();
}

/// Ukuran jendela terakhir. Kalau izin jendela tidak tersedia, ukuran bawaan
/// dipakai dan tidak ada yang gagal.
async function restoreWindowSize(layout: Layout) {
  if (!inTauri() || !layout.window) return;
  try {
    const { getCurrentWindow, LogicalSize } = await import("@tauri-apps/api/window");
    // Ukuran tersimpan bisa berasal dari monitor yang lebih besar: tanpa batas
    // ini jendela terbuka melewati tepi layar dan tombolnya tidak terjangkau.
    const availW = window.screen?.availWidth ?? 1280;
    const availH = window.screen?.availHeight ?? 800;
    // Angka yang sama dengan tauri.conf.json: satu batas, bukan dua. Sebelumnya
    // di sini 560 sedangkan jendela menetapkan 620, jadi ukuran yang diminta
    // bisa berada di rentang yang belum pernah diukur.
    const width = Math.max(MIN_WINDOW_WIDTH, Math.min(layout.window.width, availW - 40));
    const height = Math.max(MIN_WINDOW_HEIGHT, Math.min(layout.window.height, availH - 60));
    await getCurrentWindow().setSize(new LogicalSize(width, height));
  } catch {
    /* tanpa izin jendela: biarkan ukuran apa adanya */
  }
}

window.addEventListener("beforeunload", () => {
  persistTabs();
  saveLayout({ window: { width: window.innerWidth, height: window.innerHeight } }, true);
});

// Dialog galat memakai pembuka ini untuk tombol "Open connection settings".
setConnectionSettingsHandler(() => openCurrentConnectionSettings());
// Dialog galat menawarkan "Open log"; log sesi selalu ada di jendela ini.
setSessionLogHandler(() => sessionLogDialog());

void bootstrap();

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
/**
 * Penjagaan tutup jendela.
 *
 * Backend menahan CloseRequested dan meminta UI memutuskan. Kalau ada tab yang
 * belum tersimpan (penanda dirty), jendela tidak ditutup sebelum pengguna
 * memilih. Bawaannya AMAN: permintaan tutup dibatalkan lebih dulu, jadi Escape
 * atau klik di luar dialog berarti batal, bukan "tutup tanpa menyimpan".
 */
function guardWindowClose() {
  if (!inTauri()) return;
  void listen("close-requested", () => {
    void handleCloseRequest();
  });
}

/**
 * Tutup jendela, dengan satu kesempatan terakhir memasang pembaruan.
 *
 * Pemasangan MSI meminta izin Windows, dan jendela izin itu hanya bisa dijawab
 * kalau ada orang di depan layar. Saat aplikasi ditutup, orangnya ada di sana.
 * Kalau pemasangan tidak jadi berjalan (masih ada kueri atau tab belum
 * tersimpan), jendela tetap ditutup seperti biasa dan pembaruan dicoba lagi
 * pada pembukaan berikutnya.
 */
async function closeWindowNow(): Promise<void> {
  if (autoUpdater.willInstallOnExit()) {
    const outcome = await autoUpdater.installOnExit();
    if (outcome.ok) {
      // Di Windows proses sudah berakhir di dalam pemasangan; baris ini hanya
      // tercapai kalau pemasangan tidak menutup aplikasi.
      return;
    }
    if (outcome.reason === "failed") {
      toast("The update could not be installed. SQLsan will try again on the next release.", "warn");
    }
  }
  await api.closeWindow();
}

async function handleCloseRequest(): Promise<void> {
  // Batal dulu: apa pun yang terjadi setelah ini (Escape, klik overlay, galat),
  // jendela tetap terbuka. Hanya tombol tutup yang benar-benar menutup.
  try {
    await api.cancelClose();
  } catch {
    // Backend sudah tidak menunggu; lanjut saja.
  }
  const dirty = editor.tabsList().filter((t) => t.dirty);
  if (dirty.length === 0) {
    persistTabs();
    await closeWindowNow();
    return;
  }
  const names = dirty.map((t) => t.title).slice(0, 3).join(", ");
  const more = dirty.length > 3 ? ` and ${dirty.length - 3} more` : "";
  modal({
    title: dirty.length === 1 ? "1 tab has unsaved changes" : `${dirty.length} tabs have unsaved changes`,
    body: el("div", {}, [
      el("p", { class: "hint", text: `${names}${more}.` }),
      el("p", {
        class: "hint",
        text:
          "Saving here means keeping the SQL so the tab opens again next time. " +
          "Closing without saving discards what you typed in those tabs.",
      }),
    ]),
    buttons: [
      { label: "Cancel" },
      {
        label: "Close without saving",
        onClick: () => {
          void closeWindowNow();
        },
      },
      {
        label: "Save and close",
        primary: true,
        onClick: () => {
          persistTabs();
          void closeWindowNow();
        },
      },
    ],
  });
}

syncRowButtons();
updateTitle();
// Saat start tinggi jendela belum tentu terukur; hitung sekali setelah tata letak.
if (typeof requestAnimationFrame === "function") requestAnimationFrame(fitPanes);
else fitPanes();
// Jalan keluar Tab ditulis di bilah status saat editor mendapat fokus: Tab
// memasukkan indentasi (konvensi editor kode), jadi pengguna papan ketik harus
// tahu cara keluar tanpa mencoba-coba.
// Kalimatnya harus muat di jendela minimum 900 px: petunjuk yang terpotong
// elipsis lebih buruk daripada tidak ada.
editor.onFocusHint = () => setStatus("Tab indents. Escape then Tab leaves the editor.");
// Tab kotor tidak ditutup diam-diam: tiga pilihan yang sama dengan dialog tutup
// jendela, supaya satu kebiasaan berlaku di kedua tempat.
editor.onCloseDirtyTab = (title) =>
  new Promise<boolean>((resolve) => {
    let answered = false;
    const answer = (ok: boolean) => {
      if (answered) return;
      answered = true;
      resolve(ok);
    };
    modal({
      title: `Close "${title}"?`,
      body: el("p", {
        class: "hint",
        text: "This tab has changes that are not saved yet. Saving keeps its SQL so the tab opens again next time.",
      }),
      buttons: [
        { label: "Cancel", onClick: () => answer(false) },
        { label: "Close without saving", onClick: () => answer(true) },
        {
          label: "Save and close",
          primary: true,
          onClick: () => {
            persistTabs();
            answer(true);
          },
        },
      ],
    });
  });
guardWindowClose();
// Zoom aplikasi: batas jelas dan Ctrl+0 selalu kembali ke 100%.
initZoom();
setStatus(inTauri() ? "Not connected. Choose one on the left to start." : "Preview mode without backend.");
