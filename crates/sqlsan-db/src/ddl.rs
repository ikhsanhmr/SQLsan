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

/// Collation bawaan desain tabel: ada di MySQL 8 dan MariaDB 10.11.
pub const DEFAULT_COLLATION: &str = "utf8mb4_unicode_ci";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TableDesign {
    pub database: String,
    pub name: String,
    pub columns: Vec<ColumnDef>,
    pub indexes: Vec<IndexDef>,
    pub foreign_keys: Vec<FkDef>,
    pub engine: String,
    pub charset: String,
    /// Collation tabel. Dipatok supaya skrip yang sama menghasilkan pembandingan
    /// teks yang sama di MySQL 8 dan MariaDB 10.11: bawaan kedua server berbeda
    /// (utf8mb4_0900_ai_ci vs utf8mb4_general_ci), dan perbedaan itu tidak
    /// terlihat sampai ORDER BY atau perbandingan teks memberi hasil berbeda.
    #[serde(default)]
    pub collation: String,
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
            // Collation yang ada di MySQL 8 maupun MariaDB 10.11, jadi tabel
            // yang dibuat di satu server berperilaku sama di server lain.
            collation: DEFAULT_COLLATION.into(),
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

/// Bentuk baku untuk default berupa waktu: `current_timestamp()` (MariaDB) dan
/// `CURRENT_TIMESTAMP` (MySQL) harus keluar sebagai satu bentuk yang diterima
/// kedua server.
fn baku_waktu(d: &str) -> String {
    let upper = d.trim().to_uppercase();
    if upper == "CURRENT_TIMESTAMP()" {
        return "CURRENT_TIMESTAMP".to_string();
    }
    if upper == "CURRENT_DATE()" {
        return "CURRENT_DATE".to_string();
    }
    if upper.starts_with("CURRENT_TIMESTAMP(")
        || upper == "CURRENT_TIMESTAMP"
        || upper == "CURRENT_DATE"
    {
        return upper;
    }
    d.to_string()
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
                if raw { baku_waktu(d) } else { quote_string(d) }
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

/// Whitelist nilai yang ditempel mentah ke DDL. Dialog konfirmasi bukan pengganti
/// validasi: tanpa ini, "INT); DROP TABLE x; --" di kolom tipe akan dieksekusi.
fn valid_ident(v: &str) -> bool {
    !v.is_empty() && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn valid_data_type(v: &str) -> bool {
    if v.is_empty() || v.len() > 64 {
        return false;
    }
    let mut body = v.trim().to_string();
    for suffix in [" UNSIGNED ZEROFILL", " UNSIGNED", " ZEROFILL"] {
        if body.to_uppercase().ends_with(suffix) {
            let cut = body.len() - suffix.len();
            body = body[..cut].trim().to_string();
            break;
        }
    }
    let (name, args) = match body.find('(') {
        Some(i) => {
            if !body.ends_with(')') {
                return false;
            }
            (
                body[..i].trim().to_string(),
                Some(body[i + 1..body.len() - 1].to_string()),
            )
        }
        None => (body.trim().to_string(), None),
    };
    if !valid_ident(&name) {
        return false;
    }
    if let Some(a) = args {
        // ENUM/SET membawa daftar nilai berkutip di dalam tanda kurung. Tanpa
        // cabang ini, kolom ENUM apa pun membuat penyusunan DDL gagal - termasuk
        // sinkronisasi schema yang seharusnya bisa dijalankan.
        if name.eq_ignore_ascii_case("enum") || name.eq_ignore_ascii_case("set") {
            return valid_value_list(&a);
        }
        if a.is_empty()
            || !a
                .chars()
                .all(|c| c.is_ascii_digit() || c == ',' || c == ' ')
        {
            return false;
        }
    }
    true
}

/// Daftar nilai ENUM/SET: `'a','b'` dengan isi tanpa kutip, garis miring
/// terbalik, atau karakter kontrol. Nilai ini ditempel ke DDL, jadi isinya
/// dibatasi ketat.
fn valid_value_list(a: &str) -> bool {
    let mut sisa = a.trim();
    if sisa.is_empty() {
        return false;
    }
    let mut jumlah = 0usize;
    while let Some(rest) = sisa.strip_prefix('\'') {
        let Some(end) = rest.find('\'') else {
            return false;
        };
        let isi = &rest[..end];
        if isi.len() > 255
            || isi
                .chars()
                .any(|c| c == '\\' || c == '\'' || c.is_control())
        {
            return false;
        }
        jumlah += 1;
        sisa = rest[end + 1..].trim_start();
        if sisa.is_empty() {
            return jumlah > 0;
        }
        let Some(rest2) = sisa.strip_prefix(',') else {
            return false;
        };
        sisa = rest2.trim_start();
    }
    false
}

fn valid_default(v: &str) -> bool {
    let t = v.trim();
    let upper = t.to_uppercase();
    // Nilai biasa akan DIKUTIP oleh column_sql (quote_string), jadi aman.
    let raw_candidate =
        upper == "NULL" || upper == "CURRENT_DATE" || upper.starts_with("CURRENT_TIMESTAMP");
    if !raw_candidate {
        return true;
    }
    // Nilai yang ditempel mentah harus cocok pola ketat.
    if upper == "NULL" || upper == "CURRENT_DATE" || upper == "CURRENT_TIMESTAMP" {
        return true;
    }
    if let Some(rest) = upper.strip_prefix("CURRENT_TIMESTAMP(") {
        let digits = rest.trim_end_matches(')');
        // MariaDB menulis CURRENT_TIMESTAMP() tanpa digit; MySQL menulis
        // CURRENT_TIMESTAMP. Keduanya sah dan sama artinya.
        return rest.ends_with(')') && digits.chars().all(|c| c.is_ascii_digit());
    }
    false
}

const FK_ACTIONS: [&str; 5] = [
    "CASCADE",
    "SET NULL",
    "RESTRICT",
    "NO ACTION",
    "SET DEFAULT",
];

/// Validasi seluruh desain sebelum DDL disusun.
pub fn validate_design(design: &TableDesign) -> DbResult<()> {
    if !valid_ident(&design.name) {
        return Err(DbError::Msg(format!(
            "invalid table name {:?}: letters, digits and underscore only",
            design.name
        )));
    }
    if !design.engine.is_empty() && !valid_ident(&design.engine) {
        return Err(DbError::Msg(format!("invalid engine {:?}", design.engine)));
    }
    if !design.collation.is_empty() && !valid_ident(&design.collation) {
        return Err(DbError::Msg(format!(
            "invalid collation {:?}",
            design.collation
        )));
    }
    if !design.charset.is_empty() && !valid_ident(&design.charset) {
        return Err(DbError::Msg(format!(
            "invalid charset {:?}",
            design.charset
        )));
    }
    for c in &design.columns {
        if !valid_ident(&c.name) {
            return Err(DbError::Msg(format!(
                "invalid column name {:?}: letters, digits and underscore only",
                c.name
            )));
        }
        if !valid_data_type(&c.data_type) {
            return Err(DbError::Msg(format!(
                "invalid data type {:?} for column {:?}",
                c.data_type, c.name
            )));
        }
        if let Some(d) = &c.default {
            if !valid_default(d) {
                return Err(DbError::Msg(format!(
                    "invalid default {:?} for column {:?}: use a quoted literal, NULL, or CURRENT_TIMESTAMP[(n)]",
                    d, c.name
                )));
            }
        }
        if let Some(cs) = &c.charset {
            if !cs.is_empty() && !valid_ident(cs) {
                return Err(DbError::Msg(format!("invalid charset {:?}", cs)));
            }
        }
        if let Some(col) = &c.collation {
            if !col.is_empty() && !valid_ident(col) {
                return Err(DbError::Msg(format!("invalid collation {:?}", col)));
            }
        }
    }
    for fk in &design.foreign_keys {
        for action in [&fk.on_delete, &fk.on_update] {
            if action.trim().is_empty() {
                continue;
            }
            if !FK_ACTIONS.contains(&action.trim().to_uppercase().as_str()) {
                return Err(DbError::Msg(format!(
                    "invalid foreign key action {:?}: use CASCADE, SET NULL, RESTRICT, NO ACTION or SET DEFAULT",
                    action
                )));
            }
        }
    }
    Ok(())
}

pub fn create_table_sql(d: &TableDesign) -> DbResult<String> {
    validate_design(d)?;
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
    if !d.collation.is_empty() {
        // Ditulis eksplisit, bukan diwarisi: skrip ini harus menghasilkan tabel
        // yang sama di server mana pun ia dijalankan.
        sql.push_str(&format!(" COLLATE={}", d.collation));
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
    validate_design(desired)?;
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
    let mut statements: Vec<String> = Vec::new();
    if !clauses.is_empty() {
        statements.push(format!("ALTER TABLE {} {};", target, clauses.join(", ")));
    }
    // Collation tabel yang berbeda ditampilkan sebagai pernyataan sendiri, bukan
    // diubah diam-diam: pengguna melihatnya di pratinjau skrip dan memutuskan.
    if !desired.collation.is_empty() && desired.collation != current.collation {
        statements.push(format!(
            "ALTER TABLE {} COLLATE {};",
            target, desired.collation
        ));
    }
    Ok(statements)
}

/// Buang lebar tampilan integer: `int(11)` -> `int`, `bigint(20)` -> `bigint`.
/// Hanya angka di dalam kurung yang dibuang; `decimal(12,2)` tidak disentuh.
fn tanpa_lebar_integer(t: &str) -> String {
    let lower = t.trim().to_lowercase();
    let dasar = lower.split(['(', ' ']).next().unwrap_or("");
    let integer = matches!(
        dasar,
        "tinyint" | "smallint" | "mediumint" | "int" | "integer" | "bigint" | "year"
    );
    if !integer {
        return t.trim().to_string();
    }
    match (lower.find('('), lower.find(')')) {
        (Some(a), Some(b)) if b > a => {
            let isi = &lower[a + 1..b];
            if !isi.is_empty() && isi.chars().all(|c| c.is_ascii_digit()) {
                let mut out = String::new();
                out.push_str(&lower[..a]);
                out.push_str(lower[b + 1..].trim_end());
                return out.trim().to_string();
            }
            t.trim().to_string()
        }
        _ => t.trim().to_string(),
    }
}

/// Bentuk baku sebuah default supaya dua server yang menuliskannya berbeda
/// tidak terlihat sebagai perubahan: `NULL` = tanpa default, kutip luar dibuang
/// (MySQL 8 menulis default ENUM tanpa kutip, MariaDB dengan kutip), dan
/// `current_timestamp()` disamakan dengan `CURRENT_TIMESTAMP`.
fn baku_default(d: Option<&str>) -> Option<String> {
    let d = d?.trim();
    if d.is_empty() || d.eq_ignore_ascii_case("NULL") {
        return None;
    }
    let tanpa_kutip = if d.len() >= 2 && d.starts_with('\'') && d.ends_with('\'') {
        &d[1..d.len() - 1]
    } else {
        d
    };
    let upper = tanpa_kutip.trim().to_uppercase();
    if upper == "CURRENT_TIMESTAMP()" {
        return Some("CURRENT_TIMESTAMP".to_string());
    }
    if upper == "CURRENT_DATE()" {
        return Some("CURRENT_DATE".to_string());
    }
    Some(tanpa_kutip.trim().to_string())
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
            // MySQL 8 tidak lagi menulis lebar tampilan integer (`int`),
            // MariaDB masih (`int(11)`). Keduanya tipe yang sama; menyimpannya
            // apa adanya membuat sinkronisasi MariaDB -> MySQL 8 mengubah kolom
            // yang sebenarnya tidak berbeda.
            data_type: tanpa_lebar_integer(&c.column_type),
            nullable: c.nullable,
            default: baku_default(c.default.as_deref()),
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
        collation,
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

#[cfg(test)]
mod ddl_validation_tests {
    use super::*;

    fn base() -> TableDesign {
        TableDesign::blank("toko", "barang")
    }

    #[test]
    fn tipe_dengan_injeksi_ditolak() {
        let mut d = base();
        d.columns
            .push(ColumnDef::new("x", "INT); DROP TABLE pelanggan; --"));
        assert!(validate_design(&d).is_err());
    }

    #[test]
    fn tipe_wajar_diterima() {
        for t in [
            "INT",
            "VARCHAR(120)",
            "DECIMAL(12,2)",
            "BIGINT UNSIGNED",
            "TEXT",
            "DATETIME(3)",
        ] {
            let mut d = base();
            d.columns.push(ColumnDef::new("x", t));
            assert!(validate_design(&d).is_ok(), "harus diterima: {t}");
        }
    }

    #[test]
    fn desain_baru_memakai_collation_portabel() {
        let d = TableDesign::blank("toko", "barang");
        assert_eq!(d.charset, "utf8mb4");
        assert_eq!(d.collation, DEFAULT_COLLATION);
        let sql = create_table_sql(&d).unwrap();
        // Ditulis eksplisit di skrip: tidak diwarisi dari server.
        assert!(
            sql.contains("DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"),
            "sql: {sql}"
        );
    }

    #[test]
    fn collation_yang_tidak_sah_ditolak_sebelum_dikirim() {
        let mut d = TableDesign::blank("toko", "barang");
        d.collation = "utf8mb4_unicode_ci; DROP TABLE x".into();
        let err = create_table_sql(&d).unwrap_err().to_string();
        assert!(err.contains("invalid collation"), "err: {err}");
    }

    #[test]
    fn collation_tabel_yang_berbeda_muncul_di_pratinjau_alter() {
        let current = TableDesign::blank("toko", "barang");
        let mut desired = current.clone();
        desired.collation = "utf8mb4_general_ci".into();
        let stmts = alter_statements(&current, &desired).unwrap();
        assert_eq!(
            stmts,
            vec!["ALTER TABLE `toko`.`barang` COLLATE utf8mb4_general_ci;".to_string()]
        );
        // Collation yang sama tidak menghasilkan pernyataan apa pun.
        assert!(alter_statements(&current, &current).unwrap().is_empty());
    }

    #[test]
    fn engine_dan_charset_divalidasi() {
        let mut d = base();
        d.engine = "InnoDB; DROP TABLE x".into();
        assert!(validate_design(&d).is_err());
        let mut d2 = base();
        d2.charset = "utf8mb4'--".into();
        assert!(validate_design(&d2).is_err());
        let mut d3 = base();
        d3.charset = "utf8mb4".into();
        d3.engine = "InnoDB".into();
        assert!(validate_design(&d3).is_ok());
    }

    #[test]
    fn aksi_foreign_key_dibatasi() {
        let mut d = base();
        d.foreign_keys.push(FkDef {
            name: "fk".into(),
            columns: vec!["x".into()],
            ref_table: "lain".into(),
            ref_columns: vec!["id".into()],
            on_delete: "CASCADE); DROP TABLE x; --".into(),
            on_update: "CASCADE".into(),
        });
        assert!(validate_design(&d).is_err());
        d.foreign_keys[0].on_delete = "SET NULL".into();
        assert!(validate_design(&d).is_ok());
    }

    #[test]
    fn default_berbahaya_selalu_dikutip() {
        // Nilai biasa dikutip oleh column_sql, jadi tidak bisa keluar dari literal.
        let mut d = base();
        d.columns.push(ColumnDef::new("x", "VARCHAR(50)"));
        d.columns.last_mut().unwrap().default = Some("1; DROP TABLE x".into());
        assert!(validate_design(&d).is_ok());
        let sql = create_table_sql(&d).unwrap();
        assert!(sql.contains("DEFAULT '1; DROP TABLE x'"), "sql: {sql}");
        assert!(
            !sql.contains("; DROP TABLE x;"),
            "tidak boleh jadi pernyataan sendiri: {sql}"
        );
    }

    #[test]
    fn default_timestamp_pola_ketat() {
        let mut d = base();
        d.columns.push(ColumnDef::new("x", "TIMESTAMP"));
        d.columns.last_mut().unwrap().default = Some("CURRENT_TIMESTAMP(6)".into());
        assert!(validate_design(&d).is_ok());
        d.columns.last_mut().unwrap().default = Some("CURRENT_TIMESTAMP(6); DROP TABLE x".into());
        assert!(validate_design(&d).is_err());
    }

    #[test]
    fn kolom_enum_dan_set_lolos_validasi_dengan_daftar_nilai_berkutip() {
        // Tanpa cabang ini, tabel ber-ENUM tidak bisa disinkronkan sama sekali:
        // load_design membaca column_type apa adanya lalu validasi menolaknya.
        assert!(valid_data_type("enum('baru','lunas')"));
        assert!(valid_data_type("set('a','b','c')"));
        assert!(valid_data_type("ENUM('x')"));
        // Isi nilai tetap dibatasi: tidak boleh membawa kutip penutup atau
        // karakter kontrol yang bisa keluar dari DDL.
        assert!(!valid_data_type("enum('a','b"));
        assert!(!valid_data_type("enum('a\\'; DROP TABLE x; --')"));
        assert!(!valid_data_type("enum()"));
        assert!(!valid_data_type("enum(a,b)"));
    }

    #[test]
    fn default_current_timestamp_tanpa_digit_diterima() {
        // MariaDB menulis CURRENT_TIMESTAMP() tanpa digit.
        assert!(valid_default("current_timestamp()"));
        assert!(valid_default("CURRENT_TIMESTAMP"));
        assert!(valid_default("CURRENT_TIMESTAMP(6)"));
        assert!(!valid_default("CURRENT_TIMESTAMP(abc)"));
        assert!(!valid_default("CURRENT_TIMESTAMP() DROP TABLE x"));
    }

    #[test]
    fn bentuk_default_waktu_disamakan_saat_ddl_disusun() {
        assert_eq!(baku_waktu("current_timestamp()"), "CURRENT_TIMESTAMP");
        assert_eq!(baku_waktu("CURRENT_TIMESTAMP"), "CURRENT_TIMESTAMP");
        assert_eq!(baku_waktu("current_timestamp(6)"), "CURRENT_TIMESTAMP(6)");
        assert_eq!(baku_waktu("current_date()"), "CURRENT_DATE");
    }

    #[test]
    fn lebar_tampilan_integer_dibuang_dari_desain() {
        assert_eq!(tanpa_lebar_integer("int(11)"), "int");
        assert_eq!(
            tanpa_lebar_integer("bigint(20) unsigned"),
            "bigint unsigned"
        );
        assert_eq!(tanpa_lebar_integer("decimal(12,2)"), "decimal(12,2)");
        assert_eq!(tanpa_lebar_integer("varchar(120)"), "varchar(120)");
        assert_eq!(tanpa_lebar_integer("enum('a','b')"), "enum('a','b')");
    }

    #[test]
    fn default_dibakukan_saat_desain_dibaca() {
        assert_eq!(baku_default(Some("NULL")), None);
        assert_eq!(baku_default(None), None);
        assert_eq!(baku_default(Some("'baru'")), Some("baru".to_string()));
        assert_eq!(
            baku_default(Some("current_timestamp()")),
            Some("CURRENT_TIMESTAMP".to_string())
        );
        assert_eq!(baku_default(Some("0")), Some("0".to_string()));
    }
}
