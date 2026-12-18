//! Daftar berkas dan folder yang dipilih pengguna lewat dialog.
//!
//! Perintah ekspor, dump, restore, dan impor CSV menerima path dari webview.
//! Supaya batas kepercayaannya bukan webview, path hanya diterima kalau ia
//! berasal dari dialog yang dibuka sisi Rust (`app_pick_save_path` /
//! `app_pick_open_path`).
//!
//! Folder tujuan backup terjadwal punya daftar SENDIRI. Dua daftar ini sengaja
//! dipisah: folder backup tidak boleh membuat sebuah path sah untuk restore atau
//! impor CSV, karena kedua perintah itu mengeksekusi isi berkas.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Default)]
pub struct ApprovedPaths {
    files: Mutex<HashSet<PathBuf>>,
    /// Hanya dibaca oleh `require_backup_dir`. Perintah berkas tidak pernah
    /// melihat isi daftar ini.
    backup_dirs: Mutex<HashSet<PathBuf>>,
}

impl ApprovedPaths {
    pub fn new() -> Self {
        ApprovedPaths::default()
    }

    /// Catat path berkas hasil dialog dan kembalikan bentuk absolutnya.
    pub fn approve(&self, path: &Path) -> Result<String, String> {
        let abs = absolute(path)?;
        if let Ok(mut set) = self.files.lock() {
            set.insert(abs.clone());
        }
        Ok(abs.display().to_string())
    }

    /// Path berkas yang tidak pernah dipilih lewat dialog ditolak.
    pub fn require(&self, path: &str) -> Result<PathBuf, String> {
        let abs = absolute(Path::new(path))?;
        let known = self.files.lock().map(|set| set.contains(&abs)).unwrap_or(false);
        if !known {
            return Err(
                "This file path was not chosen in a file dialog, so SQLsan refuses it. Pick the file with the dialog and try again."
                    .to_string(),
            );
        }
        Ok(abs)
    }

    /// Seperti `require`, tapi entri dihapus setelah berhasil dipakai. Dipakai
    /// restore dan impor CSV: keduanya membaca dan mengeksekusi isi berkas, jadi
    /// izin sekali pakai lebih aman daripada izin yang menetap.
    pub fn take(&self, path: &str) -> Result<PathBuf, String> {
        let abs = self.require(path)?;
        if let Ok(mut set) = self.files.lock() {
            set.remove(&abs);
        }
        Ok(abs)
    }

    /// Catat folder tujuan backup yang dipilih lewat dialog folder.
    pub fn approve_folder(&self, path: &Path) -> Result<String, String> {
        let abs = absolute(path)?;
        if !abs.is_dir() {
            return Err(format!("{} is not a folder.", abs.display()));
        }
        if let Ok(mut set) = self.backup_dirs.lock() {
            set.insert(abs.clone());
        }
        Ok(abs.display().to_string())
    }

    /// Folder tujuan backup terjadwal: daftar terpisah, dan pesannya menyebut
    /// job mana yang perlu diperbaiki.
    pub fn require_backup_dir(&self, dir: &str, job_name: &str) -> Result<String, String> {
        let abs = absolute(Path::new(dir))?;
        let known = self
            .backup_dirs
            .lock()
            .map(|set| set.contains(&abs))
            .unwrap_or(false);
        if !known {
            return Err(format!(
                "The backup folder {} for job \"{}\" was not chosen in a folder dialog in this session. Open the job and pick its folder again.",
                abs.display(),
                job_name
            ));
        }
        Ok(abs.display().to_string())
    }

    /// Benar bila folder sudah disetujui di sesi ini (dipakai saat menjalankan job).
    pub fn backup_dir_approved(&self, dir: &str) -> bool {
        match absolute(Path::new(dir)) {
            Ok(abs) => self
                .backup_dirs
                .lock()
                .map(|set| set.contains(&abs))
                .unwrap_or(false),
            Err(_) => false,
        }
    }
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
        // hasil dialog yang kosong atau hanya spasi tidak boleh masuk daftar
        assert!(appr.approve(Path::new(" ")).is_err());
        assert!(appr.approve(Path::new("   ")).is_err());
        assert!(appr.require("   ").is_err());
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
    fn berkas_baru_dibandingkan_lewat_folder_induknya() {
        let d = temp_dir("baru");
        let appr = ApprovedPaths::new();
        // belum ada di disk, tapi folder induknya ada
        let p = d.join("belum-ada.csv");
        let approved = appr.approve(&p).unwrap();
        assert!(appr.require(&approved).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn folder_backup_di_luar_daftar_ditolak_dan_menyebut_job() {
        let d = temp_dir("backup");
        let appr = ApprovedPaths::new();
        let luar = d.join("di-luar");
        std::fs::create_dir_all(&luar).unwrap();
        let err = appr
            .require_backup_dir(&luar.display().to_string(), "Malam")
            .unwrap_err();
        assert!(err.contains("not chosen in a folder dialog"), "{err}");
        assert!(err.contains("Malam"), "pesan harus menyebut job: {err}");

        let dalam = d.join("dipilih");
        std::fs::create_dir_all(&dalam).unwrap();
        let approved = appr.approve_folder(&dalam).unwrap();
        assert_eq!(
            appr.require_backup_dir(&approved, "Malam").unwrap(),
            absolute(&dalam).unwrap().display().to_string()
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn folder_backup_tidak_membuat_path_berkas_sah() {
        let d = temp_dir("pisah");
        std::fs::create_dir_all(&d).unwrap();
        let appr = ApprovedPaths::new();
        let folder = appr.approve_folder(&d).unwrap();
        // daftar folder tidak boleh dipakai perintah berkas: restore/impor harus tetap menolak
        let err = appr.require(&folder).unwrap_err();
        assert!(err.contains("not chosen in a file dialog"), "{err}");
        assert!(!appr.backup_dir_approved(&d.join("sub").display().to_string()));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn folder_yang_bukan_direktori_ditolak() {
        let d = temp_dir("bukanfolder");
        let file = d.join("bukan-folder.txt");
        std::fs::write(&file, b"x").unwrap();
        let appr = ApprovedPaths::new();
        let err = appr.approve_folder(&file).unwrap_err();
        assert!(err.contains("is not a folder"), "{err}");
        let _ = std::fs::remove_dir_all(&d);
    }
}
