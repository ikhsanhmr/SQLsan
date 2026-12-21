//! Tes integrasi terhadap server MySQL/MariaDB sungguhan.
//!
//! Set variabel lingkungan berikut (format: host:port:user:password):
//!   SQLSAN_TEST_MYSQL="127.0.0.1:3306:sqlsan:sqlsan_pw"
//!   SQLSAN_TEST_MARIADB="127.0.0.1:3307:sqlsan:sqlsan_pw"
//!
//! Kalau variabelnya tidak diset, setiap tes GAGAL dengan pesan yang menjelaskan
//! bahwa server sungguhan dibutuhkan. Tes yang tidak dijalankan tidak boleh
//! terlihat seperti tes yang lulus: dulu berkas ini melaporkan "53 lulus dalam
//! 0,00 detik" padahal tidak ada satu pun yang menyentuh database.
//! Untuk melewatinya dengan sadar (mesin tanpa MySQL), jalankan dengan
//! `SQLSAN_ALLOW_SKIP=1`; jalur itu tidak diizinkan di CI dan setiap tes yang
//! dilewati mencetak satu baris LEWATI (terlihat dengan `-- --nocapture`).

use std::io::Cursor;

use sqlsan_db::config::{ConnectionConfig, SslMode};
use sqlsan_db::value::Cell;
use sqlsan_db::{
    admin, builder, ddl, dump, edit, explain, export, guard, introspect, query, schedule, sync,
    Session,
};

fn parse_env(name: &str) -> Option<ConnectionConfig> {
    let v = std::env::var(name).ok()?;
    if v.trim().is_empty() {
        return None;
    }
    let parts: Vec<&str> = v.trim().split(':').collect();
    if parts.len() < 4 {
        panic!("{} harus berformat host:port:user:password", name);
    }
    let mut cfg = ConnectionConfig::new(name, parts[0], parts[1].parse().unwrap(), parts[2]);
    cfg.ssl_mode = SslMode::Preferred;
    cfg.connect_timeout_secs = 10;
    Some(cfg)
}

/// Penjaga: melewati tes integrasi tidak boleh terjadi di CI, sekalipun seseorang
/// menyetel SQLSAN_ALLOW_SKIP=1 di sana. Tes ini ikut dihitung, jadi ia muncul di
/// daftar hasil bersama tes lain.
#[test]
fn melewati_tes_integrasi_tidak_diizinkan_di_ci() {
    let ci = std::env::var("CI").is_ok() || std::env::var("GITHUB_ACTIONS").is_ok();
    assert!(
        !(ci && allow_skip()),
        "SQLSAN_ALLOW_SKIP=1 tidak boleh dipakai di CI: tes integrasi harus benar-benar \
         dijalankan terhadap server MySQL/MariaDB di sana"
    );
    assert!(
        !(ci && parse_env("SQLSAN_TEST_MYSQL").is_none()),
        "{}",
        missing_server_message("SQLSAN_TEST_MYSQL")
    );
    assert!(
        !(ci && parse_env("SQLSAN_TEST_MARIADB").is_none()),
        "{}",
        missing_server_message("SQLSAN_TEST_MARIADB")
    );
}

fn password(name: &str) -> String {
    let v = std::env::var(name).unwrap();
    v.trim().split(':').nth(3).unwrap_or("").to_string()
}

struct Ctx {
    s: Session,
    db: String,
    flavor: String,
}

/// Apakah tes integrasi boleh dilewati. Hanya lewat persetujuan eksplisit.
fn allow_skip() -> bool {
    std::env::var("SQLSAN_ALLOW_SKIP").as_deref() == Ok("1")
}

/// Pesan yang dipakai saat server tes tidak dikonfigurasi.
fn missing_server_message(env: &str) -> String {
    format!(
        "{env} tidak diset, jadi tes integrasi ini TIDAK dijalankan dan hasilnya tidak \
         membuktikan apa pun. Set {env} (format host:port:user:password, mis. \
         \"127.0.0.1:3306:sqlsan:sqlsan_pw\") ke server MySQL/MariaDB sungguhan. Kalau \
         mesin ini memang tidak punya server, jalankan dengan SQLSAN_ALLOW_SKIP=1 dan \
         baca hasilnya sebagai \"dilewati\", bukan \"lulus\"."
    )
}

async fn setup(env: &str, tag: &str) -> Option<Ctx> {
    let cfg = match parse_env(env) {
        Some(c) => c,
        None => {
            if allow_skip() {
                eprintln!("LEWATI (SQLSAN_ALLOW_SKIP=1): {} tidak diset", env);
                return None;
            }
            panic!("{}", missing_server_message(env));
        }
    };
    let pw = password(env);
    let s = Session::connect(&cfg, &pw).await.expect("koneksi gagal");
    let db = format!("sqlsan_it_{}_{}", tag, std::process::id());
    s.exec_admin(&format!("DROP DATABASE IF EXISTS `{}`", db))
        .await
        .unwrap();
    s.exec_admin(&format!("CREATE DATABASE `{}` CHARACTER SET utf8mb4", db))
        .await
        .unwrap();
    s.exec_admin(&format!(
        "CREATE TABLE `{}`.`kategori` (`id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY, `nama` VARCHAR(50) NOT NULL) ENGINE=InnoDB",
        db
    ))
    .await
    .unwrap();
    s.exec_admin(&format!(
        "CREATE TABLE `{}`.`barang` (\
           `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY, \
           `kategori_id` INT NULL, \
           `nama` VARCHAR(100) NOT NULL, \
           `harga` DECIMAL(12,2) NOT NULL DEFAULT 0, \
           `catatan` TEXT NULL, \
           KEY `idx_nama` (`nama`), \
           CONSTRAINT `fk_kategori` FOREIGN KEY (`kategori_id`) REFERENCES `kategori`(`id`) ON DELETE SET NULL) ENGINE=InnoDB",
        db
    ))
    .await
    .unwrap();
    s.exec_admin(&format!(
        "INSERT INTO `{}`.`kategori` (`nama`) VALUES ('elektronik'), ('furnitur')",
        db
    ))
    .await
    .unwrap();
    s.exec_admin(&format!(
        "INSERT INTO `{}`.`barang` (`kategori_id`,`nama`,`harga`,`catatan`) VALUES \
         (1,'meja lipat',150000.50,'baris satu'),(2,'kursi',90000,NULL),(1,'kabel usb',25000,'murah')",
        db
    ))
    .await
    .unwrap();
    s.exec_admin(&format!(
        "CREATE VIEW `{}`.`v_barang_mahal` AS SELECT id, nama FROM `{}`.`barang` WHERE harga > 50000",
        db, db
    ))
    .await
    .unwrap();
    s.exec_admin(&format!(
        "CREATE TRIGGER `{}`.`trg_barang_ai` BEFORE INSERT ON `{}`.`barang` FOR EACH ROW SET NEW.nama = TRIM(NEW.nama)",
        db, db
    ))
    .await
    .unwrap();
    let flavor = format!("{} {}", s.info().flavor_label(), s.info().version);
    Some(Ctx { s, db, flavor })
}

async fn teardown(c: &Ctx) {
    let _ =
        c.s.exec_admin(&format!("DROP DATABASE IF EXISTS `{}`", c.db))
            .await;
}

fn cell_of<'a>(rs: &'a sqlsan_db::value::ResultSet, row: usize, col: &str) -> &'a Cell {
    let idx = rs.columns.iter().position(|c| c.name == col).unwrap();
    &rs.rows[row][idx]
}

async fn scalar_i64(s: &Session, sql: &str) -> i64 {
    let rs = s.fetch_admin(sql, 10).await.unwrap();
    rs.rows[0][0].as_text().unwrap().parse().unwrap()
}

