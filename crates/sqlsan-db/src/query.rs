//! Eksekusi query: paginasi, streaming, pembatalan, dan decoding baris.

use std::time::Instant;

use futures_util::TryStreamExt;
use sqlx::mysql::MySqlRow;
use sqlx::{Column, Either, Executor, Row, Statement, TypeInfo, ValueRef};

use crate::error::{DbError, DbResult};
use crate::guard;
use crate::session::Session;
use crate::sqltext::{
    append_clause, first_keyword, has_top_level_keyword, trim_trailing_semicolon,
};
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

/// Batas aman jumlah baris yang boleh disimpan di memori untuk satu hasil.
///
/// Angkanya dari pengukuran, bukan perkiraan: 100.000 baris x 20 kolom teks
/// menaikkan RSS sekitar 163 MB, jadi kira-kira 1,6 KB per baris. Di batas ini
/// satu hasil bisa memakai sekitar 320 MB, dan itu sudah besar untuk aplikasi
/// desktop. Di atas batas, permintaan ditolak dengan pesan yang menyebut
/// perkiraan memorinya, bukan dibiarkan berjalan lalu dibunuh kernel tanpa
/// penjelasan.
pub const MAX_SAFE_ROWS: u32 = 110_000;

/// Perkiraan memori per baris, dari pengukuran 200.000 baris x 10 kolom teks:
/// RSS puncak 534.272 KB, jadi ~2,7 KB per baris.
///
/// Angka lama 1.600 byte berasal dari pengukuran 100.000 x 20 kolom teks (163 MB)
/// yang ternyata tidak mewakili hasil dengan kolom teks panjang: 200.000 baris
/// yang sama-sama "aman" menurut angka lama memakai 534 MB, 1,7 kali lipat
/// perkiraannya. Konstanta ini sekarang memakai angka pesimistis, dan batas baris
/// diturunkan supaya janji "satu hasil sekitar 287 MB" tetap benar.
pub const BYTES_PER_ROW_ESTIMATE: u64 = 2_735;

/// Perkiraan memori satu hasil dalam MB, dibulatkan ke atas.
pub fn estimated_result_mb(rows: u32) -> u64 {
    (u64::from(rows) * BYTES_PER_ROW_ESTIMATE).div_ceil(1024 * 1024)
}

