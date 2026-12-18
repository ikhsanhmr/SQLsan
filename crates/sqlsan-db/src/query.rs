//! Eksekusi query: paginasi, streaming, pembatalan, dan decoding baris.

use std::time::Instant;

use futures_util::TryStreamExt;
use sqlx::mysql::MySqlRow;
use sqlx::{Column, Either, Executor, Row, Statement, TypeInfo, ValueRef};

use crate::error::{DbError, DbResult};
use crate::guard;
use crate::session::Session;
use crate::sqltext::{first_keyword, has_top_level_keyword, trim_trailing_semicolon};
use crate::value::{Cell, ColumnMeta, ResultSet};

#[derive(Clone, Debug)]
pub struct QueryOptions {
    /// Kunci pemilik query (id tab editor). Slot pembatalan dipisah per kunci.
    pub key: String,
    /// Halaman mulai dari 1. 0 berarti tanpa paginasi.
    pub page: u32,
    pub page_size: u32,
    /// Batas keras jumlah baris yang disimpan di memori.
    pub max_rows: u32,
}

impl Default for QueryOptions {
    fn default() -> Self {
        QueryOptions {
            page: 1,
            page_size: 200,
            max_rows: 20_000,
            key: String::new(),
        }
    }
}

/// Bungkus SELECT dengan LIMIT/OFFSET bila aman. Kembalikan (sql, dipaginasi).
pub fn build_paged_sql(sql: &str, page: u32, page_size: u32) -> (String, bool) {
    let body = trim_trailing_semicolon(sql);
    let kw = first_keyword(body);
    let select_like = matches!(kw.as_str(), "SELECT" | "WITH" | "TABLE");
    let has_limit = has_top_level_keyword(body, "LIMIT");
    let locks = {
        let up = crate::sqltext::normalize_for_match(body);
        up.contains("FOR UPDATE") || up.contains("LOCK IN SHARE MODE")
    };
    if select_like && !has_limit && !locks && page > 0 && page_size > 0 {
        let offset = (page.saturating_sub(1)) as u64 * page_size as u64;
        // Tempelkan LIMIT/OFFSET langsung: membungkusnya dalam derived table
        // ("SELECT * FROM (...) AS x") gagal pada join yang punya nama kolom kembar
        // dan mengubah arti ORDER BY.
        (
            format!("{} LIMIT {} OFFSET {}", body, page_size, offset),
            true,
        )
    } else {
        (body.to_string(), false)
    }
}

/// Nama tabel asal sebuah kolom, tanpa awalan schema. Kosong bila kolom berasal
/// dari ekspresi atau server tidak memberi tahu.
fn column_table<C: Column>(c: &C) -> String {
    match c.origin().table_column() {
        Some(tc) => {
            let t = tc.table.to_string();
            match t.rsplit_once('.') {
                Some((_, base)) => base.to_string(),
                None => t,
            }
        }
        None => String::new(),
    }
}

fn column_meta<C: Column>(c: &C) -> ColumnMeta {
    let table = column_table(c);
    ColumnMeta {
        name: c.name().to_string(),
        type_name: c.type_info().name().to_string(),
        nullable: false,
        table: table.clone(),
        org_table: table,
    }
}

pub fn columns_of(row: &MySqlRow) -> Vec<ColumnMeta> {
    row.columns().iter().map(column_meta).collect()
}

/// Batas presisi ganda IEEE-754. Integer di luar ini dikirim sebagai teks supaya
/// kunci BIGINT tidak berubah nilainya saat melewati JSON (mis. 9007199254740993
/// menjadi 9007199254740992 dan UPDATE/DELETE mengenai baris yang salah).
const SAFE_JS_INT: i64 = 9_007_199_254_740_991;

fn safe_int(v: i64) -> Cell {
    if !(-SAFE_JS_INT..=SAFE_JS_INT).contains(&v) {
        Cell::Text(v.to_string())
    } else {
        Cell::Int(v)
    }
}

