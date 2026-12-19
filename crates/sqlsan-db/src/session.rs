//! Sesi koneksi: pool, info server, batalkan query, mode read-only.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sqlx::mysql::{MySql, MySqlConnectOptions, MySqlPoolOptions};
use sqlx::pool::PoolConnection;
use sqlx::{Connection, MySqlPool, Row};

use crate::config::ConnectionConfig;
use crate::error::{DbError, DbResult};
use crate::tunnel::{start_ssh_tunnel_auth, TunnelHandle};
use crate::value::ResultSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Flavor {
    MySql,
    MariaDb,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ServerInfo {
    pub version: String,
    pub flavor: Flavor,
    pub comment: String,
    pub lower_case_table_names: i64,
    pub charset: String,
    /// Sidik jari SHA256 host key SSH yang dipercaya pada sambungan ini (hanya
    /// kalau lewat tunnel). Ditampilkan ke pengguna: sambungan pertama memakai
    /// kepercayaan-saat-pertama, dan ia berhak tahu kunci mana yang dipercaya.
    #[serde(default)]
    pub ssh_fingerprint: Option<String>,
    /// Port lokal yang benar-benar dipakai (berbeda dari cfg.port bila lewat tunnel).
    pub effective_host: String,
    pub effective_port: u16,
}

impl ServerInfo {
    pub fn flavor_label(&self) -> &'static str {
        match self.flavor {
            Flavor::MySql => "MySQL",
            Flavor::MariaDb => "MariaDB",
        }
    }
}

/// Slot kueri yang dilepas saat di-drop. Dipakai query.rs supaya jalur galat
/// (termasuk galat callback ekspor) tidak meninggalkan id koneksi di slot, yang
/// membuat tombol Cancel menembak koneksi yang salah.
pub struct QuerySlotGuard<'a> {
    session: &'a Session,
    key: String,
}

impl Drop for QuerySlotGuard<'_> {
    fn drop(&mut self) {
        self.session.set_current_query(&self.key, None);
    }
}

/// Penanda pekerjaan admin yang aktif; dilepas saat di-drop.
pub struct AdminWorkGuard<'a> {
    session: &'a Session,
}

impl Drop for AdminWorkGuard<'_> {
    fn drop(&mut self) {
        self.session.admin_busy.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Batas jumlah tab yang boleh memegang koneksi tetapnya sendiri.
///
/// Setiap tab tetap memakai satu koneksi server selama tab itu hidup. Batas ini
/// menjaga agar membuka banyak tab tidak menghabiskan koneksi server: tab yang
/// paling lama tidak dipakai dilepas lebih dulu, dan pengguna diberi tahu.
pub const MAX_STICKY_TABS: usize = 6;

/// Koneksi tetap milik satu tab.
struct TabEntry {
    /// Pool berisi tepat satu koneksi: acquire kedua menunggu, sehingga
    /// perintah di satu tab berjalan berurutan di koneksi yang sama.
    pool: MySqlPool,
    last_used: std::time::Instant,
    /// Id koneksi server yang sudah disiapkan (read-only, USE database aktif).
    /// Bila pool mengganti koneksinya (mis. setelah server memutus), id berubah
    /// dan penyiapan dijalankan lagi.
    conn_id: Option<u64>,
}

/// Berkas known_hosts milik pengguna saat ini, atau jalur bawaan bila home tidak
/// bisa ditentukan.
fn known_hosts_path() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    std::path::PathBuf::from(home)
        .join(".ssh")
        .join("known_hosts")
}

