//! Argumen baris perintah: buka koneksi langsung dari aplikasi lain (mis. Larasan).
//!
//! Sandi TIDAK pernah diterima sebagai argumen biasa: argumen terlihat oleh
//! pengguna lain di daftar proses. Sandi hanya lewat berkas (`--password-file`)
//! atau diketik di dialog koneksi.

pub const USAGE: &str = "\
Usage: sqlsan --host HOST --port PORT --user USER [--database NAME] [--password-file FILE]

  --host            server address, for example 127.0.0.1
  --port            server port, for example 3306
  --user            user name
  --database        database to open (optional)
  --password-file   file that contains the password (optional). Without it,
                    SQLsan opens the connection dialog with these fields filled in.
  --help            show this message

A password is never accepted as a command-line argument, because other users can
see the process list. Use --password-file or type it in the connection dialog.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartupArgs {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub database: Option<String>,
    pub password_file: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Parsed {
    /// Tanpa argumen: buka jendela biasa.
    None,
    /// Minta bantuan.
    Help,
    /// Buka koneksi langsung.
    Connect(StartupArgs),
}

/// Nama flag saja; nilai setelah '=' disamarkan.
fn masked(arg: &str) -> String {
    match arg.split_once('=') {
        Some((name, _)) => format!("{name}=***"),
        None => arg.to_string(),
    }
}

/// Nilai dari bentuk `--flag=nilai`, atau argumen berikutnya.
fn take_value(
    flag: &str,
    inline: Option<String>,
    args: &[String],
    i: &mut usize,
) -> Result<String, String> {
    match inline {
        Some(v) if !v.is_empty() => Ok(v),
        Some(_) => Err(format!("{flag} needs a value\n\n{USAGE}")),
        None => value_for(flag, args, i),
    }
}

fn value_for(flag: &str, args: &[String], i: &mut usize) -> Result<String, String> {
    *i += 1;
    match args.get(*i) {
        Some(v) if !v.starts_with("--") => Ok(v.clone()),
        _ => Err(format!("{flag} needs a value\n\n{USAGE}")),
    }
}

/// Urai argumen (tanpa nama program). Galat berisi pesan siap tampil.
pub fn parse(args: &[String]) -> Result<Parsed, String> {
    if args.is_empty() {
        return Ok(Parsed::None);
    }
    let mut host: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut user: Option<String> = None;
    let mut database: Option<String> = None;
    let mut password_file: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        let raw = args[i].as_str();
        // Semua flag menerima bentuk `--flag=nilai` maupun `--flag nilai`.
        let (arg, inline) = match raw.split_once('=') {
            Some((name, value)) if name.starts_with("--") => (name, Some(value.to_string())),
            _ => (raw, None),
        };
        match arg {
            "--help" | "-h" => return Ok(Parsed::Help),
            "--host" => host = Some(take_value("--host", inline, args, &mut i)?),
            "--port" => {
                let raw = take_value("--port", inline, args, &mut i)?;
                let n: u32 = raw
                    .parse()
                    .map_err(|_| format!("--port must be a number, not {raw}\n\n{USAGE}"))?;
                if !(1..=65535).contains(&n) {
                    return Err(format!("--port must be between 1 and 65535, not {raw}\n\n{USAGE}"));
                }
                port = Some(n as u16);
            }
            "--user" => user = Some(take_value("--user", inline, args, &mut i)?),
            "--database" => database = Some(take_value("--database", inline, args, &mut i)?),
            "--password-file" => password_file = Some(take_value("--password-file", inline, args, &mut i)?),
            // `--password` dan `--password=nilai` sama-sama ditolak, dan nilainya
            // tidak pernah digemakan.
            "--password" | "-p" => {
                return Err(format!(
                    "a password is not accepted on the command line, because other users can see the process list. Use --password-file or type it in the connection dialog.\n\n{USAGE}"
                ))
            }
            other if other.starts_with("--password=") => {
                return Err(format!(
                    "a password is not accepted on the command line, because other users can see the process list. Use --password-file or type it in the connection dialog.\n\n{USAGE}"
                ))
            }
            other if other.starts_with('-') => {
                // Nilai argumen tidak pernah digemakan: `--apa=sandi` bisa memuat
                // rahasia, dan pesan galat sering tersalin ke tangkapan layar.
                return Err(format!("unknown argument: {}\n\n{USAGE}", masked(other)))
            }
            _ => {
                return Err(format!(
                    "unexpected argument: only the options listed below are accepted\n\n{USAGE}"
                ))
            }
        }
        i += 1;
    }

    let mut missing: Vec<&str> = Vec::new();
    if host.is_none() {
        missing.push("--host");
    }
    if port.is_none() {
        missing.push("--port");
    }
    if user.is_none() {
        missing.push("--user");
    }
    if !missing.is_empty() {
        return Err(format!(
            "a connection needs {} (and optionally --database, --password-file)\n\n{USAGE}",
            missing.join(", ")
        ));
    }

    let host = host.unwrap_or_default();
    if host.trim().is_empty() {
        return Err(format!("--host cannot be empty\n\n{USAGE}"));
    }
    let user = user.unwrap_or_default();
    if user.trim().is_empty() {
        return Err(format!("--user cannot be empty\n\n{USAGE}"));
    }
    if let Some(f) = &password_file {
        if f.trim().is_empty() {
            return Err(format!("--password-file needs a file name\n\n{USAGE}"));
        }
    }

    Ok(Parsed::Connect(StartupArgs {
        host,
        port: port.unwrap_or(3306),
        user,
        database: database.filter(|d| !d.trim().is_empty()),
        password_file,
    }))
}

