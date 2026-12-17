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
            DbError::Io(e) => write!(f, "kesalahan file: {}", e),
            DbError::Json(e) => write!(f, "kesalahan JSON: {}", e),
            DbError::Unsupported(m) => write!(f, "tidak didukung: {}", m),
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
        return s;
    }
    match e {
        sqlx::Error::RowNotFound => "baris tidak ditemukan".to_string(),
        sqlx::Error::PoolTimedOut => "koneksi habis waktu (pool timeout)".to_string(),
        sqlx::Error::Io(io) => format!("koneksi gagal: {}", io),
        sqlx::Error::Tls(t) => format!("TLS gagal: {}", t),
        other => other.to_string(),
    }
}