fn safe_int_u(v: u64) -> Cell {
    if v > SAFE_JS_INT as u64 {
        Cell::Text(v.to_string())
    } else {
        Cell::UInt(v)
    }
}

pub fn decode_row(row: &MySqlRow) -> Vec<Cell> {
    (0..row.columns().len())
        .map(|i| decode_cell(row, i))
        .collect()
}

pub fn decode_cell(row: &MySqlRow, i: usize) -> Cell {
    let raw = match row.try_get_raw(i) {
        Ok(r) => r,
        Err(_) => return Cell::Unsupported("<unreadable>".into()),
    };
    if raw.is_null() {
        return Cell::Null;
    }
    let tn = raw.type_info().name().to_uppercase();
    let unsigned = tn.contains("UNSIGNED");
    let base = tn.split_whitespace().next().unwrap_or("").to_string();
    match base.as_str() {
        "TINYINT" | "SMALLINT" | "MEDIUMINT" | "INT" | "BIGINT" | "YEAR" => {
            if unsigned {
                row.try_get::<u64, _>(i)
                    .map(safe_int_u)
                    .unwrap_or_else(|_| text_or_bytes(row, i))
            } else {
                row.try_get::<i64, _>(i)
                    .map(safe_int)
                    .unwrap_or_else(|_| text_or_bytes(row, i))
            }
        }
        "FLOAT" | "DOUBLE" => row
            .try_get::<f64, _>(i)
            .map(Cell::Float)
            .unwrap_or_else(|_| text_or_bytes(row, i)),
        "DATE" => row
            .try_get::<chrono::NaiveDate, _>(i)
            .map(|v| Cell::Text(v.format("%Y-%m-%d").to_string()))
            .unwrap_or_else(|_| text_or_bytes(row, i)),
        "DATETIME" | "TIMESTAMP" => row
            .try_get::<chrono::NaiveDateTime, _>(i)
            .map(|v| {
                if v.and_utc().timestamp_subsec_nanos() == 0 {
                    Cell::Text(v.format("%Y-%m-%d %H:%M:%S").to_string())
                } else {
                    Cell::Text(v.format("%Y-%m-%d %H:%M:%S%.f").to_string())
                }
            })
            .unwrap_or_else(|_| text_or_bytes(row, i)),
        "TIME" => row
            .try_get::<chrono::NaiveTime, _>(i)
            .map(|v| Cell::Text(v.format("%H:%M:%S%.f").to_string()))
            .unwrap_or_else(|_| text_or_bytes(row, i)),
        // B6: tipe teks non-UTF8 (latin1/gbk/sjis) tetap dibaca sebagai teks.
        // Server mengonversi ke charset koneksi (utf8mb4); kalau byte yang datang
        // ternyata bukan UTF-8 valid, pakai decode lossy, JANGAN hex.
        "CHAR" | "VARCHAR" | "TINYTEXT" | "TEXT" | "MEDIUMTEXT" | "LONGTEXT" | "ENUM" | "SET"
        | "JSON" => text_lossy(row, i),
        "BLOB" | "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB" | "BINARY" | "VARBINARY" | "BIT"
        | "GEOMETRY" => bytes_or_text(row, i),
        _ => text_or_bytes(row, i),
    }
}

/// Kolom teks, DECIMAL, JSON, ENUM, SET: coba String tanpa cek tipe.
/// MySQL/MariaDB mengirim nilai ini sebagai teks pada protokol teks.
fn text_or_bytes(row: &MySqlRow, i: usize) -> Cell {
    if let Ok(s) = row.try_get_unchecked::<String, _>(i) {
        return Cell::Text(s);
    }
    bytes_or_text(row, i)
}