/// Isi berkas sandi, ditambah peringatan bila izin berkasnya tidak bisa
/// dipastikan (Windows).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PasswordFile {
    pub password: String,
    pub warning: Option<String>,
}

/// Baca isi berkas sandi. Baris baru di ujung dibuang.
///
/// Di Unix berkas yang bisa dibaca pengguna lain DITOLAK. Di Windows SQLsan
/// memeriksa daftar izin lewat `icacls`; kalau pemeriksaan itu tidak bisa
/// dilakukan, pengguna diberi peringatan, bukan dibiarkan tanpa kabar.
pub fn read_password_file(path: &str) -> Result<PasswordFile, String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = std::fs::metadata(path)
            .map_err(|e| format!("cannot read the password file {path}: {e}"))?;
        let mode = meta.permissions().mode() & 0o777;
        if mode & 0o077 != 0 {
            return Err(format!(
                "the password file {path} can be read by other users (mode {mode:o}). Restrict it first, for example: chmod 600 {path}"
            ));
        }
    }
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("cannot read the password file {path}: {e}"))?;
    let password = raw.trim_end_matches(&['\r', '\n'][..]).to_string();
    if password.is_empty() {
        return Err(format!("the password file {path} is empty"));
    }
    Ok(PasswordFile {
        password,
        warning: acl_warning_for(path),
    })
}

/// Laporkan galat argumen ke stderr dan kembalikan kode keluar. Tidak menulis
/// berkas: nama berkas tetap di folder temp mudah ditebak dan isinya bisa
/// menyinggahkan informasi, sedangkan pesan ini hanya untuk manusia.
pub fn report_error(msg: &str) -> i32 {
    eprintln!("sqlsan: {msg}");
    2
}

/// Peringatan izin berkas sandi. Tiga keadaan dibedakan: principal luas
/// (peringatan yang menyebutnya), hanya pemilik/SYSTEM/Administrators (tanpa
/// peringatan), dan pemeriksaan yang gagal (peringatan bahwa izinnya tidak bisa
/// dipastikan).
#[cfg(windows)]
fn acl_warning_for(path: &str) -> Option<String> {
    match crate::win_acl::check(path) {
        Ok(report) if report.is_safe() => None,
        Ok(report) => {
            if report.no_dacl {
                return Some(
                    "The password file has no access list at all, so every account can read it. Restrict it to your own account, for example: icacls \"file\" /inheritance:r /grant:r \"%USERNAME%:R\""
                        .to_string(),
                );
            }
            let mut parts: Vec<String> = Vec::new();
            for sid in &report.unexpected {
                match crate::win_acl::sid_name(sid) {
                    Some(name) => parts.push(format!("{name} ({sid})")),
                    None => parts.push(sid.clone()),
                }
            }
            if report.unknown_ace {
                parts.push("an access entry SQLsan could not evaluate (conditional or object ACE)".to_string());
            }
            Some(format!(
                "The password file can be read by accounts other than you, SYSTEM, and Administrators: {}. Restrict it to your own account, for example: icacls \"file\" /inheritance:r /grant:r \"%USERNAME%:R\"",
                parts.join(", ")
            ))
        }
        Err(e) => Some(format!(
            "SQLsan could not check who can read the password file ({e}). Make sure only your own account can read it."
        )),
    }
}