pub struct Session {
    pub cfg: ConnectionConfig,
    admin: MySqlPool,
    work: MySqlPool,
    info: ServerInfo,
    secret: Arc<String>,
    current_query_id: Arc<Mutex<std::collections::HashMap<String, u64>>>,
    /// Pekerjaan panjang di koneksi admin (dump, restore, impor CSV) yang tidak
    /// punya id kueri. Dihitung di `is_busy` supaya pemasangan pembaruan menunggu
    /// pekerjaan itu, bukan hanya kueri yang lewat query.rs.
    admin_busy: Arc<AtomicUsize>,
    /// Database aktif (hasil USE terakhir) yang dipakai setiap koneksi baru.
    active_db: Arc<Mutex<String>>,
    /// Setelan koneksi, dipakai membuat koneksi tetap per tab.
    conn_opts: MySqlConnectOptions,
    /// Koneksi tetap per tab, kuncinya id tab editor.
    tabs: Mutex<std::collections::HashMap<String, TabEntry>>,
    tunnel: Option<TunnelHandle>,
}

impl Session {
    pub async fn connect(cfg: &ConnectionConfig, password: &str) -> DbResult<Session> {
        Session::connect_with_ssh_password(cfg, password, None, None).await
    }

    /// Seperti `connect`, tetapi tunnel SSH boleh memakai password.
    ///
    /// `ssh_password` dibaca pemanggil dari penyimpanan kredensial sistem dan
    /// `askpass_exe` adalah biner aplikasi ini (mode `--ssh-askpass`). Keduanya
    /// hanya dipakai kalau `cfg.ssh.auth` adalah Password.
    pub async fn connect_with_ssh_password(
        cfg: &ConnectionConfig,
        password: &str,
        ssh_password: Option<String>,
        askpass_exe: Option<std::path::PathBuf>,
    ) -> DbResult<Session> {
        cfg.validate()?;
        // Berkas SSL dan kunci SSH diperiksa di sini, bukan saat menyimpan:
        // pengguna boleh menyiapkan koneksi sebelum berkasnya ada.
        cfg.check_files()?;
        let (host, port, tunnel) = match &cfg.ssh {
            Some(ssh) => {
                // start_ssh_tunnel menunggu port lokal dengan sleep; jalankan di
                // thread blocking supaya worker tokio tidak tertahan sampai 15 detik.
                let ssh = ssh.clone();
                let pw = ssh_password.clone();
                let exe = askpass_exe.clone();
                let t = tokio::task::spawn_blocking(move || {
                    start_ssh_tunnel_auth(&ssh, pw.as_deref(), exe.as_deref())
                })
                .await
                .map_err(|e| DbError::Msg(format!("SSH tunnel task failed: {}", e)))??;
                let p = t.local_port;
                ("127.0.0.1".to_string(), p, Some(t))
            }
            None => (cfg.host.clone(), cfg.port, None),
        };
        let opts = build_options(cfg, &host, port, password)?;
        let timeout = Duration::from_secs(cfg.connect_timeout_secs.max(1));
        let admin = MySqlPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(timeout)
            .connect_with(opts.clone())
            .await?;
        let active_db = Arc::new(Mutex::new(cfg.default_database.clone()));
        let work = MySqlPoolOptions::new()
            .max_connections(4)
            .acquire_timeout(timeout)
            .connect_with(opts.clone())
            .await?;
        let mut info = read_server_info(&admin, host, port).await?;
        if let Some(ssh) = &cfg.ssh {
            info.ssh_fingerprint =
                crate::tunnel::host_key_fingerprint(&known_hosts_path(), &ssh.host, ssh.port);
        }
        Ok(Session {
            cfg: cfg.clone(),
            admin,
            work,
            info,
            secret: Arc::new(password.to_string()),
            current_query_id: Arc::new(Mutex::new(std::collections::HashMap::new())),
            admin_busy: Arc::new(AtomicUsize::new(0)),
            active_db,
            conn_opts: opts,
            tabs: Mutex::new(std::collections::HashMap::new()),
            tunnel,
        })
    }

    /// Tutup pool dan tunnel. Dipakai saat koneksi diputus atau setelan berubah.
    pub async fn close(&self) {
        self.work.close().await;
        self.admin.close().await;
        let lepas: Vec<MySqlPool> = match self.tabs.lock() {
            Ok(mut g) => g.drain().map(|(_, e)| e.pool).collect(),
            Err(_) => Vec::new(),
        };
        for p in lepas {
            p.close().await;
        }
    }

