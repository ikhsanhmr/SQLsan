//! Aturan keamanan SQLsan: deteksi pernyataan berbahaya dan mode read-only.

use serde::{Deserialize, Serialize};

use crate::config::ConnectionConfig;
use crate::error::{DbError, DbResult};
use crate::sqltext::{first_keyword, has_top_level_keyword, split_statements, strip_literals};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SafetyVerdict {
    pub requires_confirmation: bool,
    pub reasons: Vec<String>,
    /// Statement yang memicu konfirmasi.
    pub risky_statements: Vec<String>,
}

/// Kata kunci inti sebuah pernyataan: klausa `WITH ...` (CTE) dilewati lebih dulu.
///
/// `WITH x AS (SELECT 1) DELETE FROM t` punya kata kunci pertama WITH tetapi
/// intinya DELETE. Tanpa ini, pernyataan seperti itu lolos di koneksi read-only.
pub fn core_keyword(sql: &str) -> String {
    let stripped = strip_literals(sql);
    if first_keyword(&stripped) != "WITH" {
        return first_keyword(&stripped);
    }
    let chars: Vec<char> = stripped.chars().collect();
    let mut depth = 0i32;
    let mut i = 0usize;
    while i < chars.len() {
        match chars[i] {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    let rest: String = chars[i + 1..].iter().collect();
                    let rest_trim = rest.trim_start();
                    if rest_trim.starts_with(',') {
                        i += 1;
                        continue;
                    }
                    return first_keyword(rest_trim);
                }
            }
            _ => {}
        }
        i += 1;
    }
    first_keyword(&stripped)
}

/// Penulisan yang tidak terlihat dari kata kunci pertama.
fn writes_sideways(sql: &str) -> Option<&'static str> {
    let up = crate::sqltext::normalize_stripping_literals(sql);
    if up.contains("INTO OUTFILE") || up.contains("INTO DUMPFILE") {
        return Some("SELECT ... INTO OUTFILE/DUMPFILE writes a file on the server");
    }
    if up.contains("FOR UPDATE") {
        return Some("SELECT ... FOR UPDATE locks rows for writing");
    }
    if up.contains("LOCK IN SHARE MODE") {
        return Some("LOCK IN SHARE MODE locks rows for writing");
    }
    None
}

/// Pernyataan yang boleh jalan pada koneksi read-only.
pub fn is_read_statement(sql: &str) -> bool {
    matches!(
        core_keyword(sql).as_str(),
        "SELECT" | "SHOW" | "EXPLAIN" | "DESC" | "DESCRIBE" | "TABLE" | "USE"
    )
}

pub fn classify(sql: &str) -> SafetyVerdict {
    let mut v = SafetyVerdict::default();
    for stmt in split_statements(sql) {
        let stripped = strip_literals(&stmt);
        let kw = core_keyword(&stmt);
        let reason = match kw.as_str() {
            "DROP" => Some("DROP removes objects permanently".to_string()),
            "TRUNCATE" => Some("TRUNCATE empties the whole table".to_string()),
            "DELETE" if !has_top_level_keyword(&stripped, "WHERE") => {
                Some("DELETE without WHERE removes every row".to_string())
            }
            "UPDATE" if !has_top_level_keyword(&stripped, "WHERE") => {
                Some("UPDATE without WHERE changes every row".to_string())
            }
            // F27: ALTER yang membuang objek/data dan RENAME juga harus dikonfirmasi.
            "ALTER" if has_top_level_keyword(&stripped, "DROP") => {
                Some("ALTER ... DROP removes a column, index or partition and its data".to_string())
            }
            "ALTER" if has_top_level_keyword(&stripped, "TRUNCATE") => {
                Some("ALTER ... TRUNCATE PARTITION deletes the partition's rows".to_string())
            }
            "RENAME" if has_top_level_keyword(&stripped, "TABLE") => {
                Some("RENAME TABLE renames a table; queries and apps may break".to_string())
            }
            "INSERT" if has_top_level_keyword(&stripped, "SELECT") => {
                Some("INSERT ... SELECT copies rows from another table".to_string())
            }
            _ => None,
        };
        if let Some(r) = reason {
            v.requires_confirmation = true;
            v.reasons.push(r);
            v.risky_statements.push(stmt.trim().to_string());
        }
    }
    v
}