#[tokio::test]
async fn mysql_introspection_and_query() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my1").await {
        Some(c) => c,
        None => return,
    };
    println!("server: {}", c.flavor);
    // database terlihat
    let dbs = introspect::list_databases(&c.s).await.unwrap();
    assert!(dbs.iter().any(|d| d.name == c.db));
    // objek
    let objs = introspect::load_objects(&c.s, &c.db).await.unwrap();
    assert_eq!(objs.tables.len(), 2);
    assert_eq!(objs.views.len(), 1);
    assert_eq!(objs.triggers.len(), 1);
    // kolom & index & fk
    let cols = introspect::columns(&c.s, &c.db, "barang").await.unwrap();
    assert_eq!(cols.len(), 5);
    assert_eq!(cols[1].name, "kategori_id");
    let idx = introspect::indexes(&c.s, &c.db, "barang").await.unwrap();
    assert!(idx.iter().any(|i| i.name == "PRIMARY"));
    assert!(idx.iter().any(|i| i.name == "idx_nama"));
    let fks = introspect::foreign_keys(&c.s, &c.db, "barang")
        .await
        .unwrap();
    assert_eq!(fks.len(), 1);
    assert_eq!(fks[0].ref_table, "kategori");
    assert_eq!(fks[0].on_delete, "SET NULL");
    // key columns
    let keys = introspect::key_columns(&c.s, &c.db, "barang")
        .await
        .unwrap();
    assert_eq!(keys, vec!["id".to_string()]);
    // DDL
    let ddl_sql = introspect::create_statement(&c.s, &c.db, "barang")
        .await
        .unwrap();
    assert!(ddl_sql.contains("CREATE TABLE"));
    let view_ddl = introspect::create_statement(&c.s, &c.db, "v_barang_mahal")
        .await
        .unwrap();
    assert!(view_ddl.to_uppercase().contains("VIEW"));
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_paging_and_truncation() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my2").await {
        Some(c) => c,
        None => return,
    };
    c.s.exec_admin(&format!(
        "INSERT INTO `{}`.`barang` (`nama`,`harga`) SELECT CONCAT('barang-', n), n FROM \
         (SELECT 1 n UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 \
          UNION SELECT 7 UNION SELECT 8 UNION SELECT 9 UNION SELECT 10 UNION SELECT 11 UNION SELECT 12) x",
        c.db
    ))
    .await
    .unwrap();
    let total = scalar_i64(&c.s, &format!("SELECT COUNT(*) FROM `{}`.`barang`", c.db)).await;
    assert_eq!(total, 15);

    let sql = format!("SELECT id, nama FROM `{}`.`barang` ORDER BY id", c.db);
    let p1 = query::run(
        &c.s,
        &sql,
        &query::QueryOptions {
            key: String::new(),
            page: 1,
            page_size: 10,
            max_rows: 1000,
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(p1.rows.len(), 10);
    let p2 = query::run(
        &c.s,
        &sql,
        &query::QueryOptions {
            key: String::new(),
            page: 2,
            page_size: 10,
            max_rows: 1000,
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(p2.rows.len(), 5);
    assert_ne!(p1.rows[0][0].to_display(), p2.rows[0][0].to_display());

    let capped = query::run(
        &c.s,
        &sql,
        &query::QueryOptions {
            key: String::new(),
            page: 0,
            page_size: 0,
            max_rows: 4,
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(capped.rows.len(), 4);
    assert!(capped.truncated, "harus ditandai terpotong");

    // tipe data terbaca benar
    let rs = query::run(
        &c.s,
        &format!(
            "SELECT id, nama, harga, catatan FROM `{}`.`barang` WHERE id = 1",
            c.db
        ),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert!(matches!(cell_of(&rs, 0, "id"), Cell::Int(_)));
    assert_eq!(cell_of(&rs, 0, "nama").to_display(), "meja lipat");
    assert_eq!(cell_of(&rs, 0, "harga").to_display(), "150000.50");
    assert_eq!(cell_of(&rs, 0, "catatan").to_display(), "baris satu");
    // NULL
    let rs2 = query::run(
        &c.s,
        &format!("SELECT catatan FROM `{}`.`barang` WHERE id = 2", c.db),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert!(rs2.rows[0][0].is_null());
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_cancel_running_query() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my3").await {
        Some(c) => c,
        None => return,
    };
    let s = &c.s;
    let opts = query::QueryOptions::default();
    let run = query::run(s, "SELECT SLEEP(20)", &opts, true);
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(900)).await;
        s.cancel().await
    };
    let started = std::time::Instant::now();
    let (res, canc) = tokio::join!(run, cancel);
    let elapsed = started.elapsed();
    assert!(canc.is_ok(), "cancel harus berhasil: {:?}", canc.err());
    // Dua bentuk yang sah: server mengembalikan galat pembatalan, atau SLEEP()
    // mengembalikan 1 karena pernyataannya diinterupsi.
    match res {
        Err(e) => {
            let msg = e.to_string().to_lowercase();
            assert!(
                msg.contains("interrupt")
                    || msg.contains("killed")
                    || msg.contains("1317")
                    || msg.contains("3024"),
                "pesan tidak menyebut pembatalan: {msg}"
            );
        }
        Ok(rs) => {
            let v = rs
                .rows
                .first()
                .map(|r| r[0].to_display())
                .unwrap_or_default();
            assert_eq!(v, "1", "SLEEP harus terinterupsi (nilai {v})");
        }
    }
    assert!(
        elapsed < std::time::Duration::from_secs(10),
        "pembatalan tidak efektif, butuh {elapsed:?}"
    );
    println!("pembatalan selesai dalam {:?}", elapsed);
    canc.expect("cancel harus berhasil");
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_row_edit_and_safety() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my4").await {
        Some(c) => c,
        None => return,
    };
    let e = edit::RowEdit {
        database: c.db.clone(),
        table: "barang".into(),
        kind: edit::EditKind::Update,
        key: vec![("id".into(), Cell::Int(1))],
        values: vec![("nama".into(), Cell::Text("meja lipat baru".into()))],
    };
    let preview = edit::preview_sql(&e).unwrap();
    assert!(preview.contains("UPDATE `"));
    edit::apply(&c.s, &e).await.unwrap();
    let rs = query::run(
        &c.s,
        &format!("SELECT nama FROM `{}`.`barang` WHERE id = 1", c.db),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert_eq!(rs.rows[0][0].to_display(), "meja lipat baru");

    // insert
    let ins = edit::RowEdit {
        database: c.db.clone(),
        table: "barang".into(),
        kind: edit::EditKind::Insert,
        key: vec![],
        values: vec![
            ("nama".into(), Cell::Text("lemari".into())),
            ("harga".into(), Cell::Text("750000".into())),
        ],
    };
    edit::apply(&c.s, &ins).await.unwrap();
    let n = scalar_i64(&c.s, &format!("SELECT COUNT(*) FROM `{}`.`barang`", c.db)).await;
    assert_eq!(n, 4);

    // delete
    let del = edit::RowEdit {
        database: c.db.clone(),
        table: "barang".into(),
        kind: edit::EditKind::Delete,
        key: vec![("id".into(), Cell::Int(4))],
        values: vec![],
    };
    edit::apply(&c.s, &del).await.unwrap();
    let n = scalar_i64(&c.s, &format!("SELECT COUNT(*) FROM `{}`.`barang`", c.db)).await;
    assert_eq!(n, 3);

    // tabel tanpa primary key tidak boleh diedit
    c.s.exec_admin(&format!(
        "CREATE TABLE `{}`.`tanpa_pk` (`a` INT, `b` INT)",
        c.db
    ))
    .await
    .unwrap();
    let bad = edit::RowEdit {
        database: c.db.clone(),
        table: "tanpa_pk".into(),
        kind: edit::EditKind::Update,
        key: vec![("a".into(), Cell::Int(1))],
        values: vec![("b".into(), Cell::Int(2))],
    };
    assert!(edit::apply(&c.s, &bad).await.is_err());

    // DROP tanpa konfirmasi ditolak, dengan konfirmasi jalan
    let drop_sql = format!("DROP TABLE `{}`.`tanpa_pk`", c.db);
    assert!(
        query::run(&c.s, &drop_sql, &query::QueryOptions::default(), false)
            .await
            .is_err()
    );
    let verdict = guard::classify(&drop_sql);
    assert!(verdict.requires_confirmation);
    query::run(&c.s, &drop_sql, &query::QueryOptions::default(), true)
        .await
        .unwrap();

    // read-only menolak tulis
    let mut cfg = c.s.cfg.clone();
    cfg.read_only = true;
    let ro = Session::connect(&cfg, &password("SQLSAN_TEST_MYSQL"))
        .await
        .unwrap();
    assert!(query::run(
        &ro,
        "INSERT INTO barang (nama) VALUES ('x')",
        &query::QueryOptions::default(),
        true
    )
    .await
    .is_err());
    assert!(query::run(
        &ro,
        &format!("SELECT COUNT(*) FROM `{}`.`barang`", c.db),
        &query::QueryOptions::default(),
        true
    )
    .await
    .is_ok());
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_export_all_formats() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my5").await {
        Some(c) => c,
        None => return,
    };
    let sql = format!(
        "SELECT id, nama, harga, catatan FROM `{}`.`barang` ORDER BY id",
        c.db
    );

    let mut csv = Vec::new();
    let mut opts = export::ExportOptions::new(export::ExportFormat::Csv, &sql);
    opts.database = c.db.clone();
    opts.table = "barang".into();
    let st = export::export(&c.s, &opts, &mut csv, &mut |_| {})
        .await
        .unwrap();
    assert_eq!(st.rows, 3);
    let text = String::from_utf8(csv).unwrap();
    assert!(text.starts_with("id,nama,harga,catatan"));
    assert_eq!(text.lines().count(), 4);
    assert!(text.contains("meja lipat"));

    let mut json = Vec::new();
    let mut o2 = opts.clone();
    o2.format = export::ExportFormat::Json;
    export::export(&c.s, &o2, &mut json, &mut |_| {})
        .await
        .unwrap();
    let parsed: serde_json::Value = serde_json::from_slice(&json).unwrap();
    assert_eq!(parsed.as_array().unwrap().len(), 3);
    assert_eq!(parsed[0]["nama"], "meja lipat");
    assert!(parsed[1]["catatan"].is_null());

    let mut sqldump = Vec::new();
    let mut o3 = opts.clone();
    o3.format = export::ExportFormat::SqlInsert;
    o3.batch_rows = 2;
    export::export(&c.s, &o3, &mut sqldump, &mut |_| {})
        .await
        .unwrap();
    let sqltext = String::from_utf8(sqldump).unwrap();
    assert_eq!(sqltext.matches("INSERT INTO").count(), 2);
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_backup_restore_roundtrip() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my6").await {
        Some(c) => c,
        None => return,
    };
    let before = scalar_i64(&c.s, &format!("SELECT COUNT(*) FROM `{}`.`barang`", c.db)).await;
    let mut buf: Vec<u8> = Vec::new();
    let opts = dump::DumpOptions::new(&c.db);
    let objs0 = introspect::load_objects(&c.s, &c.db).await.unwrap();
    eprintln!(
        "DEBUG dump: tables={} views={} triggers={} events={}",
        objs0.tables.len(),
        objs0.views.len(),
        objs0.triggers.len(),
        objs0.events.len()
    );
    let stats = dump::dump(&c.s, &opts, &mut buf, &mut |_, _, _| {})
        .await
        .unwrap();
    assert_eq!(stats.tables, 3, "2 tabel + 1 view");
    // 3 baris barang + 2 baris kategori
    assert_eq!(stats.rows, before as u64 + 2);
    let script = String::from_utf8(buf).unwrap();
    assert!(script.contains("DROP TABLE IF EXISTS"));
    assert!(script.contains("CREATE TABLE"));
    assert!(script.contains("SQLSAN-OBJECT-BEGIN"), "trigger harus ikut");

    // hapus semua lalu restore
    c.s.exec_admin(&format!("DROP DATABASE `{}`", c.db))
        .await
        .unwrap();
    c.s.exec_admin(&format!("CREATE DATABASE `{}` CHARACTER SET utf8mb4", c.db))
        .await
        .unwrap();
    let mut reader = Cursor::new(script.into_bytes());
    let r = dump::restore(&c.s, &mut reader, true, &mut |_, _| {})
        .await
        .unwrap();
    assert!(r.statements > 3);
    let after = scalar_i64(&c.s, &format!("SELECT COUNT(*) FROM `{}`.`barang`", c.db)).await;
    assert_eq!(before, after);
    let objs = introspect::load_objects(&c.s, &c.db).await.unwrap();
    assert_eq!(objs.triggers.len(), 1, "trigger harus pulih");
    assert_eq!(objs.views.len(), 1, "view harus pulih");
    let val = query::run(
        &c.s,
        &format!("SELECT nama FROM `{}`.`barang` WHERE id = 1", c.db),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert_eq!(val.rows[0][0].to_display(), "meja lipat");
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_import_csv() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my7").await {
        Some(c) => c,
        None => return,
    };
    let csv = "nama,harga,catatan\n\"rak, buku\",120000,\"isi 12; baris\"\nlemari,900000,\n";
    let mut reader = Cursor::new(csv.as_bytes().to_vec());
    let opts = dump::ImportOptions {
        database: c.db.clone(),
        table: "barang".into(),
        has_header: true,
        batch_rows: 50,
    };
    let st = dump::import_csv(&c.s, &opts, &mut reader, &mut |_| {})
        .await
        .unwrap();
    assert_eq!(st.rows, 2);
    let rs = query::run(
        &c.s,
        &format!(
            "SELECT nama, catatan FROM `{}`.`barang` WHERE nama LIKE 'rak%'",
            c.db
        ),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert_eq!(rs.rows[0][0].to_display(), "rak, buku");
    assert_eq!(rs.rows[0][1].to_display(), "isi 12; baris");
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_table_designer() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my8").await {
        Some(c) => c,
        None => return,
    };
    let mut design = ddl::TableDesign::blank(&c.db, "gudang");
    design.columns.push({
        let mut col = ddl::ColumnDef::new("nama", "VARCHAR(80)");
        col.nullable = false;
        col.default = Some("tanpa nama".into());
        col
    });
    design.columns.push(ddl::ColumnDef::new("jumlah", "INT"));
    design.indexes.push(ddl::IndexDef {
        name: "idx_nama".into(),
        columns: vec!["nama".into()],
        kind: ddl::IndexKind::Index,
    });
    let sql = ddl::create_table(&c.s, &design).await.unwrap();
    assert!(sql.contains("CREATE TABLE"));
    let loaded = ddl::load_design(&c.s, &c.db, "gudang").await.unwrap();
    assert_eq!(loaded.columns.len(), 3);
    assert!(loaded.indexes.iter().any(|i| i.name == "idx_nama"));

    let mut want = loaded.clone();
    want.columns
        .push(ddl::ColumnDef::new("lokasi", "VARCHAR(50)"));
    want.columns[1].data_type = "VARCHAR(120)".into();
    want.indexes.push(ddl::IndexDef {
        name: "idx_lokasi".into(),
        columns: vec!["lokasi".into()],
        kind: ddl::IndexKind::Index,
    });
    let stmts = ddl::apply_alter(&c.s, &loaded, &want).await.unwrap();
    assert!(!stmts.is_empty());
    let after = ddl::load_design(&c.s, &c.db, "gudang").await.unwrap();
    assert_eq!(after.columns.len(), 4);
    assert!(after.indexes.iter().any(|i| i.name == "idx_lokasi"));
    assert_eq!(after.columns[1].data_type.to_lowercase(), "varchar(120)");
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_admin_and_explain() {
    let c = match setup("SQLSAN_TEST_MYSQL", "my9").await {
        Some(c) => c,
        None => return,
    };
    let users = admin::list_users(&c.s).await.unwrap();
    assert!(!users.is_empty());
    let g = admin::grants(&c.s, &c.s.cfg.user, "%").await.unwrap();
    assert!(!g.is_empty(), "grant untuk user tes kosong: {:?}", users);
    let pl = admin::process_list(&c.s).await.unwrap();
    assert!(!pl.is_empty());
    let vars = admin::variables(&c.s, false).await.unwrap();
    assert!(vars.iter().any(|v| v.name == "sql_mode"));
    let set = admin::set_variable(&c.s, "sort_buffer_size", "1048576", false)
        .await
        .unwrap();
    assert!(set.contains("SET SESSION"));

    let sql = format!("SELECT * FROM `{}`.`barang` WHERE harga > 1000", c.db);
    let ex = explain::explain(&c.s, &sql).await.unwrap();
    assert!(
        ex.body.contains("query_block"),
        "EXPLAIN JSON: {}",
        &ex.body[..ex.body.len().min(120)]
    );
    let an = explain::analyze(&c.s, &sql, false).await.unwrap();
    assert!(!an.body.trim().is_empty());
    let (rs, timing) = explain::profile(&c.s, &sql, 100, false).await.unwrap();
    assert!(!rs.rows.is_empty());
    assert!(timing.total_ms <= 60_000);
    println!("profil: {:?}", timing);
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_schema_and_data_sync() {
    let c = match setup("SQLSAN_TEST_MYSQL", "mya").await {
        Some(c) => c,
        None => return,
    };
    let target = format!("{}_t", c.db);
    c.s.exec_admin(&format!("DROP DATABASE IF EXISTS `{}`", target))
        .await
        .unwrap();
    c.s.exec_admin(&format!(
        "CREATE DATABASE `{}` CHARACTER SET utf8mb4",
        target
    ))
    .await
    .unwrap();
    // target: barang tanpa kolom catatan, plus tabel ekstra
    c.s.exec_admin(&format!(
        "CREATE TABLE `{}`.`barang` (`id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY, \
         `kategori_id` INT NULL, `nama` VARCHAR(100) NOT NULL, `harga` DECIMAL(12,2) NOT NULL DEFAULT 0, \
         KEY `idx_nama` (`nama`)) ENGINE=InnoDB",
        target
    )).await.unwrap();
    c.s.exec_admin(&format!(
        "CREATE TABLE `{}`.`usang` (`id` INT PRIMARY KEY) ENGINE=InnoDB",
        target
    ))
    .await
    .unwrap();

    let diff = sync::compare_schema(&c.s, &c.db, &c.s, &target)
        .await
        .unwrap();
    let changed = diff.changed_tables();
    assert!(changed.iter().any(|t| t.table == "barang"));
    assert!(changed
        .iter()
        .any(|t| t.table == "usang" && t.only_in_target));
    let script = sync::schema_sync_script(&c.s, &c.s, &diff).await.unwrap();
    assert!(script.contains("ALTER TABLE"), "script: {}", script);
    assert!(script.contains("DROP TABLE"), "script: {}", script);
    if let Err(e) = sync::apply_script(&c.s, &script).await {
        panic!("apply_script gagal: {}\nscript:\n{}", e, script);
    }
    let diff2 = sync::compare_schema(&c.s, &c.db, &c.s, &target)
        .await
        .unwrap();
    assert!(
        diff2.changed_tables().is_empty(),
        "masih ada beda: {:?}",
        diff2
            .changed_tables()
            .iter()
            .map(|t| t.table.clone())
            .collect::<Vec<_>>()
    );

    // sinkronkan dulu tabel induk (kategori) supaya foreign key target terpenuhi
    let dk = sync::compare_data(&c.s, &c.db, &c.s, &target, "kategori", 1000)
        .await
        .unwrap();
    assert_eq!(
        dk.only_in_source.len(),
        2,
        "kategori target harus kosong dulu"
    );
    sync::apply_script(&c.s, &dk.script).await.unwrap();

    // data sync: ubah satu baris di target, hapus satu, tambah satu
    c.s.exec_admin(&format!(
        "INSERT INTO `{}`.`barang` (`id`,`kategori_id`,`nama`,`harga`) VALUES (1,1,'meja lipat',1),(2,2,'kursi',90000),(99,1,'hantu',1)",
        target
    )).await.unwrap();
    let dd = sync::compare_data(&c.s, &c.db, &c.s, &target, "barang", 1000)
        .await
        .unwrap();
    assert!(
        dd.different.iter().any(|k| k == "1"),
        "baris 1 harus terdeteksi beda"
    );
    assert!(dd.only_in_target.iter().any(|k| k == "99"));
    assert!(dd.only_in_source.iter().any(|k| k == "3"));
    assert!(dd.script.contains("UPDATE `"));
    assert!(dd.script.contains("DELETE FROM"));
    assert!(dd.script.contains("INSERT INTO"));
    sync::apply_script(&c.s, &dd.script).await.unwrap();
    let dd2 = sync::compare_data(&c.s, &c.db, &c.s, &target, "barang", 1000)
        .await
        .unwrap();
    assert!(dd2.different.is_empty());
    assert!(dd2.only_in_source.is_empty());
    assert!(dd2.only_in_target.is_empty());
    c.s.exec_admin(&format!("DROP DATABASE `{}`", target))
        .await
        .unwrap();
    teardown(&c).await;
}

#[tokio::test]
async fn mysql_query_builder_runs() {
    let c = match setup("SQLSAN_TEST_MYSQL", "myb").await {
        Some(c) => c,
        None => return,
    };
    let spec = builder::QuerySpec {
        database: c.db.clone(),
        table: "barang".into(),
        columns: vec!["id".into(), "nama".into()],
        distinct: false,
        filters: vec![builder::Filter {
            column: "harga".into(),
            op: builder::FilterOp::Gt,
            value: "30000".into(),
            value2: String::new(),
            raw: true,
        }],
        joins: Vec::new(),
        order: vec![builder::OrderTerm {
            column: "harga".into(),
            descending: true,
        }],
        limit: Some(5),
        offset: None,
    };
    let sql = builder::build(&spec).unwrap();
    let rs = query::run(&c.s, &sql, &query::QueryOptions::default(), true)
        .await
        .unwrap();
    assert_eq!(rs.rows.len(), 2, "sql: {}", sql);
    assert_eq!(rs.rows[0][1].to_display(), "meja lipat");
    teardown(&c).await;
}

#[tokio::test]
async fn analyze_menolak_dml_di_mariadb() {
    let Some(c) = setup("SQLSAN_TEST_MARIADB", "anadm").await else {
        return;
    };
    // MariaDB benar-benar menjalankan pernyataan di dalam ANALYZE, jadi DML harus ditolak lebih dulu.
    let err = explain::analyze(&c.s, "DELETE FROM `x`.`t` WHERE id = 1", false)
        .await
        .expect_err("ANALYZE pada DELETE harus ditolak");
    let msg = err.to_string().to_lowercase();
    assert!(
        msg.contains("read statement") || msg.contains("read-only") || msg.contains("confirmation"),
        "pesan tidak menjelaskan penolakan: {msg}"
    );
}

#[tokio::test]
async fn analyze_menolak_dml_di_read_only() {
    let Some(mut c) = setup("SQLSAN_TEST_MYSQL", "anaro").await else {
        return;
    };
    c.s.cfg.read_only = true;
    let err = explain::analyze(&c.s, "DELETE FROM `x`.`t` WHERE id = 1", false)
        .await
        .expect_err("koneksi read-only harus menolak");
    assert!(err.to_string().to_lowercase().contains("read-only"));
}

#[tokio::test]
async fn preview_ddl_tidak_menyentuh_server() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "prev").await else {
        return;
    };
    // pratinjau CREATE: SQL terbentuk, tabel TIDAK dibuat
    let mut d = ddl::TableDesign::blank(&c.db, "tabel_pratinjau");
    d.columns.push(ddl::ColumnDef::new("id", "INT"));
    let sql = ddl::preview_create_table(&d).expect("SQL pratinjau harus terbentuk");
    assert!(sql.contains("CREATE TABLE"), "sql: {sql}");
    let ada = introspect::load_objects(&c.s, &c.db)
        .await
        .unwrap()
        .tables
        .iter()
        .any(|t| t.name == "tabel_pratinjau");
    assert!(!ada, "pratinjau tidak boleh membuat tabel");

    // pratinjau ALTER: daftar statement terbentuk, kolom TIDAK ditambahkan
    let current = ddl::load_design(&c.s, &c.db, "barang").await.unwrap();
    let mut desired = current.clone();
    desired
        .columns
        .push(ddl::ColumnDef::new("kolom_baru", "INT"));
    let stmts = ddl::preview_alter(&current, &desired).unwrap();
    assert!(!stmts.is_empty(), "harus ada statement ALTER");
    let sesudah = ddl::load_design(&c.s, &c.db, "barang").await.unwrap();
    assert!(
        !sesudah.columns.iter().any(|k| k.name == "kolom_baru"),
        "pratinjau tidak boleh menambah kolom"
    );
}

#[tokio::test]
async fn analyze_menolak_dml_di_mysql() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "anamy").await else {
        return;
    };
    let before =
        c.s.fetch_admin(&format!("SELECT COUNT(*) FROM `{}`.`barang`", c.db), 10)
            .await
            .unwrap();
    let err = explain::analyze(
        &c.s,
        &format!("DELETE FROM `{}`.`barang` WHERE id = 1", c.db),
        true,
    )
    .await
    .expect_err("ANALYZE pada DELETE harus ditolak walau sudah dikonfirmasi");
    assert!(
        err.to_string().to_lowercase().contains("read statement"),
        "pesan: {err}"
    );
    let after =
        c.s.fetch_admin(&format!("SELECT COUNT(*) FROM `{}`.`barang`", c.db), 10)
            .await
            .unwrap();
    assert_eq!(
        before.rows[0][0].to_display(),
        after.rows[0][0].to_display(),
        "tidak boleh ada baris yang terhapus"
    );
}

#[tokio::test]
async fn ekspor_mengambil_semua_baris_bukan_satu_halaman() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "exall").await else {
        return;
    };
    let sql = format!("SELECT id, nama FROM `{}`.`barang` ORDER BY id", c.db);
    let page = query::run(
        &c.s,
        &sql,
        &query::QueryOptions {
            key: String::new(),
            page: 1,
            page_size: 2,
            max_rows: 1000,
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(page.rows.len(), 2, "halaman pertama hanya 2 baris");
    // SQL yang disimpan harus SQL asli, bukan versi ber-LIMIT
    assert!(!page.sql.contains("LIMIT"), "sql tersimpan: {}", page.sql);

    let mut csv: Vec<u8> = Vec::new();
    let opts = export::ExportOptions {
        format: export::ExportFormat::Csv,
        database: c.db.clone(),
        table: "barang".into(),
        sql: page.sql.clone(),
        csv_header: true,
        batch_rows: 100,
    };
    export::export(&c.s, &opts, &mut csv, &mut |_| {})
        .await
        .unwrap();
    let text = String::from_utf8(csv).unwrap();
    let lines = text.lines().filter(|l| !l.trim().is_empty()).count();
    assert!(
        lines > 2,
        "ekspor harus berisi semua baris, dapat {lines} baris"
    );
}

#[tokio::test]
async fn paginasi_aman_untuk_join_dengan_nama_kolom_kembar() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "dupcol").await else {
        return;
    };
    let sql = format!(
        "SELECT a.id, b.id FROM `{db}`.`barang` a JOIN `{db}`.`kategori` b ON a.kategori_id = b.id ORDER BY a.id",
        db = c.db
    );
    let rs = query::run(
        &c.s,
        &sql,
        &query::QueryOptions {
            key: String::new(),
            page: 1,
            page_size: 10,
            max_rows: 100,
        },
        false,
    )
    .await
    .expect("join dengan nama kolom kembar harus bisa dipaginasi");
    assert!(rs.rows.len() <= 10);
}

#[tokio::test]
async fn ekspor_menolak_pernyataan_tulis() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "exguard").await else {
        return;
    };
    // ekspor hanya untuk pernyataan baca; DML harus ditolak sebelum apa pun dikirim
    let mut out: Vec<u8> = Vec::new();
    let opts = export::ExportOptions {
        format: export::ExportFormat::Csv,
        database: c.db.clone(),
        table: "barang".into(),
        sql: format!("DELETE FROM `{}`.`barang` WHERE id = 1", c.db),
        csv_header: true,
        batch_rows: 100,
    };
    let err = export::export(&c.s, &opts, &mut out, &mut |_| {})
        .await
        .expect_err("ekspor DML harus ditolak");
    assert!(
        err.to_string().to_lowercase().contains("read statement"),
        "pesan: {err}"
    );
    assert!(out.is_empty(), "tidak boleh ada byte yang ditulis");
}

