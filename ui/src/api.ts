// Jembatan ke backend Rust (perintah Tauri). Semua aksi UI lewat sini.
import { invoke } from "@tauri-apps/api/core";

export type SslMode = "disabled" | "preferred" | "required" | "verify_ca" | "verify_identity";

export type SshConfig = {
  host: string;
  port: number;
  user: string;
  /// "key" (bawaan) atau "password". Password-nya sendiri disimpan di Credential
  /// Manager, bukan di berkas koneksi.
  auth?: "key" | "password";
  private_key_path: string;
  remote_host: string;
  remote_port: number;
  local_port: number;
};

export type StartupRequest = {
  host: string;
  port: number;
  user: string;
  database: string | null;
  has_password: boolean;
};

export type ConnectionConfig = {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  default_database: string;
  ssl_mode: SslMode;
  ssl_ca_path: string | null;
  read_only: boolean;
  ssh: SshConfig | null;
  connect_timeout_secs: number;
};

export type ServerInfo = {
  version: string;
  flavor: "my_sql" | "maria_db";
  comment: string;
  lower_case_table_names: number;
  charset: string;
  effective_host: string;
  effective_port: number;
  /// Sidik jari SHA256 host key SSH yang dipercaya (hanya lewat tunnel).
  ssh_fingerprint?: string | null;
};

export type DatabaseInfo = {
  name: string;
  charset: string;
  collation: string;
  table_count: number;
  size_mb: number;
};

export type ObjectInfo = {
  name: string;
  kind: "table" | "view" | "procedure" | "function" | "trigger" | "event";
  engine: string | null;
  row_estimate: number | null;
  size_mb: number | null;
  comment: string;
};

export type DatabaseObjects = {
  tables: ObjectInfo[];
  views: ObjectInfo[];
  procedures: ObjectInfo[];
  functions: ObjectInfo[];
  triggers: ObjectInfo[];
  events: ObjectInfo[];
};

export type ColumnInfo = {
  name: string;
  data_type: string;
  column_type: string;
  nullable: boolean;
  default: string | null;
  extra: string;
  key: string;
  charset: string | null;
  collation: string | null;
  comment: string;
  position: number;
};

export type IndexInfo = { name: string; unique: boolean; columns: string[]; index_type: string };
export type ForeignKeyInfo = {
  name: string;
  columns: string[];
  ref_table: string;
  ref_columns: string[];
  on_update: string;
  on_delete: string;
};

export type ResultSet = {
  columns: {
    name: string;
    type_name: string;
    /// Tipe persis dari server. Untuk hasil ekspresi, type_name adalah keluarga
    /// tipenya (number/text/...), dan tipe aslinya ada di sini untuk tooltip.
    server_type?: string;
    nullable: boolean;
    table: string;
    org_table: string;
  }[];
  rows: import("./lib").Cell[][];
  rows_affected: number;
  last_insert_id: number;
  elapsed_ms: number;
  truncated: boolean;
  /** Backend bisa memaginasi kueri ini; UI tidak menghitung ulang aturannya. */
  pageable?: boolean;
  sql: string;
  database: string;
  /** Peringatan server untuk pernyataan ini (mis. GROUP_CONCAT dipotong). */
  warnings?: import("./warnings").ServerWarning[];
};

export type RowEdit = {
  database: string;
  table: string;
  kind: "insert" | "update" | "delete";
  key: [string, import("./lib").Cell][];
  values: [string, import("./lib").Cell][];
};

export type TableDesign = {
  database: string;
  renames?: { from: string; to: string }[];
  name: string;
  columns: {
    name: string;
    data_type: string;
    nullable: boolean;
    default: string | null;
    auto_increment: boolean;
    comment: string;
    charset: string | null;
    collation: string | null;
  }[];
  indexes: { name: string; columns: string[]; kind: "primary" | "unique" | "index" | "full_text" }[];
  foreign_keys: {
    name: string;
    columns: string[];
    ref_table: string;
    ref_columns: string[];
    on_update: string;
    on_delete: string;
  }[];
  engine: string;
  charset: string;
  /** Collation tabel; dipatok supaya skrip yang sama berperilaku sama di kedua server. */
  collation?: string;
  comment: string;
};

export type ExportOptions = {
  format: "csv" | "json" | "sql_insert";
  database: string;
  table: string;
  sql: string;
  csv_header: boolean;
  batch_rows: number;
};

export type DumpOptions = {
  database: string;
  tables: string[];
  include_create: boolean;
  include_data: boolean;
  include_triggers: boolean;
  row_batch: number;
};

