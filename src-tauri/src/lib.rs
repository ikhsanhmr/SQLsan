//! Shell Tauri untuk SQLsan.
//!
//! Semua logika database ada di crate `sqlsan-db`. Berkas ini hanya:
//! - menyimpan koneksi (tanpa password) ke berkas JSON,
//! - menyimpan password di Windows Credential Manager,
//! - meneruskan perintah UI ke crate database,
//! - menjalankan penjadwal backup.

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sqlsan_db::config::ConnectionConfig;
use sqlsan_db::value::ResultSet;
use sqlsan_db::{admin, builder, ddl, dump, edit, explain, export, introspect, output, query, schedule, store, sync, Session};
// Trait Tauri harus diimpor di tingkat modul: `get_webview_window` dan `state`
// datang dari tauri::Manager, `emit` dari tauri::Emitter. Impor di dalam satu
// blok (dulu di baris setup) tidak menolong pemakaian di fungsi lain, dan
// kompiler baru menemuinya di CI karena crate ini tidak dikompilasi di mesin dev.
use tauri::{Emitter, Manager, State};
use tokio::sync::Mutex;

pub mod cli;
mod temp_cleanup;
pub mod paths;
pub mod win_acl;

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

pub struct AppState {
    session: Mutex<Option<Arc<Session>>>,
    data_dir: PathBuf,
    /// true kalau UI sudah menjawab permintaan tutup (tutup atau batal). Dipakai
    /// pengawas di handler CloseRequested: jendela tidak boleh menggantung
    /// selamanya kalau UI tidak menjawab.
    close_answered: std::sync::atomic::AtomicBool,
    /// Koneksi dari argumen baris perintah (kalau ada).
    startup: Option<cli::StartupArgs>,
    /// Berkas yang dipilih pengguna lewat dialog. Perintah ekspor/dump/restore/
    /// impor hanya menerima path di daftar ini, jadi webview tidak bisa meminta
    /// SQLsan menulis atau membaca berkas sembarang.
    paths: paths::ApprovedPaths,
    /// Catatan perbaikan yang lahir saat memuat berkas pengaturan (mis. port
    /// yang dijepit). Ditampilkan sekali di UI, bukan hanya di stderr.
    load_notes: std::sync::Mutex<Vec<String>>,
    /// Job backup yang sedang berjalan. Penjadwal dan tombol "Run now" memakai
    /// jalur yang sama, jadi tanpa penanda ini job yang lambat bisa dijalankan
    /// dua kali sekaligus dan dua backup bisa menulis berkas yang sama.
    running_jobs: schedule::Running,
}

impl AppState {
    fn new(startup: Option<cli::StartupArgs>) -> Self {
        let data_dir = data_dir();
        let _ = std::fs::create_dir_all(&data_dir);
        let state = AppState {
            session: Mutex::new(None),
            data_dir,
            close_answered: std::sync::atomic::AtomicBool::new(true),
            startup,
            paths: paths::ApprovedPaths::new(),
            load_notes: std::sync::Mutex::new(Vec::new()),
            running_jobs: schedule::Running::default(),
        };
        // SEED DAFTAR FOLDER BACKUP DARI JOB TERSIMPAN. Alasan lengkapnya:
        //
        // 1. Daftar folder yang disetujui hidup di memori proses, jadi tanpa seed
        //    ini setiap backup terjadwal akan gagal setelah aplikasi dijalankan
        //    ulang, padahal job-nya sah dan dulu dibuat lewat dialog.
        // 2. Seed ini TIDAK membuka jalan baru untuk perintah berkas: folder hanya
        //    masuk daftar folder (`backup_dirs`), yang dibaca `require_backup_dir`
        //    saja. db_export, db_dump, db_restore, dan db_import_csv memakai daftar
        //    berkas yang terpisah, jadi folder backup tidak pernah membuat sebuah
        //    path sah untuk restore atau impor CSV.
        // 3. Hanya job dengan `folder_approved = true` yang ikut di-seed. Nilai itu
        //    hanya bisa diset app_save_backup_job setelah folder lolos pemeriksaan
        //    dialog di versi ini. Job lama (dibuat sebelum pemeriksaan ada) tetap
        //    false setelah dimuat, jadi jadwalnya tidak dijalankan dan pengguna
        //    diminta memilih foldernya lagi.
        // 4. Entri yang bukan direktori dilewati dengan catatan, bukan diam.
        //
        // Kalau nanti folder tujuan bisa datang dari sumber lain (impor job,
        // sinkronisasi, argumen baris perintah), sumber itu WAJIB lewat dialog dan
        // allowlist yang sama, bukan menambah pengecualian di sini.
        match schedule::JobStore::load(&state.jobs_path()) {
            Ok(store) => {
                for job in &store.jobs {
                    if !job.folder_approved {
                        eprintln!(
                            "sqlsan: backup job \"{}\" needs its folder picked again; its schedule is paused",
                            job.name
                        );
                        continue;
                    }
                    let dir = std::path::Path::new(&job.output_dir);
                    if !dir.is_dir() {
                        eprintln!(
                            "sqlsan: backup job \"{}\" points at {}, which is not a folder; skipped",
                            job.name,
                            job.output_dir
                        );
                        continue;
                    }
                    if let Err(e) = state.paths.approve_folder(dir) {
                        eprintln!(
                            "sqlsan: cannot approve the backup folder of job \"{}\": {}",
                            job.name, e
                        );
                    }
                }
            }
            Err(e) => eprintln!("sqlsan: cannot read the backup jobs: {e}"),
        }
        state
    }

    /// Id koneksi yang sedang dipakai sesi aktif (kalau ada).
    async fn current_connection_id(&self) -> Option<String> {
        // tokio::sync::Mutex: lock() mengembalikan future, bukan Result.
        let guard = self.session.lock().await;
        guard.as_ref().map(|s| s.cfg.id.clone())
    }

    /// Tutup sesi aktif; koneksi berikutnya memakai setelan yang baru disimpan.
    async fn disconnect(&self) {
        let sesi = { self.session.lock().await.take() };
        if let Some(s) = sesi {
            s.close().await;
        }
    }

    fn connections_path(&self) -> PathBuf {
        self.data_dir.join("connections.json")
    }

    fn jobs_path(&self) -> PathBuf {
        self.data_dir.join("backup-jobs.json")
    }

    /// Baca daftar koneksi. Berkas yang rusak TIDAK pernah dianggap "kosong":
    /// salinannya disimpan sebagai .rusak-<timestamp> dan galatnya dikembalikan,
    /// supaya penyimpanan berikutnya tidak menimpa konfigurasi pengguna.
    fn load_connections(&self) -> CmdResult<Vec<ConnectionConfig>> {
        // Toleran per entri: satu port yang di luar jangkauan tidak boleh
        // membatalkan seluruh daftar koneksi. Setiap nilai yang diperbaiki
        // dicatat, tidak ada entri yang dibuang diam-diam.
        match store::read_entries_lenient::<ConnectionConfig>(
            &self.connections_path(),
            None,
            ConnectionConfig::fix_json_entry,
        ) {
            Ok((mut list, mut notes)) => {
                ConnectionConfig::dedupe_ids(&mut list, &mut notes);
                for note in &notes {
                    eprintln!("sqlsan: connections.json: {note}");
                }
                if !notes.is_empty() {
                    if let Ok(mut store) = self.load_notes.lock() {
                        store.extend(notes);
                    }
                }
                Ok(list)
            }
            Err(e) if e == "missing" => Ok(Vec::new()),
            Err(e) => Err(e),
        }
    }

    fn save_connections(&self, list: &[ConnectionConfig]) -> CmdResult<()> {
        let text = serde_json::to_string_pretty(list).map_err(err)?;
        store::write_atomic(&self.connections_path(), text.as_bytes()).map_err(err)
    }

    /// Jalankan closure dengan sesi aktif.
    ///
    /// Sesi dikeluarkan sebagai `Arc<Session>` (clone murah dari pool), bukan
    /// `&Session` yang meminjam `MutexGuard`. Dengan begitu future yang
    /// dikembalikan closure tidak meminjam apa pun dari state: tidak butuh
    /// HRTB dan aman di-`await` di dalam perintah Tauri.
    async fn with_session<T, F, Fut>(&self, f: F) -> CmdResult<T>
    where
        F: FnOnce(Arc<Session>) -> Fut,
        Fut: std::future::Future<Output = CmdResult<T>>,
    {
        let session = self.session.lock().await.clone();
        match session {
            Some(s) => f(s).await,
            None => Err("Not connected to a server. Choose a connection first.".into()),
        }
    }

    /// Buka koneksi kedua (dipakai fitur banding/sinkron antar server).
    async fn other_session(&self, id: Option<String>) -> CmdResult<Option<Session>> {
        let id = match id {
            Some(v) if !v.trim().is_empty() => v,
            _ => return Ok(None),
        };
        let cfg = self
            .load_connections()?
            .into_iter()
            .find(|c| c.id == id)
            .ok_or_else(|| format!("Connection {} not found", id))?;
        let pw = credential::get(&cfg.id)?;
        Ok(Some(connect_session(&cfg, &pw).await?))
    }
}

fn data_dir() -> PathBuf {
    if let Ok(p) = std::env::var("APPDATA") {
        return PathBuf::from(p).join("SQLsan");
    }
    if let Ok(h) = std::env::var("HOME") {
        return PathBuf::from(h).join(".local/share/sqlsan");
    }
    PathBuf::from(".")
}

// ---------------------------------------------------------------- password

#[cfg(windows)]
mod credential {
    const SERVICE: &str = "SQLsan";

    pub fn save(id: &str, password: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(SERVICE, id).map_err(|e| e.to_string())?;
        entry.set_password(password).map_err(|e| e.to_string())
    }

    pub fn get(id: &str) -> Result<String, String> {
        let entry = keyring::Entry::new(SERVICE, id).map_err(|e| e.to_string())?;
        entry.get_password().map_err(|e| e.to_string())
    }

