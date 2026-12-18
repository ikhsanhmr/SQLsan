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
        let arg = args[i].as_str();
        match arg {
            "--help" | "-h" => return Ok(Parsed::Help),
            "--host" => host = Some(value_for("--host", args, &mut i)?),
            "--port" => {
                let raw = value_for("--port", args, &mut i)?;
                let n: u32 = raw
                    .parse()
                    .map_err(|_| format!("--port must be a number, not {raw}\n\n{USAGE}"))?;
                if !(1..=65535).contains(&n) {
                    return Err(format!("--port must be between 1 and 65535, not {raw}\n\n{USAGE}"));
                }
                port = Some(n as u16);
            }
            "--user" => user = Some(value_for("--user", args, &mut i)?),
            "--database" => database = Some(value_for("--database", args, &mut i)?),
            "--password-file" => password_file = Some(value_for("--password-file", args, &mut i)?),
            "--password" | "-p" => {
                return Err(format!(
                    "a password is not accepted on the command line, because other users can see the process list. Use --password-file or type it in the connection dialog.\n\n{USAGE}"
                ))
            }
            other if other.starts_with('-') => {
                return Err(format!("unknown argument: {other}\n\n{USAGE}"))
            }
            other => return Err(format!("unexpected argument: {other}\n\n{USAGE}")),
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

/// Baca isi berkas sandi. Baris baru di ujung dibuang.
pub fn read_password_file(path: &str) -> Result<String, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("cannot read the password file {path}: {e}"))?;
    let pw = raw.trim_end_matches(&['\r', '\n'][..]).to_string();
    if pw.is_empty() {
        return Err(format!("the password file {path} is empty"));
    }
    Ok(pw)
}

/// Laporkan galat argumen ke stderr, simpan juga ke berkas (aplikasi Windows
/// bertipe GUI tidak selalu punya konsol), lalu kembalikan kode keluar.
pub fn report_error(msg: &str) -> i32 {
    eprintln!("sqlsan: {msg}");
    let path = std::env::temp_dir().join("sqlsan-cli-error.log");
    let _ = std::fs::write(&path, format!("sqlsan: {msg}\n"));
    2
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
    fn nilai_yang_hilang_dilaporkan() {
        let e = parse(&a(&["--host"])).unwrap_err();
        assert!(e.contains("--host needs a value"), "{e}");
    }
}
