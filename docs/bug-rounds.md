# Putaran uji cari-bug SQLsan (menuju 0.1.3)

Aturan: setiap putaran mencari bug lewat skenario nyata, memperbaiki di akarnya,
menambah tes regresi, lalu menjalankan seluruh pemeriksaan.

| Putaran | Bug ditemukan | Perbaikan | Tes baru | Hasil pemeriksaan |
| --- | --- | --- | --- | --- |
| 1 | Judul menulis versi mati "SQLsan 0.1"; versi tidak diambil saat start | Versi dari `app_info` (CARGO_PKG_VERSION), tanpa literal di UI | `ui/src/__tests__/version.test.ts` (2) | lib 66, integrasi 18, UI 35, clippy/fmt bersih |
| 2 | Tidak ada (6 probe lulus) | — | `crates/sqlsan-db/tests/edge_cases.rs` (6) | idem |
| 3 | Area editor kosong saat aplikasi dibuka; dialog koneksi menyimpan tanpa validasi | `ensureEditorTab()` saat start; `validate()` sebelum simpan | `editor.test.ts` (3), `connections.test.ts` (5) | idem |
| 4 | SQL-56: "Preview SQL" di desainer tabel mengeksekusi DDL; SQL-47: ANALYZE MySQL menjalankan DML berkondisi | Perintah `db_preview_create_table` / `db_preview_alter_table` (murni, tanpa server); Apply memakai dialog konfirmasi; ANALYZE hanya untuk pernyataan baca di semua flavor | `preview_ddl_tidak_menyentuh_server`, `analyze_menolak_dml_di_mysql` | lib 66, integrasi 20 |
| 5 | SQL-17: paginasi membungkus query dalam derived table sehingga join dengan nama kolom kembar gagal; SQL-16: ekspor hanya mengambil satu halaman | LIMIT/OFFSET ditempel langsung; `ResultSet.sql` menyimpan SQL asli sehingga ekspor mengambil seluruh hasil | 2 tes unit paginasi + `ekspor_mengambil_semua_baris_bukan_satu_halaman`, `paginasi_aman_untuk_join_dengan_nama_kolom_kembar` | lib 68, integrasi 22, UI 35 |

| 6 | SQL-01: memilih database tidak menjalankan USE; SQL-07: tab query selain tab pertama tidak bisa dipakai; SQL-08: autocomplete selalu kosong; SQL-09: beberapa pernyataan sekaligus gagal | Perintah `db_use_database` dipanggil saat database diganti; strip tab menampilkan semua tab editor; `setCompletions` diisi kata kunci SQL + tabel/kolom yang sudah dimuat; `runSql` memakai `run_script` kalau ada lebih dari satu pernyataan, plus pemisah pernyataan yang menghormati string/komentar | 3 tes `splitSqlStatements` (titik koma di string, komentar, kutip ganda/balik) | tes cepat: lib 68, UI 39, tsc+build bersih (tes penuh dijadwalkan pada putaran ganjil) |
Putaran 7-10: lihat commit berikutnya.
