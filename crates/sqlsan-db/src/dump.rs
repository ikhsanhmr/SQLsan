//! Backup (SQL dump), restore, dan impor CSV dengan progres.

use std::io::{BufRead, Write};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use sqlx::Acquire;

use crate::error::{DbError, DbResult};
use crate::introspect;
use crate::session::Session;
use crate::sqltext::{qualify, quote_ident, quote_string};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DumpOptions {
    pub database: String,
    /// Kosong berarti semua tabel dan view.
    pub tables: Vec<String>,
    pub include_create: bool,
    pub include_data: bool,
    pub include_triggers: bool,
    /// Baris per pernyataan INSERT.
    pub row_batch: usize,
}

impl DumpOptions {
    pub fn new(database: &str) -> Self {
        DumpOptions {
            database: database.to_string(),
            tables: Vec::new(),
            include_create: true,
            include_data: true,
            include_triggers: true,
            row_batch: 200,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct DumpStats {
    pub tables: u64,
    pub rows: u64,
    pub bytes: u64,
    pub elapsed_ms: u64,
    /// Baris yang memuat tanggal nol (0000-00-00). MySQL 8 menolaknya saat
    /// restore kalau NO_ZERO_DATE masih aktif, jadi angka ini dilaporkan ke
    /// pengguna dan berkas dump menonaktifkannya di bagian atas.
    pub zero_date_rows: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct RestoreStats {
    pub statements: u64,
    pub elapsed_ms: u64,
}

/// Buang klausa DEFINER dari DDL routine/event.
///
/// Definisi dari server sumber biasanya membawa DEFINER=`user`@`host`. Saat
/// dipulihkan di server lain, user itu belum tentu ada dan restore gagal karena
/// hal yang tidak ada hubungannya dengan isi database. Tanpa DEFINER, objek
/// dibuat dengan definer milik user yang menjalankan restore.
pub fn tanpa_definer(ddl: &str) -> String {
    let mut out = String::with_capacity(ddl.len());
    for line in ddl.lines() {
        if let Some(pos) = line.find("DEFINER=") {
            let sesudah = &line[pos + "DEFINER=".len()..];
            if let Some(akhir) = definer_end(sesudah) {
                out.push_str(&line[..pos]);
                // Buang satu spasi pemisah supaya tidak lahir spasi ganda
                // ("CREATE  PROCEDURE") setelah definer hilang.
                let sisa = sesudah[akhir..]
                    .strip_prefix(' ')
                    .unwrap_or(&sesudah[akhir..]);
                out.push_str(sisa);
                out.push('\n');
                continue;
            }
        }
        out.push_str(line);
        out.push('\n');
    }
    if out.ends_with('\n') {
        out.pop();
    }
    out
}

/// Panjang teks definer (user@host, dengan atau tanpa backtick) di awal `s`.
fn definer_end(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0;
    let baca_ident = |i: &mut usize| -> bool {
        if *i < bytes.len() && bytes[*i] == b'`' {
            *i += 1;
            while *i < bytes.len() && bytes[*i] != b'`' {
                *i += 1;
            }
            if *i >= bytes.len() {
                return false;
            }
            *i += 1;
            true
        } else {
            let start = *i;
            while *i < bytes.len()
                && bytes[*i] != b'@'
                && !(bytes[*i] as char).is_whitespace()
                && bytes[*i] != b'`'
            {
                *i += 1;
            }
            *i > start
        }
    };
    if !baca_ident(&mut i) || i >= bytes.len() || bytes[i] != b'@' {
        return None;
    }
    i += 1;
    if !baca_ident(&mut i) {
        return None;
    }
    Some(i)
}

const OBJ_BEGIN: &str = "-- SQLSAN-OBJECT-BEGIN";
const OBJ_END: &str = "-- SQLSAN-OBJECT-END";

pub async fn dump<W: Write>(
    session: &Session,
    opts: &DumpOptions,
    writer: &mut W,
    progress: &mut (dyn FnMut(&str, u64, u64) + Send),
) -> DbResult<DumpStats> {
    // Pekerjaan admin ikut dihitung di app_busy: pemasangan pembaruan tidak boleh
    // menutup aplikasi di tengah dump.
    let _busy = session.begin_admin_work();
    let start = Instant::now();
    let mut stats = DumpStats::default();
    let objects = introspect::load_objects(session, &opts.database).await?;
    let mut targets: Vec<(String, bool)> = Vec::new();
    for t in &objects.tables {
        if opts.tables.is_empty() || opts.tables.contains(&t.name) {
            targets.push((t.name.clone(), false));
        }
    }
    for v in &objects.views {
        if opts.tables.is_empty() || opts.tables.contains(&v.name) {
            targets.push((v.name.clone(), true));
        }
    }
    let total = targets.len() as u64;

    writeln!(
        writer,
        "-- SQLsan dump\n-- Database: {}\n-- Server: {} {}\n-- Time: {}\n-- Includes tables, views, triggers, procedures, functions, and events.\nSET NAMES utf8mb4;\nUSE {};\nSET FOREIGN_KEY_CHECKS=0;\n-- MariaDB menerima tanggal nol (0000-00-00), MySQL 8 menolaknya saat NO_ZERO_DATE aktif.\n-- Baris berikut mematikan pemeriksaan itu untuk sesi restore, supaya dump dari MariaDB\n-- tetap bisa dipulihkan ke MySQL.\nSET SESSION sql_mode = REPLACE(REPLACE(@@SESSION.sql_mode, 'NO_ZERO_DATE', ''), 'NO_ZERO_IN_DATE', '');\n",
        opts.database,
        session.info().flavor_label(),
        session.info().version,
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
        quote_ident(&opts.database)
    )?;

    // Snapshot konsisten untuk seluruh isi dump. Semua tabel dibaca dari SATU
    // koneksi di dalam satu transaksi REPEATABLE READ: tanpa ini, tiap tabel
    // dibaca lewat koneksi pool sendiri, sehingga tabel yang dibaca belakangan
    // bisa sudah berubah dan hasilnya tidak konsisten antar tabel walau dump
    // dilaporkan berhasil. Objek Transaction sqlx mengirim ROLLBACK saat
    // di-drop, jadi koneksi tidak kembali ke pool dengan transaksi terbuka.
    let mut conn = session.work_conn().await?;
    sqlx::raw_sql("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *conn)
        .await?;
    let mut tx = conn.begin().await?;

    for (i, (name, is_view)) in targets.iter().enumerate() {
        progress(&format!("Preparing {}", name), i as u64, total);
        let ddl = introspect::create_statement(session, &opts.database, name).await?;
        if opts.include_create {
            if !is_view {
                writeln!(
                    writer,
                    "\nDROP TABLE IF EXISTS {};",
                    qualify(&opts.database, name)
                )?;
            } else {
                writeln!(
                    writer,
                    "\nDROP VIEW IF EXISTS {};",
                    qualify(&opts.database, name)
                )?;
            }
            // View juga membawa DEFINER (SHOW CREATE VIEW). Tanpa dibersihkan,
            // restore di server lain gagal karena user definer tidak ada. Untuk
            // tabel ini tidak mengubah apa pun.
            writeln!(writer, "{};", tanpa_definer(&ddl).trim_end_matches(';'))?;
            stats.tables += 1;
        }
        if opts.include_data && !is_view {
            // B10: kolom GENERATED tidak boleh menerima nilai saat INSERT.
            let col_info = introspect::columns(session, &opts.database, name).await?;
            let writable: Vec<String> = col_info
                .iter()
                .filter(|c| {
                    let e = c.extra.to_uppercase();
                    !(e.contains("GENERATED") || e.contains("VIRTUAL") || e.contains("STORED"))
                })
                .map(|c| c.name.clone())
                .collect();
            if writable.is_empty() {
                // semua kolom dihasilkan server: tidak ada data yang bisa dipulihkan
                continue;
            }
            let sql = format!(
                "SELECT {} FROM {}",
                writable
                    .iter()
                    .map(|c| quote_ident(c))
                    .collect::<Vec<_>>()
                    .join(", "),
                qualify(&opts.database, name)
            );
            let cols: Vec<String> = writable;
            let mut batch: Vec<String> = Vec::new();
            let batch_size = opts.row_batch.max(1);
            let mut io_err: Option<std::io::Error> = None;
            let rows = crate::query::stream_on(&session.cfg, &mut tx, &sql, |_c, row| {
                if row
                    .iter()
                    .any(|cell| crate::value::is_zero_date(&cell.to_display()))
                {
                    stats.zero_date_rows += 1;
                }
                let vals = row
                    .iter()
                    .map(|cell| cell.to_sql_literal())
                    .collect::<Vec<_>>()
                    .join(", ");
                batch.push(format!("({})", vals));
                stats.rows += 1;
                if batch.len() >= batch_size {
                    let stmt = format!(
                        "INSERT INTO {} ({}) VALUES\n{};\n",
                        qualify(&opts.database, name),
                        cols.iter()
                            .map(|c| quote_ident(c))
                            .collect::<Vec<_>>()
                            .join(", "),
                        batch.join(",\n")
                    );
                    batch.clear();
                    if let Err(e) = writer.write_all(stmt.as_bytes()) {
                        io_err = Some(e);
                        return Ok(false);
                    }
                }
                Ok(true)
            })
            .await;
            if let Some(e) = io_err {
                return Err(DbError::Io(e));
            }
            rows?;
            if !batch.is_empty() {
                let stmt = format!(
                    "INSERT INTO {} ({}) VALUES\n{};\n",
                    qualify(&opts.database, name),
                    cols.iter()
                        .map(|c| quote_ident(c))
                        .collect::<Vec<_>>()
                        .join(", "),
                    batch.join(",\n")
                );
                writer.write_all(stmt.as_bytes())?;
            }
        }
    }

    // Snapshot dilepas setelah semua tabel selesai dibaca. Trigger, routine, dan
    // event dibaca sesudahnya: itu definisi objek, bukan baris data, jadi tidak
    // ikut berubah di tengah dump.
    tx.commit().await?;

    if opts.include_triggers {
        for trg in &objects.triggers {
            let ddl = introspect::object_source(
                session,
                &opts.database,
                &trg.name,
                introspect::ObjectKind::Trigger,
            )
            .await?;
            writeln!(writer, "\n{}", OBJ_BEGIN)?;
            writeln!(writer, "DROP TRIGGER IF EXISTS {};", quote_ident(&trg.name))?;
            writeln!(writer, "{}", OBJ_END)?;
            writeln!(writer, "{}", OBJ_BEGIN)?;
            // Trigger pun membawa DEFINER di DDL-nya (SHOW CREATE TRIGGER), dan
            // itu gagal dipulihkan di server yang tidak punya user tersebut.
            // CI menangkap ini: uji integrasi melihat "DEFINER=" di berkas dump
            // yang datang dari trigger, bukan dari routine.
            writeln!(
                writer,
                "{}",
                tanpa_definer(&ddl).trim_end_matches(';').trim_end()
            )?;
            writeln!(writer, "{}", OBJ_END)?;
        }
    }

    // Procedure, function, dan event adalah bagian dari backup yang utuh: tanpa
    // ketiganya, database yang memakainya tidak bisa dipulihkan apa adanya.
    // Dijalankan setelah tabel dan trigger, karena definisinya bisa merujuk
    // keduanya.
    for (kind, daftar, drop_kw) in [
        (
            introspect::ObjectKind::Procedure,
            &objects.procedures,
            "DROP PROCEDURE IF EXISTS",
        ),
        (
            introspect::ObjectKind::Function,
            &objects.functions,
            "DROP FUNCTION IF EXISTS",
        ),
        (
            introspect::ObjectKind::Event,
            &objects.events,
            "DROP EVENT IF EXISTS",
        ),
    ] {
        for o in daftar {
            let ddl = introspect::object_source(session, &opts.database, &o.name, kind).await?;
            writeln!(writer, "\n{}", OBJ_BEGIN)?;
            writeln!(writer, "{} {};", drop_kw, quote_ident(&o.name))?;
            writeln!(writer, "{}", OBJ_END)?;
            writeln!(writer, "{}", OBJ_BEGIN)?;
            writeln!(
                writer,
                "{}",
                tanpa_definer(&ddl).trim_end_matches(';').trim_end()
            )?;
            writeln!(writer, "{}", OBJ_END)?;
        }
    }

    writeln!(writer, "\nSET FOREIGN_KEY_CHECKS=1;")?;
    if stats.zero_date_rows > 0 {
        // Dilaporkan di berkasnya sendiri, bukan hanya di UI: dump sering
        // dipindahkan ke mesin lain, dan yang membacanya perlu tahu kenapa ada
        // peringatan saat restore ke MySQL.
        writeln!(
            writer,
            "-- SQLsan: {} row(s) contain a zero date (0000-00-00). MariaDB accepts them;\n\
             -- MySQL 8 only accepts them with NO_ZERO_DATE off, which this file sets at the top.\n\
             -- A server that still enforces it will report the failing INSERT during restore.",
            stats.zero_date_rows
        )?;
    }
    writer.flush()?;
    stats.elapsed_ms = start.elapsed().as_millis() as u64;
    progress("Done", total, total);
    Ok(stats)
}

/// Pemecah script menjadi statement, mendukung `DELIMITER` seperti mysqldump.
pub struct StatementSplitter {
    buf: String,
    delim: String,
}

impl Default for StatementSplitter {
    fn default() -> Self {
        StatementSplitter {
            buf: String::new(),
            delim: ";".to_string(),
        }
    }
}

impl StatementSplitter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn delimiter(&self) -> &str {
        &self.delim
    }

    pub fn push(&mut self, chunk: &str) -> Vec<String> {
        self.buf.push_str(chunk);
        let mut out = Vec::new();
        while let Some((stmt, consumed)) = self.take_one() {
            self.buf = self.buf[consumed..].to_string();
            let t = stmt.trim().to_string();
            if !t.is_empty() && !only_comments(&t) {
                out.push(t);
            }
        }
        out
    }

    pub fn finish(&mut self) -> Vec<String> {
        let rest = self.buf.trim().to_string();
        self.buf.clear();
        if rest.is_empty() || only_comments(&rest) {
            Vec::new()
        } else {
            vec![rest
                .trim_end_matches(&self.delim.clone())
                .trim()
                .to_string()]
        }
    }

    /// Ambil satu statement lengkap dari buffer. `DELIMITER x` di awal baris
    /// mengubah delimiter dan tidak dihitung sebagai statement.
    fn take_one(&mut self) -> Option<(String, usize)> {
        let buf = self.buf.clone();
        let chars: Vec<(usize, char)> = buf.char_indices().collect();
        let dchars: Vec<char> = self.delim.chars().collect();
        let mut state = 0u8;
        let mut at_line_start = true;
        let mut i = 0usize;
        while i < chars.len() {
            let (bidx, c) = chars[i];
            if state == 0 {
                if at_line_start && !c.is_whitespace() {
                    let line_end = buf[bidx..]
                        .find('\n')
                        .map(|p| bidx + p)
                        .unwrap_or(buf.len());
                    let line = buf[bidx..line_end].trim().to_string();
                    if line.to_uppercase().starts_with("DELIMITER ")
                        && buf[..bidx].trim().is_empty()
                    {
                        let nd = line[10..].trim().to_string();
                        if !nd.is_empty() {
                            self.delim = nd;
                            return Some((String::new(), (line_end + 1).min(buf.len())));
                        }
                    }
                    at_line_start = false;
                }
                match c {
                    '\n' => at_line_start = true,
                    '\'' => state = 1,
                    '"' => state = 2,
                    '`' => state = 3,
                    '#' => state = 4,
                    '-' if i + 1 < chars.len() && chars[i + 1].1 == '-' => state = 4,
                    '/' if i + 1 < chars.len() && chars[i + 1].1 == '*' => {
                        state = 5;
                        i += 1;
                    }
                    _ => {
                        if c == dchars[0] {
                            let mut ok = true;
                            for (k, dc) in dchars.iter().enumerate() {
                                if i + k >= chars.len() || chars[i + k].1 != *dc {
                                    ok = false;
                                    break;
                                }
                            }
                            if ok {
                                let last = &chars[i + dchars.len() - 1];
                                let end = last.0 + last.1.len_utf8();
                                return Some((buf[..bidx].to_string(), end));
                            }
                        }
                    }
                }
            } else if state == 1 {
                if c == '\\' {
                    i += 1;
                } else if c == '\'' {
                    state = 0;
                }
            } else if state == 2 {
                if c == '\\' {
                    i += 1;
                } else if c == '"' {
                    state = 0;
                }
            } else if state == 3 {
                if c == '`' {
                    state = 0;
                }
            } else if state == 4 {
                if c == '\n' {
                    state = 0;
                    at_line_start = true;
                }
            } else if state == 5 && c == '*' && i + 1 < chars.len() && chars[i + 1].1 == '/' {
                state = 0;
                i += 1;
            }
            i += 1;
        }
        None
    }
}

fn only_comments(s: &str) -> bool {
    s.lines().all(|l| {
        let l = l.trim();
        l.is_empty() || l.starts_with("--") || l.starts_with('#')
    })
}

/// Jalankan script restore dari reader, dengan progres. Mendukung blok objek
/// ber-marker (trigger) dan `DELIMITER` dari mysqldump.
pub async fn restore<R: BufRead>(
    session: &Session,
    reader: &mut R,
    confirmed: bool,
    progress: &mut (dyn FnMut(u64, u64) + Send),
) -> DbResult<RestoreStats> {
    let _busy = session.begin_admin_work();
    let start = Instant::now();
    let mut stats = RestoreStats::default();
    let mut conn = session.admin_conn().await?;
    let mut sp = StatementSplitter::new();
    let mut in_object = false;
    let mut obj_buf = String::new();

    // Guard dijalankan PER PERNYATAAN (bukan per berkas): koneksi read-only harus
    // menolak skrip yang berisi DROP/DELETE, dan pernyataan berisiko butuh konfirmasi.
    async fn run_one(
        conn: &mut sqlx::MySqlConnection,
        stmt: &str,
        stats: &mut RestoreStats,
    ) -> DbResult<()> {
        sqlx::raw_sql(sqlx::AssertSqlSafe(stmt))
            .execute(&mut *conn)
            .await
            .map_err(|e| {
                DbError::Msg(format!(
                    "restore failed after {} statement(s): {} -> {}. The database may be partially restored; FOREIGN_KEY_CHECKS has been reset.",
                    stats.statements,
                    head(stmt),
                    e
                ))
            })?;
        stats.statements += 1;
        Ok(())
    }

    let result: DbResult<()> = async {
        for line in reader.lines() {
            let line = line?;
            let t = line.trim();
            if t.starts_with(OBJ_BEGIN) {
                in_object = true;
                obj_buf.clear();
                continue;
            }
            if t.starts_with(OBJ_END) {
                in_object = false;
                let stmt = obj_buf.trim().trim_end_matches(';').trim().to_string();
                if !stmt.is_empty() {
                    crate::guard::enforce_read_only(&session.cfg, &stmt)?;
                    crate::guard::enforce_confirmation(&stmt, confirmed)?;
                    run_one(&mut conn, &stmt, &mut stats).await?;
                    progress(stats.statements, stats.statements);
                }
                obj_buf.clear();
                continue;
            }
            if in_object {
                obj_buf.push_str(&line);
                obj_buf.push('\n');
                continue;
            }
            for stmt in sp.push(&format!("{}\n", line)) {
                crate::guard::enforce_read_only(&session.cfg, &stmt)?;
                crate::guard::enforce_confirmation(&stmt, confirmed)?;
                run_one(&mut conn, &stmt, &mut stats).await?;
                progress(stats.statements, stats.statements);
            }
        }
        for stmt in sp.finish() {
            crate::guard::enforce_read_only(&session.cfg, &stmt)?;
            crate::guard::enforce_confirmation(&stmt, confirmed)?;
            run_one(&mut conn, &stmt, &mut stats).await?;
        }
        Ok(())
    }
    .await;

    // Selalu kembalikan pengaturan sesi, baik sukses maupun gagal, sebelum koneksi
    // dikembalikan ke pool.
    let _ = sqlx::raw_sql("SET FOREIGN_KEY_CHECKS=1")
        .execute(&mut *conn)
        .await;
    result?;

    stats.elapsed_ms = start.elapsed().as_millis() as u64;
    Ok(stats)
}

fn head(s: &str) -> String {
    let t = s.replace('\n', " ");
    if t.chars().count() > 90 {
        format!("{}...", t.chars().take(90).collect::<String>())
    } else {
        t
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImportOptions {
    pub database: String,
    pub table: String,
    pub has_header: bool,
    pub batch_rows: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ImportStats {
    pub rows: u64,
    pub elapsed_ms: u64,
}

/// Baca CSV (mendukung tanda kutip dan baris baru di dalam field).
///
/// Pembaca CSV streaming: satu catatan per pemanggilan, memori terbatas pada
/// satu catatan (S12). Mendukung field multi-baris dan kutip ganda ("").
/// Batas ukuran satu catatan CSV. Field berkutip yang tidak pernah ditutup akan
/// terus menyerap berkas; batas ini menolaknya dengan pesan yang jelas.
pub const MAX_CSV_RECORD_BYTES: usize = 64 * 1024 * 1024;

pub struct CsvStream<R: std::io::BufRead> {
    reader: R,
    buf: Vec<char>,
    pos: usize,
    eof: bool,
    bytes_read: u64,
    max_record_bytes: usize,
}

impl<R: std::io::BufRead> CsvStream<R> {
    pub fn new(reader: R) -> Self {
        CsvStream {
            reader,
            buf: Vec::new(),
            pos: 0,
            eof: false,
            bytes_read: 0,
            max_record_bytes: MAX_CSV_RECORD_BYTES,
        }
    }

    /// Batas ukuran catatan yang bisa diubah; dipakai pengujian supaya tidak
    /// perlu menyiapkan berkas 64 MB.
    pub fn with_limit(reader: R, max_record_bytes: usize) -> Self {
        CsvStream {
            reader,
            buf: Vec::new(),
            pos: 0,
            eof: false,
            bytes_read: 0,
            max_record_bytes,
        }
    }

    fn fill(&mut self) -> DbResult<bool> {
        if self.pos < self.buf.len() {
            return Ok(true);
        }
        self.buf.clear();
        self.pos = 0;
        let mut bytes = Vec::new();
        let n = std::io::BufRead::read_until(&mut self.reader, b'\n', &mut bytes)?;
        if n == 0 {
            self.eof = true;
            return Ok(false);
        }
        self.bytes_read += n as u64;
        // UTF-8 ketat: berkas dengan encoding lain ditolak dengan pesan yang
        // menyebut posisinya, bukan diganti diam-diam menjadi karakter rusak.
        let text = String::from_utf8(bytes).map_err(|_| {
            DbError::Msg(format!(
                "the CSV file is not valid UTF-8 (near byte {}). Save it as UTF-8 (for example from Excel: Save as > CSV UTF-8) and import again.",
                self.bytes_read
            ))
        })?;
        self.buf.extend(text.chars());
        Ok(true)
    }

    fn peek(&mut self) -> DbResult<Option<char>> {
        if !self.fill()? {
            return Ok(None);
        }
        Ok(self.buf.get(self.pos).copied())
    }

    fn bump(&mut self) {
        self.pos += 1;
    }

    /// Catatan berikutnya, atau None bila berkas habis.
    pub fn next_record(&mut self) -> DbResult<Option<Vec<String>>> {
        let mut row: Vec<String> = Vec::new();
        let mut field = String::new();
        let mut in_quotes = false;
        let mut started = false;
        let mut record_bytes = 0usize;
        loop {
            if record_bytes > self.max_record_bytes {
                return Err(DbError::Msg(format!(
                    "one CSV record is larger than {} bytes (near byte {}). Check for a quote that is never closed.",
                    self.max_record_bytes, self.bytes_read
                )));
            }
            let Some(c) = self.peek()? else {
                if !started {
                    return Ok(None);
                }
                row.push(field);
                return Ok(Some(row));
            };
            self.bump();
            record_bytes += c.len_utf8();
            started = true;
            if in_quotes {
                if c == '"' {
                    if self.peek()? == Some('"') {
                        field.push('"');
                        self.bump();
                    } else {
                        in_quotes = false;
                    }
                } else {
                    field.push(c);
                }
                continue;
            }
            match c {
                '"' => in_quotes = true,
                ',' => row.push(std::mem::take(&mut field)),
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    if row.len() == 1 && row[0].trim().is_empty() {
                        row.clear();
                        started = false;
                        continue;
                    }
                    return Ok(Some(row));
                }
                '\r' => {}
                _ => field.push(c),
            }
        }
    }
}

pub fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == ',' {
            row.push(std::mem::take(&mut field));
        } else if c == '\n' {
            row.push(std::mem::take(&mut field));
            if !(row.len() == 1 && row[0].trim().is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else if c == '\r' {
        } else {
            field.push(c);
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

pub async fn import_csv<R: BufRead>(
    session: &Session,
    opts: &ImportOptions,
    reader: &mut R,
    progress: &mut (dyn FnMut(u64) + Send),
) -> DbResult<ImportStats> {
    crate::guard::enforce_read_only(&session.cfg, &format!("INSERT INTO {}", opts.table))?;
    let _busy = session.begin_admin_work();
    let start = Instant::now();
    let mut stats = ImportStats::default();
    let mut stream = CsvStream::new(reader);
    // S12: dibaca per catatan, bukan seluruh berkas ke memori.
    let mut first = match stream.next_record()? {
        Some(r) => r,
        None => return Err(DbError::Msg("CSV file is empty".into())),
    };
    // BOM UTF-8 pada kolom pertama dibuang supaya tidak menjadi bagian nama kolom.
    if let Some(f) = first.first_mut() {
        *f = f.trim_start_matches('\u{feff}').to_string();
    }
    // N22: kolom ditentukan SEBELUM transaksi dibuka. Dulu jalur tanpa header
    // membuka transaksi sendiri untuk catatan pertama lalu tidak pernah COMMIT,
    // sehingga koneksi kembali ke pool dengan transaksi terbuka.
    let (cols, pending_first): (Vec<String>, Option<Vec<String>>) = if opts.has_header {
        (first, None)
    } else {
        let cols_info = introspect::columns(session, &opts.database, &opts.table).await?;
        let names: Vec<String> = cols_info.iter().map(|c| c.name.clone()).collect();
        // catatan pertama sudah berupa data, jadi diproses di loop yang sama
        (names, Some(first))
    };
    if cols.is_empty() {
        return Err(DbError::Msg("CSV file contains only a header".into()));
    }
    let mut conn = session.admin_conn().await?;
    // Objek Transaction sqlx, bukan SQL mentah: kalau future ini dibatalkan atau
    // di-drop di tengah, Drop mengirim ROLLBACK sehingga koneksi tidak kembali ke
    // pool dengan transaksi terbuka.
    let mut tx = conn.begin().await?;
    let mut run = ImportRun {
        session,
        opts,
        cols: &cols,
        stats: &mut stats,
        progress,
    };
    insert_all(&mut tx, &mut run, pending_first, &mut stream).await?;
    tx.commit().await?;
    stats.elapsed_ms = start.elapsed().as_millis() as u64;
    Ok(stats)
}

/// Keadaan satu kali impor: sesi, pilihan impor, kolom tujuan, dan penghitung.
struct ImportRun<'a, 'b> {
    session: &'a Session,
    opts: &'a ImportOptions,
    cols: &'a [String],
    stats: &'a mut ImportStats,
    progress: &'a mut (dyn FnMut(u64) + Send + 'b),
}

/// Sisipkan semua catatan dalam satu transaksi yang sudah dibuka pemanggil.
async fn insert_all<R: BufRead>(
    conn: &mut sqlx::MySqlConnection,
    run: &mut ImportRun<'_, '_>,
    pending_first: Option<Vec<String>>,
    stream: &mut CsvStream<R>,
) -> DbResult<()> {
    let batch = run.opts.batch_rows.max(1);
    let mut group: Vec<Vec<String>> = Vec::new();
    if let Some(rec) = pending_first {
        group.push(rec);
    }
    loop {
        match stream.next_record() {
            Ok(Some(rec)) => {
                group.push(rec);
                if group.len() >= batch {
                    insert_batch(run.session, conn, run.opts, run.cols, &group, run.stats).await?;
                    group.clear();
                    (run.progress)(run.stats.rows);
                }
            }
            Ok(None) => break,
            Err(e) => return Err(e),
        }
    }
    if !group.is_empty() {
        insert_batch(run.session, conn, run.opts, run.cols, &group, run.stats).await?;
        (run.progress)(run.stats.rows);
    }
    Ok(())
}

/// Sisipkan satu kelompok catatan dalam satu INSERT.
async fn insert_batch(
    _session: &Session,
    conn: &mut sqlx::MySqlConnection,
    opts: &ImportOptions,
    cols: &[String],
    group: &[Vec<String>],
    stats: &mut ImportStats,
) -> DbResult<()> {
    let target = qualify(&opts.database, &opts.table);
    let col_list = cols
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");
    let mut values = Vec::new();
    for rec in group {
        if rec.len() != cols.len() {
            return Err(DbError::Msg(format!(
                "column count mismatch: header has {} columns, data has {} (row {})",
                cols.len(),
                rec.len(),
                stats.rows + 1
            )));
        }
        let vals = rec
            .iter()
            .map(|v| quote_string(v))
            .collect::<Vec<_>>()
            .join(", ");
        values.push(format!("({})", vals));
    }
    let sql = format!(
        "INSERT INTO {} ({}) VALUES {}",
        target,
        col_list,
        values.join(", ")
    );
    sqlx::raw_sql(sqlx::AssertSqlSafe(sql.as_str()))
        .execute(&mut *conn)
        .await
        .map_err(|e| {
            DbError::Msg(format!(
                "import cancelled (rolled back) at row {}: {}",
                stats.rows + 1,
                e
            ))
        })?;
    stats.rows += group.len() as u64;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splitter_handles_semicolon_in_string() {
        let mut sp = StatementSplitter::new();
        let mut out = sp.push("INSERT INTO t VALUES ('a;b'); SELECT 1;");
        out.extend(sp.finish());
        assert_eq!(out.len(), 2);
        assert!(out[0].contains("a;b"));
    }

    #[test]
    fn splitter_handles_delimiter_change() {
        let mut sp = StatementSplitter::new();
        let script = "DELIMITER ;;\nCREATE TRIGGER x BEFORE INSERT ON t FOR EACH ROW BEGIN SET @a = 1; END;;\nDELIMITER ;\nSELECT 1;\n";
        let mut out = sp.push(script);
        out.extend(sp.finish());
        assert!(out
            .iter()
            .any(|s| s.contains("CREATE TRIGGER") && s.contains("END")));
        assert!(out.iter().any(|s| s.trim() == "SELECT 1"));
    }

    #[test]
    fn splitter_keeps_partial_statement() {
        let mut sp = StatementSplitter::new();
        assert!(sp.push("SELECT 1").is_empty());
        let out = sp.finish();
        assert_eq!(out, vec!["SELECT 1".to_string()]);
    }

    #[test]
    fn csv_parser_handles_quotes_and_newlines() {
        let rows = parse_csv("a,b\n\"x,1\",\"baris\nbaru\"\n\"kutip \"\"q\"\"\",2\n");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1][0], "x,1");
        assert_eq!(rows[1][1], "baris\nbaru");
        assert_eq!(rows[2][0], "kutip \"q\"");
    }

    #[test]
    fn csv_parser_skips_blank_lines() {
        let rows = parse_csv("a,b\n\n1,2\n\n");
        assert_eq!(rows.len(), 2);
    }

    #[test]
    fn definer_dibuang_dari_ddl_routine() {
        let ddl = "CREATE DEFINER=`root`@`localhost` PROCEDURE `p`()\nBEGIN\n  SELECT 1;\nEND";
        let bersih = tanpa_definer(ddl);
        assert!(!bersih.contains("DEFINER"), "DDL: {bersih}");
        assert!(
            bersih.starts_with("CREATE PROCEDURE `p`()"),
            "DDL: {bersih}"
        );
        assert!(
            bersih.contains("BEGIN"),
            "isi routine tidak boleh hilang: {bersih}"
        );

        // Tanpa backtick, dan definer di tengah baris.
        let ddl = "CREATE DEFINER=root@% EVENT `e` ON SCHEDULE EVERY 1 DAY DO SELECT 1";
        assert_eq!(
            tanpa_definer(ddl),
            "CREATE EVENT `e` ON SCHEDULE EVERY 1 DAY DO SELECT 1"
        );

        // Bentuk trigger (SHOW CREATE TRIGGER) juga harus dibersihkan.
        let ddl = "CREATE DEFINER=`root`@`localhost` TRIGGER `trg` BEFORE INSERT ON `t` FOR EACH ROW SET NEW.a = 1";
        let bersih = tanpa_definer(ddl);
        assert!(!bersih.contains("DEFINER"), "DDL trigger: {bersih}");
        assert!(
            bersih.starts_with("CREATE TRIGGER `trg`"),
            "DDL trigger: {bersih}"
        );

        // DDL tanpa DEFINER tidak berubah sama sekali.
        let ddl = "CREATE PROCEDURE `p`()\nBEGIN\n  SELECT 1;\nEND";
        assert_eq!(tanpa_definer(ddl), ddl);
    }

    #[test]
    fn only_comments_detection() {
        assert!(only_comments("-- halo\n\n"));
        assert!(!only_comments("SELECT 1"));
    }
}

#[cfg(test)]
mod csv_stream_tests {
    use super::*;
    use std::io::Cursor;

    fn collect(text: &str) -> Vec<Vec<String>> {
        let mut st = CsvStream::new(Cursor::new(text.as_bytes().to_vec()));
        let mut out = Vec::new();
        while let Some(rec) = st.next_record().unwrap() {
            out.push(rec);
        }
        out
    }

    #[test]
    fn field_multibaris_dibaca_utuh() {
        let recs = collect("id,catatan\n1,\"baris satu\nbaris dua\"\n");
        assert_eq!(recs.len(), 2);
        assert_eq!(recs[1][1], "baris satu\nbaris dua");
    }

    #[test]
    fn kutip_ganda_di_dalam_field() {
        let recs = collect("id,nama\n1,\"dia berkata \"\"halo\"\"\"\n");
        assert_eq!(recs[1][1], "dia berkata \"halo\"");
    }

    #[test]
    fn baris_tanpa_newline_di_akhir() {
        let recs = collect("id,nama\n1,budi");
        assert_eq!(recs.len(), 2);
        assert_eq!(recs[1][1], "budi");
    }

    #[test]
    fn crlf_dan_baris_kosong_diabaikan() {
        let recs = collect("id,nama\r\n1,budi\r\n\r\n2,siti\r\n");
        assert_eq!(recs.len(), 3, "recs: {recs:?}");
        assert_eq!(recs[2][1], "siti");
    }

    #[test]
    fn utf8_tidak_sah_ditolak_dengan_pesan_jelas() {
        let bytes = vec![b'a', b',', b'b', b'\n', 0xff, 0xfe, b'x', b'\n'];
        let mut st = CsvStream::new(Cursor::new(bytes));
        assert!(st.next_record().unwrap().is_some(), "baris pertama sah");
        let err = st.next_record().unwrap_err().to_string();
        assert!(err.contains("not valid UTF-8"), "pesan: {err}");
    }

    #[test]
    fn kutip_yang_tidak_ditutup_berhenti_di_batas_ukuran() {
        // 200 byte tanpa penutup kutip, dengan batas 64 byte: harus berhenti dengan galat
        let text = format!("1,\"{}\n", "x".repeat(200));
        let mut st = CsvStream::with_limit(Cursor::new(text.into_bytes()), 64);
        let err = st.next_record().unwrap_err().to_string();
        assert!(err.contains("larger than 64 bytes"), "pesan: {err}");
        assert!(err.contains("never closed"), "pesan: {err}");
    }

    #[test]
    fn batas_ukuran_tidak_mengganggu_catatan_biasa() {
        let mut st = CsvStream::with_limit(Cursor::new(b"id,nama\n1,budi\n".to_vec()), 64);
        assert_eq!(st.next_record().unwrap().unwrap(), vec!["id", "nama"]);
        assert_eq!(st.next_record().unwrap().unwrap(), vec!["1", "budi"]);
        assert!(st.next_record().unwrap().is_none());
    }

    #[test]
    fn hasil_sama_dengan_parse_csv() {
        let text = "a,b\n1,\"x,y\"\n2,\"kutip \"\"q\"\"\"\n";
        let streamed = collect(text);
        let parsed = parse_csv(text);
        assert_eq!(streamed, parsed);
    }
}