/// Kolom teks: utamakan decode UTF-8, kalau gagal pakai lossy (bukan hex).
/// Ini yang membuat kolom latin1/gbk tidak lagi tampil sebagai deretan hex.
fn text_lossy(row: &MySqlRow, i: usize) -> Cell {
    if let Ok(s) = row.try_get_unchecked::<String, _>(i) {
        return Cell::Text(s);
    }
    match row.try_get_unchecked::<Vec<u8>, _>(i) {
        Ok(b) => Cell::Text(String::from_utf8_lossy(&b).to_string()),
        Err(_) => Cell::Unsupported("<unreadable>".into()),
    }
}

/// Kolom biner: tampilkan sebagai teks bila isinya UTF-8 yang wajar,
/// kalau tidak tampilkan hex.
fn bytes_or_text(row: &MySqlRow, i: usize) -> Cell {
    match row.try_get_unchecked::<Vec<u8>, _>(i) {
        Ok(b) => match std::str::from_utf8(&b) {
            Ok(s) if !s.contains(char::from(0)) => Cell::Text(s.to_string()),
            _ => Cell::Blob(hex::encode(b)),
        },
        Err(_) => Cell::Unsupported("<binary>".into()),
    }
}

/// Baca hasil satu statement dari koneksi yang diberikan.
pub async fn fetch_rows(
    conn: &mut sqlx::MySqlConnection,
    sql: &str,
    max_rows: u32,
) -> DbResult<ResultSet> {
    let start = Instant::now();
    let mut rs = ResultSet {
        sql: sql.to_string(),
        ..Default::default()
    };
    {
        let mut stream = sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).fetch_many(&mut *conn);
        while let Some(item) = stream.try_next().await? {
            match item {
                Either::Left(res) => {
                    rs.rows_affected += res.rows_affected();
                    let lid = res.last_insert_id();
                    if lid != 0 {
                        rs.last_insert_id = lid;
                    }
                }
                Either::Right(row) => {
                    if rs.columns.is_empty() {
                        rs.columns = columns_of(&row);
                    }
                    // N18: hasil baru dianggap terpotong kalau baris ke-(max+1)
                    // benar-benar ada. Hasil yang jumlahnya tepat sama dengan batas
                    // tidak boleh dilaporkan terpotong. max_rows = 0 berarti tanpa batas.
                    if max_rows > 0 && rs.rows.len() as u32 >= max_rows {
                        rs.truncated = true;
                        break;
                    }
                    rs.rows.push(decode_row(&row));
                }
            }
        }
    }
    // Hasil tanpa baris tetap harus punya kolom: kepala grid, ekspor CSV, dan
    // dialog Add row memakai metadata itu. Tanpa baris, metadata diambil dari
    // prepared statement (satu round trip tambahan, hanya untuk hasil kosong).
    if rs.columns.is_empty() && crate::sqltext::first_keyword(sql).eq_ignore_ascii_case("SELECT") {
        use sqlx::SqlSafeStr;
        if let Ok(stmt) = conn.prepare(sqlx::AssertSqlSafe(sql).into_sql_str()).await {
            rs.columns = stmt.columns().iter().map(column_meta).collect();
        }
    }
    rs.elapsed_ms = start.elapsed().as_millis() as u64;
    Ok(rs)
}

