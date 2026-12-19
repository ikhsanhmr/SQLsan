//! Pembersihan folder sementara yang ditinggalkan pemasangan pembaruan.
//!
//! Plugin pembaruan menulis installer ke
//! `%TEMP%\<aplikasi>-<versi>-updater-<acak>`, menjalankannya, lalu aplikasi
//! mengakhiri prosesnya sendiri. Folder itu tidak pernah dihapus plugin, jadi
//! setiap pembaruan yang berhasil meninggalkan 3-8 MB di folder sementara.
//! Modul ini menghapus HANYA folder yang cocok pola itu untuk aplikasi ini.
//!
//! Aturannya sengaja ketat: awalan harus nama aplikasi ini, bagian tengah harus
//! versi bergaya angka bertitik, dan bagian akhir harus `-updater-` berisi.
//! Folder lain di %TEMP% tidak disentuh.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Nama aplikasi yang dipakai plugin sebagai awalan folder sementara.
/// Dipakai di jalur sungguhan (lib.rs), bukan hanya di tes: awalan folder dan
/// nama aplikasi harus satu nilai, sebab plugin menurunkan awalan itu dari
/// productName saat build.
pub const APP_NAME: &str = "SQLsan";

/// Versi yang dikenali: minimal dua bagian angka, tanpa bagian kosong, dengan
/// akhiran pra-rilis opsional. `0.1.12` dan `0.2.0-beta.1` dikenali; `temp`,
/// `baru`, atau `12` tidak. Akhiran pra-rilis dulu membuat folder dari versi
/// beta tidak pernah dibersihkan.
fn looks_like_version(v: &str) -> bool {
    let (base, pre) = match v.split_once('-') {
        Some((b, p)) => (b, Some(p)),
        None => (v, None),
    };
    let parts: Vec<&str> = base.split('.').collect();
    let numeric = parts.len() >= 2
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
    if !numeric {
        return false;
    }
    match pre {
        None => true,
        Some(p) => {
            !p.is_empty()
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        }
    }
}

/// Cocokkan satu nama folder: `<app>-<versi>-updater-<ekor>`.
/// Nama aplikasi dibandingkan tanpa membedakan huruf besar-kecil karena
/// productName ("SQLsan") dan nama paket bisa berbeda kapitalisasinya.
pub fn is_own_updater_dir(name: &str, app: &str) -> bool {
    let rest = match name
        .get(..app.len())
        .filter(|head| head.eq_ignore_ascii_case(app))
        .and_then(|_| name[app.len()..].strip_prefix('-'))
    {
        Some(rest) => rest,
        None => return false,
    };
    let (version, tail) = match rest.split_once("-updater-") {
        Some(pair) => pair,
        None => return false,
    };
    looks_like_version(version) && !tail.is_empty()
}

/// Hapus folder milik aplikasi ini di `root`. Mengembalikan folder yang terhapus.
/// Berkas (bukan folder) tidak pernah disentuh, juga bila namanya mirip.
///
/// `apps` memuat semua nama yang boleh dianggap milik aplikasi ini: nama dari
/// `package_info()` saat berjalan dan `APP_NAME`. Keduanya dibutuhkan karena
/// plugin menurunkan awalan folder dari productName saat build; kalau keduanya
/// berbeda kapitalisasi atau ejaan, folder tetap dikenali.
///
/// `min_age` melindungi pemasangan yang sedang berjalan: folder yang baru dibuat
/// tidak disentuh. Saat aplikasi dibuka pemanggil memakai satu jam; sesudah
/// percobaan pemasangan yang gagal, pemanggil memakai nol karena folder itu
/// sudah tidak dipakai siapa pun.
pub fn cleanup(root: &Path, apps: &[&str], min_age: Duration) -> Vec<PathBuf> {
    let mut removed = Vec::new();
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(_) => return removed,
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !apps.iter().any(|app| is_own_updater_dir(&name, app)) {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if !is_dir {
            continue;
        }
        if min_age > Duration::ZERO {
            // Folder yang baru dibuat bisa jadi pemasangan yang sedang berjalan.
            let too_new = entry
                .metadata()
                .and_then(|m| m.modified())
                .map(|t| {
                    SystemTime::now()
                        .duration_since(t)
                        .map(|age| age < min_age)
                        .unwrap_or(false)
                })
                .unwrap_or(false);
            if too_new {
                continue;
            }
        }
        let path = entry.path();
        if std::fs::remove_dir_all(&path).is_ok() {
            removed.push(path);
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hanya_folder_pola_sendiri_yang_cocok() {
        assert!(is_own_updater_dir("SQLsan-0.1.12-updater-abc123", APP_NAME));
        assert!(is_own_updater_dir("sqlsan-0.1.12-updater-abc123", APP_NAME));
        assert!(is_own_updater_dir("SQLsan-0.2.0-updater-x", APP_NAME));
        // milik aplikasi lain, walau polanya sama
        assert!(!is_own_updater_dir("Larasan-0.1.12-updater-abc123", APP_NAME));
        assert!(!is_own_updater_dir("Pentest-san-0.1.9-updater-abc123", APP_NAME));
        // versi tidak dikenali
        // versi pra-rilis dikenali (dulu tidak, jadi foldernya tidak pernah dibersihkan)
        assert!(is_own_updater_dir("SQLsan-0.2.0-beta-updater-abc", APP_NAME));
        assert!(is_own_updater_dir("SQLsan-0.2.0-rc.1-updater-x", APP_NAME));
        assert!(!is_own_updater_dir("SQLsan-baru-updater-abc", APP_NAME));
        assert!(!is_own_updater_dir("SQLsan-12-updater-abc", APP_NAME));
        assert!(!is_own_updater_dir("SQLsan-0.1.x-updater-abc", APP_NAME));
        // tanpa ekor acak
        assert!(!is_own_updater_dir("SQLsan-0.1.12-updater-", APP_NAME));
        // bukan folder pembaruan
        assert!(!is_own_updater_dir("SQLsan-0.1.12", APP_NAME));
        assert!(!is_own_updater_dir("SQLsan-backup-0.1.12-updater-x", APP_NAME));
    }

    #[test]
    fn membersihkan_folder_sendiri_dan_membiarkan_yang_lain() {
        let root = std::env::temp_dir().join(format!("sqlsan-cleanup-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let own = ["SQLsan-0.1.10-updater-aaa", "SQLsan-0.1.11-updater-bbb"];
        let other = [
            "Larasan-0.1.10-updater-ccc",
            "Pentest-san-0.1.9-updater-ddd",
            "SQLsan-baru-updater-eee",
            "temp-lain",
        ];
        for d in own.iter().chain(other.iter()) {
            let p = root.join(d);
            std::fs::create_dir_all(&p).unwrap();
            std::fs::write(p.join("SQLsan_0.1.11_x64-setup.exe"), b"x").unwrap();
        }
        // berkas bernama mirip: tidak boleh disentuh
        std::fs::write(root.join("SQLsan-0.1.12-updater-fff"), b"berkas").unwrap();

        let removed = cleanup(&root, &[APP_NAME], Duration::ZERO);

        assert_eq!(removed.len(), 2, "hanya dua folder milik sendiri");
        for d in own {
            assert!(!root.join(d).exists(), "{d} harus terhapus");
        }
        for d in other {
            assert!(root.join(d).exists(), "{d} tidak boleh disentuh");
        }
        assert!(root.join("SQLsan-0.1.12-updater-fff").exists(), "berkas tidak boleh terhapus");
        let _ = std::fs::remove_dir_all(&root);
    }
}