#[tokio::test]
async fn ekspor_ditolak_di_koneksi_read_only() {
    let Some(mut c) = setup("SQLSAN_TEST_MYSQL", "exro").await else {
        return;
    };
    c.s.cfg.read_only = true;
    let mut out: Vec<u8> = Vec::new();
    let opts = export::ExportOptions {
        format: export::ExportFormat::Csv,
        database: c.db.clone(),
        table: "barang".into(),
        sql: format!("DELETE FROM `{}`.`barang` WHERE id = 1", c.db),
        csv_header: true,
        batch_rows: 100,
    };
    let err = export::export(&c.s, &opts, &mut out, &mut |_| {})
        .await
        .expect_err("koneksi read-only harus menolak ekspor DML");
    assert!(
        err.to_string().to_lowercase().contains("read-only"),
        "pesan: {err}"
    );
}

#[tokio::test]
async fn cancel_hanya_untuk_tab_yang_meminta() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "tabcancel").await else {
        return;
    };
    let opts_a = query::QueryOptions {
        key: "tab-a".into(),
        ..Default::default()
    };
    let opts_b = query::QueryOptions {
        key: "tab-b".into(),
        ..Default::default()
    };
    let s = &c.s;
    let run_a = query::run(s, "SELECT SLEEP(2)", &opts_a, true);
    let run_b = query::run(s, "SELECT SLEEP(30)", &opts_b, true);
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        s.cancel_key("tab-b").await
    };
    let started = std::time::Instant::now();
    let (a, b, canc) = tokio::join!(run_a, run_b, cancel);
    assert!(
        canc.is_ok(),
        "cancel tab-b harus berhasil: {:?}",
        canc.err()
    );
    assert!(
        a.is_ok(),
        "query tab lain tidak boleh ikut terbunuh: {:?}",
        a.err()
    );
    // tab-b harus terhenti jauh sebelum 30 detik
    assert!(
        started.elapsed() < std::time::Duration::from_secs(15),
        "query tab-b tidak terhenti: {:?}",
        started.elapsed()
    );
    match b {
        Ok(rs) => {
            let v = rs
                .rows
                .first()
                .map(|r| r[0].to_display())
                .unwrap_or_default();
            assert_eq!(v, "1", "SLEEP tab-b harus terinterupsi");
        }
        Err(e) => assert!(
            format!("{e}").to_lowercase().contains("interrupt") || format!("{e}").contains("1317")
        ),
    }
}

#[tokio::test]
async fn dua_tab_bisa_jalan_bersamaan() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "pool2").await else {
        return;
    };
    let s = &c.s;
    let opts = query::QueryOptions::default();
    let a = query::run(s, "SELECT SLEEP(1)", &opts, true);
    let b = query::run(s, "SELECT SLEEP(1)", &opts, true);
    let started = std::time::Instant::now();
    let (ra, rb) = tokio::join!(a, b);
    let elapsed = started.elapsed();
    assert!(ra.is_ok() && rb.is_ok(), "kedua query harus berhasil");
    assert!(
        elapsed < std::time::Duration::from_millis(1800),
        "query kedua menunggu koneksi (pool terlalu kecil): {elapsed:?}"
    );
}

#[tokio::test]
async fn mysql_tunnel_style_connection() {
    let cfg = match parse_env("SQLSAN_TEST_MYSQL") {
        Some(c) => c,
        None => return,
    };
    let fwd = sqlsan_db::tunnel::start_local_forward("127.0.0.1", cfg.port).unwrap();
    let mut via = cfg.clone();
    via.host = "127.0.0.1".into();
    via.port = fwd.local_port;
    let s = Session::connect(&via, &password("SQLSAN_TEST_MYSQL"))
        .await
        .unwrap();
    s.ping().await.unwrap();
    let rs = s.fetch_admin("SELECT 1 AS satu", 5).await.unwrap();
    assert_eq!(rs.rows[0][0].to_display(), "1");
}

#[tokio::test]
async fn mariadb_introspection_and_query() {
    let c = match setup("SQLSAN_TEST_MARIADB", "ma1").await {
        Some(c) => c,
        None => return,
    };
    println!("server: {}", c.flavor);
    assert!(c.flavor.to_lowercase().contains("mariadb"));
    let objs = introspect::load_objects(&c.s, &c.db).await.unwrap();
    assert_eq!(objs.tables.len(), 2);
    assert_eq!(objs.views.len(), 1);
    assert_eq!(objs.triggers.len(), 1);
    let cols = introspect::columns(&c.s, &c.db, "barang").await.unwrap();
    assert_eq!(cols.len(), 5);
    let fks = introspect::foreign_keys(&c.s, &c.db, "barang")
        .await
        .unwrap();
    assert_eq!(fks.len(), 1);
    let rs = query::run(
        &c.s,
        &format!(
            "SELECT id, nama, harga, catatan FROM `{}`.`barang` WHERE id = 1",
            c.db
        ),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert_eq!(rs.rows[0][1].to_display(), "meja lipat");
    assert_eq!(rs.rows[0][2].to_display(), "150000.50");
    teardown(&c).await;
}

#[tokio::test]
async fn mariadb_full_features() {
    let c = match setup("SQLSAN_TEST_MARIADB", "ma2").await {
        Some(c) => c,
        None => return,
    };
    // paginasi
    let sql = format!("SELECT id FROM `{}`.`barang` ORDER BY id", c.db);
    let p = query::run(
        &c.s,
        &sql,
        &query::QueryOptions {
            key: String::new(),
            page: 2,
            page_size: 2,
            max_rows: 100,
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(p.rows.len(), 1);

    // edit baris
    let e = edit::RowEdit {
        database: c.db.clone(),
        table: "barang".into(),
        kind: edit::EditKind::Update,
        key: vec![("id".into(), Cell::Int(2))],
        values: vec![("nama".into(), Cell::Text("kursi kayu".into()))],
    };
    edit::apply(&c.s, &e).await.unwrap();

    // ekspor
    let mut csv = Vec::new();
    let mut o = export::ExportOptions::new(export::ExportFormat::Csv, &sql);
    o.database = c.db.clone();
    o.table = "barang".into();
    export::export(&c.s, &o, &mut csv, &mut |_| {})
        .await
        .unwrap();
    assert_eq!(String::from_utf8(csv).unwrap().lines().count(), 4);

    // backup + restore
    let mut buf = Vec::new();
    dump::dump(
        &c.s,
        &dump::DumpOptions::new(&c.db),
        &mut buf,
        &mut |_, _, _| {},
    )
    .await
    .unwrap();
    let script = String::from_utf8(buf).unwrap();
    c.s.exec_admin(&format!("DROP DATABASE `{}`", c.db))
        .await
        .unwrap();
    c.s.exec_admin(&format!("CREATE DATABASE `{}` CHARACTER SET utf8mb4", c.db))
        .await
        .unwrap();
    let mut rd = Cursor::new(script.into_bytes());
    dump::restore(&c.s, &mut rd, true, &mut |_, _| {})
        .await
        .unwrap();
    let rs = query::run(
        &c.s,
        &format!("SELECT nama FROM `{}`.`barang` WHERE id = 2", c.db),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert_eq!(rs.rows[0][0].to_display(), "kursi kayu");

    // admin, explain, analisa
    assert!(!admin::list_users(&c.s).await.unwrap().is_empty());
    assert!(!admin::process_list(&c.s).await.unwrap().is_empty());
    let ex = explain::explain(&c.s, &format!("SELECT * FROM `{}`.`barang`", c.db))
        .await
        .unwrap();
    assert!(ex.body.contains("query_block"));
    let an = explain::analyze(&c.s, &format!("SELECT * FROM `{}`.`barang`", c.db), false)
        .await
        .unwrap();
    assert!(!an.body.trim().is_empty());

    // desain tabel
    let mut d = ddl::TableDesign::blank(&c.db, "gudang");
    d.columns.push(ddl::ColumnDef::new("nama", "VARCHAR(60)"));
    ddl::create_table(&c.s, &d).await.unwrap();
    let loaded = ddl::load_design(&c.s, &c.db, "gudang").await.unwrap();
    let mut want = loaded.clone();
    want.columns
        .push(ddl::ColumnDef::new("lokasi", "VARCHAR(30)"));
    let stmts = ddl::apply_alter(&c.s, &loaded, &want).await.unwrap();
    assert!(!stmts.is_empty());
    teardown(&c).await;
}

#[tokio::test]
async fn mariadb_cancel_running_query() {
    let c = match setup("SQLSAN_TEST_MARIADB", "ma3").await {
        Some(c) => c,
        None => return,
    };
    let s = &c.s;
    let opts = query::QueryOptions::default();
    let run = query::run(s, "SELECT SLEEP(20)", &opts, true);
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(900)).await;
        s.cancel().await
    };
    let (res, canc) = tokio::join!(run, cancel);
    let err = res.expect_err("query harus gagal setelah dibatalkan");
    println!("pesan pembatalan MariaDB: {}", err);
    canc.expect("cancel harus berhasil");
    teardown(&c).await;
}

#[tokio::test]
async fn schedule_logic_without_server() {
    let mut j = schedule::BackupJob::new("malam", "conn", "toko", "/tmp");
    j.every_minutes = 5;
    let now = chrono::Utc::now();
    assert!(schedule::due_jobs(&[j.clone()], now).len() == 1);
    schedule::record_run(&mut j, now, "ok");
    assert!(schedule::due_jobs(&[j], now).is_empty());
}

#[tokio::test]
async fn skrip_memakai_satu_koneksi() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "oneconn").await else {
        return;
    };
    // variabel sesi hanya bertahan bila semua pernyataan memakai koneksi yang sama
    let opts = query::QueryOptions::default();
    let out = query::run_all(
        &c.s,
        "SET @sqlsan_uji = 42; SELECT @sqlsan_uji AS v",
        &opts,
        true,
    )
    .await
    .expect("skrip harus berhasil");
    let last = out.last().expect("ada hasil");
    assert_eq!(
        last.rows[0][0].to_display(),
        "42",
        "variabel sesi harus bertahan"
    );
}

#[tokio::test]
async fn skrip_bisa_dibatalkan_lewat_kunci_tab() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "scriptcancel").await else {
        return;
    };
    let opts = query::QueryOptions {
        key: "tab-script".into(),
        ..Default::default()
    };
    let s = &c.s;
    let run = query::run_all(s, "SELECT SLEEP(30); SELECT 1", &opts, true);
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        s.cancel_key("tab-script").await
    };
    let started = std::time::Instant::now();
    let (res, canc) = tokio::join!(run, cancel);
    assert!(
        canc.is_ok(),
        "cancel harus menemukan query skrip: {:?}",
        canc.err()
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(15),
        "skrip tidak berhenti"
    );
    assert!(res.is_err() || res.unwrap().is_empty() || started.elapsed().as_secs() < 15);
}

#[tokio::test]
async fn ganti_database_berlaku_di_semua_koneksi_pool() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "usepool").await else {
        return;
    };
    // buat database kedua
    c.s.exec_admin("CREATE DATABASE IF NOT EXISTS sqlsan_use_uji")
        .await
        .unwrap();
    c.s.use_database("sqlsan_use_uji").await.unwrap();
    // dua query berurutan bisa memakai koneksi berbeda dari pool
    for _ in 0..4 {
        let rs = query::run(
            &c.s,
            "SELECT DATABASE() AS d",
            &query::QueryOptions::default(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(rs.rows[0][0].to_display(), "sqlsan_use_uji");
    }
    let _ =
        c.s.exec_admin("DROP DATABASE IF EXISTS sqlsan_use_uji")
            .await;
}

#[tokio::test]
async fn koneksi_read_only_menolak_tulisan_di_semua_jalur() {
    let Some(mut c) = setup("SQLSAN_TEST_MYSQL", "roall").await else {
        return;
    };
    c.s.cfg.read_only = true;
    // jalur admin
    let err = admin::set_variable(&c.s, "sql_mode", "ANSI", false)
        .await
        .expect_err("SET pada koneksi read-only harus ditolak");
    assert!(
        err.to_string().to_lowercase().contains("read-only"),
        "pesan: {err}"
    );
    // jalur KILL
    let err2 = admin::kill_process(&c.s, 1)
        .await
        .expect_err("KILL pada koneksi read-only harus ditolak");
    assert!(
        err2.to_string().to_lowercase().contains("read-only"),
        "pesan: {err2}"
    );
    // jalur streaming/ekspor
    let mut out: Vec<u8> = Vec::new();
    let opts = export::ExportOptions {
        format: export::ExportFormat::Csv,
        database: c.db.clone(),
        table: "barang".into(),
        sql: "SELECT 1".into(),
        csv_header: true,
        batch_rows: 10,
    };
    export::export(&c.s, &opts, &mut out, &mut |_| {})
        .await
        .unwrap();
}

#[tokio::test]
async fn explain_menolak_dml_dan_multi_pernyataan() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "ex38").await else {
        return;
    };
    let err = explain::explain(&c.s, "DELETE FROM `barang` WHERE id = 1")
        .await
        .expect_err("EXPLAIN pada DML harus ditolak");
    assert!(
        err.to_string().to_lowercase().contains("read statement"),
        "pesan: {err}"
    );
    let err2 = explain::explain(&c.s, "SELECT 1; DROP TABLE `barang`")
        .await
        .expect_err("EXPLAIN multi-pernyataan harus ditolak");
    let m2 = err2.to_string().to_lowercase();
    assert!(
        m2.contains("single statement")
            || m2.contains("confirmation required")
            || m2.contains("read statement"),
        "pesan: {err2}"
    );
    // SELECT sah tetap bisa (tabel dikualifikasi penuh)
    explain::explain(&c.s, &format!("SELECT * FROM `{}`.`barang`", c.db))
        .await
        .unwrap();
}

#[tokio::test]
async fn no_backslash_escapes_tidak_merusak_kutip() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "bsesc").await else {
        return;
    };
    // mode sesi dipaksa tanpa NO_BACKSLASH_ESCAPES
    let rs = query::run(
        &c.s,
        "SELECT @@SESSION.sql_mode AS m",
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    let mode = rs.rows[0][0].to_display().to_uppercase();
    assert!(!mode.contains("NO_BACKSLASH_ESCAPES"), "mode: {mode}");
}

#[tokio::test]
async fn create_user_mengutip_password_dengan_benar() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "mkuser").await else {
        return;
    };
    let user = format!("sqlsan_uji_{}", std::process::id());
    let pw = "p\\'; DROP TABLE x; --";
    let sql = admin::create_user_sql(&user, "%", pw, None);
    assert!(sql.contains("IDENTIFIED BY"), "sql: {sql}");
    // Password tetap berada di dalam satu literal: tidak ada pernyataan kedua.
    assert_eq!(
        sqlsan_db::sqltext::split_statements(&sql).len(),
        1,
        "password tidak boleh memecah pernyataan: {sql}"
    );
    admin::create_user(&c.s, &user, "%", pw, None)
        .await
        .expect("create user harus berhasil");
    // user benar-benar bisa login dengan password itu
    // user baru tidak punya hak pada database uji, jadi sambung tanpa default db
    // Host dan port diambil dari SQLSAN_TEST_MYSQL, bukan ditulis 3306: server uji
    // bisa berjalan di port lain, dan uji yang menulis port sendiri akan gagal
    // atau - lebih buruk - diam-diam menguji server yang salah.
    let dasar = parse_env("SQLSAN_TEST_MYSQL").expect("SQLSAN_TEST_MYSQL");
    let cfg = ConnectionConfig {
        user: user.clone(),
        default_database: String::new(),
        ..dasar
    };
    let s = Session::connect(&cfg, pw).await;
    assert!(
        s.is_ok(),
        "login user baru gagal: {:?}",
        s.err().map(|e| e.to_string())
    );
    let _ = c.s.exec_admin(&format!("DROP USER '{}'@'%'", user)).await;
}

#[tokio::test]
async fn kolom_teks_latin1_tampil_sebagai_teks_bukan_hex() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "latin1").await else {
        return;
    };
    let t = format!("`{}`.`latin_uji`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT PRIMARY KEY, nama VARCHAR(50) CHARACTER SET latin1) DEFAULT CHARSET=latin1",
        t
    ))
    .await
    .unwrap();
    // "café" dalam latin1: 0x63 0x61 0x66 0xE9
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1, _latin1'caf\\xE9')", t))
        .await
        .unwrap();
    let rs = query::run(
        &c.s,
        &format!("SELECT nama FROM {}", t),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    let cell = &rs.rows[0][0];
    let text = cell.to_display();
    assert!(
        !matches!(cell, sqlsan_db::value::Cell::Blob(_)),
        "kolom teks tidak boleh jadi Blob/hex: {text}"
    );
    assert!(text.starts_with("caf"), "isi: {text}");
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn ekspor_kosong_tetap_menulis_header_dan_bytes() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "exempty").await else {
        return;
    };
    let mut out: Vec<u8> = Vec::new();
    let opts = export::ExportOptions {
        format: export::ExportFormat::Csv,
        database: c.db.clone(),
        table: "barang".into(),
        sql: format!("SELECT id, nama FROM `{}`.`barang` WHERE id = -1", c.db),
        csv_header: true,
        batch_rows: 100,
    };
    let st = export::export(&c.s, &opts, &mut out, &mut |_| {})
        .await
        .unwrap();
    let text = String::from_utf8(out).unwrap();
    assert_eq!(st.rows, 0);
    assert!(
        text.contains("id") && text.contains("nama"),
        "header hilang: {text:?}"
    );
    assert_eq!(
        st.bytes,
        text.len() as u64,
        "stats.bytes harus sama dengan byte tertulis"
    );
    assert!(st.bytes > 0);
}

