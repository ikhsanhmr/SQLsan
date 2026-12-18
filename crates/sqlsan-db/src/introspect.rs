//! Introspeksi objek database lewat information_schema dan SHOW.

use serde::{Deserialize, Serialize};
use sqlx::Row;

use crate::error::{DbError, DbResult};
use crate::session::Session;
use crate::sqltext::{qualify, quote_ident, quote_string};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DatabaseInfo {
    pub name: String,
    pub charset: String,
    pub collation: String,
    pub table_count: u64,
    pub size_mb: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObjectKind {
    Table,
    View,
    Procedure,
    Function,
    Trigger,
    Event,
}

impl ObjectKind {
    pub fn label(&self) -> &'static str {
        match self {
            ObjectKind::Table => "Table",
            ObjectKind::View => "View",
            ObjectKind::Procedure => "Procedure",
            ObjectKind::Function => "Function",
            ObjectKind::Trigger => "Trigger",
            ObjectKind::Event => "Event",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ObjectInfo {
    pub name: String,
    pub kind: ObjectKind,
    pub engine: Option<String>,
    pub row_estimate: Option<u64>,
    pub size_mb: Option<f64>,
    pub comment: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub column_type: String,
    pub nullable: bool,
    pub default: Option<String>,
    pub extra: String,
    pub key: String,
    pub charset: Option<String>,
    pub collation: Option<String>,
    pub comment: String,
    pub position: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct IndexInfo {
    pub name: String,
    pub unique: bool,
    pub columns: Vec<String>,
    pub index_type: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ForeignKeyInfo {
    pub name: String,
    pub columns: Vec<String>,
    pub ref_table: String,
    pub ref_columns: Vec<String>,
    pub on_update: String,
    pub on_delete: String,
}

fn opt_str(row: &sqlx::mysql::MySqlRow, col: &str) -> Option<String> {
    match row.try_get::<Option<String>, _>(col) {
        Ok(v) => v,
        Err(_) => match row.try_get::<Option<i64>, _>(col) {
            Ok(v) => v.map(|x| x.to_string()),
            Err(_) => None,
        },
    }
}

pub async fn list_databases(session: &Session) -> DbResult<Vec<DatabaseInfo>> {
    let sql = "SELECT SCHEMA_NAME AS n, DEFAULT_CHARACTER_SET_NAME AS cs, \
               DEFAULT_COLLATION_NAME AS col FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME";
    let rs = session.fetch_admin(sql, 10_000).await?;
    let sizes = table_sizes(session).await?;
    let mut out = Vec::new();
    for row in &rs.rows {
        let name = row[0].to_display();
        let (count, mb) = sizes
            .iter()
            .find(|(n, _, _)| n == &name)
            .map(|(_, c, m)| (*c, *m))
            .unwrap_or((0, 0.0));
        out.push(DatabaseInfo {
            name,
            charset: row[1].to_display(),
            collation: row[2].to_display(),
            table_count: count,
            size_mb: mb,
        });
    }
    Ok(out)
}

async fn table_sizes(session: &Session) -> DbResult<Vec<(String, u64, f64)>> {
    let sql = "SELECT TABLE_SCHEMA AS n, COUNT(*) AS c, \
               ROUND(SUM(IFNULL(DATA_LENGTH,0)+IFNULL(INDEX_LENGTH,0))/1048576, 2) AS mb \
               FROM information_schema.TABLES GROUP BY TABLE_SCHEMA";
    let mut conn = session.admin_conn().await?;
    let rs = crate::query::fetch_rows(&mut conn, sql, 100_000).await?;
    let mut out = Vec::new();
    for row in &rs.rows {
        let name = row[0].to_display();
        let c: u64 = row[1].as_text().and_then(|s| s.parse().ok()).unwrap_or(0);
        let mb: f64 = row[2].as_text().and_then(|s| s.parse().ok()).unwrap_or(0.0);
        out.push((name, c, mb));
    }
    Ok(out)
}

pub async fn list_tables(session: &Session, db: &str) -> DbResult<Vec<ObjectInfo>> {
    let sql = format!(
        "SELECT TABLE_NAME AS n, TABLE_TYPE AS t, ENGINE AS e, TABLE_ROWS AS r, \
         ROUND((IFNULL(DATA_LENGTH,0)+IFNULL(INDEX_LENGTH,0))/1048576, 2) AS mb, \
         TABLE_COMMENT AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = {} \
         ORDER BY TABLE_NAME",
        quote_string(db)
    );
    let rs = session.fetch_admin(&sql, 100_000).await?;
    let mut out = Vec::new();
    for row in &rs.rows {
        let kind = if row[1].to_display().to_uppercase().contains("VIEW") {
            ObjectKind::View
        } else {
            ObjectKind::Table
        };
        out.push(ObjectInfo {
            name: row[0].to_display(),
            kind,
            engine: Some(row[2].to_display()).filter(|s| !s.is_empty()),
            row_estimate: row[3].as_text().and_then(|s| s.parse().ok()),
            size_mb: row[4].as_text().and_then(|s| s.parse().ok()),
            comment: row[5].to_display(),
        });
    }
    Ok(out)
}

pub async fn list_routines(session: &Session, db: &str) -> DbResult<Vec<ObjectInfo>> {
    let sql = format!(
        "SELECT ROUTINE_NAME AS n, ROUTINE_TYPE AS t FROM information_schema.ROUTINES \
         WHERE ROUTINE_SCHEMA = {} ORDER BY ROUTINE_NAME",
        quote_string(db)
    );
    let rs = session.fetch_admin(&sql, 100_000).await?;
    let mut out = Vec::new();
    for row in &rs.rows {
        let t = row[1].to_display().to_uppercase();
        out.push(ObjectInfo {
            name: row[0].to_display(),
            kind: if t == "FUNCTION" {
                ObjectKind::Function
            } else {
                ObjectKind::Procedure
            },
            engine: None,
            row_estimate: None,
            size_mb: None,
            comment: String::new(),
        });
    }
    Ok(out)
}

pub async fn list_triggers(session: &Session, db: &str) -> DbResult<Vec<ObjectInfo>> {
    let sql = format!(
        "SELECT TRIGGER_NAME AS n, EVENT_MANIPULATION AS e, EVENT_OBJECT_TABLE AS t \
         FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = {} ORDER BY TRIGGER_NAME",
        quote_string(db)
    );
    let rs = session.fetch_admin(&sql, 100_000).await?;
    Ok(rs
        .rows
        .iter()
        .map(|row| ObjectInfo {
            name: row[0].to_display(),
            kind: ObjectKind::Trigger,
            engine: None,
            row_estimate: None,
            size_mb: None,
            comment: format!("{} on {}", row[1].to_display(), row[2].to_display()),
        })
        .collect())
}

pub async fn list_events(session: &Session, db: &str) -> DbResult<Vec<ObjectInfo>> {
    let sql = format!(
        "SELECT EVENT_NAME AS n, STATUS AS s FROM information_schema.EVENTS \
         WHERE EVENT_SCHEMA = {} ORDER BY EVENT_NAME",
        quote_string(db)
    );
    let rs = session.fetch_admin(&sql, 100_000).await?;
    Ok(rs
        .rows
        .iter()
        .map(|row| ObjectInfo {
            name: row[0].to_display(),
            kind: ObjectKind::Event,
            engine: None,
            row_estimate: None,
            size_mb: None,
            comment: row[1].to_display(),
        })
        .collect())
}

pub async fn columns(session: &Session, db: &str, table: &str) -> DbResult<Vec<ColumnInfo>> {
    let sql = format!(
        "SELECT COLUMN_NAME AS n, DATA_TYPE AS dt, COLUMN_TYPE AS ct, IS_NULLABLE AS nul, \
         COLUMN_DEFAULT AS def, EXTRA AS ex, COLUMN_KEY AS k, CHARACTER_SET_NAME AS cs, \
         COLLATION_NAME AS col, COLUMN_COMMENT AS cm, ORDINAL_POSITION AS pos \
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = {} AND TABLE_NAME = {} \
         ORDER BY ORDINAL_POSITION",
        quote_string(db),
        quote_string(table)
    );
    let mut conn = session.admin_conn().await?;
    let rs = crate::query::fetch_rows(&mut conn, &sql, 10_000).await?;
    let mut out = Vec::new();
    for row in &rs.rows {
        out.push(ColumnInfo {
            name: row[0].to_display(),
            data_type: row[1].to_display(),
            column_type: row[2].to_display(),
            nullable: row[3].to_display().eq_ignore_ascii_case("YES"),
            // COLUMN_DEFAULT NULL berarti "tanpa default"; string kosong berarti
            // DEFAULT ''. Keduanya harus dibedakan supaya MODIFY COLUMN tidak
            // menghapus DEFAULT ''.
            default: default_from_cell(&row[4]),
            extra: row[5].to_display(),
            key: row[6].to_display(),
            charset: Some(row[7].to_display()).filter(|s| !s.is_empty()),
            collation: Some(row[8].to_display()).filter(|s| !s.is_empty()),
            comment: row[9].to_display(),
            position: row[10].as_text().and_then(|s| s.parse().ok()).unwrap_or(0),
        });
    }
    Ok(out)
}

pub async fn indexes(session: &Session, db: &str, table: &str) -> DbResult<Vec<IndexInfo>> {
    let sql = format!("SHOW INDEX FROM {}", qualify(db, table));
    let mut conn = session.admin_conn().await?;
    let rs = crate::query::fetch_rows(&mut conn, &sql, 10_000).await?;
    let mut out: Vec<IndexInfo> = Vec::new();
    for row in &rs.rows {
        let name = row[2].to_display();
        let non_unique = row[1].as_text().unwrap_or_else(|| "1".into());
        let col = row[4].to_display();
        let itype = row[10].to_display();
        if let Some(ix) = out.iter_mut().find(|i| i.name == name) {
            ix.columns.push(col);
        } else {
            out.push(IndexInfo {
                name,
                unique: non_unique == "0",
                columns: vec![col],
                index_type: itype,
            });
        }
    }
    Ok(out)
}

pub async fn foreign_keys(
    session: &Session,
    db: &str,
    table: &str,
) -> DbResult<Vec<ForeignKeyInfo>> {
    let sql = format!(
        "SELECT k.CONSTRAINT_NAME AS n, k.COLUMN_NAME AS c, k.REFERENCED_TABLE_NAME AS rt, \
         k.REFERENCED_COLUMN_NAME AS rc, r.UPDATE_RULE AS ur, r.DELETE_RULE AS dr \
         FROM information_schema.KEY_COLUMN_USAGE k \
         JOIN information_schema.REFERENTIAL_CONSTRAINTS r \
           ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME \
         WHERE k.TABLE_SCHEMA = {} AND k.TABLE_NAME = {} AND k.REFERENCED_TABLE_NAME IS NOT NULL \
         ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION",
        quote_string(db),
        quote_string(table)
    );
    let mut conn = session.admin_conn().await?;
    let rs = crate::query::fetch_rows(&mut conn, &sql, 10_000).await?;
    let mut out: Vec<ForeignKeyInfo> = Vec::new();
    for row in &rs.rows {
        let name = row[0].to_display();
        if let Some(fk) = out.iter_mut().find(|f| f.name == name) {
            fk.columns.push(row[1].to_display());
            fk.ref_columns.push(row[3].to_display());
        } else {
            out.push(ForeignKeyInfo {
                name,
                columns: vec![row[1].to_display()],
                ref_table: row[2].to_display(),
                ref_columns: vec![row[3].to_display()],
                on_update: row[4].to_display(),
                on_delete: row[5].to_display(),
            });
        }
    }
    Ok(out)
}

/// Primary key, atau unique key NOT NULL sebagai cadangan. Kosong berarti
/// tabel tidak boleh diedit dari grid.
pub async fn key_columns(session: &Session, db: &str, table: &str) -> DbResult<Vec<String>> {
    let idx = indexes(session, db, table).await?;
    if let Some(pk) = idx.iter().find(|i| i.name == "PRIMARY") {
        return Ok(pk.columns.clone());
    }
    let cols = columns(session, db, table).await?;
    for ix in idx.iter().filter(|i| i.unique) {
        let all_not_null = ix
            .columns
            .iter()
            .all(|c| cols.iter().any(|col| &col.name == c && !col.nullable));
        if all_not_null && !ix.columns.is_empty() {
            return Ok(ix.columns.clone());
        }
    }
    Ok(Vec::new())
}

pub async fn create_statement(session: &Session, db: &str, table: &str) -> DbResult<String> {
    let cols = columns(session, db, table).await?;
    let _ = cols;
    let tables = list_tables(session, db).await?;
    let is_view = tables
        .iter()
        .any(|t| t.name == table && t.kind == ObjectKind::View);
    let sql = format!(
        "SHOW CREATE {} {}",
        if is_view { "VIEW" } else { "TABLE" },
        qualify(db, table)
    );
    let rs = session.fetch_admin(&sql, 10).await?;
    let row = rs
        .rows
        .first()
        .ok_or_else(|| DbError::Msg(format!("object {} not found", table)))?;
    if row.len() < 2 {
        return Err(DbError::Msg("SHOW CREATE returned no DDL".into()));
    }
    Ok(row[1].to_display())
}

pub async fn object_source(
    session: &Session,
    db: &str,
    name: &str,
    kind: ObjectKind,
) -> DbResult<String> {
    let stmt = match kind {
        ObjectKind::Procedure => format!("SHOW CREATE PROCEDURE {}", qualify(db, name)),
        ObjectKind::Function => format!("SHOW CREATE FUNCTION {}", qualify(db, name)),
        ObjectKind::Trigger => format!("SHOW CREATE TRIGGER {}", qualify(db, name)),
        ObjectKind::Event => format!("SHOW CREATE EVENT {}", qualify(db, name)),
        ObjectKind::View => format!("SHOW CREATE VIEW {}", qualify(db, name)),
        ObjectKind::Table => format!("SHOW CREATE TABLE {}", qualify(db, name)),
    };
    let rs = session.fetch_admin(&stmt, 10).await?;
    let row = rs
        .rows
        .first()
        .ok_or_else(|| DbError::Msg(format!("{} not found", name)))?;
    // Kolom DDL biasanya kolom terakhir yang berisi "CREATE ...".
    for cell in row.iter().rev() {
        let s = cell.to_display();
        if s.to_uppercase().starts_with("CREATE") {
            return Ok(s);
        }
    }
    Err(DbError::Msg(
        "DDL not found in the SHOW CREATE result".into(),
    ))
}

/// Semua objek satu database, dikelompokkan.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DatabaseObjects {
    pub tables: Vec<ObjectInfo>,
    pub views: Vec<ObjectInfo>,
    pub procedures: Vec<ObjectInfo>,
    pub functions: Vec<ObjectInfo>,
    pub triggers: Vec<ObjectInfo>,
    pub events: Vec<ObjectInfo>,
}

pub async fn load_objects(session: &Session, db: &str) -> DbResult<DatabaseObjects> {
    let all = list_tables(session, db).await?;
    let routines = list_routines(session, db).await?;
    let mut out = DatabaseObjects {
        tables: Vec::new(),
        views: Vec::new(),
        procedures: Vec::new(),
        functions: Vec::new(),
        triggers: list_triggers(session, db).await?,
        events: list_events(session, db).await?,
    };
    for o in all {
        match o.kind {
            ObjectKind::View => out.views.push(o),
            _ => out.tables.push(o),
        }
    }
    for o in routines {
        match o.kind {
            ObjectKind::Function => out.functions.push(o),
            _ => out.procedures.push(o),
        }
    }
    Ok(out)
}

/// Daftar database sistem yang tidak perlu ditampilkan sebagai objek pengguna.
pub fn is_system_database(name: &str) -> bool {
    matches!(
        name,
        "information_schema" | "performance_schema" | "mysql" | "sys"
    )
}

#[allow(dead_code)]
fn _unused(row: &sqlx::mysql::MySqlRow) -> Option<String> {
    opt_str(row, "x")
}

#[allow(dead_code)]
fn _q(name: &str) -> String {
    quote_ident(name)
}

/// COLUMN_DEFAULT NULL berarti "tanpa default"; string kosong berarti `DEFAULT ''`.
/// Keduanya harus dibedakan supaya MODIFY COLUMN tidak menghapus `DEFAULT ''`.
pub fn default_from_cell(cell: &crate::value::Cell) -> Option<String> {
    if cell.is_null() {
        None
    } else {
        Some(cell.to_display())
    }
}

#[cfg(test)]
mod default_mapping_tests {
    use super::*;
    use crate::value::Cell;

    #[test]
    fn null_berarti_tanpa_default() {
        assert_eq!(default_from_cell(&Cell::Null), None);
    }

    #[test]
    fn string_kosong_berarti_default_kosong() {
        assert_eq!(
            default_from_cell(&Cell::Text(String::new())),
            Some(String::new())
        );
    }

    #[test]
    fn nilai_biasa_dipertahankan() {
        assert_eq!(
            default_from_cell(&Cell::Text("halo".into())),
            Some("halo".into())
        );
    }
}
