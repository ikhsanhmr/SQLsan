//! Daftar berkas yang dipilih pengguna lewat dialog.
//!
//! Perintah ekspor, dump, restore, dan impor CSV menerima path dari webview.
//! Supaya batas kepercayaannya bukan webview, path hanya diterima kalau ia
//! berasal dari dialog yang dibuka sisi Rust (`app_pick_save_path` /
//! `app_pick_open_path`).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Default)]
pub struct ApprovedPaths {
    set: Mutex<HashSet<PathBuf>>,
}

impl ApprovedPaths {
    pub fn new() -> Self {
        ApprovedPaths::default()
    }

    /// Catat path hasil dialog dan kembalikan bentuk absolutnya.
    pub fn approve(&self, path: &Path) -> Result<String, String> {
        let abs = absolute(path)?;
        if let Ok(mut set) = self.set.lock() {
            set.insert(abs.clone());
        }
        Ok(abs.display().to_string())
    }

    /// Path yang tidak pernah dipilih lewat dialog ditolak.
    pub fn require(&self, path: &str) -> Result<PathBuf, String> {
        let abs = absolute(Path::new(path))?;
        let known = self.set.lock().map(|set| set.contains(&abs)).unwrap_or(false);
        if !known {
            return Err(
                "This file path was not chosen in a file dialog, so SQLsan refuses it. Pick the file with the dialog and try again."
                    .to_string(),
            );
        }
        Ok(abs)
    }
}

impl ApprovedPaths {
    /// Seperti `require`, tapi entri dihapus setelah berhasil dipakai. Dipakai
    /// restore dan impor CSV: keduanya membaca dan mengeksekusi isi berkas, jadi
    /// izin sekali pakai lebih aman daripada izin yang menetap.
    pub fn take(&self, path: &str) -> Result<PathBuf, String> {
        let abs = self.require(path)?;
        if let Ok(mut set) = self.set.lock() {
            set.remove(&abs);
        }
        Ok(abs)
    }
}

/// Folder tujuan backup terjadwal. Satu fungsi dipakai saat job disimpan DAN saat
/// job dijalankan, supaya kedua titik memeriksa hal yang sama: folder harus
/// berasal dari dialog pengguna.
pub fn require_backup_dir(approved: &ApprovedPaths, dir: &str) -> Result<String, String> {
    approved.require(dir).map(|p| p.display().to_string())
}

/// Bentuk absolut yang stabil untuk dibandingkan: berkas yang sudah ada
/// dikanonikalisasi; berkas baru memakai folder induknya yang dikanonikalisasi.
pub fn absolute(path: &Path) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() {
        return Err("The file path is empty.".to_string());
    }
    if let Ok(p) = path.canonicalize() {
        return Ok(p);
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "The file path has no folder.".to_string())?;
    let name = path
        .file_name()
        .ok_or_else(|| "The file path has no file name.".to_string())?;
    let base = parent
        .canonicalize()
        .map_err(|e| format!("Cannot use the folder {}: {}", parent.display(), e))?;
    Ok(base.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sqlsan-paths-{}-{}", tag, std::process::id()));
        let _ = std::fs::create_dir_all(&d);
        d
    }

    #[test]
    fn path_hasil_dialog_boleh_dipakai() {
        let d = temp_dir("ok");
        let file = d.join("out.sql");
        let appr = ApprovedPaths::new();
        let approved = appr.approve(&file).unwrap();
        let used = appr.require(&approved).unwrap();
        assert_eq!(used, absolute(&file).unwrap());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn path_lain_ditolak() {
        let d = temp_dir("lain");
        let appr = ApprovedPaths::new();
        appr.approve(&d.join("out.sql")).unwrap();
        let err = appr.require(&d.join("lain.sql").display().to_string()).unwrap_err();
        assert!(err.contains("not chosen in a file dialog"), "{err}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn path_kosong_ditolak() {
        let appr = ApprovedPaths::new();
        assert!(appr.require("").is_err());
        assert!(appr.approve(Path::new("")).is_err());
    }

    #[test]
    fn path_relatif_tanpa_folder_induk_yang_ada_ditolak() {
        let appr = ApprovedPaths::new();
        let err = appr.require("tidak-ada-folder-x/berkas.sql").unwrap_err();
        assert!(err.contains("Cannot use the folder"), "{err}");
    }

    #[test]
    fn take_hanya_boleh_dipakai_sekali() {
        let d = temp_dir("sekali");
        let appr = ApprovedPaths::new();
        let approved = appr.approve(&d.join("data.csv")).unwrap();
        assert!(appr.take(&approved).is_ok());
        let err = appr.take(&approved).unwrap_err();
        assert!(err.contains("not chosen in a file dialog"), "{err}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn folder_backup_di_luar_daftar_ditolak() {
        let d = temp_dir("backup");
        let appr = ApprovedPaths::new();
        let luar = d.join("di-luar");
        std::fs::create_dir_all(&luar).unwrap();
        let err = require_backup_dir(&appr, &luar.display().to_string()).unwrap_err();
        assert!(err.contains("not chosen in a file dialog"), "{err}");

        // folder yang dipilih lewat dialog (di-approve) boleh dipakai
        let dalam = d.join("dipilih");
        std::fs::create_dir_all(&dalam).unwrap();
        let approved = appr.approve(&dalam).unwrap();
        assert_eq!(
            require_backup_dir(&appr, &approved).unwrap(),
            absolute(&dalam).unwrap().display().to_string()
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn berkas_baru_dibandingkan_lewat_folder_induknya() {
        let d = temp_dir("baru");
        let appr = ApprovedPaths::new();
        // belum ada di disk, tapi folder induknya ada
        let p = d.join("belum-ada.csv");
        let approved = appr.approve(&p).unwrap();
        assert!(appr.require(&approved).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }
}
