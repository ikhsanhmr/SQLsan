//! Bandingkan dan sinkronkan schema serta data antar dua server.
//! Semua sinkronisasi menghasilkan script dulu; tidak ada eksekusi otomatis.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::ddl;
use crate::error::{DbError, DbResult};
use crate::introspect::{self, ColumnInfo, ForeignKeyInfo, IndexInfo};
use crate::session::Session;
use crate::sqltext::{qualify, quote_ident};
use crate::value::Cell;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TableSchema {
    pub name: String,
    pub create_sql: String,
    pub columns: Vec<ColumnInfo>,
    pub indexes: Vec<IndexInfo>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
}

pub async fn table_schema(session: &Session, db: &str, table: &str) -> DbResult<TableSchema> {
    Ok(TableSchema {
        name: table.to_string(),
        create_sql: introspect::create_statement(session, db, table).await?,
        columns: introspect::columns(session, db, table).await?,
        indexes: introspect::indexes(session, db, table).await?,
        foreign_keys: introspect::foreign_keys(session, db, table).await?,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TableDiff {
    pub table: String,
    pub only_in_source: bool,
    pub only_in_target: bool,
    pub column_changes: Vec<String>,
    pub index_changes: Vec<String>,
    pub fk_changes: Vec<String>,
}

impl TableDiff {
    pub fn has_changes(&self) -> bool {
        self.only_in_source
            || self.only_in_target
            || !self.column_changes.is_empty()
            || !self.index_changes.is_empty()
            || !self.fk_changes.is_empty()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SchemaDiff {
    pub source_db: String,
    pub target_db: String,
    pub tables: Vec<TableDiff>,
}

impl SchemaDiff {
    pub fn changed_tables(&self) -> Vec<&TableDiff> {
        self.tables.iter().filter(|t| t.has_changes()).collect()
    }
}

pub async fn compare_schema(
    src: &Session,
    src_db: &str,
    dst: &Session,
    dst_db: &str,
) -> DbResult<SchemaDiff> {
    let a = introspect::list_tables(src, src_db).await?;
    let b = introspect::list_tables(dst, dst_db).await?;
    let mut out = Vec::new();
    for t in &a {
        if t.kind != introspect::ObjectKind::Table {
            continue;
        }
        if !b.iter().any(|x| x.name == t.name) {
            out.push(TableDiff {
                table: t.name.clone(),
                only_in_source: true,
                only_in_target: false,
                column_changes: Vec::new(),
                index_changes: Vec::new(),
                fk_changes: Vec::new(),
            });
        } else {
            let sa = table_schema(src, src_db, &t.name).await?;
            let sb = table_schema(dst, dst_db, &t.name).await?;
            out.push(diff_table(&sa, &sb));
        }
    }
    for t in &b {
        if t.kind != introspect::ObjectKind::Table {
            continue;
        }
        if !a.iter().any(|x| x.name == t.name) {
            out.push(TableDiff {
                table: t.name.clone(),
                only_in_source: false,
                only_in_target: true,
                column_changes: Vec::new(),
                index_changes: Vec::new(),
                fk_changes: Vec::new(),
            });
        }
    }
    Ok(SchemaDiff {
        source_db: src_db.to_string(),
        target_db: dst_db.to_string(),
        tables: out,
    })
}

/// Tipe tanpa lebar tampilan integer: `int(11)` dan `int` adalah tipe yang sama.
fn norm_type(t: &str) -> String {
    let lower = t.trim().to_lowercase();
    let dasar = lower.split(['(', ' ']).next().unwrap_or("");
    let integer = matches!(
        dasar,
        "tinyint" | "smallint" | "mediumint" | "int" | "integer" | "bigint" | "year"
    );
    if !integer {
        return lower;
    }
    match (lower.find('('), lower.find(')')) {
        (Some(a), Some(b)) if b > a => {
            let isi = &lower[a + 1..b];
            if !isi.is_empty() && isi.chars().all(|c| c.is_ascii_digit()) {
                let mut out = String::from(&lower[..a]);
                out.push_str(lower[b + 1..].trim_end());
                return out.trim().to_string();
            }
            lower
        }
        _ => lower,
    }
}

/// Bentuk baku default untuk perbandingan: `NULL` = tanpa default, kutip luar
/// dibuang, `current_timestamp()` = `current_timestamp`.
fn norm_default(d: Option<&str>) -> String {
    let Some(d) = d else {
        return "<no default>".into();
    };
    let t = d.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("NULL") {
        return "<no default>".into();
    }
    let tanpa = if t.len() >= 2 && t.starts_with('\'') && t.ends_with('\'') {
        &t[1..t.len() - 1]
    } else {
        t
    };
    let lower = tanpa.trim().to_lowercase();
    if lower == "current_timestamp()" {
        return "current_timestamp".into();
    }
    if lower == "current_date()" {
        return "current_date".into();
    }
    lower
}

/// `extra` dibandingkan tanpa penanda yang hanya berarti "default ini dihasilkan
/// server" dan tanpa urutan yang tidak bermakna.
fn norm_extra(e: &str) -> String {
    // `current_timestamp()` (MariaDB) dan `current_timestamp` (MySQL 8) pada
    // ON UPDATE adalah hal yang sama.
    let lower = e
        .to_lowercase()
        .replace("current_timestamp()", "current_timestamp");
    let mut kata: Vec<String> = lower
        .split_whitespace()
        .filter(|k| *k != "default_generated")
        .map(|k| k.to_string())
        .collect();
    kata.sort();
    kata.join(" ")
}

fn col_signature(c: &ColumnInfo) -> String {
    // Charset dan collation ikut dibandingkan: dua kolom VARCHAR dengan tipe sama
    // tetapi collation berbeda membandingkan dan mengurutkan teks secara berbeda,
    // dan dulu perbedaan itu tidak terlihat sama sekali di hasil banding.
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}",
        c.name,
        norm_type(&c.column_type),
        c.nullable,
        norm_default(c.default.as_deref()),
        norm_extra(&c.extra),
        c.comment,
        c.charset.clone().unwrap_or_else(|| "<no charset>".into()),
        c.collation
            .clone()
            .unwrap_or_else(|| "<no collation>".into())
    )
}

fn idx_signature(i: &IndexInfo) -> String {
    format!(
        "{}|{}|{}|{}",
        i.name,
        i.unique,
        i.columns.join(","),
        i.index_type
    )
}

/// `NO ACTION` dan `RESTRICT` adalah aturan yang sama di InnoDB: MariaDB
/// menulis yang satu, MySQL 8 yang lain untuk FK yang identik. Menyamakannya
/// bukan menyembunyikan perbedaan, karena perilakunya memang sama.
fn norm_action(a: &str) -> String {
    let t = a.trim().to_uppercase();
    if t == "NO ACTION" {
        "RESTRICT".into()
    } else {
        t
    }
}

fn fk_signature(f: &ForeignKeyInfo) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}",
        f.name,
        f.columns.join(","),
        f.ref_table,
        f.ref_columns.join(","),
        norm_action(&f.on_update),
        norm_action(&f.on_delete)
    )
}

