use serde::{Deserialize, Serialize};

/// Mode SSL, sepadan dengan MySQL `--ssl-mode`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SslMode {
    Disabled,
    #[default]
    Preferred,
    Required,
    VerifyCa,
    VerifyIdentity,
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
            SslMode::Disabled => "Disabled",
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

/// Nilai yang ikut menyusun argumen `ssh`. Nilai yang dimulai tanda minus dibaca
/// ssh sebagai opsi - mis. user `-oProxyCommand=...` menjalankan perintah lokal
/// sebelum ssh menyambung - dan karakter di luar huruf/angka/titik/garis bawah/
/// minus membuat nilai itu tidak lagi satu kata. Ditolak dengan pesan yang
/// menyebut kolomnya, bukan dibiarkan sampai ke argv.
fn check_ssh_value(field: &str, value: &str) -> crate::DbResult<()> {
    let v = value.trim();
    if v.starts_with('-') {
        return Err(crate::DbError::Msg(format!(
            "SSH {field} must not start with \"-\": ssh would read it as an option, not as a value"
        )));
    }
    if !v
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(crate::DbError::Msg(format!(
            "SSH {field} may only contain letters, digits, dot, dash and underscore"
        )));
    }
    Ok(())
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
            check_ssh_value("host", &ssh.host)?;
            check_ssh_value("user", &ssh.user)?;
            if ssh.remote_host.trim().is_empty() {
                return Err(crate::DbError::Msg("SSH remote host is empty".into()));
            }
            check_ssh_value("remote host", &ssh.remote_host)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    fn with_ssh(host: &str, user: &str, remote_host: &str) -> ConnectionConfig {
        let mut cfg = ConnectionConfig::new("demo", "127.0.0.1", 3306, "demo");
        cfg.ssh = Some(SshConfig {
            host: host.to_string(),
            port: 22,
            user: user.to_string(),
            private_key_path: "/keys/id_ed25519".to_string(),
            remote_host: remote_host.to_string(),
            remote_port: 3306,
            local_port: 0,
        });
        cfg
    }

    #[test]
    fn normal_ssh_profile_is_still_valid() {
        let cfg = with_ssh("bastion.example", "tunnel", "10.0.0.5");
        assert!(cfg.validate().is_ok());
    }

    #[test]
    fn ssh_user_starting_with_dash_is_rejected() {
        // "-oProxyCommand=..." akan dibaca ssh sebagai opsi dan menjalankan
        // perintah lokal; nilai seperti ini harus berhenti di validate().
        let cfg = with_ssh(
            "bastion.example",
            "-oProxyCommand=touch /tmp/pwned",
            "10.0.0.5",
        );
        let err = cfg.validate().expect_err("profil berbahaya harus ditolak");
        let msg = err.to_string();
        assert!(
            msg.contains("SSH user"),
            "pesan harus menyebut kolomnya: {msg}"
        );
        assert!(msg.contains('-'), "pesan harus menyebut tanda minus: {msg}");
    }

    #[test]
    fn ssh_host_and_remote_host_starting_with_dash_are_rejected() {
        let cfg = with_ssh("-oProxyCommand=touch /tmp/pwned", "tunnel", "10.0.0.5");
        assert!(cfg.validate().is_err());
        let cfg = with_ssh(
            "bastion.example",
            "tunnel",
            "-oProxyCommand=touch /tmp/pwned",
        );
        let msg = cfg
            .validate()
            .expect_err("remote host berbahaya harus ditolak")
            .to_string();
        assert!(
            msg.contains("SSH remote host"),
            "pesan harus menyebut kolomnya: {msg}"
        );
    }

    #[test]
    fn ssh_values_with_shell_characters_are_rejected() {
        for bad in [
            "tunnel;rm -rf /",
            "tunnel`id`",
            "tunnel$(id)",
            "tunnel name",
            "tunnel|x",
        ] {
            let cfg = with_ssh("bastion.example", bad, "10.0.0.5");
            assert!(cfg.validate().is_err(), "harus ditolak: {bad}");
        }
    }
}