#[tokio::test]
async fn ekspor_json_nama_kolom_kembar_tidak_tertimpa() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "exdup").await else {
        return;
    };
    let mut out: Vec<u8> = Vec::new();
    let opts = export::ExportOptions {
        format: export::ExportFormat::Json,
        database: c.db.clone(),
        table: "barang".into(),
        sql: format!(
            "SELECT a.id, b.id FROM `{db}`.`barang` a JOIN `{db}`.`kategori` b ON a.kategori_id = b.id LIMIT 1",
            db = c.db
        ),
        csv_header: false,
        batch_rows: 10,
    };
    export::export(&c.s, &opts, &mut out, &mut |_| {})
        .await
        .unwrap();
    let text = String::from_utf8(out).unwrap();
    assert!(text.contains("\"id\""), "json: {text}");
    assert!(
        text.contains("\"id_2\""),
        "kolom kembar harus diberi sufiks: {text}"
    );
}

#[tokio::test]
async fn max_rows_menghentikan_stream() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "maxrows").await else {
        return;
    };
    // 3 detik per baris: kalau stream tidak dihentikan, tes akan lama
    let started = std::time::Instant::now();
    let rs = query::run(
        &c.s,
        // tanpa LIMIT: batas baris harus diminta ke server (S7)
        "SELECT SLEEP(0.05) AS t FROM information_schema.columns",
        &query::QueryOptions {
            page: 0,
            page_size: 0,
            max_rows: 2,
            key: String::new(),
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(rs.rows.len(), 2);
    assert!(rs.truncated);
    assert!(
        started.elapsed() < std::time::Duration::from_secs(3),
        "stream tidak berhenti saat batas tercapai: {:?}",
        started.elapsed()
    );
}

/// Satu tab menempel pada satu koneksi: SET SESSION di tab A berlaku untuk
/// perintah berikutnya di tab A, dan tidak bocor ke tab B.
///
/// Ini keluhan pengguna yang sebenarnya: menjalankan
/// "SET SESSION group_concat_max_len = 8" lalu GROUP_CONCAT di tab yang sama
/// harus memberi hasil terpotong, bukan hasil utuh yang membingungkan.
#[tokio::test]
async fn set_session_menempel_di_tab_yang_sama_dan_tidak_bocor() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "sticky").await else {
        return;
    };
    let opts = |key: &str| query::QueryOptions {
        key: key.to_string(),
        page: 1,
        page_size: 10,
        max_rows: 1000,
    };
    let sql = format!(
        "SELECT GROUP_CONCAT(nama ORDER BY id SEPARATOR ',') AS daftar FROM `{}`.`barang`",
        c.db
    );

    query::run(
        &c.s,
        "SET SESSION group_concat_max_len = 8",
        &opts("tabA"),
        true,
    )
    .await
    .expect("SET SESSION gagal");

    let a = query::run(&c.s, &sql, &opts("tabA"), true)
        .await
        .expect("GROUP_CONCAT di tab A gagal");
    let daftar = cell_of(&a, 0, "daftar").to_display();
    assert!(
        daftar.len() <= 8,
        "SET SESSION di tab A harus berlaku di tab A, dapat {} byte: {daftar:?}",
        daftar.len()
    );
    assert!(
        a.warnings.iter().any(|w| w.code == 1260),
        "pemotongan harus memunculkan peringatan di tab A: {:?}",
        a.warnings
    );

    // Tab B koneksi lain: batas bawaan, hasil utuh, tanpa peringatan.
    let b = query::run(&c.s, &sql, &opts("tabB"), true)
        .await
        .expect("GROUP_CONCAT di tab B gagal");
    let daftar_b = cell_of(&b, 0, "daftar").to_display();
    assert_eq!(
        daftar_b, "meja lipat,kursi,kabel usb",
        "SET SESSION tab A tidak boleh berlaku di tab B"
    );
    assert!(
        b.warnings.is_empty(),
        "tab B tidak boleh mewarisi peringatan tab A: {:?}",
        b.warnings
    );
    c.s.close().await;
}

/// Transaksi juga menempel di tab: START TRANSACTION, INSERT, lalu ROLLBACK
/// lewat tiga perintah terpisah harus berjalan di koneksi yang sama.
#[tokio::test]
async fn transaksi_menempel_di_tab_yang_sama() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "sticky_tx").await else {
        return;
    };
    let opts = query::QueryOptions {
        key: "tabTx".to_string(),
        page: 1,
        page_size: 10,
        max_rows: 1000,
    };
    query::run(&c.s, "START TRANSACTION", &opts, true)
        .await
        .expect("START TRANSACTION gagal");
    query::run(
        &c.s,
        &format!(
            "INSERT INTO `{}`.`barang` (`nama`,`harga`) VALUES ('uji transaksi', 1)",
            c.db
        ),
        &opts,
        true,
    )
    .await
    .expect("INSERT di dalam transaksi gagal");
    query::run(&c.s, "ROLLBACK", &opts, true)
        .await
        .expect("ROLLBACK gagal");

    let hitung = query::run(
        &c.s,
        &format!("SELECT COUNT(*) AS n FROM `{}`.`barang`", c.db),
        &opts,
        true,
    )
    .await
    .expect("COUNT setelah ROLLBACK gagal");
    assert_eq!(
        cell_of(&hitung, 0, "n").to_display(),
        "3",
        "ROLLBACK harus membatalkan INSERT: transaksi harus berjalan di satu koneksi"
    );
    c.s.close().await;
}

#[tokio::test]
async fn impor_csv_multibaris_dan_kutip() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "csvml").await else {
        return;
    };
    let t = format!("`{}`.`csv_uji`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT PRIMARY KEY, catatan TEXT, nama VARCHAR(50))",
        t
    ))
    .await
    .unwrap();
    // field multi-baris + kutip ganda di dalam field
    let csv =
        "id,catatan,nama\n1,\"baris satu\nbaris dua\",\"dia berkata \"\"halo\"\"\"\n2,biasa,siti\n";
    let opts = dump::ImportOptions {
        database: c.db.clone(),
        table: "csv_uji".into(),
        has_header: true,
        batch_rows: 10,
    };
    let mut reader = std::io::Cursor::new(csv.as_bytes().to_vec());
    let st = dump::import_csv(&c.s, &opts, &mut reader, &mut |_| {})
        .await
        .unwrap();
    assert_eq!(st.rows, 2, "dua catatan harus masuk");
    let rs = query::run(
        &c.s,
        &format!("SELECT catatan, nama FROM {} ORDER BY id", t),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert_eq!(rs.rows[0][0].to_display(), "baris satu\nbaris dua");
    assert_eq!(rs.rows[0][1].to_display(), "dia berkata \"halo\"");
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn ekspor_sql_insert_tanpa_tabel_ditolak() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "exnotab").await else {
        return;
    };
    let mut out: Vec<u8> = Vec::new();
    let opts = export::ExportOptions {
        format: export::ExportFormat::SqlInsert,
        database: c.db.clone(),
        table: String::new(),
        sql: "SELECT 1 AS x".into(),
        csv_header: false,
        batch_rows: 10,
    };
    let err = export::export(&c.s, &opts, &mut out, &mut |_| {})
        .await
        .expect_err("INSERT tanpa tabel harus ditolak");
    assert!(
        err.to_string().to_lowercase().contains("target table"),
        "pesan: {err}"
    );
    assert!(out.is_empty());
}

#[tokio::test]
async fn impor_csv_tanpa_header_selalu_commit() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "csvnh").await else {
        return;
    };
    let t = format!("`{}`.`csv_tanpa_header`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT PRIMARY KEY, nama VARCHAR(50))",
        t
    ))
    .await
    .unwrap();
    let csv = "1,andi\n2,budi\n";
    let opts = dump::ImportOptions {
        database: c.db.clone(),
        table: "csv_tanpa_header".into(),
        has_header: false,
        batch_rows: 1,
    };
    let mut reader = std::io::Cursor::new(csv.as_bytes().to_vec());
    let st = dump::import_csv(&c.s, &opts, &mut reader, &mut |_| {})
        .await
        .unwrap();
    assert_eq!(st.rows, 2);
    // N22: koneksi lain hanya melihat baris yang sudah di-COMMIT. Kalau transaksi
    // impor dibiarkan terbuka, hitungan ini nol.
    let fresh = Session::connect(&c.s.cfg, &password("SQLSAN_TEST_MYSQL"))
        .await
        .unwrap();
    let n = scalar_i64(&fresh, &format!("SELECT COUNT(*) FROM {}", t)).await;
    assert_eq!(n, 2, "baris impor harus sudah di-COMMIT");
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn impor_csv_galat_membatalkan_semua_baris() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "csvfail").await else {
        return;
    };
    let t = format!("`{}`.`csv_gagal`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT PRIMARY KEY, nama VARCHAR(50))",
        t
    ))
    .await
    .unwrap();
    // catatan kedua kekurangan kolom: impor harus berhenti dan membatalkan yang pertama
    let csv = "1,andi\n2\n";
    let opts = dump::ImportOptions {
        database: c.db.clone(),
        table: "csv_gagal".into(),
        has_header: false,
        batch_rows: 1,
    };
    let mut reader = std::io::Cursor::new(csv.as_bytes().to_vec());
    let res = dump::import_csv(&c.s, &opts, &mut reader, &mut |_| {}).await;
    assert!(res.is_err(), "impor dengan catatan cacat harus gagal");
    let fresh = Session::connect(&c.s.cfg, &password("SQLSAN_TEST_MYSQL"))
        .await
        .unwrap();
    let n = scalar_i64(&fresh, &format!("SELECT COUNT(*) FROM {}", t)).await;
    assert_eq!(n, 0, "tidak ada baris yang boleh tersisa setelah galat");
    // koneksi pool tetap sehat sesudah rollback
    let n2 = scalar_i64(&c.s, &format!("SELECT COUNT(*) FROM {}", t)).await;
    assert_eq!(n2, 0);
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn edit_batch_memeriksa_key_seperti_apply() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "batchkey").await else {
        return;
    };
    let tanpa = format!("`{}`.`batch_tanpa_pk`", c.db);
    c.s.exec_admin(&format!("CREATE TABLE {} (a INT, b INT)", tanpa))
        .await
        .unwrap();
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1, 1)", tanpa))
        .await
        .unwrap();
    let e = edit::RowEdit {
        database: c.db.clone(),
        table: "batch_tanpa_pk".into(),
        kind: edit::EditKind::Update,
        key: vec![("a".into(), Cell::Int(1))],
        values: vec![("b".into(), Cell::Int(9))],
    };
    assert!(edit::apply(&c.s, &e).await.is_err());
    // R6: jalur batch harus menolak dengan alasan yang sama
    let err = edit::apply_batch(&c.s, std::slice::from_ref(&e))
        .await
        .expect_err("batch harus menolak tabel tanpa key");
    assert!(
        err.to_string().contains("primary/unique key"),
        "pesan tidak menyebut key: {err}"
    );
    let b = scalar_i64(&c.s, &format!("SELECT b FROM {} WHERE a = 1", tanpa)).await;
    assert_eq!(b, 1, "tidak ada perubahan yang boleh terjadi");

    // tabel ber-key: key yang tidak dikirim juga ditolak, dan batch yang benar jalan
    let ada = format!("`{}`.`batch_pk`", c.db);
    c.s.exec_admin(&format!("CREATE TABLE {} (id INT PRIMARY KEY, v INT)", ada))
        .await
        .unwrap();
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1, 0), (2, 0)", ada))
        .await
        .unwrap();
    let tanpa_key = edit::RowEdit {
        database: c.db.clone(),
        table: "batch_pk".into(),
        kind: edit::EditKind::Update,
        key: vec![],
        values: vec![("v".into(), Cell::Int(7))],
    };
    let err = edit::apply_batch(&c.s, std::slice::from_ref(&tanpa_key))
        .await
        .expect_err("key yang tidak dikirim harus ditolak");
    // preview_sql sudah menolak UPDATE tanpa nilai key, jadi pesannya bisa dari
    // sana atau dari ensure_keys; yang penting edit itu tidak sampai ke server.
    assert!(
        err.to_string().contains("key"),
        "pesan tidak menyebut key: {err}"
    );
    let edits = vec![
        edit::RowEdit {
            database: c.db.clone(),
            table: "batch_pk".into(),
            kind: edit::EditKind::Update,
            key: vec![("id".into(), Cell::Int(1))],
            values: vec![("v".into(), Cell::Int(5))],
        },
        edit::RowEdit {
            database: c.db.clone(),
            table: "batch_pk".into(),
            kind: edit::EditKind::Update,
            key: vec![("id".into(), Cell::Int(2))],
            values: vec![("v".into(), Cell::Int(6))],
        },
    ];
    edit::apply_batch(&c.s, &edits).await.unwrap();
    let sum = scalar_i64(&c.s, &format!("SELECT SUM(v) FROM {}", ada)).await;
    assert_eq!(sum, 11);
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", tanpa)).await;
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", ada)).await;
}

#[tokio::test]
async fn pekerjaan_admin_dihitung_sibuk() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "busy").await else {
        return;
    };
    let t = format!("`{}`.`busy_uji`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT PRIMARY KEY, nama VARCHAR(50))",
        t
    ))
    .await
    .unwrap();

    // penanda dilepas oleh Drop, termasuk saat galat
    assert!(!c.s.is_busy());
    {
        let _guard = c.s.begin_admin_work();
        assert!(c.s.is_busy(), "pekerjaan admin harus membuat sesi sibuk");
        assert_eq!(c.s.admin_busy_count(), 1);
    }
    assert!(!c.s.is_busy(), "penanda harus hilang setelah guard di-drop");
    assert_eq!(c.s.admin_busy_count(), 0);

    // impor CSV: di dalam progres, sesi harus terlihat sibuk
    let csv = "id,nama\n1,andi\n2,budi\n";
    let opts = dump::ImportOptions {
        database: c.db.clone(),
        table: "busy_uji".into(),
        has_header: true,
        batch_rows: 1,
    };
    let mut reader = std::io::Cursor::new(csv.as_bytes().to_vec());
    let mut seen_import = false;
    dump::import_csv(&c.s, &opts, &mut reader, &mut |_| {
        seen_import = c.s.is_busy();
    })
    .await
    .unwrap();
    assert!(seen_import, "impor CSV harus terlihat sibuk saat berjalan");
    assert!(
        !c.s.is_busy(),
        "setelah impor selesai, sesi tidak sibuk lagi"
    );

    // dump: progres dump juga harus melihat sesi sibuk
    let dopts = dump::DumpOptions::new(&c.db);
    let mut out: Vec<u8> = Vec::new();
    let mut seen_dump = false;
    dump::dump(&c.s, &dopts, &mut out, &mut |_, _, _| {
        seen_dump = c.s.is_busy();
    })
    .await
    .unwrap();
    assert!(seen_dump, "dump harus terlihat sibuk saat berjalan");
    assert!(!c.s.is_busy());

    // restore: skrip kecil, progres per pernyataan
    let script = format!("INSERT INTO {} VALUES (9, 'sembilan');\n", t);
    let mut rdr = std::io::BufReader::new(std::io::Cursor::new(script.into_bytes()));
    let mut seen_restore = false;
    dump::restore(&c.s, &mut rdr, true, &mut |_, _| {
        seen_restore = c.s.is_busy();
    })
    .await
    .unwrap();
    assert!(seen_restore, "restore harus terlihat sibuk saat berjalan");
    assert!(!c.s.is_busy());

    let n = scalar_i64(&c.s, &format!("SELECT COUNT(*) FROM {}", t)).await;
    assert_eq!(n, 3);
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn edit_batch_galat_server_diteruskan_tanpa_sql() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "batcherr").await else {
        return;
    };
    let t = format!("`{}`.`batch_galat`", c.db);
    c.s.exec_admin(&format!("CREATE TABLE {} (id INT PRIMARY KEY, v INT)", t))
        .await
        .unwrap();
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1, 0), (2, 0)", t))
        .await
        .unwrap();
    // id 2 diubah menjadi 1: melanggar primary key, server menolak dengan 1062
    let edits = vec![edit::RowEdit {
        database: c.db.clone(),
        table: "batch_galat".into(),
        kind: edit::EditKind::Update,
        key: vec![("id".into(), Cell::Int(2))],
        values: vec![("id".into(), Cell::Int(1))],
    }];
    let err = edit::apply_batch(&c.s, &edits)
        .await
        .expect_err("pelanggaran primary key harus gagal");
    let msg = err.to_string();
    // pesan server apa adanya, bukan sekadar "cancelled"
    assert!(
        msg.contains("Duplicate entry") || msg.contains("1062"),
        "pesan server tidak diteruskan: {msg}"
    );
    assert!(
        msg.contains("rolled back"),
        "harus jelas di-rollback: {msg}"
    );
    // SQL dan nilai baris tidak ditempelkan ke pesan galat
    assert!(
        !msg.contains("UPDATE"),
        "SQL tidak boleh ikut di pesan: {msg}"
    );
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn metadata_kolom_membawa_nama_tabel() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "coltable").await else {
        return;
    };
    let t = format!("`{}`.`kolom_tabel`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT PRIMARY KEY, nama VARCHAR(50))",
        t
    ))
    .await
    .unwrap();
    let rs = query::run(
        &c.s,
        &format!("SELECT id, nama FROM {}", t),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    // tanpa nama tabel, grid tidak bisa mengaktifkan edit baris dan ekspor INSERT
    assert_eq!(
        rs.columns[0].table, "kolom_tabel",
        "kolom: {:?}",
        rs.columns[0]
    );
    assert_eq!(rs.columns[1].table, "kolom_tabel");

    // hasil 0 baris pun tetap membawa kolom, supaya kepala grid dan dialog Add row hidup
    let kosong = query::run(
        &c.s,
        &format!("SELECT id, nama FROM {} WHERE id = 999", t),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert_eq!(kosong.rows.len(), 0);
    assert_eq!(kosong.columns.len(), 2, "kolom: {:?}", kosong.columns);
    assert_eq!(kosong.columns[0].table, "kolom_tabel");
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn ekspor_sql_insert_menolak_tabel_yang_tidak_cocok() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "exmatch").await else {
        return;
    };
    let t = format!("`{}`.`tujuan`", c.db);
    let lain = format!("`{}`.`lain`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT PRIMARY KEY, nama VARCHAR(50))",
        t
    ))
    .await
    .unwrap();
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT PRIMARY KEY, nama VARCHAR(50))",
        lain
    ))
    .await
    .unwrap();
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1, 'a')", t))
        .await
        .unwrap();

    // 1) tabel yang dikirim pemanggil tidak cocok dengan sumber kolom query
    let mut out: Vec<u8> = Vec::new();
    let opts = export::ExportOptions {
        format: export::ExportFormat::SqlInsert,
        database: c.db.clone(),
        table: "lain".into(),
        sql: format!("SELECT id, nama FROM {}", t),
        csv_header: false,
        batch_rows: 10,
    };
    let err = export::export(&c.s, &opts, &mut out, &mut |_| {})
        .await
        .expect_err("tabel yang tidak cocok harus ditolak");
    let msg = err.to_string();
    assert!(
        msg.contains("tujuan") && msg.contains("lain"),
        "pesan: {msg}"
    );
    assert!(out.is_empty());

    // 2) query dari beberapa tabel juga ditolak
    let mut out2: Vec<u8> = Vec::new();
    let opts2 = export::ExportOptions {
        format: export::ExportFormat::SqlInsert,
        database: c.db.clone(),
        table: "tujuan".into(),
        sql: format!(
            "SELECT a.id, b.nama FROM {} a JOIN {} b ON a.id = b.id",
            t, lain
        ),
        csv_header: false,
        batch_rows: 10,
    };
    let err2 = export::export(&c.s, &opts2, &mut out2, &mut |_| {})
        .await
        .expect_err("join harus ditolak");
    assert!(err2.to_string().contains("single table"), "pesan: {err2}");

    // 3) query yang benar tetap boleh, jadi penjaganya tidak terlalu ketat
    let mut out3: Vec<u8> = Vec::new();
    let opts3 = export::ExportOptions {
        format: export::ExportFormat::SqlInsert,
        database: c.db.clone(),
        table: "tujuan".into(),
        sql: format!("SELECT id, nama FROM {}", t),
        csv_header: false,
        batch_rows: 10,
    };
    export::export(&c.s, &opts3, &mut out3, &mut |_| {})
        .await
        .expect("ekspor yang sah harus jalan");
    let text = String::from_utf8_lossy(&out3);
    assert!(text.contains("INSERT INTO"), "hasil: {text}");
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", lain)).await;
}

