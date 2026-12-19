use std::fmt;

/// Kesalahan lapisan database. Pesan dibuat untuk dibaca pengguna aplikasi.
#[derive(Debug)]
pub enum DbError {
    Sqlx(sqlx::Error),
    Msg(String),
    /// Aksi ditolak oleh aturan keamanan SQLsan (read-only, butuh konfirmasi, tanpa primary key).
    Denied(String),
    Io(std::io::Error),
    Json(serde_json::Error),
    Unsupported(String),
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DbError::Sqlx(e) => write!(f, "{}", describe_sqlx(e)),
            DbError::Msg(m) => write!(f, "{}", m),
            DbError::Denied(m) => write!(f, "ditolak: {}", m),
            DbError::Io(e) => write!(f, "file error: {}", e),
            DbError::Json(e) => write!(f, "JSON error: {}", e),
            DbError::Unsupported(m) => write!(f, "not supported: {}", m),
        }
    }
}

impl std::error::Error for DbError {}

impl From<sqlx::Error> for DbError {
    fn from(e: sqlx::Error) -> Self {
        DbError::Sqlx(e)
    }
}
impl From<std::io::Error> for DbError {
    fn from(e: std::io::Error) -> Self {
        DbError::Io(e)
    }
}
impl From<serde_json::Error> for DbError {
    fn from(e: serde_json::Error) -> Self {
        DbError::Json(e)
    }
}

pub type DbResult<T> = Result<T, DbError>;

/// Penanda pengganti klausa yang ditempelkan aplikasi di dalam pesan galat.
const APP_CLAUSE_MARK: &str = "/* added by SQLsan */";

impl DbError {
    /// Sembunyikan klausa yang ditempelkan aplikasi (mis. " LIMIT 10 OFFSET 0")
    /// dari pesan galat server.
    ///
    /// P3-12: server mengutip potongan SQL di sekitar galat. Karena SQLsan
    /// menempelkan LIMIT/OFFSET sendiri untuk paginasi, pengguna melihat teks yang
    /// tidak pernah ia tulis ("near 'GROUP LIMIT 10 OFFSET 0'"). Klausa itu diganti
    /// penanda supaya jelas bagian mana yang ditambahkan aplikasi, dan sisanya
    /// tetap SQL pengguna.
    pub fn hide_appended_clauses(self, clauses: &[String]) -> DbError {
        let teks = self.to_string();
        let mut hasil = teks.clone();
        for c in clauses {
            let bersih = c.trim();
            if bersih.is_empty() {
                continue;
            }
            // Server mengutip mulai dari token pertama klausa ("near 'LIMIT 10
            // OFFSET 0'"), tanpa spasi pemisah yang kita tempelkan. Membandingkan
            // bentuk persis berarti pembersihan ini tidak pernah bekerja pada
            // pesan sungguhan.
            for bentuk in [c.as_str(), bersih] {
                if hasil.contains(bentuk) {
                    hasil = hasil.replace(bentuk, APP_CLAUSE_MARK);
                }
            }
            // Kutipan server dipotong pada sekitar 80 karakter, jadi klausa bisa
            // muncul hanya sebagian ("LIMIT 10 OFFS"). Buang ekor kutipan yang
            // cocok dengan awal klausa.
            if let Some(baru) = buang_ekor_kutipan(&hasil, bersih) {
                hasil = baru;
            }
        }
        if hasil == teks {
            self
        } else {
            DbError::Msg(hasil)
        }
    }
}

/// Buang ekor kutipan server ("near '...LIMIT 10 OFFS") yang cocok dengan awal
/// klausa yang ditempelkan aplikasi.
fn buang_ekor_kutipan(teks: &str, klausa: &str) -> Option<String> {
    let mulai = teks.rfind("near '")? + "near '".len();
    let sisa = &teks[mulai..];
    let akhir = sisa.find('\'')?;
    let kutipan = &sisa[..akhir];
    // Cari awalan klausa terpanjang (paling sedikit 6 karakter) yang menjadi ekor
    // kutipan itu.
    let klausa_chars: Vec<char> = klausa.chars().collect();
    let kutipan_chars: Vec<char> = kutipan.chars().collect();
    let maks = klausa_chars.len().min(kutipan_chars.len());
    for panjang in (6..=maks).rev() {
        let awal = &klausa_chars[..panjang];
        if kutipan_chars.ends_with(awal) {
            let potong = kutipan_chars.len() - panjang;
            let ekor: String = kutipan_chars[potong..].iter().collect();
            let mut hasil = String::with_capacity(teks.len());
            hasil.push_str(&teks[..mulai]);
            hasil.push_str(&kutipan_chars[..potong].iter().collect::<String>());
            hasil.push_str(APP_CLAUSE_MARK);
            hasil.push_str(&sisa[akhir..]);
            debug_assert!(hasil.contains(APP_CLAUSE_MARK));
            debug_assert!(!ekor.is_empty());
            return Some(hasil);
        }
    }
    None
}