export type QuerySpec = {
  database: string;
  table: string;
  columns: string[];
  distinct: boolean;
  filters: { column: string; op: string; value: string; value2: string; raw: boolean }[];
  joins: { table: string; left_column: string; right_column: string; kind: "inner" | "left" }[];
  order: { column: string; descending: boolean }[];
  limit: number | null;
  offset: number | null;
};

export type BackupJob = {
  id: string;
  name: string;
  connection_id: string;
  connection_name: string;
  database: string;
  output_dir: string;
  every_minutes: number;
  enabled: boolean;
  include_data: boolean;
  last_run: string | null;
  last_result: string | null;
  last_success: string | null;
  keep: number;
  /** False: folder tujuan perlu dipilih ulang lewat dialog sebelum jadwal jalan. */
  folder_approved?: boolean;
};

export type SchemaDiff = {
  source_db: string;
  target_db: string;
  tables: {
    table: string;
    only_in_source: boolean;
    only_in_target: boolean;
    column_changes: string[];
    index_changes: string[];
    fk_changes: string[];
  }[];
};

export type DataDiff = {
  table: string;
  key_columns: string[];
  only_in_source: string[];
  only_in_target: string[];
  different: string[];
  rows_compared: number;
  truncated: boolean;
  /** Batas baris per sisi yang dipakai backend. */
  limit: number;
  script: string;
};

/** True bila aplikasi dijalankan di dalam Tauri (bukan sekadar vite dev). */
export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!inTauri()) {
    throw new Error(
      "The SQLsan backend is not attached. Run the desktop app (tauri dev / installer), not a plain browser page.",
    );
  }
  return (await invoke(cmd, args ?? {})) as T;
}