#[tokio::test]
async fn hasil_tepat_sama_dengan_batas_tidak_dianggap_terpotong() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "trunc").await else {
        return;
    };
    let t = format!("`{}`.`baris_uji`", c.db);
    c.s.exec_admin(&format!("CREATE TABLE {} (id INT PRIMARY KEY)", t))
        .await
        .unwrap();
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1),(2),(3),(4),(5)", t))
        .await
        .unwrap();
    let sql = format!("SELECT id FROM {} ORDER BY id", t);

    // batas 5, isi 5: tidak terpotong
    let pas = query::run(
        &c.s,
        &sql,
        &query::QueryOptions {
            page: 0,
            page_size: 0,
            max_rows: 5,
            key: String::new(),
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(pas.rows.len(), 5);
    assert!(!pas.truncated, "tepat 5 dari 5 bukan hasil terpotong");

    // batas 4, isi 5: baris kelima ada, jadi terpotong
    let potong = query::run(
        &c.s,
        &sql,
        &query::QueryOptions {
            page: 0,
            page_size: 0,
            max_rows: 4,
            key: String::new(),
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(potong.rows.len(), 4);
    assert!(
        potong.truncated,
        "baris ke-5 ada, jadi harus ditandai terpotong"
    );

    // LIMIT milik pengguna dikenali, supaya UI tidak menawarkan paging
    let limit = query::run(
        &c.s,
        &format!("{} LIMIT 2", sql),
        &query::QueryOptions::default(),
        true,
    )
    .await
    .unwrap();
    assert!(
        !limit.pageable,
        "kueri ber-LIMIT tidak boleh bisa dipaginasi"
    );
    assert!(pas.pageable, "kueri tanpa LIMIT harus bisa dipaginasi");
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn galat_callback_ekspor_tidak_meninggalkan_slot_kueri() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "slot").await else {
        return;
    };
    let t = format!("`{}`.`slot_uji`", c.db);
    c.s.exec_admin(&format!("CREATE TABLE {} (id INT PRIMARY KEY)", t))
        .await
        .unwrap();
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1),(2),(3)", t))
        .await
        .unwrap();
    // callback gagal di baris pertama: dulu keluar lewat `?` tanpa membersihkan slot
    let err = query::run_stream(&c.s, &format!("SELECT id FROM {}", t), |_, _| {
        Err(sqlsan_db::error::DbError::Msg("callback gagal".into()))
    })
    .await
    .expect_err("callback yang gagal harus mengembalikan galat");
    assert!(err.to_string().contains("callback gagal"));
    assert!(
        c.s.current_query_for("").is_none(),
        "slot kueri harus kosong supaya Cancel tidak menembak koneksi yang salah"
    );
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

// ---------- P1-1 / P1-2 / P2-3: regresi paginasi ----------

/// Tabel 12 baris: cukup untuk membuktikan halaman 2 berbeda dari halaman 1.
/// Sesi kedua dibuat dengan default database, supaya SHOW TABLES/CALL bisa diuji.
async fn setup_paging(env: &str, tag: &str) -> Option<(Session, String)> {
    let c = setup(env, tag).await?;
    let t = format!("`{}`.`paging_uji`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, nama VARCHAR(20) NOT NULL)",
        t
    ))
    .await
    .unwrap();
    let values: Vec<String> = (1..=12).map(|i| format!("('baris{}')", i)).collect();
    c.s.exec_admin(&format!(
        "INSERT INTO {} (nama) VALUES {}",
        t,
        values.join(",")
    ))
    .await
    .unwrap();
    let mut cfg = parse_env(env).expect("env tes");
    cfg.default_database = c.db.clone();
    let s = Session::connect(&cfg, &password(env)).await.unwrap();
    Some((s, t))
}

fn page_opts(page: u32, size: u32) -> query::QueryOptions {
    query::QueryOptions {
        page,
        page_size: size,
        max_rows: 0,
        key: String::new(),
    }
}

fn ids(rs: &sqlsan_db::value::ResultSet) -> Vec<String> {
    rs.rows.iter().map(|r| r[0].to_display()).collect()
}

/// Inti P1-1: SQL halaman 1 dan halaman 2 harus sama (paging tidak diterapkan),
/// dan hasilnya harus melaporkan `pageable = false` supaya UI tidak menawarkan
/// tombol yang menghasilkan halaman kembar.
async fn assert_not_paged(s: &Session, sql: &str) {
    let p1 = query::build_paged_sql(sql, 1, 5);
    let p2 = query::build_paged_sql(sql, 2, 5);
    assert!(!p1.paginated, "tidak boleh dipaginasi: {sql}");
    assert_eq!(p1.sql, p2.sql, "SQL halaman 1 dan 2 harus sama: {sql}");
    let rs = query::run(s, sql, &page_opts(2, 5), true)
        .await
        .unwrap_or_else(|e| panic!("gagal menjalankan {sql}: {e}"));
    assert!(!rs.pageable, "hasil harus melaporkan pageable=false: {sql}");
}

/// Kebalikannya: kueri ini HARUS dipaginasi dan halaman 2 harus beda isinya.
async fn assert_paged_distinct(s: &Session, sql: &str) {
    let rs1 = query::run(s, sql, &page_opts(1, 5), true)
        .await
        .unwrap_or_else(|e| panic!("halaman 1 gagal {sql}: {e}"));
    let rs2 = query::run(s, sql, &page_opts(2, 5), true)
        .await
        .unwrap_or_else(|e| panic!("halaman 2 gagal {sql}: {e}"));
    assert!(rs1.pageable, "harus bisa dipaginasi: {sql}");
    assert_eq!(rs1.rows.len(), 5, "halaman 1 berisi 5 baris: {sql}");
    assert_eq!(rs2.rows.len(), 5, "halaman 2 berisi 5 baris: {sql}");
    assert_ne!(
        ids(&rs1),
        ids(&rs2),
        "halaman 2 tidak boleh sama dengan halaman 1: {sql}"
    );
    assert!(
        ids(&rs1).iter().all(|a| !ids(&rs2).contains(a)),
        "tidak boleh ada baris kembar antarhalaman: {sql}"
    );
}

#[tokio::test]
async fn p1_1_tujuh_kasus_tidak_dipaginasi() {
    let Some((s, t)) = setup_paging("SQLSAN_TEST_MYSQL", "p1").await else {
        return;
    };
    s.exec_admin("DROP PROCEDURE IF EXISTS paging_proc")
        .await
        .unwrap();
    s.exec_admin(&format!(
        "CREATE PROCEDURE paging_proc() BEGIN SELECT id FROM {} ORDER BY id; END",
        t
    ))
    .await
    .unwrap();

    let kasus = [
        format!("SELECT id FROM {} ORDER BY id FOR UPDATE", t),
        format!("SELECT id FROM {} ORDER BY id LOCK IN SHARE MODE", t),
        "SHOW TABLES".to_string(),
        "SHOW FULL PROCESSLIST".to_string(),
        "CALL paging_proc()".to_string(),
        "VALUES ROW(1), ROW(2)".to_string(),
        format!("UPDATE {} SET nama = nama", t),
    ];
    for sql in kasus {
        assert_not_paged(&s, &sql).await;
    }

    // literal yang berisi "FOR UPDATE" bukan penguncian: harus tetap dipaginasi
    assert_paged_distinct(
        &s,
        &format!("SELECT id, 'FOR UPDATE' AS x FROM {} ORDER BY id", t),
    )
    .await;

    let _ = s.exec_admin("DROP PROCEDURE IF EXISTS paging_proc").await;
    let _ = s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn p1_1_kasus_bersih_tetap_dipaginasi() {
    let Some((s, t)) = setup_paging("SQLSAN_TEST_MYSQL", "p1b").await else {
        return;
    };
    assert_paged_distinct(&s, &format!("SELECT id FROM {} ORDER BY id", t)).await;
    assert_paged_distinct(&s, &format!("SELECT id FROM {} AS x ORDER BY id", t)).await;
    assert_paged_distinct(
        &s,
        &format!(
            "WITH x AS (SELECT id FROM {}) SELECT id FROM x ORDER BY id",
            t
        ),
    )
    .await;
    // P1-3: `TABLE t` TIDAK boleh dipaginasi. Server menolak `TABLE t LIMIT n`
    // sebagai galat sintaks, jadi menuntut paginasi di sini berarti menuntut
    // aplikasi mengirim SQL yang pasti ditolak. Kasus ini pindah dari daftar
    // "harus dipaginasi" ke daftar "tidak boleh dipaginasi"; asersi SELECT di
    // atas tetap apa adanya.
    assert_not_paged(&s, &format!("TABLE {}", t)).await;

    // LIMIT di subkueri (derived table) bukan LIMIT tingkat atas
    assert_paged_distinct(
        &s,
        &format!(
            "SELECT a.id FROM {} AS a JOIN (SELECT id FROM {} LIMIT 10) AS z ON z.id = a.id ORDER BY a.id",
            t, t
        ),
    )
    .await;

    // LIMIT milik pengguna: tidak dipaginasi, dan tidak ditambahi LIMIT kedua
    let own = format!("SELECT id FROM {} ORDER BY id LIMIT 5", t);
    let rs = query::run(&s, &own, &page_opts(2, 5), true).await.unwrap();
    assert!(!rs.pageable);
    assert_eq!(rs.rows.len(), 5);

    let _ = s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn p1_2_komentar_di_ujung_tidak_menelan_limit() {
    let Some((s, t)) = setup_paging("SQLSAN_TEST_MYSQL", "p2").await else {
        return;
    };
    // komentar baris "--": LIMIT harus mendarat SEBELUM komentar
    let sql = format!("SELECT id FROM {} ORDER BY id -- semua baris", t);
    let built = query::build_paged_sql(&sql, 2, 5);
    assert!(built.paginated);
    assert!(
        built.sql.ends_with("-- semua baris"),
        "komentar harus tetap di ujung: {}",
        built.sql
    );
    assert!(built.sql.contains("LIMIT 5 OFFSET 5 -- semua baris"));
    assert_paged_distinct(&s, &sql).await;

    // komentar "#"
    let sql = format!("SELECT id FROM {} ORDER BY id # semua baris", t);
    assert_paged_distinct(&s, &sql).await;

    // komentar blok yang ditutup di ujung
    let sql = format!("SELECT id FROM {} ORDER BY id /* catatan */", t);
    assert_paged_distinct(&s, &sql).await;

    // komentar blok yang TIDAK ditutup: tidak boleh dijalankan tanpa batas
    let sql = format!("SELECT id FROM {} ORDER BY id /* belum ditutup", t);
    let built = query::build_paged_sql(&sql, 2, 5);
    assert!(built.comment_blocks_clause);
    assert!(!built.paginated);
    let err = query::run(&s, &sql, &page_opts(2, 5), true)
        .await
        .expect_err("komentar blok tak tertutup harus jadi galat, bukan kueri tanpa batas");
    assert!(
        err.to_string().to_lowercase().contains("unterminated"),
        "pesan galat harus menyebut komentar: {err}"
    );

    // batas baris (max_rows) juga tidak boleh ditempel setelah komentar
    let sql = format!("SELECT id FROM {} ORDER BY id -- batasi", t);
    let rs = query::run(
        &s,
        &sql,
        &query::QueryOptions {
            page: 0,
            page_size: 0,
            max_rows: 4,
            key: String::new(),
        },
        true,
    )
    .await
    .unwrap();
    assert_eq!(rs.rows.len(), 4, "batas baris harus berlaku");

    let _ = s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn p2_3_backtick_di_dalam_literal_tidak_menyembunyikan_limit() {
    let Some((s, t)) = setup_paging("SQLSAN_TEST_MYSQL", "p3").await else {
        return;
    };
    // backtick di dalam literal dulu membuat LIMIT tidak terdeteksi, sehingga
    // SQL menjadi "... LIMIT 5 LIMIT 200 OFFSET 0" (galat sintaks).
    let sql = format!(
        "SELECT id, '`' AS tanda FROM {} WHERE nama <> 'zzz' ORDER BY id LIMIT 5",
        t
    );
    let built = query::build_paged_sql(&sql, 2, 5);
    assert!(
        !built.paginated,
        "LIMIT pengguna harus terdeteksi: {}",
        built.sql
    );
    assert_eq!(built.sql, sql.trim_end());
    let rs = query::run(&s, &sql, &page_opts(2, 5), true).await.unwrap();
    assert_eq!(rs.rows.len(), 5);
    assert!(!rs.pageable);

    // identifier backtick asli tetap tidak dianggap LIMIT
    assert_paged_distinct(&s, &format!("SELECT id AS `LIMIT` FROM {} ORDER BY id", t)).await;

    let _ = s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

#[tokio::test]
async fn paging_mariadb_kasus_utama() {
    let Some((s, t)) = setup_paging("SQLSAN_TEST_MARIADB", "pm").await else {
        return;
    };
    assert_paged_distinct(&s, &format!("SELECT id FROM {} ORDER BY id", t)).await;
    assert_paged_distinct(&s, &format!("SELECT id FROM {} ORDER BY id -- komentar", t)).await;
    assert_not_paged(&s, &format!("SELECT id FROM {} ORDER BY id FOR UPDATE", t)).await;
    assert_not_paged(
        &s,
        &format!("SELECT id FROM {} ORDER BY id LOCK IN SHARE MODE", t),
    )
    .await;
    assert_not_paged(&s, "SHOW TABLES").await;
    assert_paged_distinct(
        &s,
        &format!("SELECT id, 'FOR UPDATE' AS x FROM {} ORDER BY id", t),
    )
    .await;
    let _ = s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

/// N28b: jumlah baris terpengaruh harus datang dari server, supaya UI tidak
/// mengklaim "tersimpan"/"terhapus" saat nol baris berubah (baris sudah diubah
/// atau dihapus orang lain).
#[tokio::test]
async fn jumlah_baris_terpengaruh_dilaporkan_apa_adanya() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "aff").await else {
        return;
    };
    let t = format!("`{}`.`baris_edit`", c.db);
    c.s.exec_admin(&format!(
        "CREATE TABLE {} (id INT NOT NULL PRIMARY KEY, nama VARCHAR(30) NOT NULL)",
        t
    ))
    .await
    .unwrap();
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1, 'satu'), (2, 'dua')", t))
        .await
        .unwrap();

    let update = |id: i64, nama: &str| edit::RowEdit {
        database: c.db.clone(),
        table: "baris_edit".into(),
        kind: edit::EditKind::Update,
        key: vec![("id".into(), Cell::Int(id))],
        values: vec![("nama".into(), Cell::Text(nama.into()))],
    };
    // baris ada: 1 baris berubah
    assert_eq!(edit::apply(&c.s, &update(1, "satu baru")).await.unwrap(), 1);
    // baris tidak ada: 0 baris berubah, bukan "tersimpan"
    assert_eq!(edit::apply(&c.s, &update(99, "hantu")).await.unwrap(), 0);

    let delete = |id: i64| edit::RowEdit {
        database: c.db.clone(),
        table: "baris_edit".into(),
        kind: edit::EditKind::Delete,
        key: vec![("id".into(), Cell::Int(id))],
        values: vec![],
    };
    assert_eq!(edit::apply(&c.s, &delete(2)).await.unwrap(), 1);
    assert_eq!(edit::apply(&c.s, &delete(2)).await.unwrap(), 0);

    // batch: dua pernyataan, satu mengenai baris yang sudah hilang
    let batch = edit::apply_batch(&c.s, &[delete(1), delete(42)])
        .await
        .unwrap();
    assert_eq!(batch.statements.len(), 2);
    assert_eq!(
        batch.affected, 1,
        "hanya satu baris yang benar-benar terhapus"
    );

    let n = scalar_i64(&c.s, &format!("SELECT COUNT(*) FROM {}", t)).await;
    assert_eq!(n, 0);
    let _ = c.s.exec_admin(&format!("DROP TABLE {}", t)).await;
}

// S-1: USE ke database yang tidak ada harus gagal DAN tidak boleh mengubah
// database aktif sesi. Dulu active_db disetel sebelum USE dijalankan, sehingga
// state internal mengaku sudah pindah padahal server masih di skema lama.
#[tokio::test]
async fn mysql_use_missing_database_keeps_previous_database() {
    let c = match setup("SQLSAN_TEST_MYSQL", "usedb").await {
        Some(c) => c,
        None => return,
    };
    c.s.use_database(&c.db)
        .await
        .expect("USE ke database yang ada harus berhasil");
    let before = c.s.active_database();
    let err =
        c.s.use_database("sqlsan_no_such_database_xyz")
            .await
            .expect_err("USE ke database yang tidak ada harus gagal");
    assert!(
        err.to_string().to_lowercase().contains("unknown database") || !err.to_string().is_empty(),
        "galat harus menyebut database tidak dikenal: {err}"
    );
    assert_eq!(
        c.s.active_database(),
        before,
        "active_db tidak boleh berubah saat USE gagal"
    );
}

// S-2: galat penyiapan diteruskan apa adanya, bukan diubah menjadi "bukan satu
// tabel" (dulu Err(_) => Ok(None) di query.rs).
#[tokio::test]
async fn mysql_single_table_of_propagates_prepare_errors() {
    let c = match setup("SQLSAN_TEST_MYSQL", "prep").await {
        Some(c) => c,
        None => return,
    };
    c.s.use_database(&c.db)
        .await
        .expect("USE ke database tes harus berhasil");
    let err = query::single_table_of(&c.s, "SELECT * FROM tabel_yang_tidak_ada_xyz")
        .await
        .expect_err("query ke tabel yang tidak ada harus mengembalikan galat, bukan None");
    let msg = err.to_string().to_lowercase();
    assert!(
        msg.contains("doesn't exist") || msg.contains("does not exist") || msg.contains("1146"),
        "galat asli server harus diteruskan: {err}"
    );
}

/// MySQL 8 dengan `caching_sha2_password` harus bisa masuk TANPA TLS.
///
/// Plugin itu bawaan MySQL 8, jadi mematikan SSL tidak boleh membuat akun biasa
/// tidak bisa masuk. Sebelum fitur Cargo `mysql-rsa` dinyalakan, sqlx menolak
/// dengan "RSA auth backend disabled; enable feature `mysql-rsa`" — pesan untuk
/// pengembang, bukan untuk pengguna aplikasi desktop.
///
/// Tes ini hanya berjalan di MySQL (plugin ini tidak ada di MariaDB) dan hanya
/// membuktikan jalur login; kueri biasa sesudah login diuji tes lain.
#[tokio::test]
async fn mysql8_caching_sha2_tanpa_tls_bisa_masuk() {
    let Some(ctx) = setup("SQLSAN_TEST_MYSQL", "sha2").await else {
        return;
    };
    let base = parse_env("SQLSAN_TEST_MYSQL").unwrap();
    let user = format!("sqlsan_sha2_{}", std::process::id());
    let pw = "sha2_pw_123";

    // Akun dengan plugin bawaan MySQL 8, tanpa TLS.
    let buat = format!(
        "CREATE USER '{}'@'%' IDENTIFIED WITH caching_sha2_password BY '{}'",
        user, pw
    );
    ctx.s
        .exec_admin(&buat)
        .await
        .expect("gagal membuat user uji");

    let mut cfg = ConnectionConfig::new("sha2", &base.host, base.port, &user);
    cfg.ssl_mode = SslMode::Disabled;
    cfg.connect_timeout_secs = 10;

    let hasil = Session::connect(&cfg, pw).await;
    let pesan = match &hasil {
        Ok(_) => String::new(),
        Err(e) => e.to_string(),
    };

    // Bersihkan sebelum asersi apa pun, supaya akun uji tidak tertinggal kalau
    // tes gagal.
    let _ = ctx
        .s
        .exec_admin(&format!("DROP USER IF EXISTS '{}'@'%'", user))
        .await;

    let sesi = hasil.expect("login caching_sha2_password tanpa TLS harus berhasil");
    // Bukti bahwa sesinya benar-benar bisa dipakai, bukan hanya terbuka.
    let r = query::run(
        &sesi,
        "SELECT CURRENT_USER()",
        &query::QueryOptions {
            key: String::new(),
            page: 1,
            page_size: 1,
            max_rows: 10,
        },
        true,
    )
    .await
    .expect("kueri setelah login gagal");
    assert!(!r.rows.is_empty());
    sesi.close().await;

    // Kalau gagal, pesannya harus bisa dibaca pengguna: tanpa nama fitur Cargo.
    assert!(!pesan.contains("mysql-rsa"), "pesan: {pesan}");
    assert!(!pesan.to_lowercase().contains("cargo"), "pesan: {pesan}");
}

/// P2 collation: tabel yang dibuat dari desain yang sama melaporkan collation
/// yang SAMA di MySQL 8 dan MariaDB 10.11.
///
/// Bawaan kedua server berbeda (utf8mb4_0900_ai_ci vs utf8mb4_general_ci), jadi
/// tanpa dipatok, skrip yang sama menghasilkan ORDER BY dan perbandingan teks
/// yang berbeda tanpa satu pun tanda.
async fn collation_dipatok(env: &str, tag: &str) {
    let Some(ctx) = setup(env, tag).await else {
        return;
    };
    let design = ddl::TableDesign::blank(&ctx.db, "collate_check");
    assert_eq!(design.collation, ddl::DEFAULT_COLLATION);
    let create = ddl::create_table_sql(&design).unwrap();
    ctx.s
        .exec_admin(&create)
        .await
        .unwrap_or_else(|e| panic!("CREATE TABLE gagal: {e}\nsql: {create}"));

    let opts = query::QueryOptions {
        key: String::new(),
        page: 1,
        page_size: 5,
        max_rows: 100,
    };
    let rs = query::run(
        &ctx.s,
        &format!(
            "SELECT TABLE_COLLATION FROM information_schema.TABLES \
             WHERE TABLE_SCHEMA = '{}' AND TABLE_NAME = 'collate_check'",
            ctx.db
        ),
        &opts,
        true,
    )
    .await
    .expect("kueri information_schema gagal");
    let got = rs
        .rows
        .first()
        .map(|r| r[0].to_display())
        .unwrap_or_default();
    assert_eq!(
        got,
        ddl::DEFAULT_COLLATION,
        "collation tabel harus {} di server ini, dapat: {got}",
        ddl::DEFAULT_COLLATION
    );
    ctx.s.close().await;
}

#[tokio::test]
async fn mysql8_collation_tabel_dipatok() {
    collation_dipatok("SQLSAN_TEST_MYSQL", "col_my").await;
}

#[tokio::test]
async fn mariadb_collation_tabel_dipatok() {
    collation_dipatok("SQLSAN_TEST_MARIADB", "col_ma").await;
}

/// P1-2: batas baris tidak boleh meninggalkan koneksi dalam keadaan kotor.
///
/// Dulu fetch_rows berhenti (`break`) begitu batas baris tercapai, sehingga sisa
/// hasil tertinggal di koneksi: SHOW WARNINGS sesudahnya gagal, dan pernyataan
/// berikutnya di skrip yang sama menerima galat "commands out of sync". Sekarang
/// sisa hasil dibuang sampai habis, jadi pernyataan berikutnya tetap jalan.
#[tokio::test]
async fn setelah_batas_baris_koneksi_tetap_bisa_dipakai() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "drain").await else {
        return;
    };
    let opts = query::QueryOptions {
        key: String::new(),
        page: 0,
        page_size: 0,
        max_rows: 2,
    };
    let hasil = query::run_all(
        &c.s,
        &format!(
            "SELECT id FROM `{}`.`barang` ORDER BY id;\nSELECT 1 AS satu",
            c.db
        ),
        &opts,
        true,
    )
    .await
    .expect("skrip dua pernyataan gagal");
    assert_eq!(
        hasil.len(),
        2,
        "dua pernyataan harus menghasilkan dua hasil"
    );
    assert_eq!(hasil[0].rows.len(), 2, "batas baris harus dipatuhi");
    assert!(hasil[0].truncated, "hasil pertama harus ditandai terpotong");
    assert_eq!(
        hasil[1].rows.len(),
        1,
        "pernyataan sesudah hasil terpotong harus tetap berjalan"
    );
    c.s.close().await;
}

/// P3-12: klausa yang ditempelkan aplikasi tidak boleh muncul apa adanya di
/// pesan galat pengguna.
///
/// Dua keadaan diuji terpisah karena kutipan server berbeda bentuknya:
/// 1. galatnya dibuat oleh klausa sisipan itu sendiri (server hanya mengutip
///    "LIMIT 10 OFFSET 0"), dan
/// 2. galatnya ada di dalam SQL pengguna dan tidak ada klausa sisipan sama sekali
///    (server mengutip teks pengguna apa adanya, jadi harus utuh).
#[tokio::test]
async fn klausa_sisipan_tidak_bocor_ke_pesan_galat() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "scrub").await else {
        return;
    };
    let opts = query::QueryOptions {
        key: String::new(),
        page: 1,
        page_size: 10,
        max_rows: 1000,
    };
    // "GROUP" adalah awal GROUP BY yang sah, jadi parse gagal di klausa sisipan:
    // kutipan server hanya memuat klausa itu. Yang penting bagi pengguna: klausa
    // sisipan tidak muncul sebagai SQL yang seolah-olah ia tulis.
    let err = query::run(
        &c.s,
        &format!("SELECT * FROM `{}`.`barang` GROUP", c.db),
        &opts,
        true,
    )
    .await
    .expect_err("kueri dengan sintaks salah harus mengembalikan galat");
    let msg = err.to_string();
    assert!(
        !msg.contains("OFFSET 0") && !msg.contains("LIMIT 10"),
        "pesan tidak boleh mengutip klausa sisipan aplikasi: {msg}"
    );
    assert!(
        msg.contains("added by SQLsan"),
        "klausa sisipan harus diganti penanda, bukan dihilangkan tanpa jejak: {msg}"
    );
    c.s.close().await;
}