fn diff_table(a: &TableSchema, b: &TableSchema) -> TableDiff {
    let mut cols = Vec::new();
    for c in &a.columns {
        match b.columns.iter().find(|x| x.name == c.name) {
            None => cols.push(format!("column {} exists only in source", c.name)),
            Some(o) if col_signature(o) != col_signature(c) => cols.push(format!(
                "column {} differs: source [{}], target [{}]",
                c.name,
                col_signature(c),
                col_signature(o)
            )),
            _ => {}
        }
    }
    for c in &b.columns {
        if !a.columns.iter().any(|x| x.name == c.name) {
            cols.push(format!("column {} exists only in target", c.name));
        }
    }
    let mut idx = Vec::new();
    for i in &a.indexes {
        match b.indexes.iter().find(|x| x.name == i.name) {
            None => idx.push(format!("index {} exists only in source", i.name)),
            Some(o) if idx_signature(o) != idx_signature(i) => {
                idx.push(format!("index {} differs", i.name))
            }
            _ => {}
        }
    }
    for i in &b.indexes {
        if !a.indexes.iter().any(|x| x.name == i.name) {
            idx.push(format!("index {} exists only in target", i.name));
        }
    }
    let mut fks = Vec::new();
    for f in &a.foreign_keys {
        match b.foreign_keys.iter().find(|x| x.name == f.name) {
            None => fks.push(format!("foreign key {} exists only in source", f.name)),
            Some(o) if fk_signature(o) != fk_signature(f) => {
                fks.push(format!("foreign key {} differs", f.name))
            }
            _ => {}
        }
    }
    for f in &b.foreign_keys {
        if !a.foreign_keys.iter().any(|x| x.name == f.name) {
            fks.push(format!("foreign key {} exists only in target", f.name));
        }
    }
    TableDiff {
        table: a.name.clone(),
        only_in_source: false,
        only_in_target: false,
        column_changes: cols,
        index_changes: idx,
        fk_changes: fks,
    }
}

/// Risiko satu pernyataan DDL terhadap data yang sudah ada.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeRisk {
    /// Tidak menghilangkan data dan tidak menggagalkan diri sendiri di tabel
    /// yang sudah berisi baris.
    Safe,
    /// Bisa menghilangkan data, memotong nilai, atau gagal di tengah jalan.
    /// Setiap perubahan yang meragukan masuk ke sini: lebih baik pengguna
    /// memeriksa satu pernyataan aman yang ditandai, daripada kehilangan data
    /// karena satu pernyataan berbahaya dianggap aman.
    Destructive,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ClassifiedStatement {
    pub sql: String,
    pub risk: ChangeRisk,
    pub reason: String,
}

/// Ambil nama objek yang mengikuti sebuah kata kunci, untuk menyebutkannya di
/// peringatan: "changes column `nama` (MODIFY)" jauh lebih berguna daripada
/// "pernyataan ini merusak".
///
/// Nama diambil dari teks ASLI, bukan dari salinan huruf besar: peringatan yang
/// menyebut `B` padahal kolomnya `b` menyesatkan, dan nama tabel bisa peka huruf
/// besar-kecil di Linux.
fn objek_sesudah(asal: &str, kata: &[&str]) -> Option<String> {
    let toks: Vec<&str> = asal
        .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
        .filter(|t| !t.is_empty())
        .collect();
    let mut i = 0;
    while i + kata.len() < toks.len() {
        let cocok = kata
            .iter()
            .enumerate()
            .all(|(n, k)| toks[i + n].eq_ignore_ascii_case(k));
        if cocok {
            let mut j = i + kata.len();
            // Lewati kata penghubung yang bukan nama objek.
            while j < toks.len()
                && (toks[j].eq_ignore_ascii_case("IF")
                    || toks[j].eq_ignore_ascii_case("EXISTS")
                    || toks[j].eq_ignore_ascii_case("TABLE"))
            {
                j += 1;
            }
            if j < toks.len() {
                let nama = toks[j].trim_matches('`').trim();
                if !nama.is_empty() {
                    return Some(nama.to_string());
                }
            }
            return None;
        }
        i += 1;
    }
    None
}

fn sebut(kata: &str, objek: Option<String>) -> String {
    match objek {
        Some(o) => format!("{kata} `{o}`"),
        None => kata.to_string(),
    }
}

