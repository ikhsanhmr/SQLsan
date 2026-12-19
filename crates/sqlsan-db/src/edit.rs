//! Edit baris dari grid: pratinjau SQL dan eksekusi.

use serde::{Deserialize, Serialize};
use sqlx::Acquire;

use crate::error::{DbError, DbResult};
use crate::guard;
use crate::introspect;
use crate::session::Session;
use crate::sqltext::{qualify, quote_ident, quote_string};
use crate::value::Cell;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EditKind {
    Insert,
    Update,
    Delete,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RowEdit {
    pub database: String,
    pub table: String,
    pub kind: EditKind,
    /// Kolom kunci dan nilai lamanya (wajib untuk Update/Delete).
    pub key: Vec<(String, Cell)>,
    /// Kolom yang diisi (Insert: semua nilai; Update: nilai baru).
    pub values: Vec<(String, Cell)>,
}

fn ident_list(cols: &[(String, Cell)]) -> String {
    cols.iter()
        .map(|(c, _)| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Peringatan portabilitas untuk nilai tanggal nol pada edit ini, atau None.
///
/// MariaDB menerima 0000-00-00, MySQL 8 menolaknya kecuali NO_ZERO_DATE mati.
/// Penyimpanan TIDAK diblokir: ini keputusan pengguna, jadi yang diberikan hanya
/// keterangan dan pilihan.
pub fn zero_date_note(edit: &RowEdit) -> Option<String> {
    let kena = edit
        .values
        .iter()
        .chain(edit.key.iter())
        .any(|(_, v)| crate::value::is_zero_date(&v.to_display()));
    if !kena {
        return None;
    }
    Some(
        "0000-00-00 is accepted by MariaDB but rejected by MySQL 8 unless NO_ZERO_DATE is off. \
         Keep it, or use another date."
            .to_string(),
    )
}

/// SQL pratinjau (literal sudah di-escape) yang ditampilkan sebelum disimpan.
pub fn preview_sql(edit: &RowEdit) -> DbResult<String> {
    let sql = preview_sql_body(edit)?;
    // Catatan portabilitas ikut di pratinjau, bukan hanya di pesan sesudah simpan:
    // pengguna melihat akibatnya sebelum menekan tombol simpan.
    Ok(match zero_date_note(edit) {
        Some(note) => format!("{sql}\n-- {note}"),
        None => sql,
    })
}

fn preview_sql_body(edit: &RowEdit) -> DbResult<String> {
    if edit.table.trim().is_empty() {
        return Err(DbError::Msg("No table selected".into()));
    }
    let target = qualify(&edit.database, &edit.table);
    match edit.kind {
        EditKind::Insert => {
            if edit.values.is_empty() {
                return Err(DbError::Msg("No column values given".into()));
            }
            let cols = ident_list(&edit.values);
            let vals = edit
                .values
                .iter()
                .map(|(_, v)| v.to_sql_literal())
                .collect::<Vec<_>>()
                .join(", ");
            Ok(format!(
                "INSERT INTO {} ({}) VALUES ({});",
                target, cols, vals
            ))
        }
        EditKind::Update => {
            if edit.key.is_empty() {
                return Err(DbError::Denied(
                    "a table without a primary/unique key cannot be edited".into(),
                ));
            }
            if edit.values.is_empty() {
                return Err(DbError::Msg("No value changes".into()));
            }
            let sets = edit
                .values
                .iter()
                .map(|(c, v)| format!("{} = {}", quote_ident(c), v.to_sql_literal()))
                .collect::<Vec<_>>()
                .join(", ");
            let wh = where_clause(&edit.key);
            Ok(format!("UPDATE {} SET {} WHERE {};", target, sets, wh))
        }
        EditKind::Delete => {
            if edit.key.is_empty() {
                return Err(DbError::Denied(
                    "rows cannot be deleted from a table without a primary/unique key".into(),
                ));
            }
            Ok(format!(
                "DELETE FROM {} WHERE {};",
                target,
                where_clause(&edit.key)
            ))
        }
    }
}

fn where_clause(key: &[(String, Cell)]) -> String {
    key.iter()
        .map(|(c, v)| {
            if v.is_null() {
                format!("{} IS NULL", quote_ident(c))
            } else {
                format!("{} = {}", quote_ident(c), v.to_sql_literal())
            }
        })
        .collect::<Vec<_>>()
        .join(" AND ")
}

/// Tolak edit baris yang tidak bisa diarahkan ke baris tertentu: tabel tanpa
/// primary/unique key, atau edit yang tidak menyertakan nilai kolom key.
/// Dipakai `apply` maupun `apply_batch`, supaya kedua jalur memeriksa hal yang sama.
async fn ensure_keys(session: &Session, edit: &RowEdit) -> DbResult<()> {
    if matches!(edit.kind, EditKind::Insert) {
        return Ok(());
    }
    let keys = introspect::key_columns(session, &edit.database, &edit.table).await?;
    if keys.is_empty() {
        return Err(DbError::Denied(format!(
            "table {} has no primary/unique key, row editing disabled",
            edit.table
        )));
    }
    let provided: Vec<&String> = edit.key.iter().map(|(c, _)| c).collect();
    for k in &keys {
        if !provided.contains(&k) {
            return Err(DbError::Denied(format!(
                "key value {} was not sent, change cancelled",
                k
            )));
        }
    }
    Ok(())
}

/// Eksekusi perubahan. Menolak tabel tanpa key dan koneksi read-only.
pub async fn apply(session: &Session, edit: &RowEdit) -> DbResult<u64> {
    let sql = preview_sql(edit)?;
    guard::enforce_read_only(&session.cfg, &sql)?;
    ensure_keys(session, edit).await?;
    session.exec_admin(&sql).await
}

/// Terapkan beberapa perubahan dalam satu transaksi. Semua atau tidak sama sekali.
/// Hasil satu batch edit: SQL yang dijalankan dan jumlah baris yang benar-benar
/// terpengaruh, supaya UI tidak mengklaim "tersimpan" saat nol baris berubah.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub struct BatchResult {
    pub statements: Vec<String>,
    pub affected: u64,
}

pub async fn apply_batch(session: &Session, edits: &[RowEdit]) -> DbResult<BatchResult> {
    let mut scripts = Vec::new();
    for e in edits {
        scripts.push(preview_sql(e)?);
    }
    guard::enforce_read_only(&session.cfg, &scripts.join("\n"))?;
    // R6: jalur batch diperiksa sama seperti apply() sebelum transaksi dibuka,
    // supaya UPDATE/DELETE tanpa key tidak pernah sampai ke server.
    for e in edits {
        ensure_keys(session, e).await?;
    }
    let mut conn = session.admin_conn().await?;
    // Objek Transaction sqlx: kalau future dibatalkan di tengah, Drop mengirim
    // ROLLBACK, jadi koneksi tidak kembali ke pool dengan transaksi terbuka.
    let mut tx = conn.begin().await?;
    let mut affected = 0u64;
    for s in &scripts {
        let outcome = sqlx::raw_sql(sqlx::AssertSqlSafe(s.as_str()))
            .execute(&mut *tx)
            .await;
        match outcome {
            Ok(done) => affected += done.rows_affected(),
            Err(e) => {
                // Pesan server diteruskan apa adanya (foreign key, nilai duplikat,
                // kolom tidak ada), tanpa menempelkan SQL atau nilai baris: SQL-nya
                // sudah dikembalikan ke UI lewat `statements`, dan pesan galat sering
                // tersalin ke tangkapan layar.
                return Err(DbError::Msg(format!("all changes were rolled back: {e}")));
            }
        }
    }
    tx.commit().await?;
    Ok(BatchResult {
        statements: scripts,
        affected,
    })
}

/// Kutip nilai untuk pratinjau/ekspor.
pub fn quote_cell(cell: &Cell) -> String {
    match cell {
        Cell::Text(s) => quote_string(s),
        other => other.to_sql_literal(),
    }
}

#[cfg(test)]
mod uji_zero_date {
    use super::*;

    fn edit(values: Vec<(&str, Cell)>) -> RowEdit {
        RowEdit {
            database: "db".into(),
            table: "t".into(),
            kind: EditKind::Insert,
            key: Vec::new(),
            values: values
                .into_iter()
                .map(|(k, v)| (k.to_string(), v))
                .collect(),
        }
    }

    #[test]
    fn tanggal_nol_diberitahukan_di_pratinjau_tanpa_memblokir() {
        let e = edit(vec![
            ("nama", Cell::Text("uji".into())),
            ("dt", Cell::Text("0000-00-00".into())),
        ]);
        let catatan = zero_date_note(&e).expect("tanggal nol harus diberitahukan");
        assert!(catatan.contains("MySQL 8"), "catatan: {catatan}");
        assert!(catatan.contains("MariaDB"), "catatan: {catatan}");
        // Pratinjau tetap berisi SQL yang bisa dijalankan, ditambah catatan.
        let sql = preview_sql(&e).unwrap();
        assert!(sql.starts_with("INSERT INTO"), "pratinjau: {sql}");
        assert!(sql.contains("-- 0000-00-00"), "pratinjau: {sql}");
        // Tidak ada penolakan: fungsi ini hanya memberi keterangan.
        assert!(zero_date_note(&e).is_some());
    }

    #[test]
    fn tanggal_biasa_tidak_memunculkan_catatan() {
        let e = edit(vec![
            ("nama", Cell::Text("uji".into())),
            ("dt", Cell::Text("2026-02-01".into())),
        ]);
        assert!(zero_date_note(&e).is_none());
        let sql = preview_sql(&e).unwrap();
        assert!(!sql.contains("--"), "pratinjau tanpa catatan: {sql}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(kind: EditKind) -> RowEdit {
        RowEdit {
            database: "db".into(),
            table: "t".into(),
            kind,
            key: vec![("id".into(), Cell::Int(7))],
            values: vec![("nama".into(), Cell::Text("O'Neil".into()))],
        }
    }

    #[test]
    fn insert_preview() {
        let sql = preview_sql(&e(EditKind::Insert)).unwrap();
        assert_eq!(sql, "INSERT INTO `db`.`t` (`nama`) VALUES ('O''Neil');");
    }

    #[test]
    fn update_preview_uses_key() {
        let sql = preview_sql(&e(EditKind::Update)).unwrap();
        assert_eq!(
            sql,
            "UPDATE `db`.`t` SET `nama` = 'O''Neil' WHERE `id` = 7;"
        );
    }

    #[test]
    fn delete_preview() {
        let sql = preview_sql(&e(EditKind::Delete)).unwrap();
        assert_eq!(sql, "DELETE FROM `db`.`t` WHERE `id` = 7;");
    }

    #[test]
    fn update_without_key_is_denied() {
        let mut x = e(EditKind::Update);
        x.key.clear();
        assert!(preview_sql(&x).is_err());
    }

    #[test]
    fn null_key_uses_is_null() {
        let mut x = e(EditKind::Delete);
        x.key = vec![("kode".into(), Cell::Null)];
        assert!(preview_sql(&x).unwrap().contains("`kode` IS NULL"));
    }
}