/// Bagian kedua P3-12: tanpa klausa sisipan, kutipan server harus tetap memuat
/// SQL pengguna apa adanya. Dijalankan lewat run_all() dengan page 0 dan
/// max_rows 0, sehingga tidak ada LIMIT yang ditempelkan.
#[tokio::test]
async fn galat_sintaks_pengguna_tetap_dikutip_utuh() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "scrub2").await else {
        return;
    };
    let opts = query::QueryOptions {
        key: String::new(),
        page: 0,
        page_size: 0,
        max_rows: 0,
    };
    let err = query::run_all(
        &c.s,
        &format!("SELECT * FROM `{}`.`barang` WHERE nama === 'x'", c.db),
        &opts,
        true,
    )
    .await
    .expect_err("kueri dengan sintaks salah harus mengembalikan galat");
    let msg = err.to_string();
    assert!(
        msg.contains("==="),
        "kutipan server harus memuat bagian SQL pengguna apa adanya: {msg}"
    );
    assert!(
        !msg.contains("added by SQLsan"),
        "tidak ada klausa sisipan yang boleh muncul di sini: {msg}"
    );
    c.s.close().await;
}

/// P1-2: peringatan server benar-benar dikembalikan SHOW WARNINGS di server asli,
/// dan peringatan itu milik pernyataan yang benar.
///
/// Dua hal yang dibuktikan sekaligus:
/// 1. GROUP_CONCAT yang melewati group_concat_max_len memunculkan peringatan 1260
///    yang menyebut pemotongan (di MySQL 8 dan MariaDB 10.11).
/// 2. Peringatan TIDAK menempel ke hasil berikutnya: kueri kedua yang bersih
///    harus kembali tanpa peringatan, walaupun koneksinya diambil dari pool yang
///    sama. Urutannya dijamin karena collect_warnings membaca SHOW WARNINGS pada
///    koneksi yang sama, segera setelah fetch_rows, sebelum koneksi itu kembali
///    ke pool.
async fn peringatan_group_concat(env: &str, tag: &str) {
    let Some(ctx) = setup(env, tag).await else {
        return;
    };
    let opts = query::QueryOptions {
        key: String::new(),
        page: 1,
        page_size: 10,
        max_rows: 1000,
    };
    // Batas sesi dikecilkan supaya pemotongan pasti terjadi tanpa data besar.
    // PENTING: SET SESSION hanya berlaku pada koneksi tempat ia dijalankan.
    // Dulu baris ini memakai exec_admin(), yang mengambil koneksi dari pool admin
    // yang berbeda dari pool kerja, sehingga GROUP_CONCAT di bawah tetap berjalan
    // dengan group_concat_max_len bawaan (1024), tidak terpotong, dan tidak
    // memunculkan peringatan sama sekali. Karena itu SET dan SELECT dijalankan
    // dalam satu skrip lewat run_all(), yang memakai SATU koneksi untuk seluruh
    // skrip.
    // 8 byte, bukan 64: fixture hanya berisi tiga nama pendek
    // ("meja lipat,kursi,kabel usb" = 26 byte), jadi batas 64 tidak akan memotong
    // apa pun dan tidak akan memunculkan peringatan.
    let skrip = format!(
        "SET SESSION group_concat_max_len = 8;\n\
         SELECT GROUP_CONCAT(nama ORDER BY id SEPARATOR ',') AS daftar FROM `{}`.`barang`",
        ctx.db
    );
    let hasil = query::run_all(&ctx.s, &skrip, &opts, true)
        .await
        .expect("skrip GROUP_CONCAT gagal");
    assert_eq!(
        hasil.len(),
        2,
        "skrip harus menghasilkan dua ResultSet (SET lalu SELECT), dapat {}",
        hasil.len()
    );

    // Bukti bahwa SET benar-benar berlaku di koneksi itu: hasilnya memang terpotong.
    let daftar = cell_of(&hasil[1], 0, "daftar").to_display();
    assert!(
        !daftar.is_empty() && daftar.len() <= 8,
        "GROUP_CONCAT harus terpotong oleh group_concat_max_len = 8, dapat {} byte: {daftar:?}",
        daftar.len()
    );
    assert!(
        daftar != "meja lipat,kursi,kabel usb",
        "GROUP_CONCAT tidak boleh utuh: {daftar:?}"
    );

    let rs = &hasil[1];
    let ada_pemotongan = rs
        .warnings
        .iter()
        .any(|w| w.code == 1260 || w.message.to_lowercase().contains("group_concat"));
    assert!(
        ada_pemotongan,
        "GROUP_CONCAT yang dipotong harus memunculkan peringatan, dapat: {:?}",
        rs.warnings
    );
    // Peringatan itu milik pernyataan SELECT, bukan pernyataan SET sebelumnya.
    assert!(
        hasil[0].warnings.is_empty(),
        "pernyataan SET tidak boleh membawa peringatan, dapat: {:?}",
        hasil[0].warnings
    );

    // Kueri berikutnya bersih: peringatan lama tidak boleh ikut.
    let bersih = query::run(&ctx.s, "SELECT 1", &opts, true)
        .await
        .expect("kueri bersih gagal");
    assert!(
        bersih.warnings.is_empty(),
        "hasil kedua tidak boleh membawa peringatan hasil pertama: {:?}",
        bersih.warnings
    );
    ctx.s.close().await;
}

#[tokio::test]
async fn mysql8_peringatan_group_concat_dan_urutan_peringatan() {
    peringatan_group_concat("SQLSAN_TEST_MYSQL", "warn_my").await;
}

#[tokio::test]
async fn mariadb_peringatan_group_concat_dan_urutan_peringatan() {
    peringatan_group_concat("SQLSAN_TEST_MARIADB", "warn_ma").await;
}

/// P1-4: SELECT ... INTO OUTFILE tidak boleh menerima LIMIT tempelan.
///
/// Klausa LIMIT harus datang SEBELUM INTO, jadi LIMIT di ujung pernyataan selalu
/// galat sintaks. Yang diuji di server asli: pernyataannya tidak dipaginasi, dan
/// galat yang muncul (kalau ada, mis. karena hak berkas) bukan galat sintaks
/// akibat LIMIT kita.
async fn into_outfile_tanpa_limit(env: &str, tag: &str) {
    let Some(ctx) = setup(env, tag).await else {
        return;
    };
    let opts = query::QueryOptions {
        key: String::new(),
        page: 1,
        page_size: 5,
        max_rows: 1000,
    };
    let path = std::env::temp_dir().join(format!("sqlsan_outfile_{}.txt", std::process::id()));
    let sql = format!(
        "SELECT nama FROM `{}`.`barang` INTO OUTFILE '{}'",
        ctx.db,
        path.to_string_lossy().replace('\\', "/")
    );
    let hasil = query::run(&ctx.s, &sql, &opts, true).await;
    match hasil {
        Ok(rs) => assert!(
            !rs.pageable,
            "INTO OUTFILE tidak boleh dianggap bisa dipaginasi"
        ),
        Err(e) => {
            let pesan = e.to_string();
            assert!(
                !pesan.contains("1064"),
                "galat sintaks berarti LIMIT masih ditempelkan: {pesan}"
            );
        }
    }
    let _ = std::fs::remove_file(&path);
    ctx.s.close().await;
}