/// Tolak eksekusi bila koneksi read-only dan pernyataan menulis.
pub fn enforce_read_only(cfg: &ConnectionConfig, sql: &str) -> DbResult<()> {
    if !cfg.read_only {
        return Ok(());
    }
    // Komentar eksekusi MySQL bisa menyembunyikan pernyataan tambahan
    // ("SELECT 1 /*!50000 ; DROP TABLE t; -- */"), jadi di koneksi read-only
    // bentuk itu ditolak seluruhnya.
    if crate::sqltext::has_executable_comment(sql) {
        return Err(DbError::Denied(format!(
            "connection \"{}\" is read-only; MySQL executable comments (/*! ... */) are not allowed here",
            cfg.name
        )));
    }
    // Cek pada teks ASLI: split_statements membuang komentar, sehingga
    // "INTO/**/OUTFILE" akan menjadi "INTOOUTFILE" dan lolos.
    if let Some(reason) = writes_sideways(sql) {
        return Err(DbError::Denied(format!(
            "connection \"{}\" is read-only; {}",
            cfg.name, reason
        )));
    }
    let stmts = split_statements(sql);
    if stmts.is_empty() && !sql.trim().is_empty() {
        return Err(DbError::Denied(
            "connection is read-only; the text produced no executable statement and was rejected"
                .to_string(),
        ));
    }
    for stmt in stmts {
        // Pernyataan yang seluruhnya komentar bisa menyembunyikan kode versi server
        // (mis. /*!50000 DROP TABLE t */). Tolak, jangan anggap "tidak ada apa-apa".
        if strip_literals(&stmt).trim().is_empty() && !stmt.trim().is_empty() {
            return Err(DbError::Denied(
                "connection is read-only; a statement that is only a comment was rejected"
                    .to_string(),
            ));
        }
        if !is_read_statement(&stmt) {
            return Err(DbError::Denied(format!(
                "connection \"{}\" is read-only; statement {} was not executed",
                cfg.name,
                core_keyword(&stmt)
            )));
        }
    }
    Ok(())
}

