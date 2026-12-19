//! Aturan keamanan SQLsan: deteksi pernyataan berbahaya dan mode read-only.

use serde::{Deserialize, Serialize};

use crate::config::ConnectionConfig;
use crate::error::{DbError, DbResult};
use crate::sqltext::{first_keyword, has_top_level_keyword, split_statements, strip_literals};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SafetyVerdict {
    pub requires_confirmation: bool,
    /// Ada pernyataan yang benar-benar merusak: menghapus objek atau baris.
    /// Berisiko tidak sama dengan merusak: INSERT multi-baris butuh konfirmasi
    /// tetapi tidak menghapus apa pun, jadi UI tidak boleh memberinya tampilan
    /// peringatan merah.
    #[serde(default)]
    pub destructive: bool,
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

/// Ambang jumlah tuple INSERT ... VALUES: satu pernyataan dengan lebih dari ini
/// bisa menulis ratusan baris tanpa dialog, padahal UPDATE/DELETE tanpa WHERE dan
/// INSERT ... SELECT sudah dikonfirmasi.
pub const INSERT_TUPLE_CONFIRM_AT: usize = 100;

/// Jumlah tuple pada daftar VALUES tingkat atas sebuah INSERT. `None` bila tidak
/// ada daftar VALUES tingkat atas (INSERT ... SELECT, INSERT ... SET) atau bentuk
/// yang tidak bisa dihitung dengan aman.
fn insert_value_tuples(sql: &str) -> Option<usize> {
    // Literal, identifier backtick, dan komentar disamarkan lebih dulu: koma atau
    // tanda kurung di dalam teks tidak boleh menambah hitungan baris.
    let masked = crate::sqltext::scan(sql).masked.to_uppercase();
    let chars: Vec<char> = masked.chars().collect();
    let mut depth = 0i32;
    let mut i = 0usize;
    let mut after_values = None;
    while i < chars.len() {
        let c = chars[i];
        if c == '(' {
            depth += 1;
        } else if c == ')' {
            depth -= 1;
        } else if depth == 0 && (c.is_alphabetic() || c == '_') {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            if chars[start..i].iter().collect::<String>() == "VALUES" {
                after_values = Some(i);
                break;
            }
            continue;
        }
        i += 1;
    }
    let mut i = after_values?;
    let mut tuples = 0usize;
    let mut depth = 0i32;
    while i < chars.len() {
        let c = chars[i];
        if c == '(' {
            if depth == 0 {
                tuples += 1;
            }
            depth += 1;
        } else if c == ')' {
            depth -= 1;
            if depth < 0 {
                return None;
            }
        } else if depth == 0 {
            if c == ';' {
                break;
            }
            if c.is_alphabetic() || c == '_' {
                // Klausa setelah daftar tuple (ON DUPLICATE KEY UPDATE, RETURNING)
                // tidak mengubah jumlah baris; kata lain berarti bentuk tak dikenal.
                let start = i;
                while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                if word == "ON" || word == "RETURNING" {
                    break;
                }
                return None;
            }
            if !c.is_whitespace() && c != ',' {
                return None;
            }
        }
        i += 1;
    }
    if tuples == 0 {
        None
    } else {
        Some(tuples)
    }
}

pub fn classify(sql: &str) -> SafetyVerdict {
    let mut v = SafetyVerdict::default();
    for stmt in split_statements(sql) {
        let stripped = strip_literals(&stmt);
        let kw = core_keyword(&stmt);
        let insert_rows = if kw == "INSERT" {
            insert_value_tuples(&stripped)
        } else {
            None
        };
        // (alasan, merusak?) — "merusak" berarti menghapus objek atau baris.
        let (reason, destructive) = match kw.as_str() {
            "DROP" => (Some("DROP removes objects permanently".to_string()), true),
            "TRUNCATE" => (Some("TRUNCATE empties the whole table".to_string()), true),
            "DELETE" if !has_top_level_keyword(&stripped, "WHERE") => (
                Some("DELETE without WHERE removes every row".to_string()),
                true,
            ),
            "UPDATE" if !has_top_level_keyword(&stripped, "WHERE") => (
                Some("UPDATE without WHERE changes every row".to_string()),
                true,
            ),
            // F27: ALTER yang membuang objek/data dan RENAME juga harus dikonfirmasi.
            "ALTER" if has_top_level_keyword(&stripped, "DROP") => (
                Some(
                    "ALTER ... DROP removes a column, index or partition and its data".to_string(),
                ),
                true,
            ),
            "ALTER" if has_top_level_keyword(&stripped, "TRUNCATE") => (
                Some("ALTER ... TRUNCATE PARTITION deletes the partition's rows".to_string()),
                true,
            ),
            "RENAME" if has_top_level_keyword(&stripped, "TABLE") => (
                Some("RENAME TABLE renames a table; queries and apps may break".to_string()),
                false,
            ),
            "INSERT" if has_top_level_keyword(&stripped, "SELECT") => (
                Some("INSERT ... SELECT copies rows from another table".to_string()),
                false,
            ),
            // Satu pernyataan INSERT ... VALUES dengan banyak tuple menulis banyak
            // baris sekaligus, sama berisikonya dengan INSERT ... SELECT.
            "INSERT" if matches!(insert_rows, Some(n) if n > INSERT_TUPLE_CONFIRM_AT) => (
                Some(format!(
                    "INSERT with {} rows in one statement writes many rows at once",
                    insert_rows.unwrap_or(0)
                )),
                false,
            ),
            _ => (None, false),
        };
        if let Some(r) = reason {
            v.requires_confirmation = true;
            if destructive {
                v.destructive = true;
            }
            v.reasons.push(r);
            v.risky_statements.push(stmt.trim().to_string());
        }
    }
    v
}

/// Tolak eksekusi bila koneksi read-only dan pernyataan menulis.
/// P2-10: operator dan fungsi yang hanya ada di satu server.
///
/// Dikirim apa adanya, server lain menjawab 1064 "You have an error in your SQL
/// syntax" yang tidak memberi tahu pengguna bahwa masalahnya bukan SQL-nya,
/// melainkan servernya. Deteksi di sini murni tekstual: literal, identifier
/// ber-backtick, dan komentar disamarkan lebih dulu, jadi teks di dalam string
/// tidak ikut tertangkap.
pub fn flavor_mismatch(flavor: crate::session::Flavor, sql: &str) -> Option<String> {
    use crate::session::Flavor;
    let masked = crate::sqltext::scan(sql).masked;
    match flavor {
        Flavor::MariaDb => {
            if masked.contains("->>") {
                return Some(
                    "`->>` is a MySQL-only operator. On MariaDB use \
                     JSON_UNQUOTE(JSON_EXTRACT(column, '$.path')) instead."
                        .to_string(),
                );
            }
            if cast_as_real(&masked) {
                return Some(
                    "CAST(... AS REAL) is MySQL-only. On MariaDB use CAST(... AS DOUBLE) instead."
                        .to_string(),
                );
            }
            None
        }
        Flavor::MySql => {
            let pertama = crate::sqltext::first_keyword(sql).to_uppercase();
            let menulis = matches!(pertama.as_str(), "DELETE" | "INSERT" | "REPLACE" | "UPDATE");
            if menulis && crate::sqltext::has_top_level_keyword(&masked, "RETURNING") {
                return Some(
                    "RETURNING is MariaDB-only. MySQL does not return rows from DELETE/INSERT; \
                     run the statement, then SELECT the rows you need."
                        .to_string(),
                );
            }
            None
        }
    }
}

/// Apakah teks memuat CAST(... AS REAL)? Alias kolom seperti "SELECT harga AS real"
/// tidak boleh ikut tertangkap, jadi yang diperiksa hanya isi kurung setelah CAST.
fn cast_as_real(masked: &str) -> bool {
    let up = masked.to_uppercase();
    let bytes = up.as_bytes();
    let mut from = 0usize;
    while let Some(pos) = up[from..].find("CAST") {
        let start = from + pos;
        from = start + 4;
        // Harus diikuti tanda kurung buka (boleh berspasi).
        let mut i = start + 4;
        while i < bytes.len() && (bytes[i] as char).is_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'(' {
            continue;
        }
        let mut depth = 0i32;
        let mut j = i;
        while j < bytes.len() {
            match bytes[j] {
                b'(' => depth += 1,
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                _ => {}
            }
            j += 1;
        }
        if depth == 0 {
            let isi = &up[i + 1..j];
            if isi
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .contains("AS REAL")
            {
                return true;
            }
        }
    }
    false
}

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

#[cfg(test)]
mod insert_multi_row {
    use super::*;

    fn insert_with(n: usize) -> String {
        let tuples: Vec<String> = (1..=n).map(|i| format!("({i},'baris-{i}')")).collect();
        format!("INSERT INTO t (id, nama) VALUES {}", tuples.join(","))
    }

    #[test]
    fn ambang_seratus_baris() {
        let seratus = classify(&insert_with(INSERT_TUPLE_CONFIRM_AT));
        assert!(
            !seratus.requires_confirmation,
            "100 baris masih di ambang, bukan di atasnya"
        );
        let v = classify(&insert_with(INSERT_TUPLE_CONFIRM_AT + 1));
        assert!(v.requires_confirmation);
        assert_eq!(v.reasons.len(), 1);
        assert_eq!(
            v.reasons[0], "INSERT with 101 rows in one statement writes many rows at once",
            "alasan harus menyebut jumlah barisnya"
        );
        assert!(v.risky_statements[0].starts_with("INSERT INTO t"));
    }

    #[test]
    fn insert_biasa_tidak_berubah() {
        for sql in [
            "INSERT INTO t (a) VALUES (1)",
            "INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y')",
            "INSERT INTO t SET a = 1",
            "INSERT INTO t (a) VALUES ()",
        ] {
            assert!(
                !classify(sql).requires_confirmation,
                "tidak boleh minta konfirmasi: {sql}"
            );
        }
        // INSERT ... SELECT tetap memakai alasan yang sudah ada
        let v = classify("INSERT INTO t (a) SELECT a FROM u");
        assert!(v.requires_confirmation);
        assert!(v.reasons[0].contains("INSERT ... SELECT"));
    }

    #[test]
    fn literal_berisi_kurung_dan_koma_tidak_menambah_hitungan() {
        let sql = "INSERT INTO t (a) VALUES ('a,b),(c'), ('('), (')')";
        let v = classify(sql);
        assert_eq!(insert_value_tuples(&strip_literals(sql)), Some(3));
        assert!(!v.requires_confirmation, "{:?}", v.reasons);

        // ribuan tuple dengan teks aneh tetap terhitung
        let banyak: Vec<String> = (0..150).map(|i| format!("('x,({i}')")).collect();
        let sql = format!("INSERT INTO t (a) VALUES {}", banyak.join(","));
        let v = classify(&sql);
        assert!(v.requires_confirmation);
        assert!(v.reasons[0].contains("150"), "{:?}", v.reasons);
    }

    #[test]
    fn on_duplicate_key_update_tetap_dihitung() {
        let sql = format!(
            "{} ON DUPLICATE KEY UPDATE nama = VALUES(nama)",
            insert_with(INSERT_TUPLE_CONFIRM_AT + 5)
        );
        let v = classify(&sql);
        assert!(v.requires_confirmation);
        assert!(v.reasons[0].contains("105"), "{:?}", v.reasons);
    }

    #[test]
    fn beberapa_pernyataan_dihitung_per_pernyataan() {
        let sql = format!("{};{}", insert_with(60), insert_with(60));
        let v = classify(&sql);
        assert!(
            !v.requires_confirmation,
            "60 + 60 baris dalam dua pernyataan bukan satu pernyataan besar"
        );
    }
}

#[cfg(test)]
mod destructive_flag {
    use super::*;

    #[test]
    fn hanya_penghapusan_yang_dianggap_merusak() {
        for sql in [
            "DROP TABLE t",
            "TRUNCATE TABLE t",
            "DELETE FROM t",
            "UPDATE t SET a = 1",
            "ALTER TABLE t DROP COLUMN a",
            "ALTER TABLE t TRUNCATE PARTITION p",
        ] {
            let v = classify(sql);
            assert!(v.requires_confirmation, "{sql}");
            assert!(v.destructive, "harus dianggap merusak: {sql}");
        }
    }

    #[test]
    fn insert_dan_rename_tidak_dianggap_merusak() {
        let tuples: Vec<String> = (0..150).map(|i| format!("({i})")).collect();
        for sql in [
            format!("INSERT INTO t (a) VALUES {}", tuples.join(",")),
            "INSERT INTO t (a) SELECT a FROM u".to_string(),
            "RENAME TABLE a TO b".to_string(),
        ] {
            let v = classify(&sql);
            assert!(
                v.requires_confirmation,
                "harus tetap minta konfirmasi: {sql}"
            );
            assert!(!v.destructive, "bukan tindakan merusak: {sql}");
        }
    }

    #[test]
    fn pernyataan_aman_tidak_merusak() {
        assert!(!classify("SELECT 1").destructive);
        assert!(!classify("INSERT INTO t (a) VALUES (1)").destructive);
    }

    #[test]
    fn operator_khusus_satu_server_dikenali() {
        use crate::session::Flavor;
        // MariaDB: ->> dan CAST(... AS REAL) hanya ada di MySQL.
        let m = flavor_mismatch(Flavor::MariaDb, "SELECT j->>'$.a' FROM t").unwrap();
        assert!(m.contains("JSON_EXTRACT"), "pesan: {m}");
        let m = flavor_mismatch(Flavor::MariaDb, "SELECT CAST(harga AS REAL) FROM t").unwrap();
        assert!(m.contains("DOUBLE"), "pesan: {m}");

        // Alias kolom bernama real bukan CAST, jadi tidak boleh ditolak.
        assert!(flavor_mismatch(Flavor::MariaDb, "SELECT harga AS real FROM t").is_none());
        // Teks di dalam string bukan operator.
        assert!(flavor_mismatch(Flavor::MariaDb, "SELECT 'a->>b' AS t").is_none());
        // Kueri biasa tetap lolos di kedua server.
        assert!(flavor_mismatch(Flavor::MariaDb, "SELECT * FROM t").is_none());
        assert!(flavor_mismatch(Flavor::MySql, "SELECT * FROM t").is_none());

        // MySQL: RETURNING hanya ada di MariaDB.
        let m = flavor_mismatch(Flavor::MySql, "DELETE FROM t WHERE id = 1 RETURNING id").unwrap();
        assert!(m.contains("MariaDB"), "pesan: {m}");
        let m =
            flavor_mismatch(Flavor::MySql, "INSERT INTO t (a) VALUES (1) RETURNING id").unwrap();
        assert!(m.contains("MariaDB"), "pesan: {m}");
        // Kolom bernama returning di SELECT bukan klausa RETURNING.
        assert!(flavor_mismatch(Flavor::MySql, "SELECT returning FROM t").is_none());
        // MariaDB menerima RETURNING, jadi tidak ditolak di sana.
        assert!(
            flavor_mismatch(Flavor::MariaDb, "DELETE FROM t WHERE id = 1 RETURNING id").is_none()
        );
    }
}
