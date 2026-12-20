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
}