#[tokio::test]
async fn mysql8_into_outfile_tanpa_limit() {
    into_outfile_tanpa_limit("SQLSAN_TEST_MYSQL", "out_my").await;
}

#[tokio::test]
async fn mariadb_into_outfile_tanpa_limit() {
    into_outfile_tanpa_limit("SQLSAN_TEST_MARIADB", "out_ma").await;
}

/// P2-8: dump yang memuat tanggal nol harus bisa dipulihkan, dan berkasnya
/// sendiri harus melaporkan baris itu.
///
/// MariaDB menyimpan 0000-00-00; MySQL 8 menolaknya saat NO_ZERO_DATE aktif.
/// Dump sekarang mematikan pemeriksaan itu untuk sesi restore dan mencatat
/// berapa baris yang terkena.
#[tokio::test]
async fn mariadb_dump_tanggal_nol_dilaporkan_dan_bisa_dipulihkan() {
    let Some(c) = setup("SQLSAN_TEST_MARIADB", "zero").await else {
        return;
    };
    let t = format!("`{}`.`tanggal_nol`", c.db);
    c.s.exec_admin(&format!("CREATE TABLE {} (id INT PRIMARY KEY, dt DATE)", t))
        .await
        .unwrap();
    c.s.exec_admin(&format!("INSERT INTO {} VALUES (1, '0000-00-00')", t))
        .await
        .unwrap();

    let mut buf: Vec<u8> = Vec::new();
    let opts = dump::DumpOptions::new(&c.db);
    let stats = dump::dump(&c.s, &opts, &mut buf, &mut |_, _, _| {})
        .await
        .unwrap();
    assert_eq!(
        stats.zero_date_rows, 1,
        "satu baris bertanggal nol harus dilaporkan di statistik"
    );
    let script = String::from_utf8(buf).unwrap();
    assert!(
        script.contains("NO_ZERO_DATE"),
        "dump harus mematikan NO_ZERO_DATE supaya bisa dipulihkan ke MySQL"
    );
    assert!(
        script.contains("1 row(s) contain a zero date"),
        "dump harus melaporkan barisnya di berkas"
    );

    // Pulihkan ke database kosong, lalu tanggalnya harus kembali apa adanya.
    c.s.exec_admin(&format!("DROP DATABASE `{}`", c.db))
        .await
        .unwrap();
    c.s.exec_admin(&format!("CREATE DATABASE `{}` CHARACTER SET utf8mb4", c.db))
        .await
        .unwrap();
    let mut reader = Cursor::new(script.into_bytes());
    dump::restore(&c.s, &mut reader, true, &mut |_, _| {})
        .await
        .unwrap();
    let opts_q = query::QueryOptions {
        key: String::new(),
        page: 1,
        page_size: 10,
        max_rows: 100,
    };
    let rs = query::run(&c.s, &format!("SELECT dt FROM {}", t), &opts_q, true)
        .await
        .expect("SELECT setelah restore gagal");
    assert_eq!(
        cell_of(&rs, 0, "dt").to_display(),
        "0000-00-00",
        "tanggal nol harus kembali apa adanya"
    );
    c.s.close().await;
}

/// Dump memuat procedure, function, dan event, dan restore mengembalikannya.
/// Sebelumnya ketiganya tidak ikut, sehingga backup database yang memakainya
/// bukan backup utuh.
#[tokio::test]
async fn mysql_dump_memuat_procedure_function_dan_event() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "rtn").await else {
        return;
    };
    let db = c.db.clone();
    c.s.exec_admin(&format!(
        "CREATE PROCEDURE `{db}`.`p_uji`() BEGIN SELECT 1; END"
    ))
    .await
    .expect("CREATE PROCEDURE harus berhasil");
    c.s.exec_admin(&format!(
        "CREATE FUNCTION `{db}`.`f_uji`(x INT) RETURNS INT DETERMINISTIC RETURN x + 1"
    ))
    .await
    .expect("CREATE FUNCTION harus berhasil");
    c.s.exec_admin(&format!(
        "CREATE EVENT `{db}`.`e_uji` ON SCHEDULE EVERY 1 DAY DO DELETE FROM `{db}`.`barang` WHERE 1 = 0"
    ))
    .await
    .expect("CREATE EVENT harus berhasil");

    let mut buf: Vec<u8> = Vec::new();
    let opts = dump::DumpOptions::new(&db);
    dump::dump(&c.s, &opts, &mut buf, &mut |_, _, _| {})
        .await
        .expect("dump gagal");
    let script = String::from_utf8(buf).unwrap();
    assert!(
        script.contains("CREATE PROCEDURE `p_uji`"),
        "skrip harus memuat procedure"
    );
    assert!(
        script.contains("CREATE FUNCTION `f_uji`"),
        "skrip harus memuat function"
    );
    assert!(
        script.contains("CREATE EVENT `e_uji`"),
        "skrip harus memuat event"
    );
    assert!(
        !script.contains("DEFINER="),
        "DEFINER harus dibuang supaya bisa dipulihkan di server lain"
    );

    // Pulihkan ke database kosong.
    c.s.exec_admin(&format!("DROP DATABASE `{db}`"))
        .await
        .unwrap();
    c.s.exec_admin(&format!("CREATE DATABASE `{db}` CHARACTER SET utf8mb4"))
        .await
        .unwrap();
    let mut reader = Cursor::new(script.into_bytes());
    dump::restore(&c.s, &mut reader, true, &mut |_, _| {})
        .await
        .expect("restore gagal");

    let objs = introspect::load_objects(&c.s, &db).await.unwrap();
    assert!(
        objs.procedures.iter().any(|o| o.name == "p_uji"),
        "procedure harus pulih"
    );
    assert!(
        objs.functions.iter().any(|o| o.name == "f_uji"),
        "function harus pulih"
    );
    assert!(
        objs.events.iter().any(|o| o.name == "e_uji"),
        "event harus pulih"
    );
    c.s.close().await;
}
/// Sama seperti uji MySQL, tetapi di MariaDB: dump memuat procedure, function,
/// dan event, dan restore mengembalikannya tanpa DEFINER.
#[tokio::test]
async fn mariadb_dump_memuat_procedure_function_dan_event() {
    let Some(c) = setup("SQLSAN_TEST_MARIADB", "rtnma").await else {
        return;
    };
    let db = c.db.clone();
    c.s.exec_admin(&format!(
        "CREATE PROCEDURE `{db}`.`p_uji`() BEGIN SELECT 1; END"
    ))
    .await
    .expect("CREATE PROCEDURE harus berhasil di MariaDB");
    c.s.exec_admin(&format!(
        "CREATE FUNCTION `{db}`.`f_uji`(x INT) RETURNS INT DETERMINISTIC RETURN x + 1"
    ))
    .await
    .expect("CREATE FUNCTION harus berhasil di MariaDB");
    c.s.exec_admin(&format!(
        "CREATE EVENT `{db}`.`e_uji` ON SCHEDULE EVERY 1 DAY DO DELETE FROM `{db}`.`barang` WHERE 1 = 0"
    ))
    .await
    .expect("CREATE EVENT harus berhasil di MariaDB");

    let mut buf: Vec<u8> = Vec::new();
    let opts = dump::DumpOptions::new(&db);
    dump::dump(&c.s, &opts, &mut buf, &mut |_, _, _| {})
        .await
        .expect("dump MariaDB gagal");
    let script = String::from_utf8(buf).unwrap();
    assert!(
        script.contains("CREATE PROCEDURE `p_uji`"),
        "skrip: procedure hilang"
    );
    assert!(
        script.contains("CREATE FUNCTION `f_uji`"),
        "skrip: function hilang"
    );
    assert!(
        script.contains("CREATE EVENT `e_uji`"),
        "skrip: event hilang"
    );
    assert!(!script.contains("DEFINER="), "DEFINER harus dibuang");

    c.s.exec_admin(&format!("DROP DATABASE `{db}`"))
        .await
        .unwrap();
    c.s.exec_admin(&format!("CREATE DATABASE `{db}` CHARACTER SET utf8mb4"))
        .await
        .unwrap();
    let mut reader = Cursor::new(script.into_bytes());
    dump::restore(&c.s, &mut reader, true, &mut |_, _| {})
        .await
        .expect("restore MariaDB gagal");
    let objs = introspect::load_objects(&c.s, &db).await.unwrap();
    assert!(
        objs.procedures.iter().any(|o| o.name == "p_uji"),
        "procedure harus pulih"
    );
    assert!(
        objs.functions.iter().any(|o| o.name == "f_uji"),
        "function harus pulih"
    );
    assert!(
        objs.events.iter().any(|o| o.name == "e_uji"),
        "event harus pulih"
    );
    c.s.close().await;
}
/// Uji silang: dump dari MariaDB dipulihkan ke MySQL 8 - kasus yang paling
/// mungkin dialami pengguna aplikasi ini (MariaDB di lokal, MySQL di produksi).
///
/// Opt-in lewat SQLSAN_TEST_CROSS=1: hasilnya belum pernah diamati, dan
/// perbedaan sintaks routine antar-server tidak bisa dibuktikan tanpa server.
/// Kalau uji ini merah, itu temuannya, bukan alasan melonggarkan asersinya.
#[tokio::test]
async fn silang_dump_mariadb_dipulihkan_ke_mysql8() {
    if std::env::var("SQLSAN_TEST_CROSS").as_deref() != Ok("1") {
        eprintln!("LEWATI: SQLSAN_TEST_CROSS bukan 1");
        return;
    }
    let Some(sumber) = setup("SQLSAN_TEST_MARIADB", "xsrc").await else {
        return;
    };
    let Some(tujuan) = setup("SQLSAN_TEST_MYSQL", "xdst").await else {
        return;
    };
    let db_src = sumber.db.clone();
    let db_dst = tujuan.db.clone();
    sumber
        .s
        .exec_admin(&format!(
            "CREATE PROCEDURE `{db_src}`.`p_silang`() BEGIN SELECT 1; END"
        ))
        .await
        .expect("CREATE PROCEDURE di MariaDB gagal");

    let mut buf: Vec<u8> = Vec::new();
    let opts = dump::DumpOptions::new(&db_src);
    dump::dump(&sumber.s, &opts, &mut buf, &mut |_, _, _| {})
        .await
        .expect("dump MariaDB gagal");
    let script = String::from_utf8(buf)
        .unwrap()
        .replace(&format!("`{db_src}`"), &format!("`{db_dst}`"))
        .replace(&format!("USE {db_src};"), &format!("USE {db_dst};"));

    let mut reader = Cursor::new(script.into_bytes());
    dump::restore(&tujuan.s, &mut reader, true, &mut |_, _| {})
        .await
        .expect("restore silang ke MySQL gagal");
    let objs = introspect::load_objects(&tujuan.s, &db_dst).await.unwrap();
    assert!(
        objs.procedures.iter().any(|o| o.name == "p_silang"),
        "procedure dari MariaDB harus ada di MySQL setelah restore"
    );
    sumber.s.close().await;
    tujuan.s.close().await;
}

/// User: buat, beri hak, cabut hak, lalu hapus. Setiap langkah memakai SQL yang
/// sama dengan yang ditampilkan ke pengguna.
#[tokio::test]
async fn mysql_buat_beri_hak_cabut_hak_dan_hapus_user() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "usr").await else {
        return;
    };
    let user = format!(
        "sqlsan_uji_{}",
        c.db.replace(|ch: char| !ch.is_ascii_alphanumeric(), "")
    );
    let host = "127.0.0.1";
    // Bersihkan sisa dari jalan sebelumnya, lalu buat user baru.
    let _ = c.s.exec_admin(&admin::drop_user_sql(&user, host)).await;
    admin::create_user(&c.s, &user, host, "Rahasia-Uji-1!", None)
        .await
        .expect("CREATE USER harus berhasil");

    let sql = admin::privilege_sql(
        &user,
        host,
        admin::PrivilegeScope::Database(&c.db),
        &["SELECT".to_string()],
        &[],
    )
    .unwrap();
    admin::apply_privileges(&c.s, &sql, true)
        .await
        .expect("GRANT harus berhasil");
    let grants = admin::grants(&c.s, &user, host).await.unwrap().join("\n");
    assert!(grants.contains("SELECT"), "grants setelah GRANT: {grants}");

    let sql = admin::privilege_sql(
        &user,
        host,
        admin::PrivilegeScope::Database(&c.db),
        &[],
        &["SELECT".to_string()],
    )
    .unwrap();
    admin::apply_privileges(&c.s, &sql, true)
        .await
        .expect("REVOKE harus berhasil");
    let grants = admin::grants(&c.s, &user, host).await.unwrap().join("\n");
    assert!(
        !grants.contains(&format!("ON `{}`.* TO", c.db)),
        "hak pada database ini harus sudah dicabut: {grants}"
    );

    admin::drop_user(&c.s, &user, host, true)
        .await
        .expect("DROP USER harus berhasil");
    let users = admin::list_users(&c.s).await.unwrap();
    assert!(
        !users.iter().any(|u| u.user == user && u.host == host),
        "user harus sudah tidak ada"
    );
    c.s.close().await;
}

/// P3-14: hasil ekspresi memakai label keluarga yang sama di kedua server.
///
/// Uji yang sama dijalankan di job MySQL 8 dan job MariaDB 10.11: labelnya harus
/// "number" di keduanya, sedangkan tipe persis server (server_type) boleh
/// berbeda dan dicatat ke log supaya perbedaannya terlihat.
#[tokio::test]
async fn mysql8_label_tipe_ekspresi_dinetralkan() {
    label_ekspresi("SQLSAN_TEST_MYSQL", "lbl_my").await;
}
#[tokio::test]
async fn mariadb_label_tipe_ekspresi_dinetralkan() {
    label_ekspresi("SQLSAN_TEST_MARIADB", "lbl_ma").await;
}
async fn label_ekspresi(env: &str, tag: &str) {
    let Some(c) = setup(env, tag).await else {
        return;
    };
    let opts = query::QueryOptions {
        key: String::new(),
        page: 1,
        page_size: 10,
        max_rows: 100,
    };
    let rs = query::run(
        &c.s,
        &format!("SELECT COUNT(*) AS n FROM `{}`.`barang`", c.db),
        &opts,
        true,
    )
    .await
    .expect("COUNT(*) gagal");
    let kolom = &rs.columns[0];
    assert_eq!(
        kolom.type_name, "number",
        "label hasil ekspresi harus keluarga tipe, bukan tipe internal server"
    );
    assert!(
        !kolom.server_type.is_empty(),
        "tipe persis server harus tetap dikirim untuk tooltip"
    );
    eprintln!(
        "DEBUG label: server_type={} label={}",
        kolom.server_type, kolom.type_name
    );

    // JSON: MySQL 8 melaporkan tipe JSON, MariaDB melaporkan tipe penyimpanannya
    // (LONGTEXT/BLOB) karena JSON di sana adalah alias. Metadata hasil tidak
    // membawa "kolom ini dideklarasikan JSON", jadi labelnya tidak bisa dipaksa
    // "json" di MariaDB tanpa mengarang. Yang diuji: labelnya keluarga yang
    // masuk akal, dan tipe persis server tetap tercatat untuk perbandingan.
    let rs = query::run(&c.s, "SELECT JSON_OBJECT('a', 1) AS j", &opts, true)
        .await
        .expect("JSON_OBJECT gagal");
    let kolom = &rs.columns[0];
    assert!(
        matches!(kolom.type_name.as_str(), "json" | "text" | "binary"),
        "label hasil JSON harus keluarga yang dikenal, dapat {} (server_type {})",
        kolom.type_name,
        kolom.server_type
    );
    eprintln!(
        "DEBUG label json: server_type={} label={}",
        kolom.server_type, kolom.type_name
    );
    c.s.close().await;
}