    pub fn delete(id: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(SERVICE, id).map_err(|e| e.to_string())?;
        let _ = entry.delete_credential();
        Ok(())
    }

    /// Password SSH disimpan terpisah dari password database, dengan kunci
    /// "ssh:<id koneksi>", supaya menghapus salah satu tidak menghapus lainnya.
    pub fn save_ssh(id: &str, password: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(SERVICE, &format!("ssh:{id}")).map_err(|e| e.to_string())?;
        entry.set_password(password).map_err(|e| e.to_string())
    }

    pub fn get_ssh(id: &str) -> Result<String, String> {
        let entry = keyring::Entry::new(SERVICE, &format!("ssh:{id}")).map_err(|e| e.to_string())?;
        entry.get_password().map_err(|e| e.to_string())
    }

    pub fn delete_ssh(id: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(SERVICE, &format!("ssh:{id}")).map_err(|e| e.to_string())?;
        let _ = entry.delete_credential();
        Ok(())
    }
}

#[cfg(not(windows))]
mod credential {
    // Di luar Windows tidak ada Credential Manager. Password hanya disimpan
    // di memori proses selama aplikasi berjalan, dan itu dikatakan terus terang.
    use std::collections::HashMap;
    use std::sync::Mutex;

    static MEMORY: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

    pub fn save(id: &str, password: &str) -> Result<(), String> {
        let mut guard = MEMORY.lock().map_err(|e| e.to_string())?;
        let map = guard.get_or_insert_with(HashMap::new);
        map.insert(id.to_string(), password.to_string());
        Ok(())
    }

    pub fn get(id: &str) -> Result<String, String> {
        let guard = MEMORY.lock().map_err(|e| e.to_string())?;
        guard
            .as_ref()
            .and_then(|m| m.get(id).cloned())
            .ok_or_else(|| {
                "This system has no Windows Credential Manager; the password only lasts while the app runs."
                    .to_string()
            })
    }

    pub fn delete(id: &str) -> Result<(), String> {
        let mut guard = MEMORY.lock().map_err(|e| e.to_string())?;
        if let Some(m) = guard.as_mut() {
            m.remove(id);
        }
        Ok(())
    }

    // Varian yang sama untuk password SSH: di luar Windows ia hanya bertahan
    // selama aplikasi berjalan, sama seperti password database. Kedua varian
    // `credential` WAJIB punya fungsi yang sama, kalau tidak build non-Windows
    // (termasuk CI di Linux) gagal dengan "cannot find function get_ssh".
    pub fn save_ssh(id: &str, password: &str) -> Result<(), String> {
        save(&format!("ssh:{id}"), password)
    }

    pub fn get_ssh(id: &str) -> Result<String, String> {
        get(&format!("ssh:{id}"))
    }

    pub fn delete_ssh(id: &str) -> Result<(), String> {
        delete(&format!("ssh:{id}"))
    }
}

fn password_for(id: &str, provided: Option<String>) -> CmdResult<String> {
    match provided {
        Some(p) if !p.is_empty() => Ok(p),
        _ => credential::get(id),
    }
}

// ---------------------------------------------------------------- tipe DTO

#[derive(Serialize)]
pub struct SessionInfoDto {
    server: sqlsan_db::session::ServerInfo,
    connection: ConnectionConfig,
}

#[derive(Serialize)]
pub struct ConnectResult {
    server: sqlsan_db::session::ServerInfo,
    databases: Vec<introspect::DatabaseInfo>,
    /// Peringatan yang perlu ditampilkan ke pengguna (mis. izin berkas sandi).
    warning: Option<String>,
}

#[derive(Serialize)]
pub struct AppInfo {
    version: String,
    os: String,
    data_dir: String,
    config_path: String,
}

#[derive(Serialize)]
pub struct ErdDto {
    tables: Vec<ErdTable>,
    fks: Vec<ErdFk>,
}

#[derive(Serialize)]
pub struct ErdTable {
    name: String,
    columns: Vec<String>,
    /// Kolom kunci primer. Diagram tanpa tanda kunci hanya gambar, jadi kolom
    /// ini ikut dikirim dan ditandai di dalam kotak tabel.
    primary_key: Vec<String>,
}

#[derive(Serialize)]
pub struct ErdFk {
    table: String,
    ref_table: String,
    columns: Vec<String>,
    /// Kolom yang dirujuk di tabel tujuan. UI memakainya untuk menulis label
    /// berarah ("kurir_id -> kurir.id"); tanpa ini label hanya bisa menyebut
    /// tabel tujuan dan pembaca menebak kolomnya.
    ref_columns: Vec<String>,
}

#[derive(Serialize)]
pub struct JobDto {
    id: String,
    name: String,
    connection_id: String,
    connection_name: String,
    database: String,
    output_dir: String,
    every_minutes: u32,
    enabled: bool,
    include_data: bool,
    last_run: Option<String>,
    last_result: Option<String>,
    last_success: Option<String>,
    keep: u32,
    /// False berarti folder tujuan perlu dipilih ulang lewat dialog.
    folder_approved: bool,
}

impl From<schedule::BackupJob> for JobDto {
    fn from(j: schedule::BackupJob) -> Self {
        JobDto {
            id: j.id,
            name: j.name,
            connection_id: j.connection_id,
            connection_name: j.connection_name,
            database: j.database,
            output_dir: j.output_dir,
            every_minutes: j.every_minutes,
            enabled: j.enabled,
            include_data: j.include_data,
            last_run: j.last_run.map(|d| d.to_rfc3339()),
            last_result: j.last_result,
            last_success: j.last_success.map(|d| d.to_rfc3339()),
            keep: j.keep,
            folder_approved: j.folder_approved,
        }
    }
}

#[derive(Deserialize)]
pub struct JobInput {
    id: String,
    name: String,
    connection_id: String,
    connection_name: String,
    database: String,
    output_dir: String,
    every_minutes: u32,
    /// Job lama yang disimpan sebelum retensi ada tidak punya kolom ini; nilai
    /// bawaannya 7, sama seperti job baru.
    #[serde(default = "sqlsan_db::schedule::keep_bawaan")]
    keep: u32,
    enabled: bool,
    include_data: bool,
}

impl JobInput {
    fn into_job(self) -> schedule::BackupJob {
        schedule::BackupJob {
            id: if self.id.is_empty() {
                format!("job-{}", chrono::Utc::now().timestamp_millis())
            } else {
                self.id
            },
            name: self.name,
            connection_id: self.connection_id,
            connection_name: self.connection_name,
            database: self.database,
            output_dir: self.output_dir,
            every_minutes: self.every_minutes.max(5),
            enabled: self.enabled,
            include_data: self.include_data,
            last_run: None,
            last_result: None,
            last_success: None,
            keep: self.keep,
            folder_approved: false,
        }
    }
}

// ---------------------------------------------------------------- koneksi

#[tauri::command]
async fn app_list_connections(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<ConnectionConfig>> {
    state.load_connections()
}

/// Catatan perbaikan pengaturan yang lahir saat memuat. UI menampilkannya satu
/// kali sebagai peringatan supaya pengguna tahu aplikasi mengubah nilainya.
#[tauri::command]
async fn app_load_notes(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<String>> {
    Ok(state
        .load_notes
        .lock()
        .map(|n| n.clone())
        .unwrap_or_default())
}

#[tauri::command]
async fn app_save_connection(
    state: State<'_, Arc<AppState>>,
    cfg: ConnectionConfig,
    password: Option<String>,
) -> CmdResult<String> {
    let mut cfg = cfg;
    if cfg.id.trim().is_empty() {
        cfg.id = format!("conn-{}", chrono::Utc::now().timestamp_millis());
    }
    if let Some(pw) = password {
        if !pw.is_empty() {
            credential::save(&cfg.id, &pw)?;
        }
    }
    let mut list = state.load_connections()?;
    match list.iter_mut().find(|c| c.id == cfg.id) {
        Some(existing) => *existing = cfg.clone(),
        None => list.push(cfg.clone()),
    }
    state.save_connections(&list)?;
    // F23: kalau koneksi ini sedang tersambung, setelan baru (mis. read_only) belum
    // berlaku di sesi yang berjalan. Putuskan sesi supaya pengguna menyambung ulang
    // dan tidak mengira mode read-only sudah aktif.
    let aktif = state.current_connection_id().await;
    if aktif.as_deref() == Some(cfg.id.as_str()) {
        state.disconnect().await;
    }
    Ok(cfg.id)
}

#[tauri::command]
async fn app_delete_connection(state: State<'_, Arc<AppState>>, id: String) -> CmdResult<()> {
    let mut list = state.load_connections()?;
    list.retain(|c| c.id != id);
    state.save_connections(&list)?;
    let _ = credential::delete(&id);
    Ok(())
}

#[tauri::command]
async fn app_test_connection(
    cfg: ConnectionConfig,
    password: Option<String>,
) -> CmdResult<sqlsan_db::session::ServerInfo> {
    let pw = password_for(&cfg.id, password)?;
    let session = connect_session(&cfg, &pw).await?;
    session.ping().await.map_err(err)?;
    Ok(session.info().clone())
}

#[tauri::command]
/// Sambung ke server, menyertakan password SSH bila konfigurasinya memakai itu.
/// Program askpass adalah biner aplikasi ini sendiri (mode --ssh-askpass), jadi
/// tidak ada skrip sementara dan tidak ada kata sandi yang menyentuh disk.
async fn connect_session(cfg: &sqlsan_db::config::ConnectionConfig, pw: &str) -> Result<Session, String> {
    let pakai_password_ssh = cfg
        .ssh
        .as_ref()
        .map(|s| s.auth == sqlsan_db::config::SshAuth::Password)
        .unwrap_or(false);
    let ssh_pw = if pakai_password_ssh {
        credential::get_ssh(&cfg.id).ok()
    } else {
        None
    };
    let askpass = std::env::current_exe().ok();
    Session::connect_with_ssh_password(cfg, pw, ssh_pw, askpass)
        .await
        .map_err(err)
}

#[tauri::command]
async fn app_save_ssh_password(id: String, password: String) -> CmdResult<()> {
    credential::save_ssh(&id, &password)
}

/// Hapus kata sandi SSH yang tersimpan untuk satu koneksi.
///
/// Menyimpan rahasia tanpa jalan menghapusnya adalah cacat: pengguna yang
/// berpindah dari kata sandi ke kunci privat harus bisa membersihkan yang lama.
/// Menghapus kunci yang tidak ada bukan galat - hasilnya sama saja, tidak ada
/// kata sandi tersimpan.
#[tauri::command]
async fn app_delete_ssh_password(id: String) -> CmdResult<()> {
    credential::delete_ssh(&id)
}

#[tauri::command]
async fn app_connect(state: State<'_, Arc<AppState>>, id: String) -> CmdResult<ConnectResult> {
    let cfg = state
        .load_connections()?
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| format!("Connection {} not found", id))?;
    let pw = credential::get(&cfg.id)?;
    let session = connect_session(&cfg, &pw).await?;
    let databases = introspect::list_databases(&session).await.map_err(err)?;
    let info = session.info().clone();
    let mut guard = state.session.lock().await;
    *guard = Some(Arc::new(session));
    Ok(ConnectResult {
        server: info,
        databases,
        warning: None,
    })
}

#[tauri::command]
async fn app_disconnect(state: State<'_, Arc<AppState>>) -> CmdResult<()> {
    let mut guard = state.session.lock().await;
    *guard = None;
    Ok(())
}

#[tauri::command]
async fn app_session_info(state: State<'_, Arc<AppState>>) -> CmdResult<Option<SessionInfoDto>> {
    let guard = state.session.lock().await;
    Ok(guard.as_ref().map(|s| SessionInfoDto {
        server: s.info().clone(),
        connection: s.cfg.clone(),
    }))
}

#[tauri::command]
async fn app_info(state: State<'_, Arc<AppState>>) -> CmdResult<AppInfo> {
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        data_dir: state.data_dir.display().to_string(),
        config_path: state.connections_path().display().to_string(),
    })
}