fn describe_sqlx(e: &sqlx::Error) -> String {
    if let sqlx::Error::Database(db) = e {
        let code = db.code().map(|c| c.into_owned()).unwrap_or_default();
        let state = db
            .try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>()
            .map(|m| m.number())
            .unwrap_or(0);
        let mut s = String::new();
        if !code.is_empty() {
            s.push_str(&format!("[{}] ", code));
        }
        if state != 0 {
            s.push_str(&format!("(errno {}) ", state));
        }
        s.push_str(db.message());
        // Collation: MySQL 8 dan MariaDB 10.11 membawa daftar collation yang
        // berbeda, jadi collation yang sah di satu server bisa tidak dikenal di
        // server lain. Pesan server menyebut namanya; yang perlu ditambahkan
        // adalah sebabnya dan langkah berikutnya.
        if state == 1273 || db.message().to_lowercase().contains("unknown collation") {
            s.push_str(
                " This server does not know that collation. MySQL 8 and MariaDB ship different collation lists, so a collation that works on one server may not exist on the other. Pick a collation this server supports, or create the table on the server that has it.",
            );
        }
        return s;
    }
    match e {
        sqlx::Error::RowNotFound => "row not found".to_string(),
        sqlx::Error::PoolTimedOut => "connection timed out (pool timeout)".to_string(),
        sqlx::Error::Io(io) => format!("connection failed: {}", io),

        sqlx::Error::Tls(t) => {
            // Pesan rustls memuat URL dokumentasi pustaka dan istilah protokol.
            // Pengguna tidak bisa berbuat apa pun dengan itu; yang berguna:
            // apa yang gagal dan di mana jalan keluarnya.
            let teks = t.to_string();
            let tanpa_url = teks
                .split_whitespace()
                .filter(|k| !k.starts_with("http"))
                .collect::<Vec<_>>()
                .join(" ");
            format!(
                "The secure connection could not be set up: {tanpa_url}. Check the SSL mode and the certificate files in the connection settings, then reconnect."
            )
        }
        other => {
            let text = other.to_string();
            // Pesan internal crate: "RSA auth backend disabled; enable feature
            // `mysql-rsa`". Itu instruksi untuk pengembang, bukan untuk pengguna
            // aplikasi desktop, dan pengguna tidak bisa berbuat apa pun dengan
            // nama fitur Cargo. Sebab yang bisa dipahami: server meminta
            // autentikasi aman yang tidak bisa diselesaikan di jalur ini, dan ada
            // dua jalan keluar yang benar-benar bisa ditempuh pengguna.
            let lower = text.to_lowercase();
            if lower.contains("rsa auth backend") || lower.contains("mysql-rsa") {
                return "The server asked for a secure login (caching_sha2_password) that could not be completed on this connection. Turn on SSL in the connection settings and reconnect, or ask the database administrator for a user with the mysql_native_password plugin.".to_string();
            }
            text
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pesan_rsa_untuk_pengembang_diganti_kalimat_pengguna() {
        // Pesan asli sqlx: "error with configuration: RSA auth backend disabled;
        // enable feature `mysql-rsa` ...". Pengguna aplikasi desktop tidak bisa
        // mengaktifkan fitur Cargo, jadi kalimatnya harus menyebut dua jalan
        // keluar yang benar-benar bisa ditempuh.
        let e = sqlx::Error::Configuration(
            "RSA auth backend disabled; enable feature `mysql-rsa` (or `rsa` if using sqlx-mysql directly) or use TLS."
                .to_string()
                .into(),
        );
        let pesan = DbError::Sqlx(e).to_string();
        assert!(pesan.contains("secure login"), "pesan: {pesan}");
        assert!(pesan.contains("Turn on SSL"), "pesan: {pesan}");
        assert!(pesan.contains("mysql_native_password"), "pesan: {pesan}");
        // Nama fitur Cargo tidak boleh sampai ke layar pengguna.
        assert!(!pesan.contains("mysql-rsa"), "pesan: {pesan}");
        assert!(!pesan.to_lowercase().contains("cargo"), "pesan: {pesan}");
    }

    #[test]
    fn galat_konfigurasi_lain_tidak_diterjemahkan() {
        let e = sqlx::Error::Configuration("invalid port".to_string().into());
        assert_eq!(
            DbError::Sqlx(e).to_string(),
            "error with configuration: invalid port"
        );
    }

    #[test]
    fn galat_tls_kehilangan_url_dokumentasi_dan_menyebut_jalan_keluar() {
        let e = sqlx::Error::Tls(
            "invalid peer certificate: UnknownIssuer: https://docs.rs/rustls/latest/x.html"
                .to_string()
                .into(),
        );
        let pesan = DbError::Sqlx(e).to_string();
        assert!(!pesan.contains("http"), "pesan: {pesan}");
        assert!(pesan.contains("secure connection"), "pesan: {pesan}");
        assert!(pesan.contains("SSL"), "pesan: {pesan}");
        assert!(pesan.contains("reconnect"), "pesan: {pesan}");
    }
}