/// Pisahkan pernyataan script menjadi aman dan merusak, dengan alasan yang bisa
/// dibaca pengguna. Pernyataan komentar (`-- ...`) dan pengaturan sesi dilewati.
pub fn classify_statements(script: &str) -> Vec<ClassifiedStatement> {
    let mut out = Vec::new();
    for stmt in crate::sqltext::split_statements(script) {
        let t = stmt.trim();
        if t.is_empty() || t.starts_with("--") {
            continue;
        }
        // Pengaturan sesi (SET FOREIGN_KEY_CHECKS) bukan perubahan schema; ia
        // ditulis tetap di kepala dan ekor script oleh group_by_risk.
        let atas = t.to_uppercase();
        if atas.starts_with("SET ") {
            continue;
        }
        // Klausa yang membuat pernyataan ini dinilai merusak, disebut namanya
        // supaya pengguna tidak perlu menebak dari lima klausa mana yang
        // berbahaya. Urutan pemeriksaan menentukan klausa mana yang disebut
        // lebih dulu; satu pernyataan bisa memuat beberapa klausa berisiko.
        let mut alasan: Vec<String> = Vec::new();
        if atas.contains("DROP TABLE") {
            alasan.push(format!(
                "{} - the table and every row in it are removed",
                sebut("drops table", objek_sesudah(t, &["DROP", "TABLE"]))
            ));
        }
        if atas.contains("TRUNCATE") {
            alasan.push(format!(
                "{} - every row is removed",
                sebut("truncates table", objek_sesudah(t, &["TRUNCATE"]))
            ));
        }
        if atas.contains("DROP COLUMN") {
            alasan.push(format!(
                "{} - the column and every value in it are removed",
                sebut("drops column", objek_sesudah(t, &["DROP", "COLUMN"]))
            ));
        }
        if atas.contains("MODIFY") {
            alasan.push(format!(
                "{} (MODIFY) - narrowing the type can cut values, so check the rows first",
                sebut("changes column", objek_sesudah(t, &["MODIFY"]))
            ));
        }
        if atas.contains(" CHANGE ") {
            alasan.push(format!(
                "{} (CHANGE) - renaming or redefining a column can lose the old definition",
                sebut("changes column", objek_sesudah(t, &["CHANGE"]))
            ));
        }
        if atas.contains("ADD COLUMN") && atas.contains("NOT NULL") && !atas.contains("DEFAULT") {
            alasan.push(format!(
                "{} - adding a NOT NULL column without a default fails on a table that already has rows",
                sebut("adds column", objek_sesudah(t, &["ADD", "COLUMN"]))
            ));
        }
        let (risk, reason) = if alasan.is_empty() {
            (
                ChangeRisk::Safe,
                "adds a column, index or constraint without removing data".to_string(),
            )
        } else {
            (ChangeRisk::Destructive, alasan.join("; "))
        };
        out.push(ClassifiedStatement {
            sql: t.to_string(),
            risk,
            reason,
        });
    }
    out
}

/// Susun ulang script: pernyataan aman lebih dulu, pernyataan merusak di bagian
/// akhir dengan peringatan yang menyebut akibatnya. Urutan isi tidak berubah di
/// dalam masing-masing kelompok, karena urutan DDL bisa berarti (indeks sebelum
/// foreign key, dan seterusnya).
pub fn group_by_risk(script: &str) -> String {
    let semua = classify_statements(script);
    let aman: Vec<&ClassifiedStatement> = semua
        .iter()
        .filter(|s| s.risk == ChangeRisk::Safe)
        .collect();
    let rusak: Vec<&ClassifiedStatement> = semua
        .iter()
        .filter(|s| s.risk == ChangeRisk::Destructive)
        .collect();
    let mut out = String::from(
        "-- SQLsan schema sync script\n-- Shown first; nothing runs automatically.\nSET FOREIGN_KEY_CHECKS=0;\n",
    );
    if !aman.is_empty() {
        out.push_str("\n-- Safe changes (no row data is removed)\n");
        for s in &aman {
            out.push_str(&s.sql);
            out.push(';');
            out.push('\n');
        }
    }
    if !rusak.is_empty() {
        out.push_str(&format!(
            "\n-- {} CHANGE(S) THAT CAN LOSE DATA OR FAIL - read each line before running\n",
            rusak.len()
        ));
        for s in &rusak {
            out.push_str(&format!("--   {}\n", s.reason));
            out.push_str(&s.sql);
            out.push(';');
            out.push('\n');
        }
    }
    out.push_str("\nSET FOREIGN_KEY_CHECKS=1;\n");
    out
}