/// Permintaan koneksi dari argumen baris perintah, untuk mengisi dialog koneksi.
#[derive(Serialize)]
pub struct StartupRequest {
    host: String,
    port: u16,
    user: String,
    database: Option<String>,
    has_password: bool,
}

#[tauri::command]
async fn app_startup_request(state: State<'_, Arc<AppState>>) -> CmdResult<Option<StartupRequest>> {
    Ok(state.startup.as_ref().map(|a| StartupRequest {
        host: a.host.clone(),
        port: a.port,
        user: a.user.clone(),
        database: a.database.clone(),
        has_password: a.password_file.is_some(),
    }))
}

/// Sambung langsung memakai argumen baris perintah dan berkas sandi.
#[tauri::command]
async fn app_startup_connect(state: State<'_, Arc<AppState>>) -> CmdResult<ConnectResult> {
    let args = state
        .startup
        .clone()
        .ok_or_else(|| "SQLsan was not started with connection arguments.".to_string())?;
    let file = args.password_file.clone().ok_or_else(|| {
        "No --password-file was given, so SQLsan cannot connect by itself. Fill in the password in the connection dialog."
            .to_string()
    })?;
    let pw = cli::read_password_file(&file)?;
    let mut cfg = ConnectionConfig::new("Command line", &args.host, args.port, &args.user);
    cfg.id = "cli".to_string();
    cfg.default_database = args.database.clone().unwrap_or_default();
    let session = connect_session(&cfg, &pw.password).await?;
    let databases = introspect::list_databases(&session).await.map_err(err)?;
    let info = session.info().clone();
    {
        let mut guard = state.session.lock().await;
        *guard = Some(Arc::new(session));
    }
    Ok(ConnectResult {
        server: info,
        databases,
        warning: pw.warning,
    })
}

/// Dialog simpan dari sisi Rust: path yang dipilih dicatat sebagai path yang
/// boleh dipakai perintah berkas.
#[tauri::command]
async fn app_pick_save_path(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    title: String,
    default_name: String,
) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let chosen = app
        .dialog()
        .file()
        .set_title(title)
        .set_file_name(default_name)
        .blocking_save_file();
    match chosen {
        Some(fp) => {
            let path = fp.into_path().map_err(err)?;
            state.paths.approve(&path).map(Some)
        }
        None => Ok(None),
    }
}

/// Tulis teks ke path yang SUDAH dipilih pengguna lewat dialog simpan.
///
/// Dipakai ekspor diagram ER sebagai SVG. Path diperiksa lewat daftar path yang
/// disetujui, jadi perintah ini tidak bisa dipakai webview untuk menulis berkas
/// di tempat lain. Batas 5 MB cukup untuk diagram database besar dan mencegah
/// satu panggilan yang tidak sengaja menulis berkas raksasa.
#[tauri::command]
async fn app_write_text_file(
    state: State<'_, Arc<AppState>>,
    path: String,
    text: String,
) -> CmdResult<usize> {
    const MAX_BYTES: usize = 5 * 1024 * 1024;
    if text.len() > MAX_BYTES {
        return Err("the file is larger than 5 MB; save the diagram of a smaller database".into());
    }
    let target = state.paths.require(&path)?;
    std::fs::write(&target, text.as_bytes()).map_err(err)?;
    Ok(text.len())
}

/// Dialog folder dari sisi Rust. Dipakai backup terjadwal: yang disimpan adalah
/// foldernya, dan folder itu yang masuk daftar path yang disetujui.
#[tauri::command]
async fn app_pick_folder(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    title: String,
) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let chosen = app.dialog().file().set_title(title).blocking_pick_folder();
    match chosen {
        Some(fp) => {
            let path = fp.into_path().map_err(err)?;
            state.paths.approve_folder(&path).map(Some)
        }
        None => Ok(None),
    }
}

/// Dialog buka dari sisi Rust, dengan pencatatan path yang sama.
#[tauri::command]
async fn app_pick_open_path(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    title: String,
) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let chosen = app.dialog().file().set_title(title).blocking_pick_file();
    match chosen {
        Some(fp) => {
            let path = fp.into_path().map_err(err)?;
            state.paths.approve(&path).map(Some)
        }
        None => Ok(None),
    }
}

/// Apakah ada pekerjaan yang tidak boleh dipotong oleh pemasangan pembaruan.
///
/// Kueri yang berjalan dicatat di sesi (`current_query_id`), jadi angka itu
/// yang dipakai, bukan penanda di UI: kueri di tab lain tetap terhitung.
#[tauri::command]
async fn app_busy(state: State<'_, Arc<AppState>>) -> CmdResult<bool> {
    let session = { state.session.lock().await.clone() };
    Ok(match session {
        // is_busy menghitung kueri tab DAN pekerjaan admin (dump, restore, impor CSV)
        Some(s) => s.is_busy(),
        None => false,
    })
}

// ---------------------------------------------------------------- metadata

#[tauri::command]
async fn db_list_databases(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<introspect::DatabaseInfo>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            introspect::list_databases(s).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_load_objects(state: State<'_, Arc<AppState>>, db: String) -> CmdResult<introspect::DatabaseObjects> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            introspect::load_objects(s, &db).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_columns(
    state: State<'_, Arc<AppState>>,
    db: String,
    table: String,
) -> CmdResult<Vec<introspect::ColumnInfo>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            introspect::columns(s, &db, &table).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_indexes(
    state: State<'_, Arc<AppState>>,
    db: String,
    table: String,
) -> CmdResult<Vec<introspect::IndexInfo>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            introspect::indexes(s, &db, &table).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_foreign_keys(
    state: State<'_, Arc<AppState>>,
    db: String,
    table: String,
) -> CmdResult<Vec<introspect::ForeignKeyInfo>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            introspect::foreign_keys(s, &db, &table).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_create_statement(
    state: State<'_, Arc<AppState>>,
    db: String,
    table: String,
) -> CmdResult<String> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            introspect::create_statement(s, &db, &table).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_object_source(
    state: State<'_, Arc<AppState>>,
    db: String,
    name: String,
    kind: String,
) -> CmdResult<String> {
    let k = match kind.as_str() {
        "procedure" => introspect::ObjectKind::Procedure,
        "function" => introspect::ObjectKind::Function,
        "trigger" => introspect::ObjectKind::Trigger,
        "event" => introspect::ObjectKind::Event,
        "view" => introspect::ObjectKind::View,
        _ => introspect::ObjectKind::Table,
    };
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            introspect::object_source(s, &db, &name, k).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_key_columns(
    state: State<'_, Arc<AppState>>,
    db: String,
    table: String,
) -> CmdResult<Vec<String>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            introspect::key_columns(s, &db, &table).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_erd(state: State<'_, Arc<AppState>>, db: String) -> CmdResult<ErdDto> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let objs = introspect::load_objects(s, &db).await.map_err(err)?;
            let mut tables = Vec::new();
            let mut fks = Vec::new();
            for t in objs.tables.iter() {
                let cols = introspect::columns(s, &db, &t.name).await.map_err(err)?;
                let primary_key = introspect::key_columns(s, &db, &t.name)
                    .await
                    .unwrap_or_default();
                tables.push(ErdTable {
                    name: t.name.clone(),
                    columns: cols.into_iter().map(|c| c.name).collect(),
                    primary_key,
                });
                for fk in introspect::foreign_keys(s, &db, &t.name).await.map_err(err)? {
                    fks.push(ErdFk {
                        table: t.name.clone(),
                        ref_table: fk.ref_table,
                        columns: fk.columns,
                        ref_columns: fk.ref_columns,
                    });
                }
            }
            Ok(ErdDto { tables, fks })
        })
        .await
}

// ---------------------------------------------------------------- query