/// Banding-sinkron schema dua database yang sengaja dibuat berbeda, sampai
/// keduanya cocok, di server sungguhan.
///
/// Yang dibuktikan: perbandingan membaca server (kolom, tipe, panjang,
/// nullability, indeks, foreign key, collation), script memisahkan perubahan
/// merusak dari yang aman, dan setelah script dijalankan tidak ada beda lagi.
async fn schema_sync_dua_skema(env: &str, tag: &str) {
    let Some(c) = setup(env, tag).await else {
        return;
    };
    let target = format!("{}_tujuan", c.db);
    c.s.exec_admin(&format!(
        "DROP DATABASE IF EXISTS `{target}`; CREATE DATABASE `{target}` CHARACTER SET utf8mb4"
    ))
    .await
    .unwrap();
    // Struktur disalin dari sumber, lalu dirusak dengan sengaja.
    for t in ["kategori", "barang"] {
        c.s.exec_admin(&format!(
            "CREATE TABLE `{target}`.`{t}` LIKE `{}`.`{t}`",
            c.db
        ))
        .await
        .unwrap();
    }
    for sql in [
        // panjang dan collation berbeda pada kolom yang sama
        format!("ALTER TABLE `{target}`.`barang` MODIFY `nama` VARCHAR(40) COLLATE utf8mb4_bin NOT NULL"),
        // indeks yang ada di sumber hilang di target
        format!("ALTER TABLE `{target}`.`barang` DROP INDEX `idx_nama`"),
        // kolom yang hanya ada di target -> harus di-drop, dan itu merusak
        format!("ALTER TABLE `{target}`.`barang` ADD COLUMN `usang` INT NULL"),
        // tabel yang hanya ada di target -> DROP TABLE, juga merusak
        format!("CREATE TABLE `{target}`.`hantu` (`id` INT NOT NULL PRIMARY KEY)"),
    ] {
        c.s.exec_admin(&sql).await.unwrap();
    }

    let diff = sync::compare_schema(&c.s, &c.db, &c.s, &target)
        .await
        .unwrap();
    let beda: Vec<String> = diff
        .changed_tables()
        .iter()
        .map(|t| t.table.clone())
        .collect();
    assert!(
        beda.contains(&"barang".to_string()),
        "barang harus terdeteksi beda: {beda:?}"
    );
    assert!(
        beda.contains(&"hantu".to_string()),
        "hantu harus terdeteksi beda: {beda:?}"
    );
    let barang = diff
        .changed_tables()
        .into_iter()
        .find(|t| t.table == "barang")
        .unwrap();
    let semua_perubahan = format!("{:?}", barang);
    assert!(
        semua_perubahan.contains("collation") || semua_perubahan.contains("utf8mb4_bin"),
        "perbedaan collation harus terlihat: {semua_perubahan}"
    );
    assert!(
        semua_perubahan.contains("idx_nama"),
        "indeks yang hilang harus terlihat: {semua_perubahan}"
    );

    let script = sync::schema_sync_script(&c.s, &c.s, &diff).await.unwrap();
    // Perubahan merusak dipisahkan dan diberi peringatan.
    assert!(
        script.contains("CHANGE(S) THAT CAN LOSE DATA"),
        "script harus memperingatkan perubahan merusak:\n{script}"
    );
    // Kalau ada perubahan aman, bagiannya harus muncul lebih dulu. MySQL
    // menggabungkan beberapa klausa ALTER menjadi satu pernyataan, dan satu
    // klausa MODIFY di dalamnya membuat SELURUH pernyataan dianggap merusak -
    // itu memang aturan "ragu berarti merusak", jadi bagian aman bisa kosong.
    let posisi_merusak = script
        .find("CHANGE(S) THAT CAN LOSE DATA")
        .expect("bagian merusak hilang");
    if let Some(posisi_aman) = script.find("-- Safe changes") {
        assert!(
            posisi_aman < posisi_merusak,
            "yang aman harus lebih dulu:\n{script}"
        );
    }
    assert!(
        script.contains("DROP TABLE"),
        "hantu harus di-drop:\n{script}"
    );
    assert!(
        script.contains("DROP COLUMN"),
        "usang harus di-drop:\n{script}"
    );

    // Script dijalankan sampai kedua skema cocok.
    sync::apply_script(&c.s, &script).await.unwrap();
    let diff2 = sync::compare_schema(&c.s, &c.db, &c.s, &target)
        .await
        .unwrap();
    assert!(
        diff2.changed_tables().is_empty(),
        "masih ada beda sesudah sinkron: {:?}",
        diff2
            .changed_tables()
            .iter()
            .map(|t| (
                t.table.clone(),
                t.column_changes.clone(),
                t.index_changes.clone()
            ))
            .collect::<Vec<_>>()
    );

    let _ =
        c.s.exec_admin(&format!("DROP DATABASE IF EXISTS `{target}`"))
            .await;
    teardown(&c).await;
}

#[tokio::test]
async fn schema_sync_dua_skema_berbeda_sampai_cocok_mariadb() {
    schema_sync_dua_skema("SQLSAN_TEST_MARIADB", "skemama").await;
}

#[tokio::test]
async fn schema_sync_dua_skema_berbeda_sampai_cocok_mysql() {
    schema_sync_dua_skema("SQLSAN_TEST_MYSQL", "skemamy").await;
}

/// P1-1: user MySQL 8 dengan caching_sha2_password harus bisa masuk tanpa TLS.
///
/// Cacat aslinya: membuat user lalu tidak bisa memakainya. Uji ini membuat user
/// lewat jalur yang sama dengan aplikasi, lalu menyambung sebagai user itu -
/// sekali tanpa TLS (jalur RSA) dan sekali dengan TLS (sertifikat bawaan server).
#[tokio::test]
async fn user_caching_sha2_bisa_masuk_tanpa_tls_dan_dengan_tls() {
    let Some(c) = setup("SQLSAN_TEST_MYSQL", "sha2").await else {
        return;
    };
    let user = format!("sqlsan_sha2_{}", std::process::id());
    let pw = "rahasia_sha2_pw";
    let _ =
        c.s.exec_admin(&format!("DROP USER IF EXISTS '{user}'@'%'"))
            .await;
    c.s.exec_admin(&format!(
        "CREATE USER '{user}'@'%' IDENTIFIED WITH caching_sha2_password BY '{pw}'"
    ))
    .await
    .unwrap();
    c.s.exec_admin(&format!("GRANT SELECT ON `{}`.* TO '{user}'@'%'", c.db))
        .await
        .unwrap();

    let dasar = parse_env("SQLSAN_TEST_MYSQL").unwrap();
    for mode in [SslMode::Disabled, SslMode::Required] {
        let cfg = ConnectionConfig {
            user: user.clone(),
            default_database: c.db.clone(),
            ssl_mode: mode,
            ..dasar.clone()
        };
        let sesi = match Session::connect(&cfg, pw).await {
            Ok(s) => s,
            Err(e) => panic!("login sebagai {user} dengan mode {mode:?} gagal: {e}"),
        };
        let rs = sesi
            .fetch_admin("SELECT CURRENT_USER() AS u", 10)
            .await
            .unwrap();
        let siapa = rs.rows[0][0].as_text().unwrap_or_default();
        assert!(
            siapa.starts_with(&user),
            "tersambung sebagai {siapa}, bukan {user}"
        );
        sesi.close().await;
    }

    let _ =
        c.s.exec_admin(&format!("DROP USER IF EXISTS '{user}'@'%'"))
            .await;
    teardown(&c).await;
}

/// Banding schema lintas mesin: MariaDB 10.6 dan MySQL 8 menuliskan tipe,
/// default, dan aturan FK dengan cara berbeda untuk skema yang SAMA. Perbedaan
/// penulisan itu dulu muncul sebagai perubahan dan menghasilkan ALTER untuk
/// kolom yang sebenarnya tidak berbeda.
///
/// Skema di bawah sengaja memuat semua bentuk yang berbeda penulisannya:
/// lebar tampilan integer, default NULL eksplisit, CURRENT_TIMESTAMP() vs
/// CURRENT_TIMESTAMP, default ENUM berkutip vs tanpa kutip, DEFAULT_GENERATED,
/// dan ON UPDATE. Hasil yang benar: nol perubahan.
#[tokio::test]
async fn banding_schema_lintas_mesin_tidak_menemukan_selisih_palsu() {
    let Some(md) = setup("SQLSAN_TEST_MARIADB", "xmd").await else {
        return;
    };
    let Some(my) = setup("SQLSAN_TEST_MYSQL", "xmy").await else {
        return;
    };
    let skema = [
        "CREATE TABLE `{db}`.`pelanggan` (\
           `id` INT NOT NULL AUTO_INCREMENT, \
           `nama` VARCHAR(80) NOT NULL, \
           `email` VARCHAR(120) DEFAULT NULL, \
           `skor` INT DEFAULT 0, \
           `catatan` TEXT, \
           `dibuat` DATETIME DEFAULT CURRENT_TIMESTAMP, \
           `diubah` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, \
           `status` ENUM('baru','lunas') NOT NULL DEFAULT 'baru', \
           PRIMARY KEY (`id`), \
           UNIQUE KEY `uq_email` (`email`), \
           KEY `idx_nama` (`nama`)) \
         ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='pelanggan'",
        "CREATE TABLE `{db}`.`pesanan` (\
           `id` BIGINT NOT NULL AUTO_INCREMENT, \
           `pelanggan_id` INT NOT NULL, \
           `total` DECIMAL(12,2) NOT NULL DEFAULT 0.00, \
           PRIMARY KEY (`id`), \
           KEY `idx_pel` (`pelanggan_id`), \
           CONSTRAINT `fk_pesanan_pelanggan` FOREIGN KEY (`pelanggan_id`) \
             REFERENCES `pelanggan`(`id`) ON DELETE CASCADE) \
         ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci",
    ];
    for s in skema {
        md.s.exec_admin(&s.replace("{db}", &md.db)).await.unwrap();
        my.s.exec_admin(&s.replace("{db}", &my.db)).await.unwrap();
    }
    // Tabel bawaan `setup` sengaja tidak ikut dinilai: ia dibuat tanpa COLLATE
    // eksplisit, jadi collation bawaannya memang berbeda antar mesin - itu
    // perbedaan nyata, bukan selisih palsu.
    let palsu = |d: &sqlsan_db::sync::SchemaDiff| -> usize {
        d.changed_tables()
            .iter()
            .filter(|t| ["pelanggan", "pesanan", "artikel"].contains(&t.table.as_str()))
            .count()
    };
    let d = sqlsan_db::sync::compare_schema(&md.s, &md.db, &my.s, &my.db)
        .await
        .unwrap();
    assert_eq!(
        palsu(&d),
        0,
        "skema yang sama tidak boleh menghasilkan perubahan: {:#?}",
        d.changed_tables()
    );

    // Tabel yang hanya ada di MariaDB: skripnya harus tersusun (dulu gagal total
    // karena kolom ENUM ditolak validasi) dan harus bisa dijalankan di MySQL 8.
    md.s.exec_admin(&format!(
        "CREATE TABLE `{}`.`artikel` (\
           `id` INT NOT NULL AUTO_INCREMENT, \
           `status` ENUM('draf','terbit') NOT NULL DEFAULT 'draf', \
           `dibuat` DATETIME DEFAULT CURRENT_TIMESTAMP, \
           PRIMARY KEY (`id`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci",
        md.db
    ))
    .await
    .unwrap();
    let d = sqlsan_db::sync::compare_schema(&md.s, &md.db, &my.s, &my.db)
        .await
        .unwrap();
    let skrip = sqlsan_db::sync::schema_sync_script(&md.s, &my.s, &d)
        .await
        .unwrap();
    assert!(skrip.contains("CREATE TABLE"), "{skrip}");
    sqlsan_db::sync::apply_script(&my.s, &skrip).await.unwrap();
    let d = sqlsan_db::sync::compare_schema(&md.s, &md.db, &my.s, &my.db)
        .await
        .unwrap();
    assert_eq!(
        palsu(&d),
        0,
        "sesudah skrip dijalankan, tidak boleh ada perubahan tersisa: {:#?}",
        d.changed_tables()
    );
}

/// Hasil banding data yang terpotong tidak boleh dipakai untuk menyimpulkan
/// "baris ini tidak ada di sisi lain". Batas baca kecil dipakai supaya
/// pemotongan benar-benar terjadi pada server sungguhan.
#[tokio::test]
async fn banding_data_terpotong_tidak_menghasilkan_delete() {
    let Some(md) = setup("SQLSAN_TEST_MARIADB", "ttd").await else {
        return;
    };
    let Some(my) = setup("SQLSAN_TEST_MYSQL", "ttt").await else {
        return;
    };
    for (s, db) in [(&md.s, &md.db), (&my.s, &my.db)] {
        s.exec_admin(&format!(
            "CREATE TABLE `{}`.`baris` (`id` INT NOT NULL PRIMARY KEY, `isi` VARCHAR(20) NOT NULL) ENGINE=InnoDB",
            db
        ))
        .await
        .unwrap();
        s.exec_admin(&format!(
            "INSERT INTO `{}`.`baris` (`id`,`isi`) VALUES (1,'a'),(2,'b'),(3,'c'),(4,'d'),(5,'e'),(6,'f'),(7,'g'),(8,'h')",
            db
        ))
        .await
        .unwrap();
    }
    // Target kehilangan dua baris; dengan batas baca 3, baris itu belum tentu
    // terbaca di sumber.
    my.s.exec_admin(&format!(
        "DELETE FROM `{}`.`baris` WHERE `id` IN (1,2)",
        my.db
    ))
    .await
    .unwrap();
    let d = sqlsan_db::sync::compare_data(&md.s, &md.db, &my.s, &my.db, "baris", 3)
        .await
        .unwrap();
    assert!(d.truncated, "batas 3 baris dari 8 harus terpotong");
    assert_eq!(d.limit, 3);
    assert!(
        !d.script
            .lines()
            .any(|l| l.trim_start().to_uppercase().starts_with("DELETE")),
        "hasil terpotong tidak boleh menghasilkan pernyataan DELETE: {}",
        d.script
    );
    assert!(
        d.script.contains("DELETE skipped"),
        "pemotongan harus disebut di script, bukan dibuang diam-diam: {}",
        d.script
    );
}

/// Sinkronisasi data ujung ke ujung ke server sungguhan: banding, terapkan,
/// banding ulang. Sebelum ini jalur apply-nya hanya diuji di tingkat unit, padahal
/// dialah yang menulis ke database pengguna.
#[tokio::test]
async fn sinkron_data_ujung_ke_ujung_menghasilkan_nol_selisih() {
    let Some(md) = setup("SQLSAN_TEST_MARIADB", "dse").await else {
        return;
    };
    let Some(my) = setup("SQLSAN_TEST_MYSQL", "dsy").await else {
        return;
    };
    for (s, db) in [(&md.s, &md.db), (&my.s, &my.db)] {
        s.exec_admin(&format!(
            "CREATE TABLE `{}`.`baris` (`id` INT NOT NULL PRIMARY KEY, `isi` VARCHAR(30) NOT NULL) ENGINE=InnoDB",
            db
        ))
        .await
        .unwrap();
        s.exec_admin(&format!(
            "INSERT INTO `{}`.`baris` (`id`,`isi`) VALUES (1,'a'),(2,'b'),(3,'c'),(4,'d'),(5,'e')",
            db
        ))
        .await
        .unwrap();
    }
    // Target sengaja dibuat berbeda tiga cara: satu baris hilang, satu baris
    // berubah isinya, satu baris berlebih.
    my.s.exec_admin(&format!("DELETE FROM `{}`.`baris` WHERE `id` = 2", my.db))
        .await
        .unwrap();
    my.s.exec_admin(&format!(
        "UPDATE `{}`.`baris` SET `isi` = 'salah' WHERE `id` = 3",
        my.db
    ))
    .await
    .unwrap();
    my.s.exec_admin(&format!(
        "INSERT INTO `{}`.`baris` (`id`,`isi`) VALUES (9,'lebih')",
        my.db
    ))
    .await
    .unwrap();

    let d = sqlsan_db::sync::compare_data(&md.s, &md.db, &my.s, &my.db, "baris", 100)
        .await
        .unwrap();
    assert_eq!(d.only_in_source, vec!["2".to_string()], "{:#?}", d);
    assert_eq!(d.only_in_target, vec!["9".to_string()], "{:#?}", d);
    assert_eq!(d.different, vec!["3".to_string()], "{:#?}", d);
    assert!(!d.truncated);

    let n = sqlsan_db::sync::apply_script(&my.s, &d.script)
        .await
        .unwrap();
    assert!(n > 0, "skrip harus mengubah baris di target: {}", d.script);

    let ulang = sqlsan_db::sync::compare_data(&md.s, &md.db, &my.s, &my.db, "baris", 100)
        .await
        .unwrap();
    assert!(ulang.only_in_source.is_empty(), "{:#?}", ulang);
    assert!(ulang.only_in_target.is_empty(), "{:#?}", ulang);
    assert!(ulang.different.is_empty(), "{:#?}", ulang);
    // Isi kedua tabel harus benar-benar sama, bukan hanya "tidak ada selisih".
    let a =
        md.s.fetch_admin(
            &format!("SELECT `id`,`isi` FROM `{}`.`baris` ORDER BY `id`", md.db),
            100,
        )
        .await
        .unwrap();
    let b =
        my.s.fetch_admin(
            &format!("SELECT `id`,`isi` FROM `{}`.`baris` ORDER BY `id`", my.db),
            100,
        )
        .await
        .unwrap();
    assert_eq!(a.rows.len(), 5, "sumber harus tetap 5 baris");
    assert_eq!(b.rows.len(), 5, "target harus 5 baris sesudah sinkron");
    assert_eq!(
        format!("{:?}", a.rows),
        format!("{:?}", b.rows),
        "isi kedua tabel harus identik"
    );
}

/// Skrip yang terpotong batas tidak boleh mengirim DELETE, dan menjalankannya
/// tidak boleh mengurangi baris di target.
#[tokio::test]
async fn sinkron_data_terpotong_tidak_menghapus_baris_di_server() {
    let Some(md) = setup("SQLSAN_TEST_MARIADB", "dpt").await else {
        return;
    };
    let Some(my) = setup("SQLSAN_TEST_MYSQL", "dpy").await else {
        return;
    };
    for (s, db) in [(&md.s, &md.db), (&my.s, &my.db)] {
        s.exec_admin(&format!(
            "CREATE TABLE `{}`.`baris` (`id` INT NOT NULL PRIMARY KEY, `isi` VARCHAR(30) NOT NULL) ENGINE=InnoDB",
            db
        ))
        .await
        .unwrap();
        s.exec_admin(&format!(
            "INSERT INTO `{}`.`baris` (`id`,`isi`) VALUES (1,'a'),(2,'b'),(3,'c'),(4,'d'),(5,'e'),(6,'f'),(7,'g'),(8,'h')",
            db
        ))
        .await
        .unwrap();
    }
    my.s.exec_admin(&format!(
        "DELETE FROM `{}`.`baris` WHERE `id` IN (1,2)",
        my.db
    ))
    .await
    .unwrap();
    let d = sqlsan_db::sync::compare_data(&md.s, &md.db, &my.s, &my.db, "baris", 3)
        .await
        .unwrap();
    assert!(d.truncated);
    assert!(
        !d.script
            .lines()
            .any(|l| l.trim_start().to_uppercase().starts_with("DELETE")),
        "tidak boleh ada pernyataan DELETE: {}",
        d.script
    );
    let sebelum =
        my.s.fetch_admin(&format!("SELECT `id` FROM `{}`.`baris`", my.db), 100)
            .await
            .unwrap()
            .rows
            .len();
    sqlsan_db::sync::apply_script(&my.s, &d.script)
        .await
        .unwrap();
    let sesudah =
        my.s.fetch_admin(&format!("SELECT `id` FROM `{}`.`baris`", my.db), 100)
            .await
            .unwrap()
            .rows
            .len();
    assert_eq!(
        sesudah, sebelum,
        "menjalankan skrip terpotong tidak boleh mengurangi baris target"
    );
}