/// Script sinkronisasi schema: target disesuaikan ke sumber.
pub async fn schema_sync_script(
    src: &Session,
    dst: &Session,
    diff: &SchemaDiff,
) -> DbResult<String> {
    let mut lines: Vec<String> = Vec::new();
    lines.push("-- SQLsan schema sync script".into());
    lines.push("-- Shown first; nothing runs automatically.".into());
    for t in diff.changed_tables() {
        if t.only_in_source {
            let ddl_sql = introspect::create_statement(src, &diff.source_db, &t.table).await?;
            let renamed = rename_table_in_ddl(&ddl_sql, &t.table, &diff.target_db);
            lines.push(format!(
                "\n-- table {} does not exist in target yet",
                t.table
            ));
            lines.push(format!("{};", renamed.trim_end_matches(';')));
        } else if t.only_in_target {
            lines.push(format!(
                "\n-- table {} is missing in source; this DROP removes target data",
                t.table
            ));
            lines.push(format!(
                "DROP TABLE {};",
                qualify(&diff.target_db, &t.table)
            ));
        } else {
            // Tabel yang desainnya tidak terbaca TIDAK boleh hilang diam-diam dari
            // skrip: pengguna akan mengira sinkronisasi sudah lengkap.
            let desired = match ddl::load_design(src, &diff.source_db, &t.table).await {
                Ok(d) => d,
                Err(e) => {
                    lines.push(tabel_dilewati(&t.table, &diff.source_db, &e.to_string()));
                    continue;
                }
            };
            let cur = match ddl::load_design(dst, &diff.target_db, &t.table).await {
                Ok(d) => d,
                Err(e) => {
                    lines.push(tabel_dilewati(&t.table, &diff.target_db, &e.to_string()));
                    continue;
                }
            };
            let mut want = desired.clone();
            want.database = diff.target_db.clone();
            let stmts = ddl::alter_statements(&cur, &want)?;
            if !stmts.is_empty() {
                lines.push(format!(
                    "\n-- table {}: column/index/fk differences",
                    t.table
                ));
                // Perubahan tipe kolom bisa memotong atau mengubah data (mis.
                // VARCHAR -> INT). MySQL menjalankannya tanpa bertanya, jadi
                // peringatannya ditaruh tepat di atas pernyataannya.
                for st in &stmts {
                    if let Some(kolom) = kolom_modify(st) {
                        lines.push(format!(
                            "-- changes the definition of column {kolom}: existing values are converted and may be cut, so check the rows before running this statement"
                        ));
                    }
                    lines.push(st.clone());
                }
            }
        }
    }
    // Script selalu disusun ulang: perubahan aman di depan, yang bisa kehilangan
    // data di belakang dengan peringatan. Ini hanya penyusunan teks - tidak ada
    // yang dijalankan di sini.
    Ok(group_by_risk(&lines.join("\n")))
}

/// Nama kolom dari pernyataan "MODIFY COLUMN `x` ...", atau None.
fn kolom_modify(stmt: &str) -> Option<String> {
    // Penanda bisa berada di tengah pernyataan (`ALTER TABLE x MODIFY COLUMN
    // ...`), bukan hanya di awal. Dulu hanya awal yang dicari, sehingga
    // peringatan menyebut kolom yang salah.
    let s = stmt.trim_start();
    let pos = s.find("MODIFY COLUMN ")?;
    let sisa = &s[pos + "MODIFY COLUMN ".len()..];
    let nama = if let Some(rest) = sisa.strip_prefix('`') {
        rest.split('`').next().unwrap_or("")
    } else {
        sisa.split_whitespace().next().unwrap_or("")
    };
    if nama.is_empty() {
        None
    } else {
        Some(nama.to_string())
    }
}

/// Catatan untuk tabel yang desainnya tidak bisa dibaca, supaya tabel itu tidak
/// hilang diam-diam dari skrip.
fn tabel_dilewati(table: &str, db: &str, err: &str) -> String {
    format!(
        "\n-- table {table}: its design could not be read from {db} ({err}), so this table is NOT included in this script"
    )
}

fn rename_table_in_ddl(ddl_sql: &str, table: &str, target_db: &str) -> String {
    let from = format!("CREATE TABLE `{}`", table);
    let to = format!("CREATE TABLE {}", qualify(target_db, table));
    ddl_sql.replace(&from, &to)
}

