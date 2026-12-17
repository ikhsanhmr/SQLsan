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

/// Pernyataan yang boleh jalan pada koneksi read-only.
pub fn is_read_statement(sql: &str) -> bool {
    matches!(
        first_keyword(sql).as_str(),
        "SELECT" | "SHOW" | "EXPLAIN" | "DESC" | "DESCRIBE" | "WITH" | "TABLE" | "USE"
    )
}

pub fn classify(sql: &str) -> SafetyVerdict {
    let mut v = SafetyVerdict::default();
    for stmt in split_statements(sql) {
        let stripped = strip_literals(&stmt);
        let kw = first_keyword(&stmt);
        let reason = match kw.as_str() {
            "DROP" => Some("DROP menghapus objek secara permanen".to_string()),
            "TRUNCATE" => Some("TRUNCATE mengosongkan seluruh tabel".to_string()),
            "DELETE" if !has_top_level_keyword(&stripped, "WHERE") => {
                Some("DELETE tanpa WHERE menghapus semua baris".to_string())
            }
            "UPDATE" if !has_top_level_keyword(&stripped, "WHERE") => {
                Some("UPDATE tanpa WHERE mengubah semua baris".to_string())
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
    for stmt in split_statements(sql) {
        if !is_read_statement(&stmt) {
            return Err(DbError::Denied(format!(
                "koneksi \"{}\" dalam mode read-only; pernyataan {} tidak dijalankan",
                cfg.name,
                first_keyword(&stmt)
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
            "butuh konfirmasi: {}",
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