#[tauri::command]
async fn db_run_query(
    state: State<'_, Arc<AppState>>,
    sql: String,
    page: u32,
    page_size: u32,
    max_rows: u32,
    confirmed: bool,
    key: Option<String>,
) -> CmdResult<ResultSet> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let opts = query::QueryOptions {
                page,
                page_size,
                max_rows,
                key: key.unwrap_or_default(),
            };
            query::run(s, &sql, &opts, confirmed).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_run_script(
    state: State<'_, Arc<AppState>>,
    script: String,
    confirmed: bool,
    key: Option<String>,
) -> CmdResult<Vec<ResultSet>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let opts = query::QueryOptions {
                key: key.unwrap_or_default(),
                ..Default::default()
            };
            query::run_all(s, &script, &opts, confirmed)
                .await
                .map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_cancel_query(
    state: State<'_, Arc<AppState>>,
    key: Option<String>,
) -> CmdResult<()> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            // Hanya query milik tab yang meminta; tab lain tidak tersentuh.
            s.cancel_key(&key.unwrap_or_default()).await.map_err(err)
        })
        .await
}

// ---------------------------------------------------------------- edit baris

#[tauri::command]
async fn db_preview_edit(row_edit: edit::RowEdit) -> CmdResult<String> {
    edit::preview_sql(&row_edit).map_err(err)
}

#[tauri::command]
async fn db_apply_edit(state: State<'_, Arc<AppState>>, edit: edit::RowEdit) -> CmdResult<u64> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            sqlsan_db::edit::apply(s, &edit).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_apply_batch(
    state: State<'_, Arc<AppState>>,
    edits: Vec<edit::RowEdit>,
) -> CmdResult<edit::BatchResult> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            sqlsan_db::edit::apply_batch(s, &edits).await.map_err(err)
        })
        .await
}

/// Ganti database aktif pada sesi (menjalankan USE di koneksi kerja).
#[tauri::command]
async fn db_use_database(state: State<'_, Arc<AppState>>, db: String) -> CmdResult<()> {
    state
        .with_session(move |s| async move {
            let s = s.as_ref();
            s.use_database(&db).await.map_err(err)
        })
        .await
}

/// Lepas koneksi tetap milik satu tab saat tab itu ditutup.
///
/// Satu tab memakai satu koneksi server selama hidupnya (supaya SET SESSION,
/// @variabel, dan transaksi bertahan). Tanpa perintah ini, koneksi tab yang
/// sudah ditutup baru dilepas saat batas jumlah tab tetap tercapai.
#[tauri::command]
async fn db_release_tab(state: State<'_, Arc<AppState>>, key: String) -> CmdResult<()> {
    state
        .with_session(move |s| async move {
            let s = s.as_ref();
            s.release_tab(&key).await;
            Ok(())
        })
        .await
}

/// Klasifikasi pernyataan menurut guard yang sama dengan jalur eksekusi,
/// supaya UI tidak punya aturan konfirmasi sendiri.
#[tauri::command]
async fn db_classify_sql(sql: String) -> CmdResult<sqlsan_db::guard::SafetyVerdict> {
    Ok(sqlsan_db::guard::classify(&sql))
}

// ---------------------------------------------------------------- ekspor

/// Daftar hak akses yang boleh dipilih. Dikirim backend supaya UI tidak punya
/// salinan daftar sendiri yang bisa menyimpang.
#[tauri::command]
fn db_privileges() -> Vec<String> {
    sqlsan_db::admin::PRIVILEGES.iter().map(|p| p.to_string()).collect()
}

/// SQL untuk menghapus user, ditampilkan lebih dulu kepada pengguna.
#[tauri::command]
fn db_drop_user_preview(user: String, host: String) -> String {
    sqlsan_db::admin::drop_user_sql(&user, &host)
}

/// Hapus user SETELAH pengguna melihat SQL-nya.
#[tauri::command]
async fn db_drop_user(
    state: State<'_, Arc<AppState>>,
    user: String,
    host: String,
    confirmed: bool,
) -> CmdResult<()> {
    state
        .with_session(move |s| async move {
            let s = s.as_ref();
            sqlsan_db::admin::drop_user(s, &user, &host, confirmed)
                .await
                .map_err(err)
        })
        .await
}

/// SQL GRANT/REVOKE untuk ditampilkan sebelum dijalankan.
#[tauri::command]
fn db_privilege_preview(
    user: String,
    host: String,
    scope: String,
    database: Option<String>,
    table: Option<String>,
    grant: Vec<String>,
    revoke: Vec<String>,
) -> CmdResult<String> {
    use sqlsan_db::admin::PrivilegeScope;
    let db = database.unwrap_or_default();
    let tabel = table.unwrap_or_default();
    let cakupan = match scope.as_str() {
        "global" => PrivilegeScope::Global,
        "database" => PrivilegeScope::Database(&db),
        "table" => PrivilegeScope::Table(&db, &tabel),
        other => return Err(format!("unknown privilege scope: {other}")),
    };
    sqlsan_db::admin::privilege_sql(&user, &host, cakupan, &grant, &revoke).map_err(err)
}

/// Jalankan perubahan hak akses setelah pengguna melihat SQL-nya.
#[tauri::command]
async fn db_apply_privileges(
    state: State<'_, Arc<AppState>>,
    sql: String,
    confirmed: bool,
) -> CmdResult<()> {
    state
        .with_session(move |s| async move {
            let s = s.as_ref();
            sqlsan_db::admin::apply_privileges(s, &sql, confirmed)
                .await
                .map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_export(
    state: State<'_, Arc<AppState>>,
    path: String,
    opts: export::ExportOptions,
    overwrite: bool,
) -> CmdResult<export::ExportStats> {
    let path = state.paths.require(&path)?.display().to_string();
    state
        .with_session(move |s| async move {
            let s = s.as_ref();
            let mut out = output::OutputFile::create(&path, overwrite)?;
            let stats = export::export(s, &opts, out.writer(), &mut |_| {})
                .await
                .map_err(err)?;
            out.commit()?;
            Ok(stats)
        })
        .await
}

// ---------------------------------------------------------------- desain tabel

#[tauri::command]
async fn db_load_design(
    state: State<'_, Arc<AppState>>,
    db: String,
    table: String,
) -> CmdResult<ddl::TableDesign> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            ddl::load_design(s, &db, &table).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_create_table(state: State<'_, Arc<AppState>>, design: ddl::TableDesign) -> CmdResult<String> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            ddl::create_table(s, &design).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_alter_table(
    state: State<'_, Arc<AppState>>,
    current: ddl::TableDesign,
    desired: ddl::TableDesign,
) -> CmdResult<Vec<String>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            ddl::apply_alter(s, &current, &desired).await.map_err(err)
        })
        .await
}

/// Pratinjau DDL: hanya menyusun SQL, tidak mengirim apa pun ke server.
#[tauri::command]
async fn db_preview_create_table(design: ddl::TableDesign) -> CmdResult<String> {
    ddl::preview_create_table(&design).map_err(err)
}

#[tauri::command]
async fn db_preview_alter_table(
    current: ddl::TableDesign,
    desired: ddl::TableDesign,
) -> CmdResult<Vec<String>> {
    ddl::preview_alter(&current, &desired).map_err(err)
}

/// SQL CREATE USER untuk pratinjau. Sandi tidak pernah dikirim ke webview:
/// perintah ini tidak menerima sandi sama sekali dan hasilnya sudah tersamar.
#[tauri::command]
fn db_preview_create_user(user: String, host: String, database: Option<String>) -> String {
    admin::create_user_preview(&user, &host, database.as_deref())
}

#[tauri::command]
async fn db_create_user(
    state: State<'_, Arc<AppState>>,
    user: String,
    host: String,
    password: String,
    database: Option<String>,
) -> CmdResult<String> {
    state
        .with_session(move |s| async move {
            let s = s.as_ref();
            admin::create_user(s, &user, &host, &password, database.as_deref())
                .await
                .map_err(err)
        })
        .await
}

// ---------------------------------------------------------------- backup

#[tauri::command]
async fn db_dump(
    state: State<'_, Arc<AppState>>,
    path: String,
    opts: dump::DumpOptions,
    overwrite: bool,
) -> CmdResult<dump::DumpStats> {
    let path = state.paths.require(&path)?.display().to_string();
    state
        .with_session(move |s| async move {
            let s = s.as_ref();
            let mut out = output::OutputFile::create(&path, overwrite)?;
            let stats = dump::dump(s, &opts, out.writer(), &mut |_, _, _| {})
                .await
                .map_err(err)?;
            out.commit()?;
            Ok(stats)
        })
        .await
}

#[tauri::command]
async fn db_restore(
    state: State<'_, Arc<AppState>>,
    path: String,
    confirmed: bool,
) -> CmdResult<dump::RestoreStats> {
    let path = state.paths.take(&path)?.display().to_string();
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let file = std::fs::File::open(&path).map_err(err)?;
            let mut reader = std::io::BufReader::new(file);
            dump::restore(s, &mut reader, confirmed, &mut |_, _| {})
                .await
                .map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_import_csv(
    state: State<'_, Arc<AppState>>,
    path: String,
    database: String,
    table: String,
    has_header: bool,
) -> CmdResult<dump::ImportStats> {
    let path = state.paths.take(&path)?.display().to_string();
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let file = std::fs::File::open(&path).map_err(err)?;
            let mut reader = std::io::BufReader::new(file);
            let opts = dump::ImportOptions {
                database,
                table,
                has_header,
                batch_rows: 200,
            };
            dump::import_csv(s, &opts, &mut reader, &mut |_| {}).await.map_err(err)
        })
        .await
}

// ---------------------------------------------------------------- admin