    /// Koneksi tetap untuk satu tab.
    ///
    /// Satu tab memakai satu koneksi server selama tab itu hidup, sehingga
    /// `SET SESSION ...`, variabel `@x`, tabel sementara, dan `START TRANSACTION`
    /// berperilaku seperti yang diharapkan pengguna. Tanpa ini, setiap perintah
    /// bisa mendarat di koneksi pool yang berbeda dan keadaan sesi menghilang
    /// tanpa penjelasan.
    ///
    /// `key` kosong berarti tidak menempel: pakai pool kerja biasa.
    pub async fn tab_conn(&self, key: &str) -> DbResult<PoolConnection<MySql>> {
        if key.is_empty() {
            return self.work_conn().await;
        }
        let pool = self.tab_pool(key).await;
        let mut conn = pool.acquire().await?;
        let id = crate::query::connection_id(&mut conn).await.ok();
        let sudah_disiapkan = match self.tabs.lock() {
            Ok(g) => g.get(key).and_then(|e| e.conn_id) == id && id.is_some(),
            Err(_) => false,
        };
        if !sudah_disiapkan {
            self.enforce_read_only_on(&mut conn).await?;
            if let Ok(mut g) = self.tabs.lock() {
                if let Some(e) = g.get_mut(key) {
                    e.conn_id = id;
                    e.last_used = std::time::Instant::now();
                }
            }
        }
        Ok(conn)
    }

    /// Ambil (atau buat) pool satu koneksi milik tab ini, sekaligus melepas tab
    /// yang paling lama tidak dipakai bila jumlahnya sudah mencapai batas.
    async fn tab_pool(&self, key: &str) -> MySqlPool {
        let (pool, dilepas) = {
            let mut g = match self.tabs.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            if let Some(e) = g.get_mut(key) {
                e.last_used = std::time::Instant::now();
                (e.pool.clone(), None)
            } else {
                let mut dilepas = None;
                if g.len() >= MAX_STICKY_TABS {
                    // Lepas tab yang paling lama tidak dipakai.
                    if let Some(lama) = g
                        .iter()
                        .min_by_key(|(_, e)| e.last_used)
                        .map(|(k, _)| k.clone())
                    {
                        dilepas = g.remove(&lama).map(|e| e.pool);
                    }
                }
                let pool = MySqlPoolOptions::new()
                    .max_connections(1)
                    .acquire_timeout(Duration::from_secs(self.cfg.connect_timeout_secs.max(1)))
                    .connect_lazy_with(self.conn_opts.clone());
                g.insert(
                    key.to_string(),
                    TabEntry {
                        pool: pool.clone(),
                        last_used: std::time::Instant::now(),
                        conn_id: None,
                    },
                );
                (pool, dilepas)
            }
        };
        if let Some(p) = dilepas {
            p.close().await;
        }
        pool
    }

    /// Lepas koneksi tetap sebuah tab (dipanggil saat tab ditutup).
    pub async fn release_tab(&self, key: &str) {
        let pool = match self.tabs.lock() {
            Ok(mut g) => g.remove(key).map(|e| e.pool),
            Err(p) => p.into_inner().remove(key).map(|e| e.pool),
        };
        if let Some(p) = pool {
            p.close().await;
        }
    }

    /// Id tab yang sedang memegang koneksi tetap, untuk diagnostik dan uji.
    pub fn sticky_tab_count(&self) -> usize {
        self.tabs.lock().map(|g| g.len()).unwrap_or(0)
    }

    pub fn info(&self) -> &ServerInfo {
        &self.info
    }

    pub fn is_mariadb(&self) -> bool {
        self.info.flavor == Flavor::MariaDb
    }

    pub fn tunnel_command(&self) -> Option<String> {
        self.tunnel.as_ref().map(|t| t.command_line.clone())
    }

