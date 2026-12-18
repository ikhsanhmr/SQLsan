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