#[tauri::command]
async fn db_list_users(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<admin::UserAccount>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            admin::list_users(s).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_grants(state: State<'_, Arc<AppState>>, user: String, host: String) -> CmdResult<Vec<String>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            admin::grants(s, &user, &host).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_process_list(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<admin::ProcessInfo>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            admin::process_list(s).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_kill_process(state: State<'_, Arc<AppState>>, id: u64) -> CmdResult<()> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            admin::kill_process(s, id).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_variables(
    state: State<'_, Arc<AppState>>,
    global: bool,
) -> CmdResult<Vec<admin::ServerVariable>> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            admin::variables(s, global).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_set_variable(
    state: State<'_, Arc<AppState>>,
    name: String,
    value: String,
    global: bool,
) -> CmdResult<String> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            admin::set_variable(s, &name, &value, global).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_admin_sql(state: State<'_, Arc<AppState>>, sql: String, confirmed: bool) -> CmdResult<()> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            admin::run_admin_sql(s, &sql, confirmed).await.map_err(err)
        })
        .await
}

// ---------------------------------------------------------------- explain

#[tauri::command]
async fn db_explain(state: State<'_, Arc<AppState>>, sql: String) -> CmdResult<explain::ExplainResult> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            explain::explain(s, &sql).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_analyze(
    state: State<'_, Arc<AppState>>,
    sql: String,
    confirmed: bool,
) -> CmdResult<explain::ExplainResult> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            explain::analyze(s, &sql, confirmed).await.map_err(err)
        })
        .await
}

#[derive(Serialize)]
pub struct ProfileDto {
    result: ResultSet,
    timing: explain::QueryTiming,
}

#[tauri::command]
async fn db_profile(
    state: State<'_, Arc<AppState>>,
    sql: String,
    max_rows: u32,
    confirmed: bool,
) -> CmdResult<ProfileDto> {
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let (result, timing) = explain::profile(s, &sql, max_rows, confirmed).await.map_err(err)?;
            Ok(ProfileDto { result, timing })
        })
        .await
}

#[tauri::command]
async fn db_build_query(spec: builder::QuerySpec) -> CmdResult<String> {
    builder::build(&spec).map_err(err)
}

// ---------------------------------------------------------------- sinkronisasi

#[tauri::command]
async fn db_compare_schema(
    state: State<'_, Arc<AppState>>,
    source_db: String,
    target_db: String,
    target_connection_id: Option<String>,
) -> CmdResult<sync::SchemaDiff> {
    let other = state.other_session(target_connection_id).await?;
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let dst = other.as_ref().unwrap_or(s);
            sync::compare_schema(s, &source_db, dst, &target_db).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_schema_sync_script(
    state: State<'_, Arc<AppState>>,
    source_db: String,
    target_db: String,
    target_connection_id: Option<String>,
) -> CmdResult<String> {
    let other = state.other_session(target_connection_id).await?;
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let dst = other.as_ref().unwrap_or(s);
            let diff = sync::compare_schema(s, &source_db, dst, &target_db).await.map_err(err)?;
            sync::schema_sync_script(s, dst, &diff).await.map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_compare_data(
    state: State<'_, Arc<AppState>>,
    table: String,
    source_db: String,
    target_db: String,
    target_connection_id: Option<String>,
    limit: u32,
) -> CmdResult<sync::DataDiff> {
    let other = state.other_session(target_connection_id).await?;
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let dst = other.as_ref().unwrap_or(s);
            sync::compare_data(s, &source_db, dst, &target_db, &table, limit)
                .await
                .map_err(err)
        })
        .await
}

#[tauri::command]
async fn db_apply_sync_script(
    state: State<'_, Arc<AppState>>,
    script: String,
    target_connection_id: Option<String>,
) -> CmdResult<u64> {
    let other = state.other_session(target_connection_id).await?;
    state
        .with_session(|s| async move {
            let s = s.as_ref();
            let dst = other.as_ref().unwrap_or(s);
            sync::apply_script(dst, &script).await.map_err(err)
        })
        .await
}

// ---------------------------------------------------------------- backup terjadwal

#[tauri::command]
async fn app_list_backup_jobs(state: State<'_, Arc<AppState>>) -> CmdResult<Vec<JobDto>> {
    let store = schedule::JobStore::load(&state.jobs_path()).map_err(err)?;
    Ok(store.jobs.into_iter().map(JobDto::from).collect())
}

#[tauri::command]
async fn app_save_backup_job(state: State<'_, Arc<AppState>>, job: JobInput) -> CmdResult<()> {
    let path = state.jobs_path();
    let mut store = schedule::JobStore::load(&path).map_err(err)?;
    // Angka "simpan berapa berkas" diperiksa sebelum apa pun disimpan: 0 berarti
    // pengguna akan kehilangan semua backup lamanya, jadi ditolak dengan pesan.
    let keep = job.keep;
    let mut new_job = job.into_job();
    new_job.keep = schedule::validate_keep(keep).map_err(err)?;
    // WAJIB: folder tujuan harus berasal dari dialog. Tanpa ini webview bisa
    // menyimpan job yang menulis dump ke folder mana pun. Pesannya menyebut nama
    // job supaya pengguna tahu job mana yang perlu diperbaiki.
    new_job.output_dir = state
        .paths
        .require_backup_dir(&new_job.output_dir, &new_job.name)?;
    new_job.folder_approved = true;
    if let Some(old) = store.jobs.iter().find(|j| j.id == new_job.id) {
        new_job.last_run = old.last_run;
        new_job.last_result = old.last_result.clone();
        // Waktu berhasil ikut dipertahankan: menyunting nama atau folder tidak
        // boleh membuat riwayat "terakhir berhasil" tampak kosong.
        new_job.last_success = old.last_success;
        // Folder tujuan berubah: berkas di folder LAMA tidak dihapus dan tidak
        // dipangkas. Berkas itu adalah cadangan database pengguna, dan SQLsan
        // tidak boleh memutuskan sendiri bahwa salinan lama tidak berharga
        // (folder lama bisa jadi satu-satunya salinan, mis. setelah pindah ke
        // drive eksternal). Pengguna diberi tahu lewat catatan pemuatan, bukan
        // dibiarkan menebak.
        if schedule::folder_berubah(Some(&old.output_dir), &new_job.output_dir) {
            let pesan = format!(
                "Backup job \"{}\" now saves to {}. Files in the old folder {} were NOT deleted; they are still there and will not be pruned by this job.",
                new_job.name, new_job.output_dir, old.output_dir
            );
            if let Ok(mut notes) = state.load_notes.lock() {
                notes.push(pesan);
            }
        }
    }
    store.upsert(new_job);
    store.save(&path).map_err(err)
}

#[tauri::command]
async fn app_delete_backup_job(state: State<'_, Arc<AppState>>, id: String) -> CmdResult<()> {
    let path = state.jobs_path();
    let mut store = schedule::JobStore::load(&path).map_err(err)?;
    store.remove(&id);
    store.save(&path).map_err(err)
}

/// Melepas penanda "job sedang berjalan" pada setiap jalur keluar, termasuk
/// saat fungsi kembali lebih awal karena galat.
struct JobRunGuard<'a> {
    running: &'a schedule::Running,
    id: String,
}

impl Drop for JobRunGuard<'_> {
    fn drop(&mut self) {
        self.running.end(&self.id);
    }
}

async fn run_job(state: &AppState, id: &str) -> CmdResult<String> {
    if !state.running_jobs.begin(id) {
        return Err(format!("backup job {id} is already running"));
    }
    let _guard = JobRunGuard {
        running: &state.running_jobs,
        id: id.to_string(),
    };
    let path = state.jobs_path();
    let mut store = schedule::JobStore::load(&path).map_err(err)?;
    let job = store
        .jobs
        .iter()
        .find(|j| j.id == id)
        .cloned()
        .ok_or_else(|| format!("Schedule {} not found", id))?;

    // S16: SETIAP kegagalan (termasuk sebelum dump dimulai: koneksi hilang,
    // kredensial gagal, folder tujuan tidak bisa dibuat) harus tercatat, supaya
    // penjadwal tidak mengulanginya diam-diam tanpa jejak.
    let outcome = perform_backup(&job, state).await;
    // N24: hasil backup cukup pesan sukses; tidak ada nilai kedua yang dibawa.
    let status = match &outcome {
        Ok(_) => "ok".to_string(),
        Err(e) => format!("failed: {}", e),
    };
    if let Some(j) = store.jobs.iter_mut().find(|j| j.id == id) {
        schedule::record_run(j, chrono::Utc::now(), &status);
    }
    // Pemangkasan HANYA sesudah backup berhasil: kalau backup baru gagal, berkas
    // lama adalah satu-satunya salinan yang dimiliki pengguna.
    if outcome.is_ok() {
        match schedule::prune_dir(
            std::path::Path::new(&job.output_dir),
            &job.name,
            job.keep,
        ) {
            Ok(hapus) if !hapus.is_empty() => eprintln!(
                "sqlsan: pruned {} old backup file(s) for job \"{}\"",
                hapus.len(),
                job.name
            ),
            Ok(_) => {}
            Err(e) => eprintln!(
                "sqlsan: could not prune old backups for job \"{}\": {}",
                job.name, e
            ),
        }
    }
    store.save(&path).map_err(err)?;
    outcome
}