export const api = {
  // koneksi
  listConnections: () => call<ConnectionConfig[]>("app_list_connections"),
  saveConnection: (cfg: ConnectionConfig, password: string | null) =>
    call<string>("app_save_connection", { cfg, password }),
  deleteConnection: (id: string) => call<void>("app_delete_connection", { id }),
  testConnection: (cfg: ConnectionConfig, password: string | null) =>
    call<ServerInfo>("app_test_connection", { cfg, password }),
  connect: (id: string) =>
    call<{ server: ServerInfo; databases: DatabaseInfo[] }>("app_connect", { id }),
  disconnect: () => call<void>("app_disconnect"),
  sessionInfo: () => call<{ server: ServerInfo; connection: ConnectionConfig } | null>("app_session_info"),
  // Penjagaan tutup jendela: UI memutuskan, lalu memberi tahu backend.
  closeWindow: () => call<void>("app_close_window"),
  cancelClose: () => call<void>("app_cancel_close"),
  // Kegagalan pembaruan dicatat ke <data_dir>/logs/update.log.
  logUpdate: (line: string) => call<void>("app_log_update", { line }),
  // Catatan perbaikan pengaturan saat memuat (mis. port yang dijepit). Ditampilkan
  // sekali sebagai peringatan, bukan dialog modal.
  loadNotes: () => call<string[]>("app_load_notes"),
  // Pembaruan yang sudah terunduh disimpan di <data_dir>/updates/ dan dipakai
  // lagi pada pembukaan berikutnya, tanpa mengunduh dari nol.
  updateCheck: () => call<string | null>("app_update_check"),
  updateFetch: () => call<{ version: string; bytes: number } | null>("app_update_fetch"),
  updateCached: () => call<string | null>("app_update_cached"),
  updateInstallCached: (options?: { restartAfterInstall?: boolean }) =>
    call<void>("app_update_install_cached", {
      restart: options?.restartAfterInstall ?? true,
    }),
  // Jenis pemasangan dibaca dari biner: MSI meminta izin Windows, NSIS tidak.
  updateInstallerKind: () => call<string>("update_installer_kind"),
  // Klaim pemasangan: dua instance SQLsan bisa hidup bersamaan, dan hanya satu
  // yang boleh menjalankan installer.
  updateInstallClaim: (version: string) => call<boolean>("update_install_claim", { version }),
  updateInstallRelease: () => call<void>("update_install_release"),
  // Paket tersimpan yang gagal dipasang dibuang, supaya "Check now" mengunduh
  // ulang, bukan membaca berkas yang sama dan gagal di titik yang sama.
  updateDiscard: () => call<void>("app_update_discard"),
  // Koneksi dari argumen baris perintah (dipakai aplikasi lain, mis. Larasan).
  startupRequest: () => call<StartupRequest | null>("app_startup_request"),
  startupConnect: () =>
    call<{ server: ServerInfo; databases: DatabaseInfo[]; warning?: string | null }>("app_startup_connect"),
  // Dialog berkas dibuka dari sisi Rust: path hasilnya dicatat sebagai satu-satunya
  // path yang boleh dipakai perintah ekspor/dump/restore/impor.
  pickSavePath: (title: string, defaultName: string) =>
    call<string | null>("app_pick_save_path", { title, defaultName }),
  /** Tulis teks ke path yang sudah dipilih lewat pickSavePath; path lain ditolak backend. */
  writeTextFile: (path: string, text: string) =>
    call<number>("app_write_text_file", { path, text }),
  pickOpenPath: (title: string) => call<string | null>("app_pick_open_path", { title }),
  pickFolder: (title: string) => call<string | null>("app_pick_folder", { title }),

  // metadata
  listDatabases: () => call<DatabaseInfo[]>("db_list_databases"),
  loadObjects: (db: string) => call<DatabaseObjects>("db_load_objects", { db }),
  columns: (db: string, table: string) => call<ColumnInfo[]>("db_columns", { db, table }),
  indexes: (db: string, table: string) => call<IndexInfo[]>("db_indexes", { db, table }),
  foreignKeys: (db: string, table: string) => call<ForeignKeyInfo[]>("db_foreign_keys", { db, table }),
  createStatement: (db: string, table: string) => call<string>("db_create_statement", { db, table }),
  objectSource: (db: string, name: string, kind: string) =>
    call<string>("db_object_source", { db, name, kind }),
  keyColumns: (db: string, table: string) => call<string[]>("db_key_columns", { db, table }),
  erd: (db: string) =>
    call<{
      tables: { name: string; columns: string[]; primary_key?: string[] }[];
      fks: { table: string; ref_table: string; columns: string[]; ref_columns?: string[] }[];
    }>(
      "db_erd",
      { db },
    ),

  // query
  runQuery: (sql: string, page: number, pageSize: number, maxRows: number, confirmed: boolean, key?: string) =>
    call<ResultSet>("db_run_query", { sql, page, pageSize, maxRows, confirmed, key: key ?? null }),
  runScript: (script: string, confirmed: boolean, key?: string) =>
    call<ResultSet[]>("db_run_script", { script, confirmed, key: key ?? null }),
  cancelQuery: (key?: string) => call<void>("db_cancel_query", { key: key ?? null }),

  // edit baris
  previewEdit: (edit: RowEdit) => call<string>("db_preview_edit", { edit }),
  applyEdit: (edit: RowEdit) => call<number>("db_apply_edit", { edit }),
  applyBatch: (edits: RowEdit[]) =>
    call<{ statements: string[]; affected: number }>("db_apply_batch", { edits }),

  // ekspor
  exportQuery: (path: string, opts: ExportOptions, overwrite = false) =>
    call<{ rows: number; bytes: number; elapsed_ms: number }>("db_export", { path, opts, overwrite }),

  // desain tabel
  loadDesign: (db: string, table: string) => call<TableDesign>("db_load_design", { db, table }),
  createTable: (design: TableDesign) => call<string>("db_create_table", { design }),
  // pratinjau: tidak mengirim DDL ke server
  previewCreateTable: (design: TableDesign) => call<string>("db_preview_create_table", { design }),
  previewAlterTable: (current: TableDesign, desired: TableDesign) =>
    call<string[]>("db_preview_alter_table", { current, desired }),
  alterTable: (current: TableDesign, desired: TableDesign) =>
    call<string[]>("db_alter_table", { current, desired }),

  // user & hak akses (SQL disusun backend)
  previewCreateUser: (user: string, host: string, database: string | null) =>
    call<string>("db_preview_create_user", { user, host, database }),
  createUser: (user: string, host: string, password: string, database: string | null) =>
    call<string>("db_create_user", { user, host, password, database }),

  // backup / restore / impor
  dump: (path: string, opts: DumpOptions, overwrite = false) =>
    call<{
      tables: number;
      rows: number;
      bytes: number;
      elapsed_ms: number;
      /// Baris yang memuat tanggal nol (0000-00-00); MySQL 8 menolaknya saat
      /// NO_ZERO_DATE aktif, jadi jumlahnya diberitahukan setelah backup.
      zero_date_rows: number;
    }>("db_dump", { path, opts, overwrite }),
  restore: (path: string, confirmed: boolean) =>
    call<{ statements: number; elapsed_ms: number }>("db_restore", { path, confirmed }),
  importCsv: (path: string, database: string, table: string, hasHeader: boolean) =>
    call<{ rows: number; elapsed_ms: number }>("db_import_csv", { path, database, table, hasHeader }),

  // admin
  listUsers: () => call<{ user: string; host: string; plugin: string }[]>("db_list_users"),
  grants: (user: string, host: string) => call<string[]>("db_grants", { user, host }),
  processList: () =>
    call<
      { id: number; user: string; host: string; db: string; command: string; time_secs: number; state: string; info: string }[]
    >("db_process_list"),
  killProcess: (id: number) => call<void>("db_kill_process", { id }),
  variables: (global: boolean) => call<{ name: string; value: string }[]>("db_variables", { global }),
  setVariable: (name: string, value: string, global: boolean) =>
    call<string>("db_set_variable", { name, value, global }),
  adminSql: (sql: string, confirmed: boolean) => call<void>("db_admin_sql", { sql, confirmed }),

  useDatabase: (db: string) => call<void>("db_use_database", { db }),
  /// Lepas koneksi tetap tab ini (dipanggil saat tab ditutup).
  releaseTab: (key: string) => call<void>("db_release_tab", { key }),

  /// Daftar hak akses yang boleh dipilih (dari backend, bukan salinan di UI).
  privileges: () => call<string[]>("db_privileges"),
  dropUserPreview: (user: string, host: string) => call<string>("db_drop_user_preview", { user, host }),
  dropUser: (user: string, host: string) => call<void>("db_drop_user", { user, host, confirmed: true }),
  privilegePreview: (
    user: string,
    host: string,
    scope: "global" | "database" | "table",
    database: string,
    table: string,
    grant: string[],
    revoke: string[],
  ) =>
    call<string>("db_privilege_preview", {
      user,
      host,
      scope,
      database: database || null,
      table: table || null,
      grant,
      revoke,
    }),
  applyPrivileges: (sql: string) => call<void>("db_apply_privileges", { sql, confirmed: true }),
  /// Password SSH disimpan di Credential Manager, terpisah dari password database.
  saveSshPassword: (id: string, password: string) =>
    call<void>("app_save_ssh_password", { id, password }),
  /// Hapus kata sandi SSH tersimpan. Kunci yang tidak ada bukan galat.
  deleteSshPassword: (id: string) => call<void>("app_delete_ssh_password", { id }),

  // klasifikasi guard (satu sumber aturan dengan backend)
  classify: (sql: string) =>
    call<{ requires_confirmation: boolean; destructive?: boolean; reasons: string[]; risky_statements: string[] }>("db_classify_sql", {
      sql,
    }),

  // explain
  explain: (sql: string) => call<{ kind: string; body: string }>("db_explain", { sql }),
  analyze: (sql: string, confirmed = false) => call<{ kind: string; body: string }>("db_analyze", { sql, confirmed }),
  profile: (sql: string, maxRows: number, confirmed = false) =>
    call<{ result: ResultSet; timing: { first_row_ms: number; total_ms: number; rows: number } }>(
      "db_profile",
      { sql, maxRows, confirmed },
    ),

  // query builder
  buildQuery: (spec: QuerySpec) => call<string>("db_build_query", { spec }),

  // sinkronisasi
  compareSchema: (sourceDb: string, targetDb: string, targetConnectionId: string | null) =>
    call<SchemaDiff>("db_compare_schema", { sourceDb, targetDb, targetConnectionId }),
  schemaSyncScript: (sourceDb: string, targetDb: string, targetConnectionId: string | null) =>
    call<string>("db_schema_sync_script", { sourceDb, targetDb, targetConnectionId }),
  compareData: (
    table: string,
    sourceDb: string,
    targetDb: string,
    targetConnectionId: string | null,
    limit: number,
  ) => call<DataDiff>("db_compare_data", { table, sourceDb, targetDb, targetConnectionId, limit }),
  applySyncScript: (script: string, targetConnectionId: string | null) =>
    call<number>("db_apply_sync_script", { script, targetConnectionId }),

  // backup terjadwal
  listJobs: () => call<BackupJob[]>("app_list_backup_jobs"),
  saveJob: (job: BackupJob) => call<void>("app_save_backup_job", { job }),
  deleteJob: (id: string) => call<void>("app_delete_backup_job", { id }),
  runJobNow: (id: string) => call<string>("app_run_backup_job", { id }),
  appInfo: () =>
    call<{ version: string; os: string; data_dir: string; config_path: string }>("app_info"),
  // Pemasangan pembaruan ditahan selama ada kueri yang sedang berjalan.
  appBusy: () => call<boolean>("app_busy"),
};
