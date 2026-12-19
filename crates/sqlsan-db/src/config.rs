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

/// Cara autentikasi ke server SSH.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SshAuth {
    /// Private key di berkas (bawaan, perilaku lama).
    #[default]
    Key,
    /// Password. Passwordnya TIDAK disimpan di berkas konfigurasi; ia dibaca dari
    /// Credential Manager dan diteruskan ke `ssh` lewat program askpass.
    Password,
}

/// Konfigurasi SSH tunnel. Tunnel dijalankan lewat klien `ssh` bawaan sistem
/// (Windows 10/11 sudah menyertakan OpenSSH). Autentikasi memakai private key
/// atau password.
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
    /// Cara autentikasi; bawaan private key supaya konfigurasi lama tetap sah.
    #[serde(default)]
    pub auth: SshAuth,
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
            auth: SshAuth::Key,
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

/// Nilai yang ikut menyusun argumen `ssh`. Yang berbahaya hanya satu: nilai
/// yang dimulai tanda minus dibaca ssh sebagai opsi - mis. user
/// `-oProxyCommand=...` menjalankan perintah lokal. Tidak ada shell di jalur ini
/// (Command::new tanpa cmd.exe/sh), jadi titik dua, garis miring terbalik, spasi,
/// dan tanda kurung tidak berbahaya dan harus dibiarkan lewat: host IPv6,
/// "host:port", dan user domain "CORP\\deploy" adalah profil yang sah.
/// Karakter kontrol (baris baru, NUL, tab) tetap ditolak karena bisa memecah
/// nilai menjadi dua baris perintah.
fn check_ssh_value(field: &str, value: &str) -> crate::DbResult<()> {
    let v = value.trim();
    // Karakter kontrol diperiksa pada nilai MENTAH: nilai "\nhost" atau
    // "host\t" dulu lolos karena trim membuangnya lebih dulu, sementara
    // ssh_args memakai nilai mentah.
    if value.chars().any(|c| c.is_control()) {
        return Err(crate::DbError::Msg(format!(
            "SSH {field} must not contain control characters (newline, tab, NUL)"
        )));
    }
    // Spasi di awal/akhir juga ditolak, bukan dibuang diam-diam: ssh_args
    // memakai nilai apa adanya, jadi nilai yang berbeda dari trim-nya akan
    // menghasilkan argumen yang berbeda dari yang diperiksa di sini.
    if value != v {
        return Err(crate::DbError::Msg(format!(
            "SSH {field} must not start or end with spaces"
        )));
    }
    if v.starts_with('-') {
        return Err(crate::DbError::Msg(format!(
            "SSH {field} must not start with \"-\": ssh would read it as an option, not as a value"
        )));
    }
    Ok(())
}

/// Huruf, angka, titik, garis bawah, strip, dan plus: itu yang diterima ssh
/// untuk nama user. Karakter lain (garis miring terbalik, spasi, kutip) ditolak
/// ssh jauh kemudian dengan pesan yang tidak menyebut kolomnya.
fn check_ssh_user(value: &str) -> crate::DbResult<()> {
    if value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
    {
        return Ok(());
    }
    Err(crate::DbError::Msg(
        "SSH user may contain only letters, digits, dot, underscore, dash, and plus: ssh rejects other characters in a remote user name"
            .into(),
    ))
}

