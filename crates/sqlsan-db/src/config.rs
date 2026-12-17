use serde::{Deserialize, Serialize};

/// Mode SSL, sepadan dengan MySQL `--ssl-mode`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SslMode {
    Disabled,
    Preferred,
    Required,
    VerifyCa,
    VerifyIdentity,
}

impl Default for SslMode {
    fn default() -> Self {
        SslMode::Preferred
    }
}

impl SslMode {
    pub fn to_sqlx(self) -> sqlx::mysql::MySqlSslMode {
        use sqlx::mysql::MySqlSslMode as M;
        match self {
            SslMode::Disabled => M::Disabled,
            SslMode::Preferred => M::Preferred,
            SslMode::Required => M::Required,
            SslMode::VerifyCa => M::VerifyCa,
            SslMode::VerifyIdentity => M::VerifyIdentity,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            SslMode::Disabled => "Nonaktif",
            SslMode::Preferred => "Preferred (if the server supports it)",
            SslMode::Required => "Required",
            SslMode::VerifyCa => "Required + verify CA",
            SslMode::VerifyIdentity => "Required + verify CA & host",
        }
    }
}

/// Konfigurasi SSH tunnel. Tunnel dijalankan lewat klien `ssh` bawaan sistem
/// (Windows 10/11 sudah menyertakan OpenSSH). Autentikasi memakai private key.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SshConfig {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub private_key_path: String,
    /// Host tujuan dilihat dari mesin SSH (biasanya 127.0.0.1).
    pub remote_host: String,
    pub remote_port: u16,
    /// Port lokal untuk tunnel; 0 = pilih otomatis.
    #[serde(default)]
    pub local_port: u16,
}

impl Default for SshConfig {
    fn default() -> Self {
        SshConfig {
            host: String::new(),
            port: 22,
            user: String::new(),
            private_key_path: String::new(),
            remote_host: "127.0.0.1".to_string(),
            remote_port: 3306,
            local_port: 0,
        }
    }
}

/// Satu koneksi tersimpan. Password TIDAK ada di sini: disimpan di Windows
/// Credential Manager lewat crate UI, dan diteruskan hanya saat membuka koneksi.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ConnectionConfig {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    #[serde(default)]
    pub default_database: String,
    #[serde(default)]
    pub ssl_mode: SslMode,
    #[serde(default)]
    pub ssl_ca_path: Option<String>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub ssh: Option<SshConfig>,
    /// Batas waktu koneksi (detik).
    #[serde(default = "default_timeout")]
    pub connect_timeout_secs: u64,
}

fn default_timeout() -> u64 {
    10
}

impl ConnectionConfig {
    pub fn new(name: &str, host: &str, port: u16, user: &str) -> Self {
        ConnectionConfig {
            id: String::new(),
            name: name.to_string(),
            host: host.to_string(),
            port,
            user: user.to_string(),
            default_database: String::new(),
            ssl_mode: SslMode::default(),
            ssl_ca_path: None,
            read_only: false,
            ssh: None,
            connect_timeout_secs: default_timeout(),
        }
    }

    pub fn validate(&self) -> crate::DbResult<()> {
        if self.host.trim().is_empty() {
            return Err(crate::DbError::Msg("Host is empty".into()));
        }
        if self.user.trim().is_empty() {
            return Err(crate::DbError::Msg("User is empty".into()));
        }
        if self.port == 0 {
            return Err(crate::DbError::Msg("Port is not valid".into()));
        }
        if let Some(ssh) = &self.ssh {
            if ssh.host.trim().is_empty() || ssh.user.trim().is_empty() {
                return Err(crate::DbError::Msg(
                    "SSH tunnel needs an SSH host and user".into(),
                ));
            }
            if ssh.private_key_path.trim().is_empty() {
                return Err(crate::DbError::Msg(
                    "SQLsan SSH tunnels support private key authentication only".into(),
                ));
            }
        }
        Ok(())
    }

    /// URL koneksi tanpa password, untuk log dan pesan galat.
    pub fn describe(&self) -> String {
        format!("{}@{}:{}", self.user, self.host, self.port)
    }
}