    pub async fn ping(&self) -> DbResult<()> {
        sqlx::query("SELECT 1").execute(&self.admin).await?;
        Ok(())
    }

    pub async fn admin_conn(&self) -> DbResult<PoolConnection<MySql>> {
        let mut conn = self.admin.acquire().await?;
        self.enforce_read_only_on(&mut conn).await?;
        Ok(conn)
    }

    /// Penegakan read-only di sisi server untuk koneksi apa pun (work, admin,
    /// maupun koneksi tunggal). Guard di Rust bisa punya celah; server tidak.
    async fn enforce_read_only_on(&self, conn: &mut sqlx::MySqlConnection) -> DbResult<()> {
        // #39: pengutipan literal kita memakai asumsi backslash = escape.
        sqlx::raw_sql(
            "SET SESSION sql_mode = REPLACE(@@SESSION.sql_mode, 'NO_BACKSLASH_ESCAPES', '')",
        )
        .execute(&mut *conn)
        .await?;
        // N10: koneksi idle yang dibuat sebelum ganti database tetap harus
        // memakai database aktif yang sekarang.
        let db = self.active_db.lock().map(|g| g.clone()).unwrap_or_default();
        if !db.is_empty() {
            let sql = format!("USE {}", crate::sqltext::quote_ident(&db));
            sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
                .execute(&mut *conn)
                .await?;
        }
        if self.cfg.read_only {
            sqlx::raw_sql("SET SESSION TRANSACTION READ ONLY")
                .execute(&mut *conn)
                .await?;
        }
        Ok(())
    }

    pub async fn work_conn(&self) -> DbResult<PoolConnection<MySql>> {
        let mut conn = self.work.acquire().await?;
        self.enforce_read_only_on(&mut conn).await?;
        Ok(conn)
    }

    /// Catat id koneksi untuk sebuah kunci (biasanya id tab editor). Setiap tab
    /// punya slot sendiri supaya Cancel di satu tab tidak membunuh query tab lain.
    pub fn set_current_query(&self, key: &str, id: Option<u64>) {
        if let Ok(mut g) = self.current_query_id.lock() {
            match id {
                Some(v) => {
                    g.insert(key.to_string(), v);
                }
                None => {
                    g.remove(key);
                }
            }
        }
    }

    /// Jumlah kueri yang sedang berjalan di semua tab. Dipakai penjaga
    /// pemasangan pembaruan: pemasangan ditahan selama angka ini bukan nol,
    /// karena memasang aplikasi di tengah kueri berarti menutup jendela yang
    /// sedang dipakai pengguna.
    pub fn running_query_count(&self) -> usize {
        self.current_query_id
            .lock()
            .map(|guard| guard.len())
            .unwrap_or(0)
    }

