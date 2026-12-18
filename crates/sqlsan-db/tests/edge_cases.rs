// Probe putaran 2: nama identifier aneh, komentar yang menyembunyikan kata kunci,
// dan penulisan berkas ke folder yang tidak ada.
use sqlsan_db::guard;
use sqlsan_db::output::OutputFile;
use sqlsan_db::sqltext::{quote_ident, quote_string, split_statements};

#[test]
fn quote_ident_menggandakan_backtick() {
    assert_eq!(quote_ident("weird`name"), "`weird``name`");
    assert_eq!(quote_ident("spasi nama"), "`spasi nama`");
    assert_eq!(quote_ident("tabel_ünicode"), "`tabel_ünicode`");
}

#[test]
fn quote_string_menggandakan_kutip() {
    assert_eq!(quote_string("O'Neil"), "'O''Neil'");
}

#[test]
fn split_statements_mengabaikan_titik_koma_di_dalam_string() {
    let parts = split_statements("INSERT INTO t VALUES ('a;b'); SELECT 1;");
    assert_eq!(parts.len(), 2, "parts: {:?}", parts);
}

#[test]
fn komentar_tidak_boleh_menyembunyikan_kata_kunci() {
    // WHERE hanya ada di dalam komentar: DELETE ini tetap menghapus semua baris
    let v = guard::classify("DELETE /* WHERE id = 1 */ FROM t");
    assert!(
        v.requires_confirmation,
        "komentar tidak boleh dianggap WHERE"
    );
}

#[test]
fn komentar_baris_juga_tidak_menghitung_where() {
    let v = guard::classify("DELETE -- WHERE id = 1\nFROM t");
    assert!(
        v.requires_confirmation,
        "komentar baris tidak boleh dianggap WHERE"
    );
}

#[test]
fn output_ke_folder_tidak_ada_memberi_galat_jelas() {
    let path = "/tmp/sqlsan-tidak-ada-xyz/out.sql";
    let err = OutputFile::create(path, false).unwrap_err();
    assert!(err.contains("cannot create"), "pesan: {err}");
}