/// Jalankan satu pernyataan pengguna: cek read-only, konfirmasi, paginasi,
/// dan pasang id koneksi supaya bisa dibatalkan.
pub async fn run(
    session: &Session,
    sql: &str,
    opts: &QueryOptions,
    confirmed: bool,
) -> DbResult<ResultSet> {
    guard::enforce_read_only(&session.cfg, sql)?;
    guard::enforce_confirmation(sql, confirmed)?;
    let (mut paged_sql, _) = build_paged_sql(sql, opts.page, opts.page_size);
    // S7: bila tanpa paginasi tetapi ada batas baris, minta batas itu ke server.
    if opts.page == 0
        && opts.max_rows > 0
        && !crate::sqltext::has_top_level_keyword(&paged_sql, "LIMIT")
        && matches!(
            crate::sqltext::first_keyword(&paged_sql).as_str(),
            "SELECT" | "WITH" | "TABLE"
        )
    {
        paged_sql = format!("{} LIMIT {}", paged_sql, opts.max_rows.saturating_add(1));
    }
    let mut conn = session.work_conn().await?;
    let id = connection_id(&mut conn).await.ok();
    // Penjaga: slot dibersihkan juga kalau fetch_rows galat atau dibatalkan.
    let _slot = session.hold_query_slot(&opts.key, id);
    let result = fetch_rows(&mut conn, &paged_sql, opts.max_rows).await;
    let mut rs = result?;
    // N18d: kalau SQL pengguna sudah punya LIMIT sendiri, paging tidak bisa dipakai
    // untuk mengambil sisa baris; UI perlu tahu itu untuk tidak menawarkan tombol.
    rs.own_limit = crate::sqltext::has_top_level_keyword(sql, "LIMIT");
    // Simpan SQL asli: UI memakai ini untuk ekspor, dan ekspor harus mengambil
    // SELURUH hasil, bukan hanya halaman yang sedang tampil.
    rs.sql = sql.to_string();
    rs.database = session.cfg.default_database.clone();
    Ok(rs)
}

/// Jalankan script berisi beberapa pernyataan, berurutan, di SATU koneksi.
///
/// Satu koneksi penting supaya "START TRANSACTION; INSERT; COMMIT",
/// "SET @x = 1; SELECT @x", dan "USE db; SELECT ..." berperilaku benar.
/// Kunci pembatalan dipakai bersama supaya Cancel menghentikan skrip ini.
pub async fn run_all(
    session: &Session,
    script: &str,
    opts: &QueryOptions,
    confirmed: bool,
) -> DbResult<Vec<ResultSet>> {
    guard::enforce_read_only(&session.cfg, script)?;
    guard::enforce_confirmation(script, confirmed)?;
    let mut out = Vec::new();
    let mut conn = session.work_conn().await?;
    let id = connection_id(&mut conn).await.ok();
    session.set_current_query(&opts.key, id);
    let mut result: DbResult<()> = Ok(());
    for stmt in crate::sqltext::split_statements(script) {
        if let Err(e) = guard::enforce_read_only(&session.cfg, &stmt)
            .and_then(|_| guard::enforce_confirmation(&stmt, true))
        {
            result = Err(e);
            break;
        }
        let (sql, _) = build_paged_sql(&stmt, 0, 0);
        match fetch_rows(&mut conn, &sql, opts.max_rows).await {
            Ok(mut rs) => {
                rs.sql = stmt.clone();
                out.push(rs);
            }
            Err(e) => {
                result = Err(e);
                break;
            }
        }
    }
    session.set_current_query(&opts.key, None);
    result?;
    Ok(out)
}

/// Streaming hasil query baris demi baris (untuk ekspor dan backup).
/// Callback mengembalikan `false` untuk berhenti lebih awal.
pub async fn run_stream<F>(session: &Session, sql: &str, mut on_row: F) -> DbResult<u64>
where
    F: FnMut(&[ColumnMeta], &[Cell]) -> DbResult<bool>,
{
    // Guard berlaku juga di jalur streaming (ekspor, dump): tanpa ini, koneksi
    // read-only bisa dipakai untuk DELETE lewat fitur ekspor.
    guard::enforce_read_only(&session.cfg, sql)?;
    guard::enforce_confirmation(sql, false)?;
    if !guard::is_read_statement(sql) {
        return Err(crate::error::DbError::Denied(
            "streaming (export/dump) only runs read statements (SELECT/WITH/TABLE/SHOW)"
                .to_string(),
        ));
    }
    let mut conn = session.work_conn().await?;
    let id = connection_id(&mut conn).await.ok();
    // R5: penjaga ini juga menutup jalur galat callback ekspor, yang dulu keluar
    // lewat `?` dan meninggalkan id koneksi di slot sehingga Cancel salah sasaran.
    let _slot = session.hold_query_slot("", id);
    let mut count: u64 = 0;
    let mut cols: Vec<ColumnMeta> = Vec::new();
    {
        let mut stream = sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).fetch_many(&mut *conn);
        loop {
            match stream.try_next().await {
                Ok(Some(Either::Right(row))) => {
                    if cols.is_empty() {
                        cols = columns_of(&row);
                    }
                    let cells = decode_row(&row);
                    count += 1;
                    if !on_row(&cols, &cells)? {
                        break;
                    }
                }
                Ok(Some(Either::Left(_))) => {}
                Ok(None) => break,
                Err(e) => return Err(DbError::Sqlx(e)),
            }
        }
    }
    Ok(count)
}