/// Jalankan script sinkronisasi pada target.
pub async fn apply_script(session: &Session, script: &str) -> DbResult<u64> {
    crate::guard::enforce_read_only(&session.cfg, script)?;
    crate::guard::enforce_confirmation(script, true)?;
    let mut n = 0;
    let mut conn = session.admin_conn().await?;
    for stmt in crate::sqltext::split_statements(script) {
        if stmt.trim().is_empty() {
            continue;
        }
        let res = sqlx::raw_sql(sqlx::AssertSqlSafe(stmt.as_str()))
            .execute(&mut *conn)
            .await?;
        n += res.rows_affected();
    }
    Ok(n)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DataDiff {
    pub table: String,
    pub key_columns: Vec<String>,
    pub only_in_source: Vec<String>,
    pub only_in_target: Vec<String>,
    pub different: Vec<String>,
    pub rows_compared: u64,
    pub truncated: bool,
    /// Batas baris per sisi yang dipakai saat membandingkan. UI menyebut angka
    /// ini apa adanya: pengguna harus tahu berapa baris yang dibaca.
    pub limit: u32,
    pub script: String,
}

fn row_key(row: &[Cell], key_idx: &[usize]) -> String {
    key_idx
        .iter()
        .map(|i| row.get(*i).map(|c| c.to_sql_literal()).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\u{1f}")
}

/// SET ... untuk UPDATE: kolom yang NULL di sumber ikut di-set NULL (S14),
/// supaya perbedaan yang hanya berupa NULL tidak dilewati.
fn update_sets(col_names: &[String], keys: &[String], row: &[Cell]) -> String {
    col_names
        .iter()
        .enumerate()
        .filter(|(_, c)| !keys.contains(c))
        .map(|(i, c)| {
            let v = if row[i].is_null() {
                "NULL".to_string()
            } else {
                row[i].to_sql_literal()
            };
            format!("{} = {}", quote_ident(c), v)
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn row_hash(row: &[Cell]) -> String {
    let mut h = Sha256::new();
    for c in row {
        h.update(c.to_sql_literal().as_bytes());
        h.update([0x1f]);
    }
    hex::encode(&h.finalize()[..16])
}

/// Kumpulan pernyataan sinkronisasi untuk satu tabel, sebelum diputuskan mana
/// yang boleh masuk script.
struct StatementSet {
    inserts: Vec<String>,
    updates: Vec<String>,
    deletes: Vec<String>,
}

/// Sisi-sisi yang dibandingkan: nama kolom, kolom kunci, dan baris kedua sisi.
struct SyncRows<'a> {
    col_names: &'a [String],
    keys: &'a [String],
    key_positions: &'a [(String, usize)],
    src: &'a std::collections::BTreeMap<String, (Vec<Cell>, String)>,
    dst: &'a std::collections::BTreeMap<String, (Vec<Cell>, String)>,
}

/// Bangun pernyataan sinkronisasi. Setiap DELETE hanya dibuat untuk kunci yang
/// barisnya benar-benar terbaca di target (`dst`), dan setiap INSERT hanya untuk
/// kunci yang barisnya benar-benar terbaca di sumber (`src`): kunci yang hanya
/// muncul di daftar selisih tidak cukup alasan untuk menyentuh baris apa pun.
fn statement_sync(
    table: &str,
    dst_db: &str,
    rows: &SyncRows<'_>,
    only_src: &[String],
    different: &[String],
    only_dst: &[String],
) -> StatementSet {
    let col_list = rows
        .col_names
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");
    let mut inserts: Vec<String> = Vec::new();
    let mut updates: Vec<String> = Vec::new();
    let mut deletes: Vec<String> = Vec::new();
    for k in only_src {
        if let Some((row, _)) = rows.src.get(k) {
            let vals = row
                .iter()
                .map(|c| c.to_sql_literal())
                .collect::<Vec<_>>()
                .join(", ");
            inserts.push(format!(
                "INSERT INTO {} ({}) VALUES ({});",
                qualify(dst_db, table),
                col_list,
                vals
            ));
        }
    }
    for k in different {
        if let Some((row, _)) = rows.src.get(k) {
            let sets = update_sets(rows.col_names, rows.keys, row);
            let wh = rows
                .key_positions
                .iter()
                .map(|(name, i)| format!("{} = {}", quote_ident(name), row[*i].to_sql_literal()))
                .collect::<Vec<_>>()
                .join(" AND ");
            if !sets.is_empty() {
                updates.push(format!(
                    "UPDATE {} SET {} WHERE {};",
                    qualify(dst_db, table),
                    sets,
                    wh
                ));
            }
        }
    }
    let mut only_dst: Vec<String> = only_dst.to_vec();
    only_dst.sort();
    for k in &only_dst {
        if let Some((row, _)) = rows.dst.get(k) {
            let wh = rows
                .key_positions
                .iter()
                .map(|(name, i)| format!("{} = {}", quote_ident(name), row[*i].to_sql_literal()))
                .collect::<Vec<_>>()
                .join(" AND ");
            deletes.push(format!(
                "DELETE FROM {} WHERE {};",
                qualify(dst_db, table),
                wh
            ));
        }
    }
    StatementSet {
        inserts,
        updates,
        deletes,
    }
}

/// Susun script akhir dari pernyataan yang sudah dikelompokkan.
///
/// Bacaan yang terpotong membatalkan kesimpulan "baris ini tidak ada di sisi
/// lain": baris di luar batas baca tampak hanya ada di target, lalu script akan
/// MENGHAPUS baris yang sebenarnya masih ada di sumber. Karena itu DELETE
/// dilewati bila bacaan sumber terpotong, dan INSERT dilewati bila bacaan
/// target terpotong. Keduanya ditulis sebagai komentar di script, bukan
/// dibuang diam-diam.
fn susun_script(
    table: &str,
    inserts: Vec<String>,
    updates: Vec<String>,
    deletes: Vec<String>,
    src_incomplete: bool,
    dst_incomplete: bool,
) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("-- Data sync for table {}", table));
    if src_incomplete && !deletes.is_empty() {
        lines.push(format!(
            "-- {} DELETE skipped: the source read was truncated, so a row missing here may still exist there",
            deletes.len()
        ));
    } else {
        lines.extend(deletes);
    }
    if dst_incomplete && !inserts.is_empty() {
        lines.push(format!(
            "-- {} INSERT skipped: the target read was truncated, so a row missing here may still exist there",
            inserts.len()
        ));
    } else {
        lines.extend(inserts);
    }
    lines.extend(updates);
    lines.join("\n")
}

pub async fn compare_data(
    src: &Session,
    src_db: &str,
    dst: &Session,
    dst_db: &str,
    table: &str,
    limit: u32,
) -> DbResult<DataDiff> {
    let keys = introspect::key_columns(src, src_db, table).await?;
    if keys.is_empty() {
        return Err(DbError::Denied(format!(
            "table {} has no primary/unique key, data sync skipped",
            table
        )));
    }
    let cols = introspect::columns(src, src_db, table).await?;
    let col_names: Vec<String> = cols.iter().map(|c| c.name.clone()).collect();
    let key_idx: Vec<usize> = keys
        .iter()
        .filter_map(|k| col_names.iter().position(|c| c == k))
        .collect();
    let order = keys
        .iter()
        .map(|k| quote_ident(k))
        .collect::<Vec<_>>()
        .join(", ");
    let opts = crate::query::QueryOptions {
        key: String::new(),
        page: 0,
        page_size: 0,
        max_rows: limit + 1,
    };
    let a = crate::query::run(
        src,
        &format!(
            "SELECT * FROM {} ORDER BY {}",
            qualify(src_db, table),
            order
        ),
        &opts,
        true,
    )
    .await?;
    let b = crate::query::run(
        dst,
        &format!(
            "SELECT * FROM {} ORDER BY {}",
            qualify(dst_db, table),
            order
        ),
        &opts,
        true,
    )
    .await?;
    let mut truncated = a.truncated || b.truncated;

    let mut src_map: std::collections::BTreeMap<String, (Vec<Cell>, String)> =
        std::collections::BTreeMap::new();
    for row in &a.rows {
        src_map.insert(row_key(row, &key_idx), (row.clone(), row_hash(row)));
    }
    let mut dst_map: std::collections::BTreeMap<String, (Vec<Cell>, String)> =
        std::collections::BTreeMap::new();
    for row in &b.rows {
        dst_map.insert(row_key(row, &key_idx), (row.clone(), row_hash(row)));
    }

    let mut only_src = Vec::new();
    let mut different = Vec::new();
    for (k, (_, h)) in &src_map {
        match dst_map.get(k) {
            None => only_src.push(k.clone()),
            Some((_, h2)) if h2 != h => different.push(k.clone()),
            _ => {}
        }
    }
    let only_dst: Vec<String> = dst_map
        .keys()
        .filter(|k| !src_map.contains_key(*k))
        .cloned()
        .collect();
    if only_src.len() > 5_000 || only_dst.len() > 5_000 || different.len() > 5_000 {
        truncated = true;
    }

    let key_positions: Vec<(String, usize)> = keys
        .iter()
        .filter_map(|k| {
            col_names
                .iter()
                .position(|c| c == k)
                .map(|i| (k.clone(), i))
        })
        .collect();
    let rows = SyncRows {
        col_names: &col_names,
        keys: &keys,
        key_positions: &key_positions,
        src: &src_map,
        dst: &dst_map,
    };
    let StatementSet {
        inserts,
        updates,
        deletes,
    } = statement_sync(table, dst_db, &rows, &only_src, &different, &only_dst);
    let script = susun_script(table, inserts, updates, deletes, a.truncated, b.truncated);
    Ok(DataDiff {
        table: table.to_string(),
        key_columns: keys,
        only_in_source: only_src,
        only_in_target: only_dst,
        different,
        rows_compared: src_map.len() as u64 + dst_map.len() as u64,
        truncated,
        limit,
        script,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn baris(id: i64, nama: &str) -> (Vec<Cell>, String) {
        (
            vec![Cell::Int(id), Cell::Text(nama.to_string())],
            format!("h{id}{nama}"),
        )
    }

    fn peta(rows: Vec<(i64, &str)>) -> std::collections::BTreeMap<String, (Vec<Cell>, String)> {
        rows.into_iter()
            .map(|(id, nama)| (id.to_string(), baris(id, nama)))
            .collect()
    }

    #[test]
    fn lebar_tampilan_integer_bukan_perbedaan() {
        // Pasangan nyata dari banding MariaDB 10.6.23 <-> MySQL 8.0.46.
        assert_eq!(norm_type("int(11)"), norm_type("int"));
        assert_eq!(norm_type("bigint(20)"), norm_type("bigint"));
        assert_eq!(
            norm_type("tinyint(4) unsigned"),
            norm_type("tinyint unsigned")
        );
        assert_eq!(norm_type("year(4)"), norm_type("year"));
        // Tipe lain tidak boleh kehilangan panjangnya.
        assert_ne!(norm_type("varchar(120)"), norm_type("varchar(80)"));
        assert_ne!(norm_type("decimal(12,2)"), norm_type("decimal(12,3)"));
        assert_eq!(norm_type("enum('baru','lunas')"), "enum('baru','lunas')");
    }

    #[test]
    fn penulisan_default_yang_berbeda_bukan_perbedaan() {
        // MariaDB menulis "NULL", MySQL 8 tidak menulis default sama sekali.
        assert_eq!(norm_default(Some("NULL")), norm_default(None));
        assert_eq!(norm_default(Some("null")), "<no default>");
        // MySQL 8 menulis default ENUM tanpa kutip, MariaDB dengan kutip.
        assert_eq!(norm_default(Some("'baru'")), norm_default(Some("baru")));
        // current_timestamp() vs CURRENT_TIMESTAMP.
        assert_eq!(
            norm_default(Some("current_timestamp()")),
            norm_default(Some("CURRENT_TIMESTAMP"))
        );
        assert_ne!(norm_default(Some("0")), norm_default(Some("1")));
    }

    #[test]
    fn extra_default_generated_dan_kurung_bukan_perbedaan() {
        assert_eq!(norm_extra("DEFAULT_GENERATED"), "");
        assert_eq!(
            norm_extra("DEFAULT_GENERATED on update CURRENT_TIMESTAMP"),
            norm_extra("on update current_timestamp()")
        );
        assert_eq!(norm_extra("auto_increment"), "auto_increment");
        assert_ne!(norm_extra("auto_increment"), "");
    }

    #[test]
    fn no_action_dan_restrict_adalah_aturan_yang_sama() {
        assert_eq!(norm_action("NO ACTION"), norm_action("RESTRICT"));
        assert_ne!(norm_action("CASCADE"), norm_action("RESTRICT"));
    }

    #[test]
    fn peringatan_modify_menyebut_kolom_yang_benar_di_tengah_pernyataan() {
        let st = "ALTER TABLE `db`.`t` MODIFY COLUMN `status` enum('a','b') NOT NULL";
        assert_eq!(kolom_modify(st).as_deref(), Some("status"));
        assert_eq!(kolom_modify("MODIFY COLUMN `x` INT"), Some("x".to_string()));
        assert_eq!(kolom_modify("ALTER TABLE `t` ADD KEY `i` (`c`)"), None);
    }

    #[test]
    fn statement_sync_never_deletes_a_key_it_did_not_read_in_target() {
        let kolom = vec!["id".to_string(), "nama".to_string()];
        let kunci = vec!["id".to_string()];
        let posisi = vec![("id".to_string(), 0usize)];
        let src = peta(vec![(1, "a")]);
        let dst = peta(vec![(1, "a")]);
        let rows = SyncRows {
            col_names: &kolom,
            keys: &kunci,
            key_positions: &posisi,
            src: &src,
            dst: &dst,
        };
        let set = statement_sync("t", "tujuan", &rows, &[], &[], &["9".to_string()]);
        assert!(set.deletes.is_empty(), "{:?}", set.deletes);
    }

    #[test]
    fn statement_sync_deletes_only_keys_read_in_target_and_absent_in_source() {
        let kolom = vec!["id".to_string(), "nama".to_string()];
        let kunci = vec!["id".to_string()];
        let posisi = vec![("id".to_string(), 0usize)];
        let src = peta(vec![(1, "a")]);
        let dst = peta(vec![(1, "a"), (2, "b")]);
        let rows = SyncRows {
            col_names: &kolom,
            keys: &kunci,
            key_positions: &posisi,
            src: &src,
            dst: &dst,
        };
        let set = statement_sync("t", "tujuan", &rows, &[], &[], &["2".to_string()]);
        assert_eq!(set.deletes.len(), 1, "{:?}", set.deletes);
        assert!(
            set.deletes[0].contains("WHERE `id` = 2"),
            "{:?}",
            set.deletes
        );
    }

    #[test]
    fn statement_sync_never_inserts_a_key_it_did_not_read_in_source() {
        let kolom = vec!["id".to_string(), "nama".to_string()];
        let kunci = vec!["id".to_string()];
        let posisi = vec![("id".to_string(), 0usize)];
        let src = peta(vec![(1, "a")]);
        let dst = peta(vec![(1, "a")]);
        let rows = SyncRows {
            col_names: &kolom,
            keys: &kunci,
            key_positions: &posisi,
            src: &src,
            dst: &dst,
        };
        let set = statement_sync("t", "tujuan", &rows, &["7".to_string()], &[], &[]);
        assert!(set.inserts.is_empty(), "{:?}", set.inserts);
    }

    #[test]
    fn data_script_keeps_deletes_when_source_read_stopped_exactly_at_the_limit() {
        let script = susun_script(
            "pesanan",
            Vec::new(),
            Vec::new(),
            vec!["DELETE FROM `tujuan`.`pesanan` WHERE `id` = 3;".to_string()],
            false,
            false,
        );
        assert!(script.contains("DELETE FROM"), "{script}");
        assert!(!script.contains("skipped"), "{script}");
    }

    #[test]
    fn data_script_drops_deletes_when_source_read_went_one_row_past_the_limit() {
        let script = susun_script(
            "pesanan",
            Vec::new(),
            Vec::new(),
            vec!["DELETE FROM `tujuan`.`pesanan` WHERE `id` = 20002;".to_string()],
            true,
            false,
        );
        assert!(!script.contains("DELETE FROM"), "{script}");
        assert!(script.contains("1 DELETE skipped"), "{script}");
    }

    #[test]
    fn data_script_drops_deletes_when_source_read_was_truncated() {
        let script = susun_script(
            "pesanan",
            Vec::new(),
            Vec::new(),
            vec!["DELETE FROM `tujuan`.`pesanan` WHERE `id` = 1;".to_string()],
            true,
            false,
        );
        // Baris di luar batas baca tampak "hanya ada di target"; menghapusnya
        // berarti membuang data yang masih ada di sumber.
        assert!(!script.contains("DELETE FROM"), "{script}");
        assert!(script.contains("1 DELETE skipped"), "{script}");
    }

    #[test]
    fn data_script_keeps_deletes_when_both_reads_are_complete() {
        let script = susun_script(
            "pesanan",
            vec!["INSERT INTO `tujuan`.`pesanan` (`id`) VALUES (1);".to_string()],
            vec!["UPDATE `tujuan`.`pesanan` SET `x` = 1 WHERE `id` = 2;".to_string()],
            vec!["DELETE FROM `tujuan`.`pesanan` WHERE `id` = 3;".to_string()],
            false,
            false,
        );
        assert!(script.contains("DELETE FROM"), "{script}");
        assert!(script.contains("INSERT INTO"), "{script}");
        assert!(script.contains("UPDATE"), "{script}");
    }

    #[test]
    fn data_script_drops_inserts_when_target_read_was_truncated() {
        let script = susun_script(
            "pesanan",
            vec!["INSERT INTO `tujuan`.`pesanan` (`id`) VALUES (1);".to_string()],
            Vec::new(),
            Vec::new(),
            false,
            true,
        );
        assert!(!script.contains("INSERT INTO"), "{script}");
        assert!(script.contains("1 INSERT skipped"), "{script}");
    }

    #[test]
    fn row_key_and_hash_stable() {
        let row = vec![Cell::Int(1), Cell::Text("a".into())];
        assert_eq!(row_key(&row, &[0]), "1");
        assert_eq!(row_hash(&row), row_hash(&row));
        let other = vec![Cell::Int(1), Cell::Text("b".into())];
        assert_ne!(row_hash(&row), row_hash(&other));
    }

    #[test]
    fn perubahan_tipe_kolom_dikenali_untuk_diberi_peringatan() {
        assert_eq!(
            kolom_modify("MODIFY COLUMN `harga` decimal(12,2) NOT NULL").as_deref(),
            Some("harga")
        );
        assert_eq!(
            kolom_modify("MODIFY COLUMN nama varchar(50)").as_deref(),
            Some("nama")
        );
        // Bukan MODIFY: tidak diberi peringatan konversi.
        assert_eq!(kolom_modify("ADD COLUMN `baru` int"), None);
        assert_eq!(kolom_modify("DROP COLUMN `lama`"), None);
        assert_eq!(kolom_modify("MODIFY COLUMN"), None);
    }

    #[test]
    fn tabel_yang_desainnya_gagal_dibaca_disebut_di_skrip() {
        let catatan = tabel_dilewati("barang", "toko", "access denied");
        assert!(catatan.contains("table barang"));
        assert!(catatan.contains("NOT included"));
        assert!(catatan.contains("access denied"));
    }

    #[test]
    fn ddl_rename_targets_database() {
        let ddl_sql = "CREATE TABLE `barang` (\n  `id` int\n)";
        let out = rename_table_in_ddl(ddl_sql, "barang", "toko2");
        assert!(out.contains("CREATE TABLE `toko2`.`barang`"));
    }
}

#[cfg(test)]
mod null_sync_tests {
    use super::*;

    fn cols() -> Vec<String> {
        vec!["id".to_string(), "nama".to_string(), "catatan".to_string()]
    }

    #[test]
    fn kolom_null_ikut_di_set_null() {
        let row = vec![Cell::Int(1), Cell::Text("a".into()), Cell::Null];
        let sets = update_sets(&cols(), &["id".to_string()], &row);
        assert!(sets.contains("`catatan` = NULL"), "sets: {sets}");
        assert!(
            !sets.contains("`id`"),
            "kolom kunci tidak boleh di-SET: {sets}"
        );
    }

    #[test]
    fn nilai_biasa_tetap_ditulis() {
        let row = vec![Cell::Int(1), Cell::Text("budi".into()), Cell::Null];
        let sets = update_sets(&cols(), &["id".to_string()], &row);
        assert!(sets.contains("`nama` = 'budi'"), "sets: {sets}");
    }

    #[test]
    fn kolom_dengan_collation_berbeda_dianggap_berbeda() {
        let dasar = ColumnInfo {
            name: "nama".into(),
            data_type: "varchar".into(),
            column_type: "varchar(50)".into(),
            nullable: false,
            default: None,
            extra: String::new(),
            key: String::new(),
            charset: Some("utf8mb4".into()),
            collation: Some("utf8mb4_general_ci".into()),
            comment: String::new(),
            position: 1,
        };
        let lain = ColumnInfo {
            collation: Some("utf8mb4_bin".into()),
            ..dasar.clone()
        };
        assert_ne!(
            col_signature(&dasar),
            col_signature(&lain),
            "collation berbeda harus terlihat di hasil banding"
        );
        let charset_lain = ColumnInfo {
            charset: Some("latin1".into()),
            ..dasar.clone()
        };
        assert_ne!(col_signature(&dasar), col_signature(&charset_lain));
        assert_eq!(col_signature(&dasar), col_signature(&dasar.clone()));
    }

    #[test]
    fn pernyataan_merusak_ditandai_dan_yang_aman_tidak() {
        let script = "ALTER TABLE `t` ADD COLUMN `a` INT NULL;\
                      ALTER TABLE `t` DROP COLUMN `b`;\
                      DROP TABLE `usang`;\
                      ALTER TABLE `t` MODIFY `c` VARCHAR(10);\
                      ALTER TABLE `t` DROP INDEX `idx`;\
                      ALTER TABLE `t` ADD COLUMN `d` INT NOT NULL;";
        let hasil = classify_statements(script);
        let cari = |frag: &str| {
            hasil
                .iter()
                .find(|s| s.sql.contains(frag))
                .unwrap_or_else(|| panic!("pernyataan {frag} tidak ditemukan di {hasil:?}"))
        };
        assert_eq!(cari("ADD COLUMN `a`").risk, ChangeRisk::Safe);
        assert_eq!(cari("DROP COLUMN `b`").risk, ChangeRisk::Destructive);
        assert_eq!(cari("DROP TABLE").risk, ChangeRisk::Destructive);
        assert_eq!(cari("MODIFY").risk, ChangeRisk::Destructive);
        assert_eq!(cari("DROP INDEX").risk, ChangeRisk::Safe);
        // NOT NULL tanpa DEFAULT gagal di tabel yang sudah berisi baris.
        assert_eq!(cari("NOT NULL").risk, ChangeRisk::Destructive);
        // Setiap pernyataan merusak membawa alasan yang bisa dibaca, dan
        // alasannya menyebut klausa serta kolom yang membuatnya dinilai merusak.
        for s in hasil.iter().filter(|s| s.risk == ChangeRisk::Destructive) {
            assert!(!s.reason.trim().is_empty(), "{}", s.sql);
        }
        assert!(
            cari("DROP COLUMN `b`").reason.contains("`b`"),
            "alasan harus menyebut kolomnya: {}",
            cari("DROP COLUMN `b`").reason
        );
        assert!(
            cari("MODIFY").reason.contains("MODIFY") && cari("MODIFY").reason.contains("`c`"),
            "alasan harus menyebut klausa dan kolomnya: {}",
            cari("MODIFY").reason
        );
        assert!(
            cari("DROP TABLE").reason.contains("`usang`"),
            "alasan harus menyebut tabelnya: {}",
            cari("DROP TABLE").reason
        );
    }

    #[test]
    fn script_disusun_aman_dulu_lalu_merusak_dengan_peringatan() {
        let script = "SET FOREIGN_KEY_CHECKS=0;\n\
                      ALTER TABLE `t` DROP COLUMN `b`;\n\
                      ALTER TABLE `t` ADD COLUMN `a` INT NULL;\n\
                      SET FOREIGN_KEY_CHECKS=1;";
        let keluar = group_by_risk(script);
        let posisi_aman = keluar
            .find("ADD COLUMN `a`")
            .expect("pernyataan aman hilang");
        let posisi_merusak = keluar
            .find("DROP COLUMN `b`")
            .expect("pernyataan merusak hilang");
        assert!(posisi_aman < posisi_merusak, "{keluar}");
        assert!(
            keluar.contains("CHANGE(S) THAT CAN LOSE DATA"),
            "peringatan hilang: {keluar}"
        );
        // Pengaturan sesi muncul tepat sekali di kepala dan sekali di ekor.
        assert_eq!(
            keluar.matches("SET FOREIGN_KEY_CHECKS=0;").count(),
            1,
            "{keluar}"
        );
        assert_eq!(
            keluar.matches("SET FOREIGN_KEY_CHECKS=1;").count(),
            1,
            "{keluar}"
        );
        assert!(
            keluar.trim_end().ends_with("SET FOREIGN_KEY_CHECKS=1;"),
            "{keluar}"
        );
    }
}
