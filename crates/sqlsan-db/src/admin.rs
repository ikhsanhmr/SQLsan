//! Manajemen user, process list, dan variabel server.

use serde::{Deserialize, Serialize};

use crate::error::{DbError, DbResult};
use crate::session::Session;
use crate::sqltext::quote_string;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UserAccount {
    pub user: String,
    pub host: String,
    pub plugin: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProcessInfo {
    pub id: u64,
    pub user: String,
    pub host: String,
    pub db: String,
    pub command: String,
    pub time_secs: u64,
    pub state: String,
    pub info: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ServerVariable {
    pub name: String,
    pub value: String,
}

pub async fn list_users(session: &Session) -> DbResult<Vec<UserAccount>> {
    let rs = session
        .fetch_admin(
            "SELECT User AS u, Host AS h, plugin AS p FROM mysql.user ORDER BY User, Host",
            10_000,
        )
        .await?;
    Ok(rs
        .rows
        .iter()
        .map(|r| UserAccount {
            user: r[0].to_display(),
            host: r[1].to_display(),
            plugin: r.get(2).map(|c| c.to_display()).unwrap_or_default(),
        })
        .collect())
}

pub async fn grants(session: &Session, user: &str, host: &str) -> DbResult<Vec<String>> {
    let sql = format!(
        "SHOW GRANTS FOR {}@{}",
        quote_string(user),
        quote_string(host)
    );
    let rs = session.fetch_admin(&sql, 10_000).await?;
    Ok(rs
        .rows
        .iter()
        .map(|r| r.first().map(|c| c.to_display()).unwrap_or_default())
        .collect())
}

/// Hak akses yang boleh diberikan lewat dialog. Daftar tertutup: nama hak
/// disisipkan ke SQL, jadi teks bebas dari UI tidak boleh masuk ke sini.
pub const PRIVILEGES: &[&str] = &[
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "DROP",
    "ALTER",
    "INDEX",
    "REFERENCES",
    "CREATE TEMPORARY TABLES",
    "LOCK TABLES",
    "EXECUTE",
    "CREATE VIEW",
    "SHOW VIEW",
    "TRIGGER",
    "EVENT",
];

/// SQL untuk menghapus user. Pratinjaunya SQL yang sama, jadi pengguna melihat
/// persis apa yang akan dijalankan.
pub fn drop_user_sql(user: &str, host: &str) -> String {
    format!("DROP USER {}@{};", quote_string(user), quote_string(host))
}

/// SQL untuk mengubah hak akses satu user pada satu database.
///
/// `grant` dan `revoke` berisi nama hak dari PRIVILEGES; nama lain ditolak,
/// karena nama hak masuk ke SQL apa adanya.
pub enum PrivilegeScope<'a> {
    /// Seluruh server: *.*
    Global,
    /// Satu database: `db`.*
    Database(&'a str),
    /// Satu tabel: `db`.`tabel`
    Table(&'a str, &'a str),
}

impl PrivilegeScope<'_> {
    fn target(&self) -> DbResult<String> {
        match self {
            PrivilegeScope::Global => Ok("*.*".to_string()),
            PrivilegeScope::Database(db) => {
                if db.trim().is_empty() {
                    return Err(DbError::Msg("a database name is required".into()));
                }
                Ok(format!("{}.*", crate::sqltext::quote_ident(db)))
            }
            PrivilegeScope::Table(db, tabel) => {
                if db.trim().is_empty() || tabel.trim().is_empty() {
                    return Err(DbError::Msg(
                        "a database name and a table name are required".into(),
                    ));
                }
                Ok(format!(
                    "{}.{}",
                    crate::sqltext::quote_ident(db),
                    crate::sqltext::quote_ident(tabel)
                ))
            }
        }
    }
}

pub fn privilege_sql(
    user: &str,
    host: &str,
    scope: PrivilegeScope<'_>,
    grant: &[String],
    revoke: &[String],
) -> DbResult<String> {
    let bersih = |daftar: &[String]| -> DbResult<Vec<String>> {
        let mut out = Vec::new();
        for p in daftar {
            let p = p.trim().to_ascii_uppercase();
            if p.is_empty() {
                continue;
            }
            if !PRIVILEGES.iter().any(|x| *x == p) {
                return Err(DbError::Msg(format!(
                    "unknown privilege \"{p}\": choose one of {}",
                    PRIVILEGES.join(", ")
                )));
            }
            if !out.contains(&p) {
                out.push(p);
            }
        }
        Ok(out)
    };
    let beri = bersih(grant)?;
    let cabut = bersih(revoke)?;
    if beri.is_empty() && cabut.is_empty() {
        return Err(DbError::Msg("no privilege change was chosen".into()));
    }
    let target = scope.target()?;
    let siapa = format!("{}@{}", quote_string(user), quote_string(host));
    let mut lines = Vec::new();
    if !beri.is_empty() {
        lines.push(format!(
            "GRANT {} ON {} TO {};",
            beri.join(", "),
            target,
            siapa
        ));
    }
    if !cabut.is_empty() {
        lines.push(format!(
            "REVOKE {} ON {} FROM {};",
            cabut.join(", "),
            target,
            siapa
        ));
    }
    Ok(lines.join("\n"))
}

/// Jalankan perubahan hak akses SETELAH pengguna melihat SQL-nya.
pub async fn apply_privileges(session: &Session, sql: &str, confirmed: bool) -> DbResult<()> {
    crate::guard::enforce_read_only(&session.cfg, sql)?;
    crate::guard::enforce_confirmation(sql, confirmed)?;
    for stmt in crate::sqltext::split_statements(sql) {
        session.exec_admin(&stmt).await?;
    }
    Ok(())
}

/// Hapus user SETELAH pengguna melihat SQL-nya.
pub async fn drop_user(session: &Session, user: &str, host: &str, confirmed: bool) -> DbResult<()> {
    apply_privileges(session, &drop_user_sql(user, host), confirmed).await
}

/// SQL untuk membuat user. Password tidak pernah ditulis ke log.
/// Buat user lewat jalur resmi: SQL disusun backend (quote_string), bukan UI.
pub async fn create_user(
    session: &Session,
    user: &str,
    host: &str,
    password: &str,
    database: Option<&str>,
) -> DbResult<String> {
    let sql = create_user_sql(user, host, password, database);
    crate::guard::enforce_read_only(&session.cfg, &sql)?;
    for stmt in crate::sqltext::split_statements(&sql) {
        session.exec_admin(&stmt).await?;
    }
    // Yang dikembalikan ke webview hanya pratinjau bersandi tersamar: SQL asli
    // berisi sandi dan tidak perlu meninggalkan proses ini.
    Ok(create_user_preview(user, host, database))
}

/// Pratinjau SQL untuk dialog. Sandi selalu disamarkan.
pub fn create_user_preview(user: &str, host: &str, database: Option<&str>) -> String {
    let mut s = format!(
        "CREATE USER {}@{} IDENTIFIED BY '***';",
        quote_string(user),
        quote_string(host)
    );
    if let Some(db) = database {
        s.push_str(&format!(
            "\nGRANT SELECT, INSERT, UPDATE, DELETE ON {}.* TO {}@{};",
            crate::sqltext::quote_ident(db),
            quote_string(user),
            quote_string(host)
        ));
    }
    s
}

pub fn create_user_sql(user: &str, host: &str, password: &str, database: Option<&str>) -> String {
    let mut s = format!(
        "CREATE USER {}@{} IDENTIFIED BY {};",
        quote_string(user),
        quote_string(host),
        quote_string(password)
    );
    if let Some(db) = database {
        s.push_str(&format!(
            "\nGRANT SELECT, INSERT, UPDATE, DELETE ON {}.* TO {}@{};",
            crate::sqltext::quote_ident(db),
            quote_string(user),
            quote_string(host)
        ));
    }
    s
}

pub async fn process_list(session: &Session) -> DbResult<Vec<ProcessInfo>> {
    let rs = session.fetch_admin("SHOW FULL PROCESSLIST", 5_000).await?;
    let mut out = Vec::new();
    for r in &rs.rows {
        out.push(ProcessInfo {
            id: r[0].as_text().and_then(|s| s.parse().ok()).unwrap_or(0),
            user: r.get(1).map(|c| c.to_display()).unwrap_or_default(),
            host: r.get(2).map(|c| c.to_display()).unwrap_or_default(),
            db: r.get(3).map(|c| c.to_display()).unwrap_or_default(),
            command: r.get(4).map(|c| c.to_display()).unwrap_or_default(),
            time_secs: r
                .get(5)
                .and_then(|c| c.as_text())
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            state: r.get(6).map(|c| c.to_display()).unwrap_or_default(),
            info: r.get(7).map(|c| c.to_display()).unwrap_or_default(),
        });
    }
    Ok(out)
}

/// Hentikan sesi lain lewat KILL.
///
/// Menolak membunuh koneksi milik sesi ini sendiri: untuk query yang sedang
/// berjalan, jalur yang benar adalah pembatalan (Session::cancel), bukan KILL.
pub async fn kill_process(session: &Session, id: u64) -> DbResult<()> {
    if session.cfg.read_only {
        return Err(DbError::Denied(
            "connection is read-only; KILL is not allowed here".to_string(),
        ));
    }
    if let Some(own) = session.current_query() {
        if own == id {
            return Err(DbError::Denied(
                "that is this session's own connection; use Cancel query instead of KILL"
                    .to_string(),
            ));
        }
    }
    session.exec_admin(&format!("KILL {}", id)).await?;
    Ok(())
}

pub async fn variables(session: &Session, global: bool) -> DbResult<Vec<ServerVariable>> {
    let sql = if global {
        "SHOW GLOBAL VARIABLES"
    } else {
        "SHOW SESSION VARIABLES"
    };
    let rs = session.fetch_admin(sql, 100_000).await?;
    let mut out: Vec<ServerVariable> = rs
        .rows
        .iter()
        .map(|r| ServerVariable {
            name: r[0].to_display(),
            value: r.get(1).map(|c| c.to_display()).unwrap_or_default(),
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub fn set_variable_sql(name: &str, value: &str, global: bool) -> DbResult<String> {
    if !crate::sqltext::is_simple_ident(name) {
        return Err(DbError::Msg(format!("invalid variable name: {}", name)));
    }
    // Variabel numerik dan ON/OFF harus dikirim tanpa tanda kutip; MySQL 8
    // menolak string untuk variabel bertipe angka.
    let v = value.trim();
    let literal = if v.parse::<i64>().is_ok()
        || v.parse::<f64>().is_ok()
        || v.eq_ignore_ascii_case("ON")
        || v.eq_ignore_ascii_case("OFF")
        || v.eq_ignore_ascii_case("TRUE")
        || v.eq_ignore_ascii_case("FALSE")
        || v.eq_ignore_ascii_case("DEFAULT")
    {
        v.to_uppercase()
    } else {
        quote_string(v)
    };
    Ok(format!(
        "SET {} {} = {};",
        if global { "GLOBAL" } else { "SESSION" },
        name,
        literal
    ))
}

pub async fn set_variable(
    session: &Session,
    name: &str,
    value: &str,
    global: bool,
) -> DbResult<String> {
    let sql = set_variable_sql(name, value, global)?;
    // Jalur admin pun harus tunduk pada mode read-only.
    crate::guard::enforce_read_only(&session.cfg, &sql)?;
    session.exec_admin(&sql).await?;
    Ok(sql)
}

/// Jalankan SQL admin bebas (GRANT/REVOKE/DROP USER) setelah cek read-only.
pub async fn run_admin_sql(session: &Session, sql: &str, confirmed: bool) -> DbResult<()> {
    crate::guard::enforce_read_only(&session.cfg, sql)?;
    crate::guard::enforce_confirmation(sql, confirmed)?;
    session.exec_admin(sql).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pratinjau_create_user_menyamarkan_sandi() {
        let sql = create_user_preview("budi", "%", Some("toko"));
        assert!(sql.contains("IDENTIFIED BY '***'"), "{sql}");
        assert!(!sql.contains("rahasia"), "{sql}");
        assert!(sql.contains("GRANT SELECT, INSERT, UPDATE, DELETE ON `toko`.*"));
    }

    #[test]
    fn create_user_sql_escapes() {
        let s = create_user_sql("budi", "%", "pa'ss", Some("toko"));
        assert!(s.contains("CREATE USER 'budi'@'%' IDENTIFIED BY 'pa''ss';"));
        assert!(s.contains("GRANT SELECT, INSERT, UPDATE, DELETE ON `toko`.* TO 'budi'@'%';"));
    }

    #[test]
    fn hapus_user_memakai_sql_yang_sama_dengan_pratinjau() {
        assert_eq!(
            drop_user_sql("budi", "localhost"),
            "DROP USER 'budi'@'localhost';"
        );
        // Nama dengan tanda kutip di-escape, bukan disisipkan mentah.
        // Pengutipan memakai bentuk SQL standar: tanda kutip digandakan.
        let sql = drop_user_sql("bu'di", "%");
        assert_eq!(sql, "DROP USER 'bu''di'@'%';");
    }

    #[test]
    fn cakupan_hak_akses_global_database_dan_tabel() {
        let s = |scope: PrivilegeScope<'_>| {
            privilege_sql("budi", "%", scope, &["SELECT".to_string()], &[]).unwrap()
        };
        assert_eq!(
            s(PrivilegeScope::Global),
            "GRANT SELECT ON *.* TO 'budi'@'%';"
        );
        assert_eq!(
            s(PrivilegeScope::Database("toko")),
            "GRANT SELECT ON `toko`.* TO 'budi'@'%';"
        );
        assert_eq!(
            s(PrivilegeScope::Table("toko", "barang")),
            "GRANT SELECT ON `toko`.`barang` TO 'budi'@'%';"
        );
        // Nama kosong ditolak, bukan menghasilkan "*.*" yang tidak diminta.
        assert!(privilege_sql(
            "budi",
            "%",
            PrivilegeScope::Database("  "),
            &["SELECT".to_string()],
            &[]
        )
        .is_err());
        assert!(privilege_sql(
            "budi",
            "%",
            PrivilegeScope::Table("toko", ""),
            &["SELECT".to_string()],
            &[]
        )
        .is_err());
    }

    #[test]
    fn hak_akses_disusun_dari_daftar_tertutup() {
        let sql = privilege_sql(
            "budi",
            "localhost",
            PrivilegeScope::Database("toko"),
            &["select".to_string(), "INSERT".to_string()],
            &["DELETE".to_string()],
        )
        .unwrap();
        assert!(
            sql.contains("GRANT SELECT, INSERT ON `toko`.* TO 'budi'@'localhost';"),
            "SQL: {sql}"
        );
        assert!(
            sql.contains("REVOKE DELETE ON `toko`.* FROM 'budi'@'localhost';"),
            "SQL: {sql}"
        );

        // Nama hak di luar daftar ditolak: nama itu masuk ke SQL apa adanya.
        assert!(privilege_sql(
            "budi",
            "localhost",
            PrivilegeScope::Database("toko"),
            &["ALL PRIVILEGES; DROP".to_string()],
            &[]
        )
        .is_err());

        // Tidak ada perubahan bukan perintah kosong yang diam-diam dijalankan.
        assert!(privilege_sql(
            "budi",
            "localhost",
            PrivilegeScope::Database("toko"),
            &[],
            &[]
        )
        .is_err());
    }

    #[test]
    fn set_variable_rejects_bad_name() {
        assert!(set_variable_sql("max_connections", "500", true).is_ok());
        assert!(set_variable_sql("x; DROP TABLE t", "1", true).is_err());
    }
}