/// Ambil metadata kolom TANPA mengeksekusi query (dipakai ekspor hasil kosong).
/// Memakai prepare, jadi tidak ada baris yang dibaca dan tidak perlu LIMIT.
pub async fn columns_only(session: &Session, sql: &str) -> DbResult<ResultSet> {
    let body = crate::sqltext::trim_trailing_semicolon(sql);
    let mut conn = session.work_conn().await?;
    use sqlx::SqlSafeStr;
    let stmt = conn
        .prepare(sqlx::AssertSqlSafe(body).into_sql_str())
        .await?;
    let columns: Vec<ColumnMeta> = stmt.columns().iter().map(column_meta).collect();
    Ok(ResultSet {
        columns,
        ..Default::default()
    })
}

/// Tabel tunggal yang menjadi sumber kolom query, diturunkan dari metadata
/// server (bukan dari pemanggil). None bila kolomnya berasal dari beberapa
/// tabel, dari ekspresi, atau bukan hasil SELECT.
pub async fn single_table_of(session: &Session, sql: &str) -> DbResult<Option<String>> {
    let mut conn = session.work_conn().await?;
    use sqlx::SqlSafeStr;
    let stmt = match conn.prepare(sqlx::AssertSqlSafe(sql).into_sql_str()).await {
        Ok(st) => st,
        // pernyataan yang tidak bisa disiapkan bukan kandidat ekspor INSERT
        Err(_) => return Ok(None),
    };
    let mut found: Option<String> = None;
    for c in stmt.columns() {
        let table = column_table(c);
        if table.is_empty() {
            return Ok(None);
        }
        match &found {
            None => found = Some(table),
            Some(existing) if existing.eq_ignore_ascii_case(&table) => {}
            Some(_) => return Ok(None),
        }
    }
    Ok(found)
}