/// Jalankan satu backup; semua kegagalan dikembalikan sebagai pesan, bukan `?`.
async fn perform_backup(job: &schedule::BackupJob, state: &AppState) -> Result<String, String> {
    let cfg = state
        .load_connections()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|c| c.id == job.connection_id)
        .ok_or_else(|| "the connection for this schedule is missing".to_string())?;
    let pw = credential::get(&cfg.id).map_err(|e| e.to_string())?;
    let session = connect_session(&cfg, &pw).await?;
    // Folder tujuan diperiksa lagi DI SINI, bukan hanya saat job disimpan: berkas
    // jobs.json bisa berubah di luar aplikasi (disunting tangan, disalin dari mesin
    // lain), dan pemeriksaan saat simpan saja tidak menutup jalur itu. Daftar yang
    // dibaca di sini adalah daftar folder backup, terpisah dari daftar berkas yang
    // dipakai ekspor/dump/restore/impor.
    if !job.folder_approved {
        return Err(format!(
            "the backup folder of job \"{}\" needs to be picked again in the job settings",
            job.name
        ));
    }
    let output_dir = state
        .paths
        .require_backup_dir(&job.output_dir, &job.name)?;
    let file_path = schedule::unique_path(&output_dir, &job.file_name(chrono::Utc::now()))
        .map_err(|e| e.to_string())?;
    let mut opts = dump::DumpOptions::new(&job.database);
    opts.include_data = job.include_data;
    let mut out = output::OutputFile::create(&file_path.display().to_string(), false)
        .map_err(|e| e.to_string())?;
    let result = dump::dump(&session, &opts, out.writer(), &mut |_, _, _| {}).await;
    match result {
        Ok(st) => {
            out.commit().map_err(|e| e.to_string())?;
            // Ukuran berkas ikut dicatat: backup yang "berhasil" tetapi kosong
            // harus bisa dikenali dari catatan jalannya.
            let bytes = std::fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
            Ok(schedule::hasil_sukses(st.rows, bytes, &file_path.display().to_string()))
        }
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
async fn app_run_backup_job(state: State<'_, Arc<AppState>>, id: String) -> CmdResult<String> {
    run_job(&state, &id).await
}

// ---------------------------------------------------------------- pembaruan tersimpan

/// Paket pembaruan yang sudah terunduh dan lolos verifikasi, disimpan di
/// `<data_dir>/updates/`. Tanpa ini, unduhan yang sudah siap hilang saat
/// aplikasi ditutup dan diunduh ulang dari nol pada pembukaan berikutnya.
fn updates_dir(state: &AppState) -> PathBuf {
    state.data_dir.join("updates")
}

/// Bandingkan dua versi gaya `x.y.z`. Logikanya ada di crate `sqlsan-db`
/// (`version.rs`) supaya ujinya ikut dijalankan CI; di sini hanya nama pendek
/// supaya pemanggil lama tidak perlu berubah.
fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    sqlsan_db::version::compare(a, b)
}

/// Buang paket pembaruan yang sudah tidak dituju lagi.
///
/// Plugin memanggil `process::exit(0)` di dalam `install()`, jadi baris
/// `remove_file` sesudahnya tidak pernah jalan dan paket 3-8 MB tertinggal di
/// folder data. Di sini sisa itu dibuang saat aplikasi dibuka, kecuali paket
/// yang versinya memang lebih baru dari aplikasi yang berjalan (itu pembaruan
/// yang menunggu dipasang).
fn discard_stale_update_packages(state: &AppState) -> std::io::Result<()> {
    let dir = updates_dir(state);
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };
    let current = env!("CARGO_PKG_VERSION");
    let pending_version = std::fs::read_to_string(dir.join("pending.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|m| m["version"].as_str().map(|v| v.to_string()));
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("pkg") {
            continue;
        }
        let version = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string();
        let keep = match &pending_version {
            Some(p) => p == &version && compare_versions(&version, current).is_gt(),
            None => false,
        };
        if !keep {
            let _ = std::fs::remove_file(&path);
        }
    }
    // Metadata yang paketnya sudah tidak ada tidak berguna lagi.
    if let Some(p) = &pending_version {
        if !dir.join(format!("{p}.pkg")).exists() {
            let _ = std::fs::remove_file(dir.join("pending.json"));
        }
    }
    Ok(())
}

#[derive(serde::Serialize)]
struct CachedUpdate {
    version: String,
    bytes: u64,
}

/// Versi pembaruan yang ditawarkan server, tanpa mengunduh apa pun.
///
/// Dipakai UI untuk memutuskan apakah paket tersimpan masih bisa dipakai ulang
/// pada siklus pemeriksaan berikutnya. Tanpa ini setiap siklus mengunduh ulang
/// paket 3-8 MB yang sudah ada di folder data.
#[tauri::command]
async fn app_update_check(app: tauri::AppHandle) -> CmdResult<Option<String>> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(err)?;
    let Some(update) = updater.check().await.map_err(err)? else {
        return Ok(None);
    };
    // Tawaran yang tidak lebih baru dari versi berjalan tidak diteruskan ke UI:
    // menampilkannya membuat pengguna melihat "versi 0.1.16 tersedia" padahal
    // 0.1.17 sudah berjalan, dan unduhannya akan ditolak beberapa detik
    // kemudian. Penolakan yang sama tetap ada di jalur unduh.
    let current = env!("CARGO_PKG_VERSION");
    if !sqlsan_db::version::is_newer(&update.version, current) {
        eprintln!(
            "sqlsan: update server offers {} which is not newer than {}; ignored",
            update.version, current
        );
        return Ok(None);
    }
    Ok(Some(update.version.clone()))
}

/// Unduh pembaruan lalu simpan paketnya ke folder data.
#[tauri::command]
async fn app_update_fetch(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
) -> CmdResult<Option<CachedUpdate>> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(err)?;
    let Some(update) = updater.check().await.map_err(err)? else {
        return Ok(None);
    };
    let version = update.version.clone();
    let raw = update.raw_json.clone();
    let bytes = update.download(|_, _| {}, || {}).await.map_err(err)?;
    // Penjagaan downgrade: versi yang ditawarkan harus lebih baru dari yang
    // berjalan. Versi lama tidak mengenal berkas pengaturan versi baru dan bisa
    // merusak pengaturan pengguna, jadi pembaruan mundur ditolak dan dicatat.
    let current = env!("CARGO_PKG_VERSION");
    if !compare_versions(&version, current).is_gt() {
        let _ = app_log_update(
            state.clone(),
            format!(
                "update refused: offered version {version} is not newer than the running {current}"
            ),
        )
        .await;
        return Err(format!(
            "the update server offers {version}, which is not newer than the installed {current}. It was refused to keep your settings safe."
        ));
    }
    let dir = updates_dir(&state);
    std::fs::create_dir_all(&dir).map_err(err)?;
    // Tulis ke .part lalu rename: unduhan yang gagal di tengah (mis. ruang disk
    // habis) tidak meninggalkan <versi>.pkg separuh yang menempati ruang.
    let pkg = dir.join(format!("{version}.pkg"));
    let part = dir.join(format!("{version}.pkg.part"));
    if let Err(e) = std::fs::write(&part, &bytes) {
        let _ = std::fs::remove_file(&part);
        return Err(err(e));
    }
    if let Err(e) = std::fs::rename(&part, &pkg) {
        let _ = std::fs::remove_file(&part);
        return Err(err(e));
    }
    let meta = serde_json::json!({ "version": version, "raw": raw });
    std::fs::write(dir.join("pending.json"), meta.to_string()).map_err(err)?;
    Ok(Some(CachedUpdate {
        version,
        bytes: bytes.len() as u64,
    }))
}

/// Baca pembaruan tersimpan dan periksa tanda tangannya LAGI dari disk.
///
/// Berkas di disk bisa berubah antara sesi, jadi verifikasi saat unduh tidak
/// cukup. Paket yang tidak lolos dihapus supaya tidak ditawarkan lagi.
fn read_cached_update(
    app: &tauri::AppHandle,
    state: &AppState,
) -> Result<Option<(String, Vec<u8>, serde_json::Value)>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let dir = updates_dir(state);
    let meta_text = match std::fs::read_to_string(dir.join("pending.json")) {
        Ok(t) => t,
        Err(_) => return Ok(None),
    };
    let meta: serde_json::Value = serde_json::from_str(&meta_text)
        .map_err(|e| format!("the saved update metadata is unreadable: {e}"))?;
    let version = meta["version"].as_str().unwrap_or_default().to_string();
    if version.is_empty() {
        return Ok(None);
    }
    let bytes = match std::fs::read(dir.join(format!("{version}.pkg"))) {
        Ok(b) => b,
        Err(_) => return Ok(None),
    };
    let updater = app.updater().map_err(err)?;
    let Some(update) = updater.restore_update(meta["raw"].clone()).map_err(err)? else {
        return Ok(None);
    };
    if let Err(e) = update.verify(&bytes) {
        let _ = std::fs::remove_file(dir.join(format!("{version}.pkg")));
        let _ = std::fs::remove_file(dir.join("pending.json"));
        return Err(format!(
            "the saved update failed its signature check and was deleted: {e}"
        ));
    }
    Ok(Some((version, bytes, meta["raw"].clone())))
}

/// Versi pembaruan tersimpan yang masih sah, kalau ada.
#[tauri::command]
async fn app_update_cached(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
) -> CmdResult<Option<String>> {
    match read_cached_update(&app, &state) {
        Ok(Some((version, _, _))) => Ok(Some(version)),
        Ok(None) => Ok(None),
        Err(e) => Err(e),
    }
}

/// Pasang pembaruan tersimpan. Byte dibaca dari disk dan diverifikasi ulang di
/// sini; paket dihapus setelah pemasangan dimulai.
///
/// `restart` menentukan apakah aplikasi dibuka lagi sesudah pemasangan. Jalur
/// pasang-saat-tutup memakai `false`: pengguna baru saja menutup SQLsan, jadi
/// membukanya kembali akan terasa seperti aplikasi yang menolak ditutup.
#[tauri::command]
async fn app_update_install_cached(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    restart: Option<bool>,
) -> CmdResult<()> {
    use tauri_plugin_updater::UpdaterExt;
    let Some((version, bytes, raw)) = read_cached_update(&app, &state)? else {
        return Err("no saved update is ready to install".into());
    };
    let updater = app.updater().map_err(err)?;
    let Some(update) = updater.restore_update(raw).map_err(err)? else {
        return Err("the saved update is no longer offered".into());
    };
    // Penjagaan berlapis terakhir, tepat sebelum sebuah installer dijalankan.
    // Paket tersimpan bisa berasal dari sesi sebelumnya (aplikasi diperbarui
    // lewat jalur lain, atau folder data disalin), jadi versinya diperiksa lagi
    // di sini dan tidak hanya di jalur unduh. Satu perbandingan di baris ini
    // menutup seluruh kelas kesalahan tanpa bergantung pada jalur lain.
    let current = env!("CARGO_PKG_VERSION");
    if !sqlsan_db::version::is_newer(&version, current) {
        let dir = updates_dir(&state);
        let _ = std::fs::remove_file(dir.join(format!("{version}.pkg")));
        let _ = std::fs::remove_file(dir.join("pending.json"));
        return Err(format!(
            "the saved update {version} is not newer than the installed {current}, so it was not installed"
        ));
    }
    let update = update.restart_after_install(restart.unwrap_or(true));
    update.install(&bytes).map_err(err)?;
    let dir = updates_dir(&state);
    let _ = std::fs::remove_file(dir.join(format!("{version}.pkg")));
    let _ = std::fs::remove_file(dir.join("pending.json"));
    Ok(())
}

