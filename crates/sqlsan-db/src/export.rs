//! Ekspor hasil query ke CSV, JSON, atau skrip INSERT SQL secara streaming.

use std::io::Write;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::error::{DbError, DbResult};
use crate::session::Session;
use crate::sqltext::{qualify, quote_ident};
use crate::value::{Cell, ColumnMeta};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Csv,
    Json,
    SqlInsert,
}

impl ExportFormat {
    pub fn extension(&self) -> &'static str {
        match self {
            ExportFormat::Csv => "csv",
            ExportFormat::Json => "json",
            ExportFormat::SqlInsert => "sql",
        }
    }
    pub fn label(&self) -> &'static str {
        match self {
            ExportFormat::Csv => "CSV",
            ExportFormat::Json => "JSON",
            ExportFormat::SqlInsert => "SQL (INSERT)",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ExportOptions {
    pub format: ExportFormat,
    pub database: String,
    pub table: String,
    pub sql: String,
    pub csv_header: bool,
    /// Jumlah baris per pernyataan INSERT untuk format SQL.
    pub batch_rows: usize,
}

impl ExportOptions {
    pub fn new(format: ExportFormat, sql: &str) -> Self {
        ExportOptions {
            format,
            database: String::new(),
            table: String::new(),
            sql: sql.to_string(),
            csv_header: true,
            batch_rows: 200,
        }
    }
}

/// Pembungkus Write yang menghitung byte benar-benar tertulis (dipakai stats.bytes).
struct Counting<W: Write> {
    inner: W,
    bytes: u64,
}

impl<W: Write> Write for Counting<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.bytes += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct ExportStats {
    pub rows: u64,
    pub bytes: u64,
    pub elapsed_ms: u64,
}

/// Baris CSV sesuai RFC 4180.
/// Sel CSV. Nilai yang dimulai dengan =, +, -, @, TAB, atau CR diberi awalan
/// kutip tunggal supaya Excel/Sheets tidak mengeksekusinya sebagai formula,
/// lalu tetap dikutip seperti sel lain.
pub fn csv_field(s: &str) -> String {
    let risky = s.starts_with('=')
        || s.starts_with('+')
        || s.starts_with('-')
        || s.starts_with('@')
        || s.starts_with('\t')
        || s.starts_with('\r');
    let body = if risky {
        format!("'{}", s)
    } else {
        s.to_string()
    };
    if risky
        || body.contains(',')
        || body.contains('"')
        || body.contains('\n')
        || body.contains('\r')
    {
        format!("\"{}\"", body.replace('"', "\"\""))
    } else {
        body
    }
}

pub fn json_value(cell: &Cell) -> serde_json::Value {
    match cell {
        Cell::Null => serde_json::Value::Null,
        Cell::Int(v) => serde_json::json!(v),
        Cell::UInt(v) => serde_json::json!(v),
        Cell::Float(v) => serde_json::json!(v),
        Cell::Text(s) => serde_json::json!(s),
        Cell::Blob(h) => serde_json::json!(h),
        Cell::Unsupported(s) => serde_json::json!(s),
    }
}

pub async fn export<W: Write>(
    session: &Session,
    opts: &ExportOptions,
    writer: &mut W,
    progress: &mut (dyn FnMut(u64) + Send),
) -> DbResult<ExportStats> {
    // S9: ekspor INSERT hanya sah kalau targetnya satu tabel yang diketahui.
    // Dua hal diperiksa, dan keduanya di sisi backend: UI hanya memberi pesan
    // lebih cepat, bukan penjaga.
    if opts.format == ExportFormat::SqlInsert {
        let target = opts.table.trim();
        if target.is_empty() {
            return Err(DbError::Denied(
                "SQL INSERT export needs a target table: run a table query first, or pick CSV/JSON"
                    .into(),
            ));
        }
        // Tabel yang dikirim pemanggil tidak dipercaya: tabel diturunkan dari
        // metadata kolom hasil query, sama seperti aturan yang dipakai UI.
        match crate::query::single_table_of(session, &opts.sql).await? {
            None => {
                return Err(DbError::Denied(format!(
                    "SQL INSERT export refused: the query does not return columns from a single table (target was {}). Run a query on one table, or pick CSV/JSON",
                    target
                )))
            }
            Some(derived) if !derived.eq_ignore_ascii_case(target) => {
                return Err(DbError::Denied(format!(
                    "SQL INSERT export refused: the query returns columns from {}, not from {}. Run a query on that table, or pick CSV/JSON",
                    derived, target
                )))
            }
            Some(_) => {}
        }
    }
    let start = Instant::now();
    let mut stats = ExportStats::default();
    let mut counter = Counting {
        inner: writer,
        bytes: 0,
    };
    let writer = &mut counter;
    let mut header_written = false;
    let mut sql_batch: Vec<String> = Vec::new();
    let mut cols: Vec<ColumnMeta> = Vec::new();
    let batch = opts.batch_rows.max(1);
    let target = qualify(&opts.database, &opts.table);
    let col_list = |cols: &[ColumnMeta]| -> String {
        cols.iter()
            .map(|c| quote_ident(&c.name))
            .collect::<Vec<_>>()
            .join(", ")
    };

    match opts.format {
        ExportFormat::Json => writer.write_all(b"[\n")?,
        ExportFormat::SqlInsert => {
            writeln!(writer, "-- SQLsan export from {}", target)?;
        }
        ExportFormat::Csv => {}
    }

    let mut first_json = true;
    let mut io_err: Option<std::io::Error> = None;
    let rows = crate::query::run_stream(session, &opts.sql, |c, row| {
        if !header_written {
            cols = c.to_vec();
            if opts.format == ExportFormat::Csv && opts.csv_header {
                let line = cols
                    .iter()
                    .map(|x| csv_field(&x.name))
                    .collect::<Vec<_>>()
                    .join(",");
                if let Err(e) = writeln!(writer, "{}", line) {
                    io_err = Some(e);
                    return Ok(false);
                }
            }
            header_written = true;
        }
        stats.rows += 1;
        let r = match opts.format {
            ExportFormat::Csv => {
                let line = row
                    .iter()
                    .map(|cell| csv_field(&cell.to_display()))
                    .collect::<Vec<_>>()
                    .join(",");
                writeln!(writer, "{}", line)
            }
            ExportFormat::Json => {
                let mut obj = serde_json::Map::new();
                for (i, cell) in row.iter().enumerate() {
                    // S8: kolom bernama sama (a.id, b.id) diberi sufiks, bukan ditimpa.
                    let mut name = cols
                        .get(i)
                        .map(|c| c.name.clone())
                        .unwrap_or_else(|| format!("column{}", i + 1));
                    if obj.contains_key(&name) {
                        let mut n = 2;
                        while obj.contains_key(&format!("{}_{}", name, n)) {
                            n += 1;
                        }
                        name = format!("{}_{}", name, n);
                    }
                    obj.insert(name, json_value(cell));
                }
                let sep = if first_json {
                    first_json = false;
                    "\n  "
                } else {
                    ",\n  "
                };
                writer
                    .write_all(sep.as_bytes())
                    .and_then(|_| writer.write_all(serde_json::to_string(&obj).unwrap().as_bytes()))
            }
            ExportFormat::SqlInsert => {
                let vals = row
                    .iter()
                    .map(|cell| cell.to_sql_literal())
                    .collect::<Vec<_>>()
                    .join(", ");
                sql_batch.push(format!("({})", vals));
                if sql_batch.len() >= batch {
                    let stmt = format!(
                        "INSERT INTO {} ({}) VALUES\n{};\n",
                        target,
                        col_list(&cols),
                        sql_batch.join(",\n")
                    );
                    sql_batch.clear();
                    writer.write_all(stmt.as_bytes())
                } else {
                    Ok(())
                }
            }
        };
        if let Err(e) = r {
            io_err = Some(e);
            return Ok(false);
        }
        if stats.rows % 500 == 0 {
            progress(stats.rows);
        }
        Ok(true)
    })
    .await;

    if let Some(e) = io_err {
        return Err(DbError::Io(e));
    }
    let total = rows?;
    match opts.format {
        ExportFormat::Json => {
            writer.write_all(if first_json { b"]\n" } else { b"\n]\n" })?;
        }
        ExportFormat::SqlInsert => {
            if !sql_batch.is_empty() {
                let stmt = format!(
                    "INSERT INTO {} ({}) VALUES\n{};\n",
                    target,
                    col_list(&cols),
                    sql_batch.join(",\n")
                );
                writer.write_all(stmt.as_bytes())?;
            }
            writeln!(writer, "-- Done: {} rows", total)?;
        }
        ExportFormat::Csv => {}
    }
    // S8: hasil kosong tetap menulis header CSV (kolom diambil dari metadata).
    if opts.format == ExportFormat::Csv && opts.csv_header && !header_written {
        // Kolom yang tidak terbaca bukan alasan menulis CSV tanpa header tanpa
        // kabar: galatnya diteruskan supaya ekspor gagal dengan pesan yang benar.
        let rs = crate::query::columns_only(session, &opts.sql).await?;
        let line = rs
            .columns
            .iter()
            .map(|c| csv_field(&c.name))
            .collect::<Vec<_>>()
            .join(",");
        if line.is_empty() {
            return Err(DbError::Msg(
                "CSV export could not read the column names for this query, so the header would be empty. Check the query, then export again.".into(),
            ));
        }
        writeln!(writer, "{}", line)?;
    }
    writer.flush()?;
    stats.bytes = counter.bytes;
    stats.rows = total;
    stats.elapsed_ms = start.elapsed().as_millis() as u64;
    progress(total);
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_quoting() {
        assert_eq!(csv_field("biasa"), "biasa");
        assert_eq!(csv_field("a,b"), "\"a,b\"");
        assert_eq!(csv_field("kutip \"x\""), "\"kutip \"\"x\"\"\"");
        assert_eq!(csv_field("baris\nbaru"), "\"baris\nbaru\"");
    }

    #[test]
    fn json_value_kinds() {
        assert_eq!(json_value(&Cell::Null), serde_json::Value::Null);
        assert_eq!(json_value(&Cell::Int(3)), serde_json::json!(3));
        assert_eq!(json_value(&Cell::Text("a".into())), serde_json::json!("a"));
    }
}

#[cfg(test)]
mod csv_safety_tests {
    use super::csv_field;

    #[test]
    fn formula_csv_dinonaktifkan() {
        assert_eq!(csv_field("=1+1"), "\"'=1+1\"");
        assert_eq!(csv_field("+SUM(A1)"), "\"'+SUM(A1)\"");
        assert_eq!(csv_field("-2"), "\"'-2\"");
        assert_eq!(csv_field("@cmd"), "\"'@cmd\"");
        assert_eq!(csv_field("\tabc"), "\"'\tabc\"");
        assert_eq!(csv_field("\rabc"), "\"'\rabc\"");
    }

    #[test]
    fn teks_biasa_tidak_diubah() {
        assert_eq!(csv_field("biasa"), "biasa");
        assert_eq!(csv_field("ada,koma"), "\"ada,koma\"");
        assert_eq!(csv_field("kutip\"dalam"), "\"kutip\"\"dalam\"");
    }
}