pub async fn connection_id(conn: &mut sqlx::MySqlConnection) -> DbResult<u64> {
    let row = sqlx::query("SELECT CONNECTION_ID() AS id")
        .fetch_one(&mut *conn)
        .await?;
    let v: u64 = row.try_get("id")?;
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_select_is_paged() {
        let (sql, paged) = build_paged_sql("SELECT * FROM t", 2, 100);
        assert!(paged);
        assert!(sql.contains("LIMIT 100 OFFSET 100"));
    }

    #[test]
    fn select_with_limit_is_not_wrapped() {
        let (sql, paged) = build_paged_sql("SELECT * FROM t LIMIT 5", 2, 100);
        assert!(!paged);
        assert_eq!(sql, "SELECT * FROM t LIMIT 5");
    }

    #[test]
    fn update_is_not_wrapped() {
        let (sql, paged) = build_paged_sql("UPDATE t SET a = 1 WHERE id = 2", 1, 100);
        assert!(!paged);
        assert_eq!(sql, "UPDATE t SET a = 1 WHERE id = 2");
    }

    #[test]
    fn join_dengan_kolom_kembar_tidak_dibungkus_derived_table() {
        // Sebelumnya query dibungkus "SELECT * FROM (...) AS x" dan MySQL menolak
        // karena dua kolom bernama sama; sekarang LIMIT ditempel di akhir.
        let q = "SELECT a.id, b.id FROM a JOIN b ON a.id = b.a_id";
        let (sql, paged) = build_paged_sql(q, 2, 50);
        assert!(paged);
        assert!(sql.starts_with(q), "sql: {sql}");
        assert!(sql.ends_with("LIMIT 50 OFFSET 50"), "sql: {sql}");
        assert!(
            !sql.contains("_sqlsan_page"),
            "tidak boleh ada derived table: {sql}"
        );
    }

    #[test]
    fn order_by_tetap_di_tempatnya() {
        let q = "SELECT id FROM t ORDER BY id DESC";
        let (sql, _) = build_paged_sql(q, 1, 10);
        assert!(sql.starts_with(q));
        assert!(sql.ends_with("LIMIT 10 OFFSET 0"));
    }

    #[test]
    fn trailing_semicolon_removed_before_wrap() {
        let (sql, paged) = build_paged_sql("SELECT 1;", 1, 10);
        assert!(paged);
        assert!(!sql.contains("1;"));
    }

    #[test]
    fn cte_is_paged() {
        let (_, paged) = build_paged_sql("WITH x AS (SELECT 1) SELECT * FROM x", 1, 10);
        assert!(paged);
    }
}

#[cfg(test)]
mod big_int_tests {
    use super::*;

    #[test]
    fn integer_besar_jadi_teks() {
        assert_eq!(
            safe_int(9_007_199_254_740_993),
            Cell::Text("9007199254740993".into())
        );
        assert_eq!(safe_int(42), Cell::Int(42));
        assert_eq!(
            safe_int(-9_007_199_254_740_993),
            Cell::Text("-9007199254740993".into())
        );
        assert_eq!(
            safe_int_u(18_446_744_073_709_551_615),
            Cell::Text("18446744073709551615".into())
        );
        assert_eq!(safe_int_u(7), Cell::UInt(7));
    }

    #[test]
    fn teks_integer_besar_tetap_utuh() {
        let c = safe_int(9_007_199_254_740_993);
        assert_eq!(c.to_display(), "9007199254740993");
    }
}

#[cfg(test)]
mod regression_locks {
    use super::*;

    #[test]
    fn paginasi_tidak_pernah_membungkus_derived_table() {
        // Kalau ada yang mengembalikan pola "SELECT * FROM (...) AS x", tes ini gagal.
        for q in [
            "SELECT a.id, b.id FROM a JOIN b ON a.id = b.a_id",
            "SELECT * FROM t ORDER BY id",
            "SELECT * FROM t WHERE x = 1",
        ] {
            for page in 1..4u32 {
                let (sql, _) = build_paged_sql(q, page, 50);
                assert!(
                    !sql.contains("_sqlsan_page")
                        && !sql
                            .trim_start()
                            .to_uppercase()
                            .starts_with("SELECT * FROM ("),
                    "query dibungkus derived table: {sql}"
                );
            }
        }
    }

    #[test]
    fn integer_besar_tidak_pernah_jadi_angka_json() {
        // Nilai di luar 2^53-1 harus berupa teks, bukan angka.
        let cells = [
            safe_int(9_007_199_254_740_993),
            safe_int(-9_007_199_254_740_993),
            safe_int_u(18_446_744_073_709_551_615),
        ];
        for c in cells {
            let json = serde_json::to_string(&c).unwrap();
            assert!(
                !json.contains("\"v\":9")
                    && !json.contains("\"v\":-9")
                    && !json.contains("\"v\":1"),
                "nilai besar terkirim sebagai angka: {json}"
            );
            assert!(json.contains("\"t\":\"text\""), "harus jadi teks: {json}");
        }
    }
}