    /// Isi slot kueri untuk `key` dan kembalikan penjaga yang membersihkannya
    /// saat di-drop.
    pub fn hold_query_slot(&self, key: &str, id: Option<u64>) -> QuerySlotGuard<'_> {
        self.set_current_query(key, id);
        QuerySlotGuard {
            session: self,
            key: key.to_string(),
        }
    }

    /// Tandai pekerjaan admin sedang berjalan. Penanda dilepas oleh `Drop`,
    /// jadi galat, pembatalan, atau future yang di-drop tetap membersihkannya.
    pub fn begin_admin_work(&self) -> AdminWorkGuard<'_> {
        self.admin_busy.fetch_add(1, Ordering::SeqCst);
        AdminWorkGuard { session: self }
    }

    pub fn admin_busy_count(&self) -> usize {
        self.admin_busy.load(Ordering::SeqCst)
    }

    /// Benar bila ada kueri tab ATAU pekerjaan admin yang sedang berjalan.
    pub fn is_busy(&self) -> bool {
        self.running_query_count() > 0 || self.admin_busy_count() > 0
    }

    pub fn current_query(&self) -> Option<u64> {
        self.current_query_for("")
    }

    pub fn current_query_for(&self, key: &str) -> Option<u64> {
        self.current_query_id
            .lock()
            .ok()
            .and_then(|g| g.get(key).copied())
    }

    /// Batalkan query yang sedang berjalan di koneksi kerja (`KILL QUERY`).
    /// MySQL/MariaDB tidak punya pembatalan di level protokol, jadi dipakai
    /// koneksi kedua untuk membunuh query tersebut.
    pub async fn cancel(&self) -> DbResult<()> {
        self.cancel_key("").await
    }

    /// Batalkan query milik satu tab saja.
    pub async fn cancel_key(&self, key: &str) -> DbResult<()> {
        let id = match self.current_query_for(key) {
            Some(id) => id,
            None => {
                return Err(DbError::Msg(format!(
                    "no query is running in this tab to cancel (key {})",
                    if key.is_empty() { "-" } else { key }
                )))
            }
        };
        let mut conn = self.connect_single().await?;
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("KILL QUERY {}", id)))
            .execute(&mut conn)
            .await
            .map_err(|e| DbError::Msg(format!("failed to cancel query {}: {}", id, e)))?;
        Ok(())
    }

    /// Koneksi tunggal di luar pool, dipakai untuk KILL dan query admin cepat.
    pub async fn connect_single(&self) -> DbResult<sqlx::MySqlConnection> {
        let host = if self.tunnel.is_some() {
            "127.0.0.1".to_string()
        } else {
            self.cfg.host.clone()
        };
        let port = if let Some(t) = &self.tunnel {
            t.local_port
        } else {
            self.cfg.port
        };
        let opts = build_options(&self.cfg, &host, port, &self.secret)?;
        let mut conn = sqlx::mysql::MySqlConnection::connect_with(&opts).await?;
        self.enforce_read_only_on(&mut conn).await?;
        Ok(conn)
    }

    pub async fn use_database(&self, db: &str) -> DbResult<()> {
        if db.is_empty() {
            return Ok(());
        }
        // active_db baru diubah SETELAH USE berhasil: kalau database sudah
        // dihapus atau haknya dicabut, sesi server tetap di skema lama dan state
        // internal tidak boleh mengaku sudah pindah.
        let previous = self.active_db.lock().map(|g| g.clone()).unwrap_or_default();
        let mut conn = self.work_conn().await?;
        let result = sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "USE {}",
            crate::sqltext::quote_ident(db)
        )))
        .execute(&mut *conn)
        .await;
        match result {
            Ok(_) => {
                if let Ok(mut g) = self.active_db.lock() {
                    *g = db.to_string();
                }
                // Koneksi tetap tiap tab harus ikut pindah database pada perintah
                // berikutnya. Menandainya belum disiapkan membuat tab_conn()
                // menjalankan USE lagi di koneksi tab itu, tanpa menunggu tab
                // yang mungkin sedang menjalankan kueri panjang.
                if let Ok(mut g) = self.tabs.lock() {
                    for e in g.values_mut() {
                        e.conn_id = None;
                    }
                }
                Ok(())
            }
            Err(e) => {
                if let Ok(mut g) = self.active_db.lock() {
                    *g = previous;
                }
                Err(e.into())
            }
        }
    }

    /// Database yang sedang aktif menurut sesi ini (untuk uji dan log).
    pub fn active_database(&self) -> String {
        self.active_db.lock().map(|g| g.clone()).unwrap_or_default()
    }

    /// Jalankan query administrasi pada pool admin (metadata, SHOW, dsb).
    pub async fn fetch_admin(&self, sql: &str, max_rows: u32) -> DbResult<ResultSet> {
        let mut conn = self.admin_conn().await?;
        crate::query::fetch_rows(&mut conn, sql, max_rows).await
    }

    pub async fn exec_admin(&self, sql: &str) -> DbResult<u64> {
        let mut conn = self.admin_conn().await?;
        let res = sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
            .execute(&mut *conn)
            .await?;
        Ok(res.rows_affected())
    }
}