/// Spasi di dalam nilai host/nama: tidak berbahaya (tidak ada shell), tetapi
/// selalu salah dan baru gagal jauh kemudian saat autentikasi. Path kunci tidak
/// lewat sini karena path Windows boleh memuat spasi.
fn check_no_spaces(field: &str, value: &str) -> crate::DbResult<()> {
    if value.chars().any(|c| c.is_whitespace()) {
        return Err(crate::DbError::Msg(format!(
            "SSH {field} must not contain spaces"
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
            // Port 0 ditolak ssh dengan "Bad port '0'"; periksa di sini supaya
            // pesannya menyebut kolom yang salah, bukan datang dari ssh.
            if ssh.port == 0 {
                return Err(crate::DbError::Msg(
                    "SSH port is not valid: it must be between 1 and 65535".into(),
                ));
            }
            if ssh.remote_port == 0 {
                return Err(crate::DbError::Msg(
                    "SSH remote port is not valid: it must be between 1 and 65535".into(),
                ));
            }
            check_ssh_value("host", &ssh.host)?;
            check_ssh_value("user", &ssh.user)?;
            check_no_spaces("host", &ssh.host)?;
            check_no_spaces("user", &ssh.user)?;
            if ssh.user.contains('@') {
                // Tujuan disusun sebagai user@host; '@' di nama user membuat
                // tujuan "a@b@host" dan autentikasi gagal tanpa penjelasan.
                return Err(crate::DbError::Msg(
                    "SSH user must not contain \"@\": the destination is built as user@host".into(),
                ));
            }
            // Nama user diperiksa dengan aturan ssh sendiri. Dulu "CORP\\deploy"
            // disebut sah di sini, padahal ssh menolaknya ("remote username
            // contains invalid characters") dan pengguna hanya melihat galat ssh.
            check_ssh_user(&ssh.user)?;
            if ssh.remote_host.trim().is_empty() {
                return Err(crate::DbError::Msg("SSH remote host is empty".into()));
            }
            check_ssh_value("remote host", &ssh.remote_host)?;
            check_no_spaces("remote host", &ssh.remote_host)?;
            // Bentuk yang lolos di sini harus bisa diurai menjadi host+port,
            // kalau tidak ssh yang mengeluh dengan pesan tanpa nama kolom.
            crate::tunnel::parse_remote_host(&ssh.remote_host)?;
            if ssh.private_key_path.trim().is_empty() {
                return Err(crate::DbError::Msg(
                    "SQLsan SSH tunnels support private key authentication only".into(),
                ));
            }
            // Path kunci juga masuk argv sebagai satu elemen; baris baru di
            // dalamnya membuat ssh gagal dengan pesan yang tidak menyebut baris
            // baru, jadi nilainya diperiksa mentah seperti kolom lain.
            check_ssh_value("private key path", &ssh.private_key_path)?;
        }
        Ok(())
    }

    /// Periksa berkas yang dirujuk konfigurasi, saat menyambung.
    ///
    /// Sengaja TIDAK dipanggil saat menyimpan: pengguna sering menyiapkan
    /// koneksi sebelum berkas kuncinya ada. Pesannya menyebut path persis dan
    /// apa yang salah, bukan meneruskan galat dari driver atau ssh.
    pub fn check_files(&self) -> crate::DbResult<()> {
        use crate::DbError;
        if matches!(self.ssl_mode, SslMode::VerifyCa | SslMode::VerifyIdentity) {
            let ca = self
                .ssl_ca_path
                .as_deref()
                .map(|p| p.trim())
                .filter(|p| !p.is_empty());
            match ca {
                None => {
                    return Err(DbError::Msg(format!(
                        "SSL mode \"{}\" needs a CA file. Choose one in the connection settings.",
                        self.ssl_mode.label()
                    )))
                }
                Some(path) => {
                    let p = std::path::Path::new(path);
                    if !p.exists() {
                        return Err(DbError::Msg(format!(
                            "SSL CA file not found: {path}. Check the path in the connection settings."
                        )));
                    }
                    if p.is_dir() {
                        return Err(DbError::Msg(format!(
                            "SSL CA path is a folder, not a file: {path}. Choose the certificate file itself."
                        )));
                    }
                }
            }
        }
        if let Some(ssh) = &self.ssh {
            let path = ssh.private_key_path.trim();
            if !path.is_empty() {
                let p = std::path::Path::new(path);
                if !p.exists() {
                    return Err(DbError::Msg(format!(
                        "SSH private key file not found: {path}. Check the path in the connection settings."
                    )));
                }
                if p.is_dir() {
                    return Err(DbError::Msg(format!(
                        "SSH private key path is a folder, not a file: {path}. Choose the key file itself."
                    )));
                }
            }
        }
        Ok(())
    }

    /// Pastikan setiap id unik dan tidak kosong. Id kembar membuat sunting dan
    /// hapus mengenai koneksi yang salah, karena keduanya mencari lewat id.
    pub fn dedupe_ids(list: &mut [ConnectionConfig], notes: &mut Vec<String>) {
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        for cfg in list.iter_mut() {
            if cfg.id.trim().is_empty() {
                cfg.id = format!("conn-recovered-{}", chrono::Utc::now().timestamp_millis());
                notes.push(format!("{}: empty id replaced with {}", cfg.name, cfg.id));
            }
            if !seen.insert(cfg.id.clone()) {
                let mut n = 2;
                loop {
                    let candidate = format!("{}-{}", cfg.id, n);
                    if seen.insert(candidate.clone()) {
                        notes.push(format!(
                            "{}: duplicate id {} renamed to {}",
                            cfg.name, cfg.id, candidate
                        ));
                        cfg.id = candidate;
                        break;
                    }
                    n += 1;
                }
            }
        }
    }

    /// Perbaiki nilai yang tidak masuk akal pada satu entri JSON sebelum entri
    /// itu diurai, dan catat setiap perubahan. Dipakai saat memuat
    /// connections.json: berkas yang disunting tangan atau rusak sebagian tidak
    /// boleh membatalkan seluruh daftar koneksi.
    pub fn fix_json_entry(entry: &mut serde_json::Value, notes: &mut Vec<String>) {
        let Some(obj) = entry.as_object_mut() else {
            notes.push("an entry that is not an object was skipped".to_string());
            return;
        };
        let label = obj
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("(unnamed)")
            .to_string();
        // Port: nilai di luar 1..=65535 dijepit ke 3306, bukan dibiarkan gagal
        // di dalam driver dengan pesan yang tidak menyebut kolom.
        let key = "port";
        {
            if let Some(v) = obj.get_mut(key) {
                let fixed = match v.as_i64() {
                    Some(n) if (1..=65535).contains(&n) => Some(n),
                    Some(n) => {
                        notes.push(format!(
                            "{label}: {key} {n} is outside 1-65535, set to 3306"
                        ));
                        Some(3306)
                    }
                    None => match v.as_str().map(|s| s.trim().parse::<i64>()) {
                        Some(Ok(n)) if (1..=65535).contains(&n) => Some(n),
                        Some(_) => {
                            notes.push(format!("{label}: {key} is not a valid port, set to 3306"));
                            Some(3306)
                        }
                        None => None,
                    },
                };
                if let Some(n) = fixed {
                    *v = serde_json::Value::from(n);
                }
            }
        }
        // Batas waktu: 0 berarti "tanpa batas" di beberapa tempat, jadi dijepit.
        if let Some(v) = obj.get_mut("connect_timeout_secs") {
            let n = v.as_u64().unwrap_or(0);
            if !(1..=3600).contains(&n) {
                notes.push(format!(
                    "{label}: connect_timeout_secs {n} is outside 1-3600, set to 10"
                ));
                *v = serde_json::Value::from(10u64);
            }
        }
        // Id kosong atau kembar membuat sunting dan hapus mengenai koneksi yang
        // salah, jadi id yang kosong diisi dan yang kembar diberi akhiran.
        let id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        if id.trim().is_empty() {
            let new_id = format!("conn-recovered-{}", chrono::Utc::now().timestamp_millis());
            notes.push(format!("{label}: empty id replaced with {new_id}"));
            obj.insert("id".to_string(), serde_json::Value::from(new_id));
        }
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
            auth: crate::config::SshAuth::Key,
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
    fn profiles_that_are_legitimate_are_accepted() {
        // Host IPv6, host dengan port, user domain, dan user berspasi adalah
        // profil nyata; tidak ada shell di jalur ssh, jadi semuanya sah.
        for (host, user, remote) in [
            ("2001:db8::1", "deploy", "::1"),
            ("[2001:db8::1]", "deploy", "::1"),
            ("203.0.113.5:2222", "deploy", "10.0.0.5"),
        ] {
            let cfg = with_ssh(host, user, remote);
            assert!(
                cfg.validate().is_ok(),
                "harus diterima: {host} / {user} / {remote}"
            );
        }
    }

    #[test]
    fn values_starting_with_dash_are_still_rejected() {
        for (host, user, remote) in [
            ("-oProxyCommand=id", "deploy", "127.0.0.1"),
            ("bastion.example", "-oProxyCommand=id", "127.0.0.1"),
            ("bastion.example", "deploy", "-oProxyCommand=id"),
        ] {
            let cfg = with_ssh(host, user, remote);
            assert!(
                cfg.validate().is_err(),
                "harus ditolak: {host} / {user} / {remote}"
            );
        }
    }

    #[test]
    fn ssh_ports_must_not_be_zero() {
        // ssh menolak port 0 dengan "Bad port '0'"; pesan kita harus menyebut
        // kolomnya, bukan membiarkan ssh yang mengeluh.
        let mut cfg = with_ssh("bastion.example", "tunnel", "10.0.0.5");
        cfg.ssh.as_mut().unwrap().port = 0;
        let msg = cfg
            .validate()
            .expect_err("ssh port 0 harus ditolak")
            .to_string();
        assert!(
            msg.contains("SSH port"),
            "pesan harus menyebut kolom: {msg}"
        );

        let mut cfg = with_ssh("bastion.example", "tunnel", "10.0.0.5");
        cfg.ssh.as_mut().unwrap().remote_port = 0;
        let msg = cfg
            .validate()
            .expect_err("remote port 0 harus ditolak")
            .to_string();
        assert!(
            msg.contains("SSH remote port"),
            "pesan harus menyebut kolom: {msg}"
        );
    }

    #[test]
    fn remote_host_with_port_and_ipv6_zone_are_accepted() {
        // Bentuk yang wajar ditempel dari dokumentasi atau muncul di Windows.
        for remote in ["[::1]:3306", "db.example:3306", "fe80::1%eth0"] {
            let cfg = with_ssh("bastion.example", "tunnel", remote);
            assert!(cfg.validate().is_ok(), "harus diterima: {remote}");
        }
    }

    #[test]
    fn unparseable_remote_host_is_rejected_with_the_field_name() {
        for remote in [
            "::1]:3306",
            "[[::1]]",
            "db.example:abc",
            "[::1",
            "db.example:0",
        ] {
            let cfg = with_ssh("bastion.example", "tunnel", remote);
            let msg = cfg
                .validate()
                .expect_err("bentuk ini tidak bisa diurai")
                .to_string();
            assert!(
                msg.contains("SSH remote host"),
                "pesan harus menyebut kolom untuk {remote}: {msg}"
            );
        }
    }

    #[test]
    fn berkas_ssl_dan_kunci_ssh_diperiksa_saat_menyambung() {
        let dir = std::env::temp_dir().join(format!("sqlsan-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let ca = dir.join("ca.pem");
        std::fs::write(&ca, b"x").unwrap();

        // VerifyCa tanpa path: ditolak dengan pesan yang menyebut mode.
        let mut cfg = ConnectionConfig::new("demo", "127.0.0.1", 3306, "demo");
        cfg.ssl_mode = SslMode::VerifyCa;
        let err = cfg.check_files().unwrap_err().to_string();
        assert!(err.contains("needs a CA file"), "pesan: {err}");

        // path tidak ada
        cfg.ssl_ca_path = Some(dir.join("tidak-ada.pem").to_string_lossy().to_string());
        let err = cfg.check_files().unwrap_err().to_string();
        assert!(err.contains("SSL CA file not found"), "pesan: {err}");

        // path menunjuk folder
        cfg.ssl_ca_path = Some(dir.to_string_lossy().to_string());
        let err = cfg.check_files().unwrap_err().to_string();
        assert!(err.contains("folder, not a file"), "pesan: {err}");

        // path benar
        cfg.ssl_ca_path = Some(ca.to_string_lossy().to_string());
        assert!(cfg.check_files().is_ok());

        // kunci SSH tidak ada
        let mut ssh_cfg = ConnectionConfig::new("demo", "127.0.0.1", 3306, "demo");
        let ssh = SshConfig {
            host: "jump".into(),
            user: "deploy".into(),
            private_key_path: dir.join("id_tidak_ada").to_string_lossy().to_string(),
            ..SshConfig::default()
        };
        ssh_cfg.ssh = Some(ssh);
        let err = ssh_cfg.check_files().unwrap_err().to_string();
        assert!(
            err.contains("SSH private key file not found"),
            "pesan: {err}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn private_key_path_with_control_characters_is_rejected() {
        let mut cfg = with_ssh("bastion.example", "tunnel", "10.0.0.5");
        cfg.ssh.as_mut().unwrap().private_key_path = "/keys/id\n-oProxyCommand=calc.exe".into();
        let msg = cfg
            .validate()
            .expect_err("baris baru di path kunci harus ditolak")
            .to_string();
        assert!(
            msg.contains("private key path"),
            "pesan harus menyebut kolom: {msg}"
        );

        // Path Windows dengan spasi tetap sah.
        let mut cfg = with_ssh("bastion.example", "tunnel", "10.0.0.5");
        cfg.ssh.as_mut().unwrap().private_key_path =
            "C:\\Users\\Deploy User\\.ssh\\id_ed25519".into();
        assert!(cfg.validate().is_ok(), "path kunci berspasi harus diterima");
    }

    #[test]
    fn ssh_user_with_a_backslash_is_rejected_with_the_field_name() {
        // ssh menolak "CORP\\deploy" ("remote username contains invalid
        // characters"); lebih baik pesannya datang dari sini dan menyebut kolomnya.
        let cfg = with_ssh("bastion.example", "CORP\\deploy", "127.0.0.1");
        let msg = cfg
            .validate()
            .expect_err("user dengan garis miring terbalik harus ditolak")
            .to_string();
        assert!(
            msg.contains("SSH user"),
            "pesan harus menyebut kolom: {msg}"
        );
        // Bentuk yang memang diterima ssh tetap lolos.
        for user in [
            "deploy",
            "deploy.user",
            "deploy_user",
            "deploy-user",
            "deploy+ci",
        ] {
            let cfg = with_ssh("bastion.example", user, "127.0.0.1");
            assert!(cfg.validate().is_ok(), "harus diterima: {user}");
        }
    }

    #[test]
    fn spaces_inside_host_and_user_are_rejected() {
        let cfg = with_ssh("bastion.example", "deploy user", "10.0.0.5");
        let msg = cfg
            .validate()
            .expect_err("spasi di user harus ditolak")
            .to_string();
        assert!(
            msg.contains("SSH user"),
            "pesan harus menyebut kolom: {msg}"
        );

        let cfg = with_ssh("bastion example", "tunnel", "10.0.0.5");
        let msg = cfg
            .validate()
            .expect_err("spasi di host harus ditolak")
            .to_string();
        assert!(
            msg.contains("SSH host"),
            "pesan harus menyebut kolom: {msg}"
        );
    }

    #[test]
    fn control_characters_at_the_edges_are_rejected() {
        // Nilai mentah yang dipakai ssh_args, bukan nilai setelah trim.
        for (host, user, remote) in [
            ("\nhost.example.com", "deploy", "127.0.0.1"),
            ("host.example.com\t", "deploy", "127.0.0.1"),
            ("bastion.example", "\ndeploy", "127.0.0.1"),
            ("bastion.example", "deploy\t", "127.0.0.1"),
            ("bastion.example", "deploy", "\n127.0.0.1"),
            ("bastion.example", "deploy", "127.0.0.1\t"),
        ] {
            let cfg = with_ssh(host, user, remote);
            let msg = cfg
                .validate()
                .expect_err("karakter kontrol di ujung nilai harus ditolak")
                .to_string();
            assert!(msg.contains("control characters"), "pesan: {msg}");
        }
    }

    #[test]
    fn surrounding_spaces_are_rejected_not_silently_trimmed() {
        let cfg = with_ssh(" bastion.example", "deploy", "127.0.0.1");
        let msg = cfg
            .validate()
            .expect_err("spasi di awal harus ditolak")
            .to_string();
        assert!(msg.contains("spaces"), "pesan: {msg}");
    }

    #[test]
    fn ssh_user_with_at_sign_is_rejected() {
        let cfg = with_ssh("bastion.example", "deploy@corp", "127.0.0.1");
        let msg = cfg
            .validate()
            .expect_err("user dengan @ harus ditolak")
            .to_string();
        assert!(msg.contains("@"), "pesan harus menyebut @: {msg}");
    }

    #[test]
    fn control_characters_are_rejected() {
        for bad in ["deploy\nProxyCommand id", "deploy\u{0}id", "deploy\tid"] {
            let cfg = with_ssh("bastion.example", bad, "127.0.0.1");
            let msg = cfg
                .validate()
                .expect_err("nilai dengan karakter kontrol harus ditolak")
                .to_string();
            assert!(
                msg.contains("control characters"),
                "pesan harus menyebut karakter kontrol: {msg}"
            );
        }
    }
}