#[cfg(not(windows))]
fn acl_warning_for(_path: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn tanpa_argumen_membuka_jendela_biasa() {
        assert_eq!(parse(&[]).unwrap(), Parsed::None);
    }

    #[test]
    fn argumen_lengkap_diterima() {
        let got = parse(&a(&["--host", "127.0.0.1", "--port", "3307", "--user", "root", "--database", "toko"]))
            .unwrap();
        assert_eq!(
            got,
            Parsed::Connect(StartupArgs {
                host: "127.0.0.1".into(),
                port: 3307,
                user: "root".into(),
                database: Some("toko".into()),
                password_file: None,
            })
        );
    }

    #[test]
    fn database_dan_berkas_sandi_opsional() {
        let got = parse(&a(&["--host", "h", "--port", "3306", "--user", "u", "--password-file", "/tmp/p"])).unwrap();
        match got {
            Parsed::Connect(c) => {
                assert_eq!(c.database, None);
                assert_eq!(c.password_file.as_deref(), Some("/tmp/p"));
            }
            other => panic!("harus Connect, dapat {other:?}"),
        }
    }

    #[test]
    fn bantuan_dikenali() {
        assert_eq!(parse(&a(&["--help"])).unwrap(), Parsed::Help);
        assert_eq!(parse(&a(&["-h"])).unwrap(), Parsed::Help);
    }

    #[test]
    fn sandi_lewat_argumen_ditolak() {
        let e = parse(&a(&["--host", "h", "--port", "3306", "--user", "u", "--password", "rahasia"])).unwrap_err();
        assert!(e.contains("not accepted on the command line"), "{e}");
        assert!(!e.contains("rahasia"), "pesan tidak boleh memuat sandi: {e}");
    }

    #[test]
    fn argumen_tidak_dikenal_ditolak() {
        let e = parse(&a(&["--host", "h", "--port", "3306", "--user", "u", "--warna", "biru"])).unwrap_err();
        assert!(e.contains("unknown argument: --warna"), "{e}");
        let e2 = parse(&a(&["berkas.sql"])).unwrap_err();
        assert!(e2.contains("unexpected argument"), "{e2}");
    }

    #[test]
    fn kombinasi_tidak_lengkap_menyebut_yang_hilang() {
        let e = parse(&a(&["--host", "127.0.0.1"])).unwrap_err();
        assert!(e.contains("--port"), "{e}");
        assert!(e.contains("--user"), "{e}");
        assert!(!e.contains("--host,"), "host sudah ada: {e}");
    }

    #[test]
    fn port_harus_angka_dan_dalam_rentang() {
        let e = parse(&a(&["--host", "h", "--port", "abc", "--user", "u"])).unwrap_err();
        assert!(e.contains("must be a number"), "{e}");
        let e2 = parse(&a(&["--host", "h", "--port", "70000", "--user", "u"])).unwrap_err();
        assert!(e2.contains("between 1 and 65535"), "{e2}");
        let e3 = parse(&a(&["--host", "h", "--port", "0", "--user", "u"])).unwrap_err();
        assert!(e3.contains("between 1 and 65535"), "{e3}");
    }

    #[test]
    fn nilai_argumen_tidak_digemakan() {
        let e = parse(&a(&["--host", "h", "--port", "3306", "--user", "u", "--apa=sandi-rahasia"])).unwrap_err();
        assert!(!e.contains("sandi-rahasia"), "nilai tidak boleh tercetak: {e}");
        assert!(e.contains("--apa"), "nama flag boleh muncul: {e}");

        let e2 = parse(&a(&["--host", "h", "--port", "3306", "--user", "u", "--password=sandi-rahasia"])).unwrap_err();
        assert!(!e2.contains("sandi-rahasia"), "sandi tidak boleh tercetak: {e2}");
        assert!(e2.contains("not accepted on the command line"), "{e2}");

        let e3 = parse(&a(&["rahasia.sql"])).unwrap_err();
        assert!(!e3.contains("rahasia.sql"), "argumen posisional tidak boleh digemakan: {e3}");
    }

    #[cfg(unix)]
    #[test]
    fn berkas_sandi_harus_terbatas() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        let p = std::env::temp_dir().join(format!("sqlsan-pw-{}.txt", std::process::id()));
        let mut f = std::fs::File::create(&p).unwrap();
        writeln!(f, "rahasia").unwrap();
        drop(f);

        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        let err = read_password_file(p.to_str().unwrap()).unwrap_err();
        assert!(err.contains("can be read by other users"), "{err}");
        assert!(!err.contains("rahasia"), "isi berkas tidak boleh bocor: {err}");

        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(
            read_password_file(p.to_str().unwrap()).unwrap().password,
            "rahasia"
        );
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn bentuk_sama_dengan_tanda_sama_diterima() {
        let got = parse(&a(&[
            "--host=127.0.0.1",
            "--port=3306",
            "--user=root",
            "--database=toko",
            "--password-file=/tmp/pw.txt",
        ]))
        .unwrap();
        match got {
            Parsed::Connect(c) => {
                assert_eq!(c.host, "127.0.0.1");
                assert_eq!(c.port, 3306);
                assert_eq!(c.user, "root");
                assert_eq!(c.database.as_deref(), Some("toko"));
                assert_eq!(c.password_file.as_deref(), Some("/tmp/pw.txt"));
            }
            other => panic!("harus Connect, dapat {other:?}"),
        }
        let e = parse(&a(&["--host="])).unwrap_err();
        assert!(e.contains("--host needs a value"), "{e}");
    }

    #[test]
    fn nilai_yang_hilang_dilaporkan() {
        let e = parse(&a(&["--host"])).unwrap_err();
        assert!(e.contains("--host needs a value"), "{e}");
    }
}