/// Buang paket tersimpan yang gagal dipasang.
///
/// Tanpa ini, paket yang gagal dipasang tetap ada di folder data dan setiap
/// "Check now" berikutnya membacanya lagi, lalu gagal di titik yang sama:
/// pengguna tidak punya jalan untuk mengunduh ulang tanpa membuka aplikasi.
#[tauri::command]
async fn app_update_discard(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
) -> CmdResult<()> {
    // Pemasangan yang baru gagal meninggalkan folder installer di %TEMP%.
    // Di sini batas usia nol: folder itu sudah tidak dipakai siapa pun.
    let app_name = app.package_info().name.clone();
    let _ = temp_cleanup::cleanup(
        &std::env::temp_dir(),
        &[app_name.as_str(), temp_cleanup::APP_NAME],
        std::time::Duration::ZERO,
    );
    let dir = updates_dir(&state);
    let _ = std::fs::remove_file(dir.join("pending.json"));
    // Semua paket di folder itu milik pembaruan tersimpan; namanya <versi>.pkg,
    // jadi menyapu folder sama dengan membuang paket yang tertinggal.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("pkg") {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    Ok(())
}


/// Jenis pemasangan aplikasi yang sedang berjalan, dibaca dari penanda di biner.
///
/// Dipakai UI untuk memutuskan kapan pembaruan dipasang: pemasangan NSIS menulis
/// ke folder pengguna dan tidak meminta izin Windows, sedangkan MSI bersifat
/// per-mesin sehingga Windows menampilkan jendela izin lebih dulu. Jendela izin
/// itu tidak bisa dijawab tanpa orang di depan layar, jadi pemasangan MSI
/// ditunda ke saat aplikasi ditutup.
#[tauri::command]
fn update_installer_kind() -> String {
    match tauri::utils::platform::bundle_type() {
        Some(tauri::utils::config::BundleType::Nsis) => "nsis",
        Some(tauri::utils::config::BundleType::Msi) => "msi",
        _ => "unknown",
    }
    .to_string()
}

// ------------------------------------------------------------ kunci pemasangan

/// Lama klaim pemasangan dianggap hidup. Pemasangan yang berjalan lebih lama
/// dari ini dianggap gagal, supaya penanda yang tertinggal tidak memblokir
/// pembaruan selamanya.
const INSTALL_CLAIM_MAX_AGE_SECS: i64 = 30 * 60;

fn install_lock_path(state: &AppState) -> PathBuf {
    updates_dir(state).join("install.lock")
}

#[derive(serde::Serialize, serde::Deserialize)]
struct InstallClaim {
    version: String,
    pid: u32,
    at: String,
}

fn read_install_claim(path: &std::path::Path) -> Option<InstallClaim> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<InstallClaim>(&text).ok()
}

/// Klaim hak memasang untuk satu versi.
///
/// SQLsan tidak memakai kunci satu-instance: dua jendela bisa hidup bersamaan,
/// dan keduanya bisa melihat unduhan yang sama sudah siap. Tanpa klaim, dua
/// installer dijalankan untuk versi yang sama. Berkas penanda di folder data
/// dipakai karena kedua instance berbagi folder itu, dan `create_new` membuat
/// pembuatannya atomik.
#[tauri::command]
async fn update_install_claim(
    state: State<'_, Arc<AppState>>,
    version: String,
) -> CmdResult<bool> {
    let dir = updates_dir(&state);
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = install_lock_path(&state);
    let now = chrono::Utc::now();
    let claim = InstallClaim {
        version: version.clone(),
        pid: std::process::id(),
        at: now.to_rfc3339(),
    };
    let body = serde_json::to_string(&claim).map_err(err)?;
    // Coba buat baru: berhasil berarti tidak ada instance lain yang memegangnya.
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut f) => {
            use std::io::Write;
            f.write_all(body.as_bytes()).map_err(err)?;
            return Ok(true);
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(err(e)),
    }
    // Sudah ada penanda. Dipakai lagi hanya kalau jelas sudah tidak hidup:
    // versinya lain, atau usianya melewati batas.
    let stale = match read_install_claim(&path) {
        // Penanda untuk versi yang sama dipegang instance lain, kecuali umurnya
        // sudah melewati batas: pemasangan yang berjalan lebih lama dari itu
        // dianggap gagal.
        Some(held) if held.version == version => {
            let at = chrono::DateTime::parse_from_rfc3339(&held.at)
                .map(|t| t.with_timezone(&chrono::Utc))
                .unwrap_or(now);
            (now - at).num_seconds() > INSTALL_CLAIM_MAX_AGE_SECS
        }
        // Versi lain, atau penanda yang tidak terbaca: tidak bisa dipegang
        // siapa pun.
        Some(_) | None => true,
    };
    if !stale {
        return Ok(false);
    }
    std::fs::write(&path, body).map_err(err)?;
    Ok(true)
}

/// Lepaskan klaim pemasangan. Aman dipanggil walau tidak pernah memegangnya.
#[tauri::command]
async fn update_install_release(state: State<'_, Arc<AppState>>) -> CmdResult<()> {
    let _ = std::fs::remove_file(install_lock_path(&state));
    Ok(())
}

// ---------------------------------------------------------------- aplikasi

/// Tutup jendela setelah UI memutuskan (mis. pengguna memilih tutup tanpa
/// menyimpan). `destroy` melewati handler CloseRequested, jadi tidak memicu
/// pertanyaan kedua.
#[tauri::command]
async fn app_close_window(app: tauri::AppHandle, state: State<'_, Arc<AppState>>) -> CmdResult<()> {
    state
        .close_answered
        .store(true, std::sync::atomic::Ordering::SeqCst);
    match app.get_webview_window("main") {
        Some(w) => w.destroy().map_err(err),
        None => Ok(()),
    }
}

/// UI memutuskan jendela tetap terbuka (tombol Cancel).
#[tauri::command]
async fn app_cancel_close(state: State<'_, Arc<AppState>>) -> CmdResult<()> {
    state
        .close_answered
        .store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

/// Catat kegagalan pembaruan ke `<data_dir>/logs/update.log`.
///
/// Sebelumnya kegagalan hanya `console.warn`, jadi laporan "pembaruan tidak
/// pernah jalan" tidak meninggalkan berkas apa pun untuk diperiksa. Baris baru
/// di pesan diganti spasi supaya satu kegagalan tetap satu baris log.
#[tauri::command]
async fn app_log_update(state: State<'_, Arc<AppState>>, line: String) -> CmdResult<()> {
    use std::io::Write;
    let dir = state.data_dir.join("logs");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join("update.log");
    // Batas ukuran: berkas lama dipindah ke update.log.1, bukan dibiarkan
    // tumbuh tanpa batas selama bertahun-tahun.
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 512 * 1024 {
            let _ = std::fs::rename(&path, dir.join("update.log.1"));
        }
    }
    let stamp = chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%:z");
    let clean = line.replace(['\r', '\n'], " ");
    let text = format!("{stamp} {clean}\n");
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(err)?;
    f.write_all(text.as_bytes()).map_err(err)?;
    Ok(())
}