fn build_options(
    cfg: &ConnectionConfig,
    host: &str,
    port: u16,
    password: &str,
) -> DbResult<MySqlConnectOptions> {
    let mut o = MySqlConnectOptions::new()
        .host(host)
        .port(port)
        .username(&cfg.user)
        .password(password)
        .ssl_mode(cfg.ssl_mode.to_sqlx())
        // B6: charset koneksi utf8mb4 supaya server mengonversi kolom latin1/gbk
        // ke UTF-8 saat dikirim (bukan dikirim sebagai byte mentah).
        .charset("utf8mb4")
        .statement_cache_capacity(32);
    if !cfg.default_database.is_empty() {
        o = o.database(&cfg.default_database);
    }
    if let Some(ca) = &cfg.ssl_ca_path {
        if !ca.trim().is_empty() {
            o = o.ssl_ca(ca.clone());
        }
    }
    Ok(o)
}

async fn read_server_info(pool: &MySqlPool, host: String, port: u16) -> DbResult<ServerInfo> {
    let row = sqlx::query(
        "SELECT VERSION() AS v, @@version_comment AS c, @@lower_case_table_names AS l, \
         @@character_set_server AS s",
    )
    .fetch_one(pool)
    .await?;
    let version: String = row.try_get("v").unwrap_or_default();
    let comment: String = row.try_get("c").unwrap_or_default();
    let lctn: i64 = row.try_get("l").unwrap_or(0);
    let charset: String = row.try_get("s").unwrap_or_default();
    let flavor = if version.to_lowercase().contains("mariadb") {
        Flavor::MariaDb
    } else {
        Flavor::MySql
    };
    Ok(ServerInfo {
        ssh_fingerprint: None,
        version,
        flavor,
        comment,
        lower_case_table_names: lctn,
        charset,
        effective_host: host,
        effective_port: port,
    })
}

#[cfg(test)]
mod worker_tests {
    use super::*;
    use crate::config::SshConfig;
    use std::time::{Duration, Instant};

    /// Tunnel SSH menunggu port dengan sleep; itu harus berjalan di thread blocking,
    /// bukan di worker tokio. Dengan worker_threads = 1, ticker hanya bisa berjalan
    /// kalau worker tidak tertahan.
    ///
    /// Sejak `ConnectionConfig::check_files` memeriksa keberadaan berkas kunci
    /// saat menyambung, tes ini membuat berkas kunci sementara lebih dulu. Yang
    /// diukur tetap sama: apakah tunnel menahan worker. Tanpa berkas itu tes
    /// gagal cepat dengan "berkas tidak ada" dan tidak mengukur apa pun.
    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn connect_ssh_tidak_menahan_worker() {
        let key_path = std::env::temp_dir().join(format!("sqlsan-key-{}", std::process::id()));
        std::fs::write(&key_path, b"not a real key").unwrap();
        let mut cfg = ConnectionConfig::new("tunnel", "127.0.0.1", 3306, "u");
        cfg.ssh = Some(SshConfig {
            host: "127.0.0.1".into(),
            port: 65022,
            user: "nobody".into(),
            // Berkas kunci harus ada: connect() memeriksa keberadaannya lebih
            // dulu, dan yang diuji di sini adalah tunnel yang lambat, bukan
            // pesan "berkas tidak ada".
            private_key_path: key_path.to_string_lossy().to_string(),
            remote_host: "127.0.0.1".into(),
            remote_port: 3306,
            local_port: 0,
            auth: crate::config::SshAuth::Key,
        });
        let fut = Session::connect(&cfg, "x");
        tokio::pin!(fut);
        let start = Instant::now();
        let mut ticks = 0u32;
        loop {
            tokio::select! {
                _ = &mut fut => break,
                _ = tokio::time::sleep(Duration::from_millis(50)) => ticks += 1,
            }
            if start.elapsed() > Duration::from_millis(1500) {
                break;
            }
        }
        assert!(
            ticks >= 3,
            "worker tokio tertahan saat membuka tunnel SSH (ticks={ticks})"
        );
    }
}
