//! Perbandingan versi aplikasi, dipakai penjagaan pembaruan.
//!
//! Ini hidup di crate ini, bukan di `src-tauri`, karena hanya crate ini yang
//! ujinya dijalankan CI. Penjagaan "jangan pasang versi yang lebih rendah atau
//! sama" bergantung sepenuhnya pada fungsi ini: kalau perbandingannya salah,
//! penjaganya tidak menjaga apa pun.

use std::cmp::Ordering;

/// Pecah versi gaya `x.y.z` menjadi angka. Akhiran pra-rilis (`-beta.2`)
/// diabaikan: pembaruan ke pra-rilis tidak pernah ditawarkan sebagai versi
/// lebih baru, dan menerimanya sebagai "lebih baru" akan memasang build yang
/// belum tentu lengkap.
fn angka(v: &str) -> Vec<u64> {
    v.trim()
        .split('-')
        .next()
        .unwrap_or(v)
        .split('.')
        .map(|p| p.trim().parse::<u64>().unwrap_or(0))
        .collect()
}

/// `Less` kalau `a` lebih lama dari `b`.
pub fn compare(a: &str, b: &str) -> Ordering {
    let (pa, pb) = (angka(a), angka(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (*pa.get(i).unwrap_or(&0), *pb.get(i).unwrap_or(&0));
        if x != y {
            return x.cmp(&y);
        }
    }
    Ordering::Equal
}

/// True hanya kalau `offered` benar-benar lebih baru dari `running`. Versi yang
/// sama, versi lebih rendah, dan versi yang tidak bisa diurai semuanya `false`:
/// penjagaan harus menolak saat ragu, bukan memasang.
pub fn is_newer(offered: &str, running: &str) -> bool {
    compare(offered, running) == Ordering::Greater
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urutan_numerik_bukan_urutan_huruf() {
        // "0.1.9" vs "0.1.10": perbandingan teks akan salah di sini.
        assert!(is_newer("0.1.10", "0.1.9"));
        assert!(!is_newer("0.1.9", "0.1.10"));
        assert!(is_newer("0.2.0", "0.1.99"));
        assert!(is_newer("1.0.0", "0.99.99"));
    }

    #[test]
    fn versi_sama_dan_lebih_rendah_ditolak() {
        assert!(!is_newer("0.1.17", "0.1.17"));
        assert!(!is_newer("0.1.16", "0.1.17"));
        assert!(!is_newer("0.1.17.0", "0.1.17"));
    }

    #[test]
    fn pra_rilis_dan_versi_tidak_lengkap_tidak_dianggap_lebih_baru() {
        assert!(!is_newer("0.1.17-beta.1", "0.1.17"));
        assert!(!is_newer("0.1.17", "0.1.17-rc.1"));
        assert!(!is_newer("", "0.1.17"));
        assert!(!is_newer("bukan-versi", "0.1.17"));
    }

    /// Penjagaan versi harus ada di DUA jalur: unduh dan pasang. Uji ini membaca
    /// sumber `src-tauri` karena crate itu tidak punya uji yang dijalankan CI;
    /// tanpa uji ini, penjagaan di jalur pasang bisa hilang tanpa ada yang merah.
    #[test]
    fn jalur_pasang_memeriksa_versi_sebelum_installer_dijalankan() {
        let src = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../src-tauri/src/lib.rs"
        ))
        .expect("src-tauri/src/lib.rs harus terbaca");
        let pasang = src
            .split("async fn app_update_install_cached")
            .nth(1)
            .expect("app_update_install_cached harus ada");
        let badan = &pasang[..pasang.find("app_update_discard").unwrap_or(pasang.len())];
        assert!(
            badan.contains("sqlsan_db::version::is_newer"),
            "jalur pasang harus membandingkan versi sebelum update.install"
        );
        let cek = badan.find("sqlsan_db::version::is_newer").unwrap();
        let install = badan.find("update.install").unwrap();
        assert!(
            cek < install,
            "perbandingan versi harus SEBELUM update.install"
        );
        assert!(
            badan.contains("remove_file") && badan.contains("pending.json"),
            "paket yang ditolak harus dibuang, kalau tidak percobaan berikutnya mengulang hal yang sama"
        );
    }
}
