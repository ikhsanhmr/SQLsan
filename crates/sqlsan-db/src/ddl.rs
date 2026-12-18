//! Desain tabel visual: bangun CREATE TABLE dan ALTER TABLE.

use serde::{Deserialize, Serialize};

use crate::error::{DbError, DbResult};
use crate::introspect;
use crate::session::Session;
use crate::sqltext::{qualify, quote_ident, quote_string};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ColumnDef {
    pub name: String,
    /// Tipe lengkap, mis. "INT", "VARCHAR(120)", "DECIMAL(12,2)".
    pub data_type: String,
    pub nullable: bool,
    pub default: Option<String>,
    pub auto_increment: bool,
    pub comment: String,
    pub charset: Option<String>,
    pub collation: Option<String>,
}

impl ColumnDef {
    pub fn new(name: &str, data_type: &str) -> Self {
        ColumnDef {
            name: name.to_string(),
            data_type: data_type.to_string(),
            nullable: true,
            default: None,
            auto_increment: false,
            comment: String::new(),
            charset: None,
            collation: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum IndexKind {
    Primary,
    Unique,
    Index,
    FullText,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct IndexDef {
    pub name: String,
    pub columns: Vec<String>,
    pub kind: IndexKind,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct FkDef {
    pub name: String,
    pub columns: Vec<String>,
    pub ref_table: String,
    pub ref_columns: Vec<String>,
    pub on_update: String,
    pub on_delete: String,
}

/// Ganti nama kolom yang diminta eksplisit oleh UI.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ColumnRename {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TableDesign {
    pub database: String,
    pub name: String,
    pub columns: Vec<ColumnDef>,
    pub indexes: Vec<IndexDef>,
    pub foreign_keys: Vec<FkDef>,
    pub engine: String,
    pub charset: String,
    pub comment: String,
    /// Ganti nama kolom yang diminta pengguna (mis. lewat dialog konfirmasi UI).
    #[serde(default)]
    pub renames: Vec<ColumnRename>,
}

impl TableDesign {
    pub fn blank(database: &str, name: &str) -> Self {
        TableDesign {
            database: database.to_string(),
            name: name.to_string(),
            columns: vec![ColumnDef {
                name: "id".into(),
                data_type: "BIGINT".into(),
                nullable: false,
                default: None,
                auto_increment: true,
                comment: String::new(),
                charset: None,
                collation: None,
            }],
            indexes: vec![IndexDef {
                name: "PRIMARY".into(),
                columns: vec!["id".into()],
                kind: IndexKind::Primary,
            }],
            foreign_keys: Vec::new(),
            engine: "InnoDB".into(),
            renames: Vec::new(),
            charset: "utf8mb4".into(),
            comment: String::new(),
        }
    }
}

fn validate_ident(name: &str, what: &str) -> DbResult<()> {
    if name.trim().is_empty() {
        return Err(DbError::Msg(format!("{} is empty", what)));
    }
    Ok(())
}

pub fn column_sql(c: &ColumnDef) -> String {
    let mut s = format!("{} {}", quote_ident(&c.name), c.data_type.trim());
    if let Some(cs) = &c.charset {
        if !cs.is_empty() {
            s.push_str(&format!(" CHARACTER SET {}", cs));
        }
    }
    if let Some(col) = &c.collation {
        if !col.is_empty() {
            s.push_str(&format!(" COLLATE {}", col));
        }
    }
    s.push_str(if c.nullable { " NULL" } else { " NOT NULL" });
    if let Some(d) = &c.default {
        {
            let upper = d.to_uppercase();
            let raw = upper == "NULL"
                || upper == "CURRENT_TIMESTAMP"
                || upper.starts_with("CURRENT_TIMESTAMP(")
                || upper == "CURRENT_DATE";
            s.push_str(&format!(
                " DEFAULT {}",
                if raw { d.clone() } else { quote_string(d) }
            ));
        }
    }
    if c.auto_increment {
        s.push_str(" AUTO_INCREMENT");
    }
    if !c.comment.is_empty() {
        s.push_str(&format!(" COMMENT {}", quote_string(&c.comment)));
    }
    s
}

pub fn index_clause(i: &IndexDef) -> String {
    let cols = i
        .columns
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");
    match i.kind {
        IndexKind::Primary => format!("PRIMARY KEY ({})", cols),
        IndexKind::Unique => format!("UNIQUE KEY {} ({})", quote_ident(&i.name), cols),
        IndexKind::Index => format!("KEY {} ({})", quote_ident(&i.name), cols),
        IndexKind::FullText => format!("FULLTEXT KEY {} ({})", quote_ident(&i.name), cols),
    }
}

pub fn fk_clause(f: &FkDef) -> String {
    let cols = f
        .columns
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");
    let refs = f
        .ref_columns
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");
    let mut s = format!(
        "CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
        quote_ident(&f.name),
        cols,
        quote_ident(&f.ref_table),
        refs
    );
    if !f.on_delete.is_empty() && f.on_delete != "NO ACTION" {
        s.push_str(&format!(" ON DELETE {}", f.on_delete));
    }
    if !f.on_update.is_empty() && f.on_update != "NO ACTION" {
        s.push_str(&format!(" ON UPDATE {}", f.on_update));
    }
    s
}

pub fn create_table_sql(d: &TableDesign) -> DbResult<String> {
    validate_ident(&d.name, "Table name")?;
    if d.columns.is_empty() {
        return Err(DbError::Msg("A table needs at least one column".into()));
    }
    let mut parts: Vec<String> = d.columns.iter().map(column_sql).collect();
    parts.extend(d.indexes.iter().map(index_clause));
    parts.extend(d.foreign_keys.iter().map(fk_clause));
    let mut sql = format!(
        "CREATE TABLE {} (\n  {}\n) ENGINE={}",
        qualify(&d.database, &d.name),
        parts.join(",\n  "),
        d.engine
    );
    if !d.charset.is_empty() {
        sql.push_str(&format!(" DEFAULT CHARSET={}", d.charset));
    }
    if !d.comment.is_empty() {
        sql.push_str(&format!(" COMMENT={}", quote_string(&d.comment)));
    }
    sql.push(';');
    Ok(sql)
}

/// Dua kolom dianggap sama bila definisinya sama tanpa peduli besar-kecil huruf
/// (MySQL 8 mengembalikan `column_type` dalam huruf kecil).
pub fn same_column(a: &ColumnDef, b: &ColumnDef) -> bool {
    column_sql(a).to_lowercase() == column_sql(b).to_lowercase()
}

/// Selisih desain saat ini dengan desain yang diinginkan, sebagai pernyataan ALTER.
pub fn alter_statements(current: &TableDesign, desired: &TableDesign) -> DbResult<Vec<String>> {
    let target = qualify(&desired.database, &desired.name);
    let mut clauses: Vec<String> = Vec::new();

    // B7: ganti nama kolom TIDAK ditebak. Rename dikirim eksplisit oleh UI
    // (desired.renames); tanpa itu, kolom yang hilang tetap DROP + ADD seperti biasa
    // tetapi UI wajib mengonfirmasi daftar kolom yang akan dihapus.
    let renamed_from: Vec<String> = desired.renames.iter().map(|r| r.from.clone()).collect();
    let renamed_to: Vec<String> = desired.renames.iter().map(|r| r.to.clone()).collect();
    for r in &desired.renames {
        if let Some(new_col) = desired.columns.iter().find(|c| c.name == r.to) {
            if current.columns.iter().any(|c| c.name == r.from) {
                clauses.push(format!(
                    "CHANGE COLUMN {} {}",
                    quote_ident(&r.from),
                    column_sql(new_col)
                ));
            }
        }
    }
    for c in &desired.columns {
        if renamed_to.contains(&c.name) {
            continue;
        }
        match current.columns.iter().find(|x| x.name == c.name) {
            None => clauses.push(format!("ADD COLUMN {}", column_sql(c))),
            Some(old) if !same_column(old, c) => {
                clauses.push(format!("MODIFY COLUMN {}", column_sql(c)))
            }
            _ => {}
        }
    }
    for old in &current.columns {
        if renamed_from.contains(&old.name) {
            continue;
        }
        if !desired.columns.iter().any(|c| c.name == old.name) {
            clauses.push(format!("DROP COLUMN {}", quote_ident(&old.name)));
        }
    }
    // Index yang otomatis dibuat MySQL saat menambah foreign key tidak perlu
    // ditambahkan terpisah (kalau ditambah, MySQL menolak dengan duplicate key).
    let fk_baru: Vec<&str> = desired
        .foreign_keys
        .iter()
        .filter(|fk| !current.foreign_keys.iter().any(|x| x.name == fk.name))
        .map(|fk| fk.name.as_str())
        .collect();
    for ix in &desired.indexes {
        if fk_baru.contains(&ix.name.as_str()) {
            continue;
        }
        if !current.indexes.iter().any(|x| x.name == ix.name) {
            clauses.push(format!("ADD {}", index_clause(ix)));
        }
    }
    for ix in &current.indexes {
        if !desired.indexes.iter().any(|x| x.name == ix.name) {
            match ix.kind {
                IndexKind::Primary => clauses.push("DROP PRIMARY KEY".to_string()),
                _ => clauses.push(format!("DROP INDEX {}", quote_ident(&ix.name))),
            }
        }
    }
    for fk in &desired.foreign_keys {
        if !current.foreign_keys.iter().any(|x| x.name == fk.name) {
            clauses.push(format!("ADD {}", fk_clause(fk)));
        }
    }
    for fk in &current.foreign_keys {
        if !desired.foreign_keys.iter().any(|x| x.name == fk.name) {
            clauses.push(format!("DROP FOREIGN KEY {}", quote_ident(&fk.name)));
        }
    }
    if clauses.is_empty() {
        return Ok(Vec::new());
    }
    Ok(vec![format!(
        "ALTER TABLE {} {};",
        target,
        clauses.join(", ")
    )])
}

pub async fn load_design(session: &Session, db: &str, table: &str) -> DbResult<TableDesign> {
    let cols = introspect::columns(session, db, table).await?;
    let idx = introspect::indexes(session, db, table).await?;
    let fks = introspect::foreign_keys(session, db, table).await?;
    let columns = cols
        .into_iter()
        .map(|c| ColumnDef {
            auto_increment: c.extra.to_uppercase().contains("AUTO_INCREMENT"),
            name: c.name,
            data_type: c.column_type,
            nullable: c.nullable,
            default: c.default,
            comment: c.comment,
            charset: c.charset,
            collation: c.collation,
        })
        .collect();
    let indexes = idx
        .into_iter()
        .map(|i| IndexDef {
            kind: if i.name == "PRIMARY" {
                IndexKind::Primary
            } else if i.unique {
                IndexKind::Unique
            } else if i.index_type.eq_ignore_ascii_case("FULLTEXT") {
                IndexKind::FullText
            } else {
                IndexKind::Index
            },
            name: i.name,
            columns: i.columns,
        })
        .collect();
    let foreign_keys = fks
        .into_iter()
        .map(|f| FkDef {
            name: f.name,
            columns: f.columns,
            ref_table: f.ref_table,
            ref_columns: f.ref_columns,
            on_update: f.on_update,
            on_delete: f.on_delete,
        })
        .collect();
    let info = session
        .fetch_admin(
            &format!(
                "SELECT ENGINE AS e, TABLE_COLLATION AS c, TABLE_COMMENT AS cm \
                 FROM information_schema.TABLES WHERE TABLE_SCHEMA = {} AND TABLE_NAME = {}",
                quote_string(db),
                quote_string(table)
            ),
            5,
        )
        .await?;
    let (engine, collation, comment) = info
        .rows
        .first()
        .map(|r| (r[0].to_display(), r[1].to_display(), r[2].to_display()))
        .unwrap_or_default();
    let charset = if collation.contains('_') {
        collation.split('_').next().unwrap_or("utf8mb4").to_string()
    } else {
        "utf8mb4".to_string()
    };
    Ok(TableDesign {
        database: db.to_string(),
        name: table.to_string(),
        columns,
        indexes,
        foreign_keys,
        engine: if engine.is_empty() {
            "InnoDB".into()
        } else {
            engine
        },
        charset,
        comment,
        renames: Vec::new(),
    })
}

/// SQL CREATE TABLE tanpa mengeksekusi apa pun (untuk pratinjau di UI).
pub fn preview_create_table(design: &TableDesign) -> DbResult<String> {
    create_table_sql(design)
}

/// Daftar ALTER TABLE tanpa mengeksekusi apa pun (untuk pratinjau di UI).
pub fn preview_alter(current: &TableDesign, desired: &TableDesign) -> DbResult<Vec<String>> {
    alter_statements(current, desired)
}

pub async fn create_table(session: &Session, design: &TableDesign) -> DbResult<String> {
    let sql = create_table_sql(design)?;
    crate::guard::enforce_read_only(&session.cfg, &sql)?;
    session.exec_admin(&sql).await?;
    Ok(sql)
}

pub async fn apply_alter(
    session: &Session,
    current: &TableDesign,
    desired: &TableDesign,
) -> DbResult<Vec<String>> {
    let stmts = alter_statements(current, desired)?;
    if stmts.is_empty() {
        return Ok(stmts);
    }
    crate::guard::enforce_read_only(&session.cfg, &stmts.join("\n"))?;
    for s in &stmts {
        session.exec_admin(s).await?;
    }
    Ok(stmts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn design() -> TableDesign {
        let mut d = TableDesign::blank("toko", "barang");
        d.columns.push({
            let mut c = ColumnDef::new("nama", "VARCHAR(100)");
            c.nullable = false;
            c.default = Some("tanpa nama".into());
            c.comment = "nama barang".into();
            c
        });
        d.indexes.push(IndexDef {
            name: "idx_nama".into(),
            columns: vec!["nama".into()],
            kind: IndexKind::Index,
        });
        d
    }

    #[test]
    fn create_sql_has_columns_and_indexes() {
        let sql = create_table_sql(&design()).unwrap();
        assert!(sql.contains("CREATE TABLE `toko`.`barang`"));
        assert!(sql.contains("`id` BIGINT NOT NULL AUTO_INCREMENT"));
        assert!(sql.contains("`nama` VARCHAR(100) NOT NULL DEFAULT 'tanpa nama'"));
        assert!(sql.contains("PRIMARY KEY (`id`)"));
        assert!(sql.contains("KEY `idx_nama` (`nama`)"));
        assert!(sql.ends_with(';'));
    }

    #[test]
    fn default_expression_not_quoted() {
        let mut c = ColumnDef::new("dibuat", "DATETIME");
        c.default = Some("CURRENT_TIMESTAMP".into());
        assert!(column_sql(&c).contains("DEFAULT CURRENT_TIMESTAMP"));
    }

    #[test]
    fn alter_detects_add_modify_drop() {
        let cur = design();
        let mut want = design();
        want.columns.push(ColumnDef::new("harga", "INT"));
        want.columns[1].data_type = "VARCHAR(200)".into();
        want.columns.retain(|c| c.name != "id" || true);
        let mut cur2 = cur.clone();
        cur2.columns.push(ColumnDef::new("usang", "INT"));
        let stmts = alter_statements(&cur2, &want).unwrap();
        let s = stmts.join("\n");
        assert!(s.contains("ADD COLUMN `harga` INT"));
        assert!(s.contains("MODIFY COLUMN `nama` VARCHAR(200)"));
        assert!(s.contains("DROP COLUMN `usang`"));
    }

    #[test]
    fn alter_no_change_is_empty() {
        let d = design();
        assert!(alter_statements(&d, &d).unwrap().is_empty());
    }

    #[test]
    fn fk_clause_has_rules() {
        let f = FkDef {
            name: "fk_b".into(),
            columns: vec!["barang_id".into()],
            ref_table: "barang".into(),
            ref_columns: vec!["id".into()],
            on_update: "CASCADE".into(),
            on_delete: "SET NULL".into(),
        };
        let s = fk_clause(&f);
        assert!(s.contains("ON DELETE SET NULL"));
        assert!(s.contains("ON UPDATE CASCADE"));
    }
}

#[cfg(test)]
mod ddl_release_tests {
    use super::*;

    fn base() -> TableDesign {
        let mut d = TableDesign::blank("toko", "barang");
        let mut c = ColumnDef::new("nama", "VARCHAR(100)");
        c.nullable = false;
        d.columns.push(c);
        d
    }

    #[test]
    fn default_kosong_tetap_ditulis() {
        let mut d = base();
        d.columns[0].default = Some(String::new());
        let sql = create_table_sql(&d).unwrap();
        assert!(sql.contains("DEFAULT ''"), "sql: {sql}");
    }

    #[test]
    fn default_null_tetap_ditulis() {
        let mut d = base();
        d.columns[0].nullable = true;
        d.columns[0].default = Some("NULL".into());
        let sql = create_table_sql(&d).unwrap();
        assert!(sql.contains("DEFAULT NULL"), "sql: {sql}");
    }

    #[test]
    fn ganti_nama_kolom_pakai_change_column() {
        let current = base();
        let mut desired = base();
        let old_name = desired.columns[0].name.clone();
        desired.columns[0].name = "nama_barang".into();
        desired.renames.push(ColumnRename {
            from: old_name,
            to: "nama_barang".into(),
        });
        let stmts = alter_statements(&current, &desired).unwrap();
        assert_eq!(stmts.len(), 1, "stmts: {stmts:?}");
        assert!(stmts[0].contains("CHANGE COLUMN"), "stmts: {stmts:?}");
        assert!(stmts[0].contains("nama_barang"));
        assert!(
            !stmts[0].contains("DROP COLUMN"),
            "isi kolom tidak boleh hilang"
        );
    }

    #[test]
    fn kolom_baru_dengan_tipe_beda_tetap_add_drop() {
        let current = base();
        let mut desired = base();
        desired.columns[0].name = "umur".into();
        desired.columns[0].data_type = "INT".into();
        let stmts = alter_statements(&current, &desired).unwrap();
        let joined = stmts.join("; ");
        assert!(joined.contains("DROP COLUMN"), "joined: {joined}");
        assert!(joined.contains("ADD COLUMN"), "joined: {joined}");
    }
}