/// Pesan penolakan untuk batas baris yang berisiko. Menyebut angka yang diminta,
/// perkiraan memorinya, dan batas aman, supaya pengguna bisa menurunkan sendiri.
pub fn row_limit_refusal(requested: u32) -> String {
    format!(
        "{requested} rows is above the safe limit of {safe} rows: at roughly {per:.1} KB per row that would need about {need} MB of memory, while the limit keeps one result near {safe_mb} MB. Lower the row limit in the result toolbar, or add LIMIT to the query. For large extracts, use Export instead of raising this limit: Export streams the whole result to a file.",
        safe = MAX_SAFE_ROWS,
        // Dibagi sebagai pecahan: pembagian bulat pernah membuat pesan menulis
        // "1 KB" padahal angkanya dihitung dari 1,6 KB.
        per = BYTES_PER_ROW_ESTIMATE as f64 / 1024.0,
        need = estimated_result_mb(requested),
        safe_mb = estimated_result_mb(MAX_SAFE_ROWS),
    )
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

/// Satu-satunya tempat yang memutuskan apakah LIMIT/OFFSET boleh ditempelkan ke
/// kueri ini. Dipakai baik untuk menempelkan klausa maupun untuk mengisi medan
/// `pageable` pada hasil, supaya UI tidak pernah menghitung ulang aturannya.
pub fn can_paginate(sql: &str) -> bool {
    let body = trim_trailing_semicolon(sql);
    let kw = first_keyword(body);
    // `TABLE t` (MySQL 8.0.19+) adalah bentuk pernyataan sendiri, bukan SELECT.
    // MariaDB tidak mengenalnya, dan LIMIT yang ditempelkan ke bentuk apa pun
    // yang tidak menerimanya menghasilkan galat sintaks 1064 yang menyebut
    // LIMIT sisipan kita. Karena itu hanya SELECT/WITH yang boleh dipaginasi;
    // bentuk lain berjalan apa adanya.
    let select_like = matches!(kw.as_str(), "SELECT" | "WITH");
    let has_limit = has_top_level_keyword(body, "LIMIT");
    // LIMIT setelah FOR UPDATE / LOCK IN SHARE MODE adalah galat sintaks di MySQL,
    // jadi kueri yang mengunci baris tidak boleh dipaginasi.
    // Penguncian dideteksi pada teks yang literalnya sudah disamarkan: teks
    // 'FOR UPDATE' di dalam string bukan penguncian.
    let masked = crate::sqltext::scan(body).masked;
    let up = crate::sqltext::normalize_for_match(&masked);
    let locks = up.contains("FOR UPDATE") || up.contains("LOCK IN SHARE MODE");
    // SELECT ... INTO OUTFILE/DUMPFILE: klausa LIMIT harus datang SEBELUM INTO,
    // jadi LIMIT yang ditempelkan di ujung pernyataan selalu jadi galat sintaks.
    // Bentuk ini menulis berkas di server; memotong hasilnya juga tidak masuk
    // akal, jadi ia berjalan apa adanya tanpa paginasi.
    let writes_file = up.contains("INTO OUTFILE") || up.contains("INTO DUMPFILE");
    select_like && !has_limit && !locks && !writes_file
}

/// Hasil penyiapan kueri: SQL final plus apa yang benar-benar dilakukan.
pub struct PagedQuery {
    pub sql: String,
    /// LIMIT/OFFSET benar-benar ditempelkan ke SQL ini.
    pub paginated: bool,
    /// Kueri seharusnya dipaginasi, tetapi ujungnya komentar blok yang tidak
    /// ditutup sehingga klausa tidak bisa ditempatkan dengan benar.
    pub comment_blocks_clause: bool,
}

/// Bungkus SELECT dengan LIMIT/OFFSET bila aman. Klausa ditempatkan sebelum
/// komentar di ujung teks, bukan setelahnya.
/// Klausa batas halaman yang ditempelkan aplikasi, atau None bila tidak ada.
///
/// Satu sumber untuk dua pemakai: build_paged_sql() yang menempelkannya, dan
/// run() yang perlu tahu teks persisnya untuk membersihkan pesan galat (P3-12).
pub fn paged_clause(page: u32, page_size: u32) -> Option<String> {
    if page == 0 || page_size == 0 {
        return None;
    }
    let offset = (page.saturating_sub(1)) as u64 * page_size as u64;
    Some(format!(" LIMIT {} OFFSET {}", page_size, offset))
}

pub fn build_paged_sql(sql: &str, page: u32, page_size: u32) -> PagedQuery {
    let body = trim_trailing_semicolon(sql);
    if let Some(clause) = paged_clause(page, page_size).filter(|_| can_paginate(body)) {
        // Tempelkan LIMIT/OFFSET langsung: membungkusnya dalam derived table
        // ("SELECT * FROM (...) AS x") gagal pada join yang punya nama kolom kembar
        // dan mengubah arti ORDER BY.
        return match append_clause(body, &clause) {
            Ok(sql) => PagedQuery {
                sql,
                paginated: true,
                comment_blocks_clause: false,
            },
            Err(_) => PagedQuery {
                sql: body.to_string(),
                paginated: false,
                comment_blocks_clause: true,
            },
        };
    }
    PagedQuery {
        sql: body.to_string(),
        paginated: false,
        comment_blocks_clause: false,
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
    let server_type = c.type_info().name().to_string();
    // P3-14: hasil ekspresi dilaporkan server dengan tipe internal yang berbeda
    // antar server untuk nilai yang sama (COUNT(*) = BIGINT di MySQL 8, INT di
    // MariaDB). Untuk kolom yang benar-benar berasal dari tabel, tipe persis
    // server tetap dipakai: itu metadata yang dicari pengguna.
    let type_name = if table.is_empty() {
        neutral_type(&server_type)
            .map(str::to_string)
            .unwrap_or_else(|| server_type.clone())
    } else {
        server_type.clone()
    };
    ColumnMeta {
        name: c.name().to_string(),
        type_name,
        server_type,
        nullable: false,
        table: table.clone(),
        org_table: table,
    }
}

/// Keluarga tipe untuk label hasil ekspresi.
///
/// Hanya dipakai bila kolom tidak berasal dari tabel mana pun, jadi keputusan
/// pengeditan (angka vs teks) tidak pernah bergantung pada label ini.
pub fn neutral_type(server_type: &str) -> Option<&'static str> {
    let t = server_type.to_ascii_uppercase();
    let t = t.split('(').next().unwrap_or("").trim();
    match t {
        "TINYINT" | "SMALLINT" | "MEDIUMINT" | "INT" | "INTEGER" | "BIGINT" | "DECIMAL"
        | "NUMERIC" | "FLOAT" | "DOUBLE" | "REAL" | "BIT" | "YEAR" => Some("number"),
        "DATE" | "DATETIME" | "TIMESTAMP" | "TIME" => Some("date/time"),
        "JSON" => Some("json"),
        "BLOB" | "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB" | "BINARY" | "VARBINARY" | "GEOMETRY" => {
            Some("binary")
        }
        "CHAR" | "VARCHAR" | "TINYTEXT" | "TEXT" | "MEDIUMTEXT" | "LONGTEXT" | "ENUM" | "SET" => {
            Some("text")
        }
        // Tipe yang tidak dikenal tidak ditebak: pemanggil memakai nama aslinya.
        _ => None,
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
        // BIT dibaca sebagai bilangan, bukan byte: BIT(1) berisi 1 dulu tampil
        // sebagai karakter kontrol yang tak terlihat, sehingga pengguna melihat
        // sel kosong padahal isinya 1.
        t if t.starts_with("BIT") => bit_cell(row, i),
        "BLOB" | "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB" | "BINARY" | "VARBINARY" | "GEOMETRY" => {
            bytes_or_text(row, i)
        }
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
/// Nilai BIT sebagai bilangan: byte big-endian, sesuai cara MySQL menyimpannya.
///
/// Lebih dari 8 byte (BIT(64) ke atas tidak ada, tetapi jaga-jaga) atau byte
/// yang tidak terbaca tetap ditampilkan sebagai hex, supaya tidak ada data yang
/// hilang diam-diam.
pub fn bit_value(bytes: &[u8]) -> Cell {
    if bytes.len() > 8 {
        return Cell::Blob(hex::encode(bytes));
    }
    let mut v: u64 = 0;
    for b in bytes {
        v = (v << 8) | u64::from(*b);
    }
    if v <= i64::MAX as u64 {
        Cell::Int(v as i64)
    } else {
        Cell::UInt(v)
    }
}

fn bit_cell(row: &MySqlRow, i: usize) -> Cell {
    match row.try_get_unchecked::<Vec<u8>, _>(i) {
        Ok(b) => bit_value(&b),
        Err(_) => Cell::Unsupported("<binary>".into()),
    }
}

fn bytes_or_text(row: &MySqlRow, i: usize) -> Cell {
    match row.try_get_unchecked::<Vec<u8>, _>(i) {
        Ok(b) => match std::str::from_utf8(&b) {
            Ok(s) if !s.contains(char::from(0)) => Cell::Text(s.to_string()),
            _ => Cell::Blob(hex::encode(b)),
        },
        Err(_) => Cell::Unsupported("<binary>".into()),
    }
}

/// Baca peringatan server untuk pernyataan yang baru dijalankan.
///
/// sqlx tidak meneruskan hitungan peringatan dari paket OK/EOF ke API-nya, jadi
/// satu-satunya jalan adalah `SHOW WARNINGS` di koneksi yang SAMA dan segera
/// sesudah pernyataannya. Kegagalan membaca peringatan tidak boleh menggagalkan
/// hasil kueri: hasilnya tetap dikembalikan, hanya tanpa daftar peringatan.
pub async fn collect_warnings(
    conn: &mut sqlx::MySqlConnection,
) -> Vec<crate::value::ServerWarning> {
    use sqlx::Row;
    // Protokol TEKS, bukan prepared statement. MySQL 8 menolak SHOW di protokol
    // prepared ("1295 (HY000): This command is not supported in the prepared
    // statement protocol yet"), dan sqlx::query() selalu memakai prepared.
    // MariaDB menerima keduanya, jadi kesalahannya hanya muncul di MySQL 8.
    let rows = match sqlx::raw_sql("SHOW WARNINGS").fetch_all(&mut *conn).await {
        Ok(r) => r,
        Err(e) => {
            // Tidak menggagalkan kueri, tetapi jangan hilang tanpa jejak: tanpa
            // baris ini, peringatan yang gagal dibaca tampak seperti "tidak ada
            // peringatan".
            eprintln!("sqlsan: SHOW WARNINGS failed: {e}");
            return Vec::new();
        }
    };
    rows.iter()
        .map(|r| crate::value::ServerWarning {
            level: r.try_get::<String, _>("Level").unwrap_or_default(),
            code: r.try_get::<u32, _>("Code").unwrap_or(0),
            message: r.try_get::<String, _>("Message").unwrap_or_default(),
        })
        .filter(|w| !w.message.is_empty() || w.code != 0)
        .collect()
}

/// Baca hasil satu statement dari koneksi yang diberikan.
/// Jaring pengaman: berapa baris sisa yang masih dibaca setelah batas baris
/// tercapai, supaya koneksi bersih untuk SHOW WARNINGS tanpa membaca hasil raksasa.
const DRAIN_MAX_ROWS: u32 = 20_000;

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
    let mut tuntas = true;
    {
        let mut stream = sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).fetch_many(&mut *conn);
        // Baris yang melewati batas tidak disimpan, tetapi stream TETAP dibaca
        // sampai habis. Dulu loop ini langsung `break`, sehingga sisa hasil
        // tertinggal di koneksi: SHOW WARNINGS sesudahnya gagal ("commands out of
        // sync"), peringatan hilang tanpa jejak, dan pernyataan berikutnya di
        // skrip yang sama bisa galat. Mahal? Tidak untuk kasus normal: SQL yang
        // dikirim sudah dibatasi (LIMIT max_rows+1, atau LIMIT/OFFSET halaman),
        // jadi sisanya paling banyak satu baris. DRAIN_MAX_ROWS hanya jaring
        // pengaman untuk kueri tak terbatas, supaya batas baris tetap benar-benar
        // menghentikan streaming.
        let mut penuh = false;
        let mut terbuang = 0u32;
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
                        penuh = true;
                    }
                    if penuh {
                        terbuang += 1;
                        if terbuang > DRAIN_MAX_ROWS {
                            // Terlalu banyak: berhenti, dan jangan mengarang
                            // peringatan dari koneksi yang belum tuntas.
                            tuntas = false;
                            break;
                        }
                    } else {
                        rs.rows.push(decode_row(&row));
                    }
                }
            }
        }
    }
    // Peringatan dibaca SEKARANG: sebelum pernyataan lain apa pun di koneksi ini.
    // Pernyataan berikutnya (termasuk prepare untuk metadata kolom di bawah)
    // akan mengganti isi SHOW WARNINGS.
    if tuntas {
        rs.warnings = collect_warnings(conn).await;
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

fn unterminated_comment_msg() -> String {
    "The row limit could not be applied: the query ends inside an unterminated /* comment */. \
Close the comment (add */ at the end) and run the query again."
        .to_string()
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
    if opts.max_rows > MAX_SAFE_ROWS {
        return Err(DbError::Msg(row_limit_refusal(opts.max_rows)));
    }
    let paged = build_paged_sql(sql, opts.page, opts.page_size);
    // P1-2: ujung komentar blok yang tidak ditutup membuat klausa tidak bisa
    // ditempatkan. Menjalankan kueri tanpa batas baris secara diam-diam akan
    // mengirim kueri tak terbatas, jadi lebih baik berhenti dan memberi tahu.
    if paged.comment_blocks_clause {
        return Err(DbError::Msg(unterminated_comment_msg()));
    }
    let mut paged_sql = paged.sql;
    // S7: bila tanpa paginasi tetapi ada batas baris, minta batas itu ke server.
    // Syaratnya sama dengan syarat paginasi (can_paginate), jadi kueri ber-lock
    // atau non-SELECT tidak pernah diakhiri LIMIT yang bikin galat sintaks.
    // Klausa yang kita tempelkan sendiri, untuk dibersihkan dari pesan galat (P3-12).
    let mut klausa_aplikasi: Vec<String> = Vec::new();
    if paged.paginated {
        if let Some(c) = paged_clause(opts.page, opts.page_size) {
            klausa_aplikasi.push(c);
        }
    }
    if opts.page == 0 && opts.max_rows > 0 && can_paginate(sql) {
        let clause = format!(" LIMIT {}", opts.max_rows.saturating_add(1));
        match append_clause(&paged_sql, &clause) {
            Ok(s) => {
                paged_sql = s;
                klausa_aplikasi.push(clause);
            }
            Err(_) => return Err(DbError::Msg(unterminated_comment_msg())),
        }
    }
    // Satu tab memakai satu koneksi tetap, supaya SET SESSION, @variabel, tabel
    // sementara, dan transaksi tidak hilang di antara perintah.
    let mut conn = session.tab_conn(&opts.key).await?;
    let id = connection_id(&mut conn).await.ok();
    // Penjaga: slot dibersihkan juga kalau fetch_rows galat atau dibatalkan.
    let _slot = session.hold_query_slot(&opts.key, id);
    let result = fetch_rows(&mut conn, &paged_sql, opts.max_rows).await;
    // P3-12: galat server mengutip SQL yang sudah dipaginasi. Buang klausa yang
    // kita tempelkan supaya pengguna melihat SQL yang benar-benar ia tulis.
    let mut rs = result.map_err(|e| e.hide_appended_clauses(&klausa_aplikasi))?;
    // Peringatan sudah dibaca di dalam fetch_rows, tepat setelah stream habis dan
    // sebelum pernyataan lain di koneksi ini. Membacanya lagi di sini akan
    // mengembalikan daftar kosong, karena SHOW WARNINGS hanya berlaku untuk
    // pernyataan terakhir.

    // P1-1: hasil melaporkan apakah paging BENAR-BENAR bisa dipakai untuk kueri
    // ini, diisi dari fungsi yang sama yang memutuskan menempelkan LIMIT/OFFSET.
    // UI hanya membaca medan ini; aturannya tidak dihitung ulang di sana.
    rs.pageable = can_paginate(sql);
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
    let mut conn = session.tab_conn(&opts.key).await?;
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
        let mut sql = build_paged_sql(&stmt, 0, 0).sql;
        // Sama seperti run(): kalau ada batas baris, minta batas itu ke server.
        // Tanpa ini, hasil yang dipotong meninggalkan sisa baris yang harus
        // dibuang hanya untuk membuat koneksi bisa dipakai pernyataan berikutnya.
        let mut klausa_aplikasi: Vec<String> = Vec::new();
        if opts.max_rows > 0 && can_paginate(&stmt) {
            let clause = format!(" LIMIT {}", opts.max_rows.saturating_add(1));
            if let Ok(dibatasi) = append_clause(&sql, &clause) {
                sql = dibatasi;
                klausa_aplikasi.push(clause);
            }
        }
        match fetch_rows(&mut conn, &sql, opts.max_rows).await {
            Ok(mut rs) => {
                rs.sql = stmt.clone();
                out.push(rs);
            }
            Err(e) => {
                result = Err(e.hide_appended_clauses(&klausa_aplikasi));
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
pub async fn run_stream<F>(session: &Session, sql: &str, on_row: F) -> DbResult<u64>
where
    F: FnMut(&[ColumnMeta], &[Cell]) -> DbResult<bool>,
{
    let mut conn = session.work_conn().await?;
    let id = connection_id(&mut conn).await.ok();
    // R5: penjaga ini juga menutup jalur galat callback ekspor, yang dulu keluar
    // lewat `?` dan meninggalkan id koneksi di slot sehingga Cancel salah sasaran.
    let _slot = session.hold_query_slot("", id);
    stream_on(&session.cfg, &mut conn, sql, on_row).await
}

/// Satu pernyataan baca di koneksi milik pemanggil.
///
/// Dipakai dump, yang membaca seluruh tabel dari satu koneksi di dalam satu
/// transaksi supaya snapshotnya konsisten. Guard yang sama dengan `run_stream`
/// tetap dijalankan di sini, jadi jalur ini tidak menjadi jalan pintas melewati
/// penjagaan read-only.
pub(crate) async fn stream_on<F>(
    cfg: &crate::config::ConnectionConfig,
    conn: &mut sqlx::MySqlConnection,
    sql: &str,
    mut on_row: F,
) -> DbResult<u64>
where
    F: FnMut(&[ColumnMeta], &[Cell]) -> DbResult<bool>,
{
    // Guard berlaku juga di jalur streaming (ekspor, dump): tanpa ini, koneksi
    // read-only bisa dipakai untuk DELETE lewat fitur ekspor.
    guard::enforce_read_only(cfg, sql)?;
    guard::enforce_confirmation(sql, false)?;
    if !guard::is_read_statement(sql) {
        return Err(crate::error::DbError::Denied(
            "streaming (export/dump) only runs read statements (SELECT/WITH/TABLE/SHOW)"
                .to_string(),
        ));
    }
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
    // Galat penyiapan (salah sintaks, tabel hilang, tanpa hak) diteruskan apa
    // adanya: dulu diubah menjadi "bukan satu tabel", sehingga pengguna diminta
    // membetulkan hal yang salah.
    let stmt = conn
        .prepare(sqlx::AssertSqlSafe(sql).into_sql_str())
        .await?;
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
    fn batas_baris_berisiko_ditolak_dengan_perkiraan_memori() {
        // 2 juta baris: harus ditolak, dan pesannya menyebut angka permintaan,
        // perkiraan memori, serta batas aman.
        let msg = row_limit_refusal(2_000_000);
        assert!(msg.contains("2000000 rows"), "pesan: {msg}");
        assert!(msg.contains("safe limit of 110000"), "pesan: {msg}");
        assert!(
            msg.contains("MB"),
            "pesan harus menyebut perkiraan memori: {msg}"
        );
        assert!(
            msg.contains("LIMIT"),
            "pesan harus menyebut jalan keluar: {msg}"
        );
        // Angka di pesan harus sama dengan konstanta: 2,7 KB per baris (534.272 KB
        // untuk 200.000 baris, hasil ukur), dan 2.000.000 baris = 5217 MB. Kalau
        // pengguna mengalikan sendiri dan hasilnya beda, seluruh pesan kehilangan
        // kepercayaan.
        assert!(msg.contains("2.7 KB per row"), "pesan: {msg}");
        assert!(msg.contains("5217 MB"), "pesan: {msg}");
        assert!(msg.contains("Export"), "pesan harus menyebut Export: {msg}");

        // Perkiraan memori memakai angka pengukuran yang pesimistis.
        assert_eq!(BYTES_PER_ROW_ESTIMATE, 2_735);
        assert_eq!(estimated_result_mb(100_000), 261);
        assert_eq!(estimated_result_mb(MAX_SAFE_ROWS), 287);
        assert_eq!(MAX_SAFE_ROWS, 110_000);
        // P2-7: 200.000 baris, yang dulu dianggap "sekitar 306 MB", ternyata
        // 534 MB. Angka itu sekarang di atas batas aman, bukan di dalamnya.
        assert_eq!(estimated_result_mb(200_000), 522);
        assert!(estimated_result_mb(200_000) > estimated_result_mb(MAX_SAFE_ROWS));
    }

    #[test]
    fn klausa_paginasi_sama_dengan_yang_ditempelkan() {
        // Satu sumber untuk dua pemakai: yang menempelkan dan yang membersihkan
        // pesan galat. Kalau keduanya berbeda, P3-12 diam-diam tidak bekerja.
        for (page, size) in [(1u32, 10u32), (2, 100), (7, 25)] {
            let clause = paged_clause(page, size).expect("harus ada klausa");
            let PagedQuery { sql, paginated, .. } = build_paged_sql("SELECT * FROM t", page, size);
            assert!(paginated);
            assert!(
                sql.ends_with(&clause),
                "SQL {sql} harus berakhir dengan klausa {clause}"
            );
        }
        assert!(
            paged_clause(0, 10).is_none(),
            "tanpa halaman tidak ada klausa"
        );
        assert!(
            paged_clause(1, 0).is_none(),
            "tanpa ukuran halaman tidak ada klausa"
        );
    }

    #[test]
    fn pesan_galat_tidak_lagi_mengutip_limit_sisipan() {
        // Bentuk pesan disalin dari keluaran server sungguhan: tanpa spasi di
        // depan klausa, di dalam tanda kutip, dan diakhiri "at line 1". Pesan
        // buatan sendiri yang "nyaman" untuk kode pernah menyembunyikan bug di
        // sini, jadi bentuknya harus seperti aslinya.
        let asli = DbError::Msg(
            "[42000] (errno 1064) You have an error in your SQL syntax; check the manual that \
             corresponds to your MySQL server version for the right syntax to use near \
             'GROUP LIMIT 10 OFFSET 0' at line 1"
                .to_string(),
        );
        let bersih = asli.hide_appended_clauses(&[" LIMIT 10 OFFSET 0".to_string()]);
        let teks = bersih.to_string();
        assert!(!teks.contains("OFFSET 0"), "pesan: {teks}");
        assert!(
            teks.contains("near 'GROUP"),
            "SQL pengguna harus tetap ada: {teks}"
        );
        assert!(
            teks.contains("added by SQLsan"),
            "penanda harus jelas: {teks}"
        );
        assert!(teks.ends_with("at line 1"), "ekor pesan harus utuh: {teks}");

        // Kutipan server dipotong sekitar 80 karakter: klausa hanya muncul
        // sebagian dan tetap harus hilang dari pesan.
        let terpotong = DbError::Msg(
            "[42000] (errno 1064) ... right syntax to use near 'ORDER BY nama LIMIT 10 OFFS' \
             at line 1"
                .to_string(),
        );
        let bersih2 = terpotong.hide_appended_clauses(&[" LIMIT 10 OFFSET 0".to_string()]);
        let teks2 = bersih2.to_string();
        assert!(!teks2.contains("LIMIT 10 OFFS"), "pesan: {teks2}");
        assert!(
            teks2.contains("ORDER BY nama"),
            "SQL pengguna harus tetap ada: {teks2}"
        );
        assert!(
            teks2.contains("added by SQLsan"),
            "penanda harus jelas: {teks2}"
        );

        // Tanpa klausa sisipan, pesan tidak boleh berubah sama sekali.
        let asli2 = DbError::Msg("[42000] (errno 1064) ... near 'FROM' at line 1".to_string());
        let sama = asli2.hide_appended_clauses(&[" LIMIT 10 OFFSET 0".to_string()]);
        assert_eq!(
            sama.to_string(),
            "[42000] (errno 1064) ... near 'FROM' at line 1"
        );
    }

    #[test]
    fn plain_select_is_paged() {
        let PagedQuery {
            sql,
            paginated: paged,
            ..
        } = build_paged_sql("SELECT * FROM t", 2, 100);
        assert!(paged);
        assert!(sql.contains("LIMIT 100 OFFSET 100"));
    }

    #[test]
    fn select_with_limit_is_not_wrapped() {
        let PagedQuery {
            sql,
            paginated: paged,
            ..
        } = build_paged_sql("SELECT * FROM t LIMIT 5", 2, 100);
        assert!(!paged);
        assert_eq!(sql, "SELECT * FROM t LIMIT 5");
    }

    #[test]
    fn update_is_not_wrapped() {
        let PagedQuery {
            sql,
            paginated: paged,
            ..
        } = build_paged_sql("UPDATE t SET a = 1 WHERE id = 2", 1, 100);
        assert!(!paged);
        assert_eq!(sql, "UPDATE t SET a = 1 WHERE id = 2");
    }

    #[test]
    fn join_dengan_kolom_kembar_tidak_dibungkus_derived_table() {
        // Sebelumnya query dibungkus "SELECT * FROM (...) AS x" dan MySQL menolak
        // karena dua kolom bernama sama; sekarang LIMIT ditempel di akhir.
        let q = "SELECT a.id, b.id FROM a JOIN b ON a.id = b.a_id";
        let PagedQuery {
            sql,
            paginated: paged,
            ..
        } = build_paged_sql(q, 2, 50);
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
        let PagedQuery { sql, .. } = build_paged_sql(q, 1, 10);
        assert!(sql.starts_with(q));
        assert!(sql.ends_with("LIMIT 10 OFFSET 0"));
    }

    #[test]
    fn trailing_semicolon_removed_before_wrap() {
        let PagedQuery {
            sql,
            paginated: paged,
            ..
        } = build_paged_sql("SELECT 1;", 1, 10);
        assert!(paged);
        assert!(!sql.contains("1;"));
    }

    #[test]
    fn cte_is_paged() {
        let PagedQuery {
            paginated: paged, ..
        } = build_paged_sql("WITH x AS (SELECT 1) SELECT * FROM x", 1, 10);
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
                let PagedQuery { sql, .. } = build_paged_sql(q, page, 50);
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

#[cfg(test)]
mod paging_rules {
    use super::*;

    #[test]
    fn bit_dibaca_sebagai_bilangan_bukan_karakter_kontrol() {
        // BIT(1) berisi 1: dulu ini menjadi teks berisi karakter kontrol 0x01,
        // yang tidak terlihat di grid.
        assert_eq!(bit_value(&[1]), Cell::Int(1));
        assert_eq!(bit_value(&[0]), Cell::Int(0));
        // BIT(8) berisi 165.
        assert_eq!(bit_value(&[165]), Cell::Int(165));
        // BIT(16) berisi 258 (0x0102).
        assert_eq!(bit_value(&[1, 2]), Cell::Int(258));
        // BIT(64) dengan bit tertinggi menyala tetap bilangan, bukan negatif.
        assert_eq!(bit_value(&[0xff; 8]), Cell::UInt(u64::MAX));
        // Lebih dari 8 byte tidak mungkin dari MySQL, tetapi jangan menghilang.
        assert_eq!(bit_value(&[0; 9]), Cell::Blob("00".repeat(9)));
    }

    #[test]
    fn tujuh_kasus_tidak_bisa_dipaginasi() {
        for sql in [
            "SELECT id FROM t ORDER BY id FOR UPDATE",
            "SELECT id FROM t ORDER BY id LOCK IN SHARE MODE",
            "SHOW TABLES",
            "SHOW FULL PROCESSLIST",
            "CALL p()",
            "VALUES ROW(1), ROW(2)",
            "UPDATE t SET a = 1 WHERE id = 2",
            // MySQL 8.0.19+ mengenal bentuk ini, MariaDB tidak; LIMIT yang
            // ditempelkan ke bentuk yang tidak menerimanya = galat sintaks 1064.
            "TABLE t",
            "TABLE t ORDER BY id",
            // LIMIT harus sebelum INTO; ditempelkan di ujung = galat sintaks.
            "SELECT * FROM t INTO OUTFILE '/tmp/x.csv'",
            "SELECT * FROM t INTO DUMPFILE '/tmp/x.bin'",
        ] {
            assert!(!can_paginate(sql), "harus ditolak: {sql}");
            let built = build_paged_sql(sql, 2, 200);
            assert!(!built.paginated, "tidak boleh dipaginasi: {sql}");
            assert_eq!(built.sql, build_paged_sql(sql, 1, 200).sql);
        }
    }

    #[test]
    fn kasus_bersih_tetap_bisa_dipaginasi() {
        for sql in [
            "SELECT id FROM t",
            "SELECT id FROM t ORDER BY id",
            "WITH x AS (SELECT 1) SELECT * FROM x",
            "SELECT id FROM t WHERE id IN (SELECT id FROM t2 LIMIT 10)",
            "SELECT id, 'FOR UPDATE' AS x FROM t",
            "SELECT id FROM t /* komentar */",
            "SELECT id FROM t -- komentar",
        ] {
            assert!(can_paginate(sql), "harus bisa dipaginasi: {sql}");
            assert!(build_paged_sql(sql, 2, 200).paginated, "{sql}");
        }
    }

    #[test]
    fn kasus_yang_sudah_bersih_tidak_berubah() {
        // daftar yang sudah terbukti bersih sebelum perbaikan ini: (sql, dipaginasi)
        for (sql, expected) in [
            ("SELECT 1 LIMIT 0", false),
            ("SELECT id FROM t LIMIT 5 OFFSET 2", false),
            ("SELECT id FROM t UNION SELECT id FROM t2", true),
            ("select id from t;", true),
            ("SELECT my_limit FROM t", true),
            (
                "SELECT id FROM t WHERE id IN (SELECT id FROM t2 LIMIT 10)",
                true,
            ),
            ("UPDATE t SET a = 1 LIMIT 3", false),
            ("DELETE FROM t LIMIT 3", false),
            ("SELECT id FROM t WHERE a = 'LIMIT 5'", true),
        ] {
            let built = build_paged_sql(sql, 2, 200);
            assert_eq!(
                built.paginated, expected,
                "paging salah untuk {sql}: {}",
                built.sql
            );
            // tidak boleh ada LIMIT kedua yang ditempel setelah LIMIT pengguna
            let lim = sql.matches("LIMIT").count();
            assert!(
                built.sql.matches("LIMIT").count() <= lim + usize::from(expected),
                "jumlah LIMIT berubah untuk {sql}: {}",
                built.sql
            );
        }
    }

    #[test]
    fn limit_pengguna_tidak_ditambahi_limit_kedua() {
        let sql = "SELECT id, '`' AS x FROM t WHERE a = 1 LIMIT 5";
        let built = build_paged_sql(sql, 2, 200);
        assert!(!built.paginated);
        assert_eq!(built.sql.matches("LIMIT").count(), 1, "{}", built.sql);
    }

    #[test]
    fn komentar_blok_tak_tertutup_melaporkan_diri() {
        let built = build_paged_sql("SELECT id FROM t /* belum", 2, 200);
        assert!(built.comment_blocks_clause);
        assert!(!built.paginated);
    }

    #[test]
    fn label_tipe_hasil_ekspresi_dinetralkan() {
        // P3-14: COUNT(*) = BIGINT di MySQL 8 dan INT di MariaDB; keduanya
        // dilaporkan sebagai "number" supaya pengguna tidak mengira hasilnya beda.
        assert_eq!(neutral_type("BIGINT"), Some("number"));
        assert_eq!(neutral_type("INT"), Some("number"));
        assert_eq!(neutral_type("DECIMAL(12,2)"), Some("number"));
        assert_eq!(neutral_type("json"), Some("json"));
        assert_eq!(neutral_type("LONGTEXT"), Some("text"));
        assert_eq!(neutral_type("DATETIME"), Some("date/time"));
        assert_eq!(neutral_type("GEOMETRY"), Some("binary"));
        // Tipe yang tidak dikenal tidak ditebak.
        assert_eq!(neutral_type("SOMETHING_NEW"), None);
    }
}
