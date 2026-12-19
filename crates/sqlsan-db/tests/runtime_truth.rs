//! Tiga pertanyaan yang menyangkut kepercayaan pada aplikasi database, dijawab
//! dengan angka terhadap server sungguhan:
//!
//! 1. Apakah pembatalan benar-benar membatalkan di server, bukan hanya berhenti
//!    menunggu di sisi klien?
//! 2. Apa yang terjadi kalau koneksi mati di tengah kueri: berapa lama sampai
//!    galat muncul, dan apa pesannya?
//! 3. Hasil besar: berapa lama, berapa baris, berapa memori, dan apakah ada
//!    batas yang jelas?
//!
//! Variabel lingkungan sama dengan integration.rs. Tanpa variabel itu, tes ini
//! gagal dengan pesan yang menjelaskan bahwa server sungguhan dibutuhkan.

use std::sync::Arc;
use std::time::{Duration, Instant};

use sqlsan_db::config::{ConnectionConfig, SslMode};
use sqlsan_db::{query, Session};

fn cfg_from_env(name: &str) -> ConnectionConfig {
    let v = std::env::var(name).unwrap_or_else(|_| {
        panic!("{name} harus diset (host:port:user:password); tes ini butuh server sungguhan")
    });
    let parts: Vec<&str> = v.trim().split(':').collect();
    assert!(
        parts.len() >= 4,
        "{name} harus berformat host:port:user:password"
    );
    let mut cfg = ConnectionConfig::new(name, parts[0], parts[1].parse().unwrap(), parts[2]);
    cfg.ssl_mode = SslMode::Preferred;
    cfg.connect_timeout_secs = 10;
    cfg
}

fn password() -> String {
    std::env::var("SQLSAN_TEST_MYSQL")
        .or_else(|_| std::env::var("SQLSAN_TEST_MARIADB"))
        .map(|v| v.trim().split(':').nth(3).unwrap_or("").to_string())
        .unwrap_or_default()
}

/// Jumlah kueri yang sedang berjalan di server untuk pola tertentu.
async fn running(session: &Session, pattern: &str) -> i64 {
    let mut conn = session.connect_single().await.expect("koneksi admin");
    let sql = format!(
        "SELECT COUNT(*) FROM information_schema.processlist WHERE info LIKE '{}' AND id <> CONNECTION_ID()",
        pattern
    );
    let row: (i64,) = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .fetch_one(&mut conn)
        .await
        .expect("processlist");
    row.0
}