/// Tolak eksekusi bila butuh konfirmasi tapi belum dikonfirmasi.
pub fn enforce_confirmation(sql: &str, confirmed: bool) -> DbResult<SafetyVerdict> {
    let v = classify(sql);
    if v.requires_confirmation && !confirmed {
        return Err(DbError::Denied(format!(
            "confirmation required: {}",
            v.reasons.join("; ")
        )));
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drop_needs_confirmation() {
        let v = classify("DROP TABLE t");
        assert!(v.requires_confirmation);
        assert!(v.reasons[0].contains("DROP"));
    }

    #[test]
    fn delete_without_where_needs_confirmation() {
        assert!(classify("DELETE FROM t").requires_confirmation);
        assert!(classify("delete from t;").requires_confirmation);
        assert!(!classify("DELETE FROM t WHERE id = 1").requires_confirmation);
    }

    #[test]
    fn update_without_where_needs_confirmation() {
        assert!(classify("UPDATE t SET a = 1").requires_confirmation);
        assert!(!classify("UPDATE t SET a = 1 WHERE id = 2").requires_confirmation);
        assert!(classify("UPDATE t SET a = (SELECT 1 WHERE 1=1)").requires_confirmation);
    }

    #[test]
    fn truncate_needs_confirmation() {
        assert!(classify("TRUNCATE TABLE t").requires_confirmation);
    }

    #[test]
    fn string_mentioning_delete_is_safe() {
        let v = classify("INSERT INTO log(msg) VALUES ('DROP TABLE t')");
        assert!(!v.requires_confirmation);
    }

    #[test]
    fn select_is_safe() {
        assert!(!classify("SELECT * FROM t").requires_confirmation);
    }

    #[test]
    fn read_only_blocks_writes() {
        let mut cfg = ConnectionConfig::new("c", "h", 3306, "u");
        cfg.read_only = true;
        assert!(enforce_read_only(&cfg, "SELECT 1").is_ok());
        assert!(enforce_read_only(&cfg, "SHOW TABLES").is_ok());
        assert!(enforce_read_only(&cfg, "INSERT INTO t VALUES (1)").is_err());
        assert!(enforce_read_only(&cfg, "UPDATE t SET a=1 WHERE id=1").is_err());
        cfg.read_only = false;
        assert!(enforce_read_only(&cfg, "INSERT INTO t VALUES (1)").is_ok());
    }

    #[test]
    fn confirmation_required_returns_error() {
        assert!(enforce_confirmation("DROP TABLE t", false).is_err());
        assert!(enforce_confirmation("DROP TABLE t", true).is_ok());
    }
}

#[cfg(test)]
mod with_tests {
    use super::*;

    fn ro() -> ConnectionConfig {
        let mut cfg = ConnectionConfig::new("test", "127.0.0.1", 3306, "u");
        cfg.read_only = true;
        cfg
    }

    #[test]
    fn with_delete_ditolak_di_read_only() {
        let sql = "WITH x AS (SELECT 1) DELETE FROM t WHERE id = 1";
        assert_eq!(core_keyword(sql), "DELETE");
        assert!(enforce_read_only(&ro(), sql).is_err());
    }

    #[test]
    fn with_delete_butuh_konfirmasi() {
        let sql = "WITH x AS (SELECT 1) DELETE FROM t";
        let v = classify(sql);
        assert!(
            v.requires_confirmation,
            "WITH ... DELETE harus minta konfirmasi"
        );
        assert!(enforce_confirmation(sql, false).is_err());
        assert!(enforce_confirmation(sql, true).is_ok());
    }

    #[test]
    fn with_select_tetap_boleh_di_read_only() {
        let sql = "WITH x AS (SELECT 1 AS n) SELECT * FROM x";
        assert_eq!(core_keyword(sql), "SELECT");
        assert!(enforce_read_only(&ro(), sql).is_ok());
        assert!(!classify(sql).requires_confirmation);
    }

    #[test]
    fn beberapa_cte_lalu_delete() {
        let sql = "WITH a AS (SELECT 1), b AS (SELECT 2) DELETE FROM t";
        assert_eq!(core_keyword(sql), "DELETE");
        assert!(enforce_read_only(&ro(), sql).is_err());
    }

    #[test]
    fn with_update_tanpa_where_butuh_konfirmasi() {
        let sql = "WITH x AS (SELECT 1) UPDATE t SET a = 1";
        assert_eq!(core_keyword(sql), "UPDATE");
        assert!(classify(sql).requires_confirmation);
    }
}

#[cfg(test)]
mod read_only_hardening_tests {
    use super::*;

    fn ro() -> ConnectionConfig {
        let mut cfg = ConnectionConfig::new("test", "127.0.0.1", 3306, "u");
        cfg.read_only = true;
        cfg
    }

    #[test]
    fn komentar_eksekusi_mysql_ditolak() {
        for sql in [
            "/*!50000 DROP TABLE t */",
            "/*! DROP TABLE t */",
            "/*!40101 SET @x = 1 */",
        ] {
            assert!(
                enforce_read_only(&ro(), sql).is_err(),
                "harus ditolak: {sql}"
            );
        }
    }

    #[test]
    fn komentar_biasa_saja_ditolak() {
        assert!(enforce_read_only(&ro(), "/* hanya komentar */").is_err());
        assert!(enforce_read_only(&ro(), "-- hanya komentar").is_err());
    }

    #[test]
    fn select_into_outfile_ditolak() {
        assert!(enforce_read_only(&ro(), "SELECT * FROM t INTO OUTFILE '/tmp/x'").is_err());
        assert!(enforce_read_only(&ro(), "SELECT * FROM t INTO DUMPFILE '/tmp/x'").is_err());
    }

    #[test]
    fn for_update_dan_lock_in_share_mode_ditolak() {
        assert!(enforce_read_only(&ro(), "SELECT * FROM t FOR UPDATE").is_err());
        assert!(enforce_read_only(&ro(), "SELECT * FROM t LOCK IN SHARE MODE").is_err());
    }

    #[test]
    fn select_biasa_tetap_boleh() {
        assert!(enforce_read_only(&ro(), "SELECT * FROM t WHERE id = 1").is_ok());
        assert!(enforce_read_only(&ro(), "/* catatan */ SELECT 1").is_ok());
    }
}

#[cfg(test)]
mod whitespace_bypass_tests {
    use super::*;

    fn ro() -> ConnectionConfig {
        let mut cfg = ConnectionConfig::new("test", "127.0.0.1", 3306, "u");
        cfg.read_only = true;
        cfg
    }

    #[test]
    fn into_outfile_dengan_spasi_aneh_ditolak() {
        for sql in [
            "SELECT * FROM t INTO\nOUTFILE '/tmp/x'",
            "SELECT * FROM t INTO  OUTFILE '/tmp/x'",
            "SELECT * FROM t INTO\tOUTFILE '/tmp/x'",
            "SELECT * FROM t INTO/**/OUTFILE '/tmp/x'",
            "SELECT * FROM t INTO /* catatan */ OUTFILE '/tmp/x'",
        ] {
            assert!(
                enforce_read_only(&ro(), sql).is_err(),
                "harus ditolak: {sql:?}"
            );
        }
    }

    #[test]
    fn for_update_dengan_spasi_aneh_ditolak() {
        for sql in [
            "SELECT * FROM t FOR\nUPDATE",
            "SELECT * FROM t FOR  UPDATE",
            "SELECT * FROM t FOR/**/UPDATE",
            "SELECT * FROM t LOCK IN  SHARE MODE",
        ] {
            assert!(
                enforce_read_only(&ro(), sql).is_err(),
                "harus ditolak: {sql:?}"
            );
        }
    }

    #[test]
    fn komentar_eksekusi_dengan_titik_koma_ditolak() {
        assert!(enforce_read_only(&ro(), "SELECT 1 /*!50000 ; DROP TABLE t; -- */").is_err());
    }

    #[test]
    fn select_biasa_dengan_spasi_aneh_tetap_boleh() {
        assert!(enforce_read_only(&ro(), "SELECT  *\nFROM t WHERE id = 1").is_ok());
    }
}

#[cfg(test)]
mod destructive_alter_tests {
    use super::*;

    #[test]
    fn alter_drop_minta_konfirmasi() {
        for sql in [
            "ALTER TABLE t DROP COLUMN x",
            "ALTER TABLE t DROP PARTITION p0",
            "ALTER TABLE t TRUNCATE PARTITION p0",
        ] {
            let v = classify(sql);
            assert!(v.requires_confirmation, "harus dikonfirmasi: {sql}");
        }
    }

    #[test]
    fn rename_table_minta_konfirmasi() {
        let v = classify("RENAME TABLE a TO b");
        assert!(v.requires_confirmation);
    }

    #[test]
    fn insert_select_minta_konfirmasi() {
        let v = classify("INSERT INTO t SELECT * FROM lain");
        assert!(v.requires_confirmation);
    }

    #[test]
    fn alter_biasa_tidak_minta_konfirmasi() {
        for sql in [
            "ALTER TABLE t ADD COLUMN y INT",
            "ALTER TABLE t MODIFY COLUMN y BIGINT",
        ] {
            assert!(
                !classify(sql).requires_confirmation,
                "tidak perlu konfirmasi: {sql}"
            );
        }
    }
}

#[cfg(test)]
mod backtick_ident_tests {
    use super::*;

    #[test]
    fn kolom_bernama_where_tidak_mematikan_konfirmasi() {
        let v = classify("UPDATE `where` SET aktif = 0");
        assert!(
            v.requires_confirmation,
            "WHERE sebagai nama kolom bukan klausa"
        );
    }

    #[test]
    fn where_sungguhan_tetap_dikenali() {
        let v = classify("UPDATE t SET a = 0 WHERE id = 1");
        assert!(!v.requires_confirmation);
    }

    #[test]
    fn kolom_bernama_limit_tidak_membuat_paginasi_berhenti() {
        assert!(!crate::sqltext::has_top_level_keyword(
            "SELECT `limit` FROM t",
            "LIMIT"
        ));
        assert!(crate::sqltext::has_top_level_keyword(
            "SELECT a FROM t LIMIT 5",
            "LIMIT"
        ));
    }
}