pub fn run(startup: Option<cli::StartupArgs>) {
    let state = Arc::new(AppState::new(startup));
    let scheduler_state = state.clone();
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Tombol salin sel di grid memakai clipboard.
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(state)
        .setup(move |_app| {
            // Penjagaan tutup: jendela tidak pernah ditutup diam-diam. UI yang
            // tahu ada tab belum tersimpan atau tidak, jadi penutupan ditahan
            // dan UI diminta memutuskan. Pengawas 5 detik menjaga agar jendela
            // tidak menggantung selamanya kalau UI tidak menjawab.
            if let Some(window) = _app.get_webview_window("main") {
                let state_for_close = _app.state::<Arc<AppState>>().inner().clone();
                let win = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        state_for_close
                            .close_answered
                            .store(false, std::sync::atomic::Ordering::SeqCst);
                        let _ = win.emit("close-requested", ());
                        let watched = state_for_close.clone();
                        let target = win.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                            if !watched.close_answered.load(std::sync::atomic::Ordering::SeqCst) {
                                // UI tidak menjawab: jangan biarkan jendela
                                // menggantung tanpa bisa ditutup.
                                let _ = target.destroy();
                            }
                        });
                    }
                });
            }
            // Sisa folder pemasangan pembaruan yang tertinggal di %TEMP%
            // dibersihkan saat start: plugin menulis installer ke sana,
            // menjalankannya, lalu proses berakhir sebelum folder itu dihapus.
            let app_name = _app.package_info().name.clone();
            // Satu jam: folder yang baru dibuat bisa jadi pemasangan yang sedang
            // berjalan, dan membunuhnya di tengah jalan lebih buruk daripada
            // menyisakan beberapa MB sehari lebih lama.
            let removed = temp_cleanup::cleanup(
                &std::env::temp_dir(),
                &[app_name.as_str(), temp_cleanup::APP_NAME],
                std::time::Duration::from_secs(3600),
            );
            // C3: paket pembaruan lama di folder data. Plugin memanggil
            // process::exit(0) di dalam install(), jadi pembersihan sesudahnya
            // tidak pernah jalan; sisa <versi>.pkg dibuang di sini kalau
            // versinya sudah tidak lebih baru dari aplikasi yang berjalan.
            let update_state = _app.state::<Arc<AppState>>().inner().clone();
            let _ = discard_stale_update_packages(&update_state);
            // Penanda pemasangan tertinggal kalau pemasangan sebelumnya menutup
            // proses di dalam installer. Kalau versinya sudah tidak lebih baru
            // dari yang berjalan, pemasangan itu sudah terjadi: penandanya
            // dibuang supaya tidak menahan pembaruan berikutnya.
            {
                let lock = install_lock_path(&update_state);
                let sudah_terpasang = read_install_claim(&lock).is_some_and(|held| {
                    !compare_versions(&held.version, env!("CARGO_PKG_VERSION")).is_gt()
                });
                if sudah_terpasang {
                    let _ = std::fs::remove_file(&lock);
                }
            }
            if !removed.is_empty() {
                eprintln!(
                    "sqlsan: removed {} leftover updater folder(s) from the temp directory",
                    removed.len()
                );
            }
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    let path = scheduler_state.jobs_path();
                    let store = match schedule::JobStore::load(&path) {
                        Ok(s) => s,
                        Err(_) => continue,
                    };
                    // Pekerjaan database lain (restore, dump, impor, kueri tab)
                    // membuat putaran ini DILEWATI, bukan diantrekan: backup di
                    // tengah restore menyalin data yang sedang berubah.
                    let sibuk = {
                        let sesi = scheduler_state.session.lock().await;
                        sesi.as_ref().map(|s| s.is_busy()).unwrap_or(false)
                    };
                    if sibuk {
                        continue;
                    }
                    for job in schedule::due_jobs(&store.jobs, chrono::Utc::now()) {
                        // Job yang foldernya belum disetujui di sesi ini tidak
                        // dijalankan; pengguna melihat tandanya di daftar job.
                        if !job.folder_approved
                            || !scheduler_state.paths.backup_dir_approved(&job.output_dir)
                        {
                            eprintln!(
                                "sqlsan: backup job \"{}\" is paused until its folder is picked again",
                                job.name
                            );
                            continue;
                        }
                        // Job dijalankan sebagai tugas terpisah: satu backup
                        // besar tidak boleh menahan tick berikutnya, dan job lain
                        // yang sudah jatuh tempo tidak ikut menunggu. Penjaga
                        // `running_jobs` di run_job mencegah salinan ganda kalau
                        // job yang sama masih berjalan saat tick berikutnya tiba.
                        let st = scheduler_state.clone();
                        let nama = job.name.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = run_job(&st, &job.id).await {
                                eprintln!("sqlsan: backup job \"{nama}\" failed: {}", e);
                            }
                        });
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_list_connections,
            app_load_notes,
            app_save_connection,
            app_delete_connection,
            app_test_connection,
            app_connect,
            app_save_ssh_password,
            app_delete_ssh_password,
            app_disconnect,
            app_session_info,
            app_info,
            app_update_check,
            app_update_fetch,
            app_update_cached,
            app_update_install_cached,
            app_update_discard,
            update_installer_kind,
            update_install_claim,
            update_install_release,
            app_close_window,
            app_cancel_close,
            app_log_update,
            app_busy,
            app_startup_request,
            app_startup_connect,
            app_pick_save_path,
            app_write_text_file,
            app_pick_open_path,
            app_pick_folder,
            app_list_backup_jobs,
            app_save_backup_job,
            app_delete_backup_job,
            app_run_backup_job,
            db_list_databases,
            db_load_objects,
            db_columns,
            db_indexes,
            db_foreign_keys,
            db_create_statement,
            db_object_source,
            db_key_columns,
            db_erd,
            db_run_query,
            db_run_script,
            db_cancel_query,
            db_preview_edit,
            db_apply_edit,
            db_apply_batch,
            db_preview_create_user,
            db_create_user,
            db_privileges,
            db_drop_user_preview,
            db_drop_user,
            db_privilege_preview,
            db_apply_privileges,
            db_export,
            db_load_design,
            db_create_table,
            db_alter_table,
            db_preview_create_table,
            db_preview_alter_table,
            db_dump,
            db_restore,
            db_import_csv,
            db_list_users,
            db_grants,
            db_process_list,
            db_kill_process,
            db_variables,
            db_set_variable,
            db_admin_sql,
            db_explain,
            db_classify_sql,
            db_use_database,
            db_release_tab,
            db_analyze,
            db_profile,
            db_build_query,
            db_compare_schema,
            db_schema_sync_script,
            db_compare_data,
            db_apply_sync_script
        ])
        .run(tauri::generate_context!());

    // Jangan panic: dengan panic=abort pengguna tidak melihat pesan apa pun.
    // Tulis alasannya ke berkas log di samping konfigurasi, lalu keluar dengan kode != 0.
    if let Err(e) = result {
        let dir = data_dir();
        let _ = std::fs::create_dir_all(&dir);
        let log = dir.join("startup-error.log");
        let msg = format!("SQLsan failed to start: {}\n\n{}", e, e);
        let _ = std::fs::write(&log, &msg);
        eprintln!("{}", msg);
        eprintln!("Detail ditulis ke {}", log.display());
        eprintln!("Jika ini mesin Windows, pastikan WebView2 Runtime terpasang.");
        std::process::exit(1);
    }
}

/// Penjaga lapisan perintah: setiap perintah yang dideklarasikan harus
/// terdaftar, dan jalur data yang dipakai perintah harus benar-benar
/// mengembalikan isi berkas - bukan daftar kosong yang terbaca "berhasil".
///
/// Yang dijaga di sini persis jenis kegagalan yang tidak terlihat dari tes
/// core: perintah ada di backend tetapi lupa didaftarkan di
/// `generate_handler![]`, sehingga UI memanggilnya dan Tauri menolaknya.
#[cfg(test)]
mod uji_perintah {
    use super::*;
    use sqlsan_db::config::SslMode;

    /// Nama fungsi yang diberi atribut `#[tauri::command]`, dibaca dari sumber.
    fn dideklarasikan(sumber: &str) -> Vec<String> {
        let baris: Vec<&str> = sumber.lines().collect();
        let mut hasil = Vec::new();
        for (i, baris_ini) in baris.iter().enumerate() {
            if baris_ini.trim() != "#[tauri::command]" {
                continue;
            }
            for lanjut in &baris[i + 1..] {
                let bersih = lanjut.trim();
                if bersih.starts_with("///") || bersih.is_empty() {
                    continue;
                }
                let sisa = bersih
                    .strip_prefix("pub async fn ")
                    .or_else(|| bersih.strip_prefix("pub fn "))
                    .or_else(|| bersih.strip_prefix("async fn "))
                    .or_else(|| bersih.strip_prefix("fn "));
                let Some(sisa) = sisa else { continue };
                let nama = sisa
                    .split(|huruf: char| huruf == '(' || huruf == '<' || huruf.is_whitespace())
                    .next()
                    .unwrap_or_default();
                if !nama.is_empty() {
                    hasil.push(nama.to_string());
                }
                break;
            }
        }
        hasil
    }

    fn terdaftar(sumber: &str) -> Vec<String> {
        let sesudah = sumber
            .split("generate_handler![")
            .nth(1)
            .expect("generate_handler! tidak ditemukan di lib.rs");
        sesudah
            .split(']')
            .next()
            .unwrap_or_default()
            .split(',')
            .map(|bagian| bagian.trim().to_string())
            .filter(|bagian| !bagian.is_empty())
            .collect()
    }

    #[test]
    fn setiap_perintah_terdaftar_di_generate_handler() {
        let sumber = include_str!("lib.rs");
        let dideklarasikan = dideklarasikan(sumber);
        assert!(
            dideklarasikan.len() > 10,
            "hanya {} perintah yang terbaca dari lib.rs; pembacaan sumbernya yang salah",
            dideklarasikan.len()
        );
        let terdaftar = terdaftar(sumber);
        for nama in &dideklarasikan {
            assert!(
                terdaftar.iter().any(|t| t == nama),
                "perintah {nama} dideklarasikan dengan #[tauri::command] tetapi tidak terdaftar di generate_handler![]; UI akan memanggilnya dan Tauri akan menolaknya"
            );
        }
    }

    /// `app_list_connections` membaca berkas lewat `AppState::load_connections`.
    /// Tes ini menulis satu koneksi ke folder data sementara, lalu memastikan
    /// jalur yang sama mengembalikan koneksi itu - bukan daftar kosong.
    #[test]
    fn daftar_koneksi_mengembalikan_data_yang_tersimpan() {
        let folder = std::env::temp_dir().join(format!("sqlsan-uji-perintah-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).expect("folder data uji dibuat");

        let state = AppState {
            session: Mutex::new(None),
            data_dir: folder.clone(),
            close_answered: std::sync::atomic::AtomicBool::new(true),
            startup: None,
            paths: paths::ApprovedPaths::new(),
            load_notes: std::sync::Mutex::new(Vec::new()),
            running_jobs: schedule::Running::default(),
        };

        let koneksi = ConnectionConfig {
            id: "conn-uji".to_string(),
            name: "Server uji".to_string(),
            host: "127.0.0.1".to_string(),
            port: 3306,
            user: "root".to_string(),
            default_database: "mysql".to_string(),
            ssl_mode: SslMode::Preferred,
            ssl_ca_path: None,
            read_only: false,
            ssh: None,
            connect_timeout_secs: 10,
        };
        let isi = serde_json::to_vec(&vec![koneksi]).expect("koneksi bisa diserialkan");
        std::fs::write(state.connections_path(), isi).expect("berkas koneksi tertulis");

        let daftar = state
            .load_connections()
            .expect("daftar koneksi harus terbaca");
        assert_eq!(daftar.len(), 1, "koneksi yang tersimpan tidak terbaca");
        assert_eq!(daftar[0].id, "conn-uji");
        assert_eq!(daftar[0].host, "127.0.0.1");
        assert_eq!(daftar[0].port, 3306);
        assert_eq!(daftar[0].user, "root");

        let _ = std::fs::remove_dir_all(&folder);
    }
}