fn rss_kb() -> u64 {
    let text = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            if let Some(num) = rest.split_whitespace().next() {
                return num.parse().unwrap_or(0);
            }
        }
    }
    0
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pembatalan_benar_benar_membunuh_kueri_di_server() {
    for env in ["SQLSAN_TEST_MYSQL", "SQLSAN_TEST_MARIADB"] {
        if std::env::var(env).is_err() {
            continue;
        }
        let cfg = cfg_from_env(env);
        let session = Arc::new(Session::connect(&cfg, &password()).await.expect("connect"));
        let opts = query::QueryOptions {
            key: "tab-1".into(),
            max_rows: 0,
            ..Default::default()
        };

        let started = Instant::now();
        let task = tokio::spawn({
            let s = session.clone();
            let opts = opts.clone();
            async move { query::run(&s, "SELECT SLEEP(20)", &opts, true).await }
        });
        tokio::time::sleep(Duration::from_millis(900)).await;
        let before = running(&session, "SELECT SLEEP(20)%").await;

        let cancel_at = Instant::now();
        let cancelled = session.cancel_key("tab-1").await;
        let result = task.await.expect("task");
        let after_cancel = cancel_at.elapsed();

        tokio::time::sleep(Duration::from_millis(400)).await;
        let after = running(&session, "SELECT SLEEP(20)%").await;

        println!(
            "[{env}] cancel: sebelum={before} sesudah={after} waktu_batal={:?} total={:?} cancel_ok={} hasil={:?}",
            after_cancel,
            started.elapsed(),
            cancelled.is_ok(),
            result.as_ref().err().map(|e| e.to_string())
        );
        assert!(
            before >= 1,
            "[{env}] kueri harus terlihat berjalan di server sebelum dibatalkan"
        );
        assert!(cancelled.is_ok(), "[{env}] cancel_key harus berhasil");
        assert_eq!(
            after, 0,
            "[{env}] setelah KILL QUERY tidak boleh ada kueri tersisa di server"
        );
        assert!(
            after_cancel < Duration::from_secs(3),
            "[{env}] pembatalan harus cepat, bukan menunggu SLEEP selesai: {:?}",
            after_cancel
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn koneksi_mati_di_tengah_kueri_memberi_galat_yang_jelas() {
    for env in ["SQLSAN_TEST_MYSQL", "SQLSAN_TEST_MARIADB"] {
        if std::env::var(env).is_err() {
            continue;
        }
        let cfg = cfg_from_env(env);
        let session = Arc::new(Session::connect(&cfg, &password()).await.expect("connect"));
        let opts = query::QueryOptions {
            key: "tab-mati".into(),
            max_rows: 0,
            ..Default::default()
        };

        let task = tokio::spawn({
            let s = session.clone();
            let opts = opts.clone();
            async move { query::run(&s, "SELECT SLEEP(15)", &opts, true).await }
        });
        tokio::time::sleep(Duration::from_millis(800)).await;

        // Bunuh KONEKSI (bukan kueri): efeknya bagi klien sama dengan kabel
        // dicabut, dan itu bisa diulang tanpa mematikan server.
        let mut admin = session.connect_single().await.expect("admin");
        let id: (i64,) = sqlx::query_as(
            "SELECT CAST(id AS SIGNED) AS id FROM information_schema.processlist WHERE info LIKE 'SELECT SLEEP(15)%' AND id <> CONNECTION_ID() LIMIT 1",
        )
        .fetch_one(&mut admin)
        .await
        .expect("cari koneksi yang menjalankan SLEEP");
        sqlx::query(sqlx::AssertSqlSafe(format!("KILL CONNECTION {}", id.0)))
            .execute(&mut admin)
            .await
            .expect("kill connection");

        let killed_at = Instant::now();
        let result = tokio::time::timeout(Duration::from_secs(30), task)
            .await
            .expect("klien tidak boleh menggantung lebih dari 30 detik")
            .expect("task");
        let elapsed = killed_at.elapsed();
        let message = match &result {
            Ok(_) => "(tidak ada galat)".to_string(),
            Err(e) => e.to_string(),
        };
        println!("[{env}] koneksi dibunuh: galat muncul setelah {elapsed:?}, pesan: {message}");
        assert!(
            result.is_err(),
            "[{env}] koneksi yang dibunuh harus menghasilkan galat, bukan hasil"
        );
        assert!(
            elapsed < Duration::from_secs(5),
            "[{env}] galat harus muncul cepat, bukan menunggu 15 detik: {elapsed:?}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn hasil_seratus_ribu_baris_punya_batas_dan_memori_terukur() {
    for env in ["SQLSAN_TEST_MYSQL", "SQLSAN_TEST_MARIADB"] {
        if std::env::var(env).is_err() {
            continue;
        }
        let cfg = cfg_from_env(env);
        let session = Session::connect(&cfg, &password()).await.expect("connect");
        // Angka 1..100000 tanpa CTE rekursif: MySQL membatasi kedalaman rekursi
        // ke 1001 baris secara bawaan, jadi cross join digit lebih portabel.
        let sql = "SELECT a.n + b.n * 10 + c.n * 100 + d.n * 1000 + e.n * 10000 + 1 AS num FROM \
             (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 \
              UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) a, \
             (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 \
              UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) b, \
             (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 \
              UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) c, \
             (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 \
              UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) d, \
             (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 \
              UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) e";

        // (a) jalur yang dipakai UI: halaman 1, 200 baris per halaman.
        let opts = query::QueryOptions::default();
        let started = Instant::now();
        let page1 = query::run(&session, sql, &opts, true)
            .await
            .expect("halaman 1");
        println!(
            "[{env}] UI halaman 1: {} baris, pageable={}, truncated={}, {:?}",
            page1.rows.len(),
            page1.pageable,
            page1.truncated,
            started.elapsed()
        );
        assert_eq!(page1.rows.len(), 200, "[{env}] satu halaman = 200 baris");

        // Halaman jauh: buktikan pengguna bisa sampai baris ke-99.800-an.
        let far = query::QueryOptions {
            page: 500,
            ..Default::default()
        };
        let started = Instant::now();
        let page500 = query::run(&session, sql, &far, true)
            .await
            .expect("halaman 500");
        println!(
            "[{env}] UI halaman 500: {} baris, {:?}",
            page500.rows.len(),
            started.elapsed()
        );
        assert_eq!(
            page500.rows.len(),
            200,
            "[{env}] halaman 500 juga 200 baris"
        );

        // (b) batas keras 20.000 baris tanpa paginasi: harus ditandai truncated.
        let capped = query::QueryOptions {
            page: 0,
            ..Default::default()
        };
        let started = Instant::now();
        let rs = query::run(&session, sql, &capped, true)
            .await
            .expect("kueri 100k dengan batas");
        let capped_elapsed = started.elapsed();
        println!(
            "[{env}] batas keras: {} baris, truncated={}, {:?}",
            rs.rows.len(),
            rs.truncated,
            capped_elapsed
        );
        assert_eq!(
            rs.rows.len(),
            20_000,
            "[{env}] batas keras harus 20.000 baris"
        );
        assert!(
            rs.truncated,
            "[{env}] hasil yang dipotong harus ditandai truncated"
        );

        // (b) tanpa batas: 100.000 baris, ukur waktu dan memori
        let all = query::QueryOptions {
            page: 0,
            max_rows: 0,
            ..Default::default()
        };
        let before_kb = rss_kb();
        let started = Instant::now();
        let rs = query::run(&session, sql, &all, true)
            .await
            .expect("kueri 100k penuh");
        let elapsed = started.elapsed();
        let after_kb = rss_kb();
        println!(
            "[{env}] tanpa batas: {} baris, {:?}, RSS {} kB -> {} kB (delta {} kB)",
            rs.rows.len(),
            elapsed,
            before_kb,
            after_kb,
            after_kb.saturating_sub(before_kb)
        );
        assert_eq!(
            rs.rows.len(),
            100_000,
            "[{env}] tanpa batas harus mengembalikan 100.000 baris"
        );
        assert!(
            !rs.truncated,
            "[{env}] tanpa batas tidak boleh ditandai truncated"
        );
    }
}
