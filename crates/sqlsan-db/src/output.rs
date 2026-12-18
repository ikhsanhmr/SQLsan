//! Penulisan berkas keluaran (dump/export) yang aman:
//! tolak menimpa tanpa izin, dan tulis ke `<path>.part` lalu rename saat selesai
//! supaya berkas setengah jadi tidak pernah terlihat sebagai berkas sah.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// Siapkan berkas keluaran.
///
/// - `overwrite == false` dan berkas sudah ada → galat (tidak menyentuh berkas lama).
/// - Isi ditulis ke `<path>.part`; `commit()` yang memindahkannya ke nama akhir.
#[derive(Debug)]
pub struct OutputFile {
    final_path: PathBuf,
    part_path: PathBuf,
    writer: Option<std::io::BufWriter<fs::File>>,
}

impl OutputFile {
    pub fn create(path: &str, overwrite: bool) -> Result<OutputFile, String> {
        let final_path = PathBuf::from(path);
        if final_path.exists() && !overwrite {
            return Err(format!(
                "file already exists: {}. Choose another name or confirm overwrite.",
                final_path.display()
            ));
        }
        let part_path = part_path(&final_path);
        let file = fs::File::create(&part_path)
            .map_err(|e| format!("cannot create {}: {}", part_path.display(), e))?;
        Ok(OutputFile {
            final_path,
            part_path,
            writer: Some(std::io::BufWriter::new(file)),
        })
    }

    pub fn writer(&mut self) -> &mut std::io::BufWriter<fs::File> {
        self.writer.as_mut().expect("writer sudah diambil")
    }

    /// Flush, sync, lalu rename ke nama akhir.
    ///
    /// Berkas tujuan lama tidak pernah dipotong: rename yang gagal (Windows
    /// menolak rename ke nama yang sudah ada) diselesaikan dengan memindahkan
    /// berkas lama ke `<path>.old` lebih dulu, lalu rename `.part` ke nama akhir.
    /// Kalau langkah itu pun gagal, berkas lama dikembalikan apa adanya dan
    /// hasil yang sudah lengkap tetap ada di `.part`.
    pub fn commit(mut self) -> Result<(), String> {
        let mut w = self.writer.take().expect("writer sudah diambil");
        w.flush().map_err(|e| e.to_string())?;
        let f = w.into_inner().map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        drop(f);
        if fs::rename(&self.part_path, &self.final_path).is_ok() {
            return Ok(());
        }
        // Tujuan yang berupa direktori bukan kasus overwrite: tidak ada berkas
        // lama yang perlu diselamatkan.
        if self.final_path.is_file() {
            let old_path = old_path(&self.final_path);
            if fs::rename(&self.final_path, &old_path).is_ok() {
                if fs::rename(&self.part_path, &self.final_path).is_ok() {
                    let _ = fs::remove_file(&old_path);
                    return Ok(());
                }
                // Gagal di langkah terakhir: kembalikan berkas lama, jangan
                // tinggalkan pengguna tanpa hasil ekspor sebelumnya.
                let _ = fs::rename(&old_path, &self.final_path);
            }
        }
        Err(format!(
            "cannot finalize {}: the finished data is kept in {}",
            self.final_path.display(),
            self.part_path.display()
        ))
    }
}

impl Drop for OutputFile {
    fn drop(&mut self) {
        // kalau commit() tidak dipanggil (galat di tengah), sisa .part dibuang
        if self.writer.is_some() {
            self.writer = None;
            let _ = fs::remove_file(&self.part_path);
        }
    }
}

fn part_path(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|s| s.to_os_string())
        .unwrap_or_default();
    name.push(".part");
    path.with_file_name(name)
}

/// Nama sementara untuk berkas lama saat rename ke nama akhir gagal.
fn old_path(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|s| s.to_os_string())
        .unwrap_or_default();
    name.push(".old");
    path.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("sqlsan-out-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn menolak_menimpa_berkas_yang_sudah_ada() {
        let d = dir("exists");
        let f = d.join("backup.sql");
        fs::write(&f, b"lama").unwrap();
        let err = OutputFile::create(f.to_str().unwrap(), false).unwrap_err();
        assert!(err.contains("already exists"), "pesan: {err}");
        assert_eq!(
            fs::read(&f).unwrap(),
            b"lama",
            "berkas lama tidak boleh tersentuh"
        );
    }

    #[test]
    fn menulis_ke_part_lalu_rename_saat_commit() {
        let d = dir("commit");
        let f = d.join("out.csv");
        let mut o = OutputFile::create(f.to_str().unwrap(), false).unwrap();
        o.writer().write_all(b"a,b\n1,2\n").unwrap();
        assert!(d.join("out.csv.part").exists(), "isi harus di .part dulu");
        assert!(!f.exists(), "nama akhir belum ada sebelum commit");
        o.commit().unwrap();
        assert_eq!(fs::read(&f).unwrap(), b"a,b\n1,2\n");
        assert!(!d.join("out.csv.part").exists());
    }

    #[test]
    fn rename_yang_gagal_tidak_menghilangkan_hasil() {
        let d = dir("renamefail");
        // tujuan sudah berupa direktori, jadi rename maupun salin ke sana gagal
        let target = d.join("out.csv");
        fs::create_dir_all(target.join("isi")).unwrap();
        let mut o = OutputFile::create(target.to_str().unwrap(), true).unwrap();
        o.writer().write_all(b"a,b\n1,2\n").unwrap();
        let err = o.commit().unwrap_err();
        assert!(
            err.contains(".part"),
            "pesan harus menyebut tempat hasil: {err}"
        );
        assert!(
            d.join("out.csv.part").exists(),
            "hasil yang sudah lengkap tidak boleh dihapus"
        );
    }

    #[test]
    fn galat_di_tengah_membuang_part_dan_tidak_meninggalkan_berkas_jadi() {
        let d = dir("drop");
        let f = d.join("out.csv");
        {
            let mut o = OutputFile::create(f.to_str().unwrap(), false).unwrap();
            o.writer().write_all(b"separuh").unwrap();
            // drop tanpa commit
        }
        assert!(!f.exists(), "berkas akhir tidak boleh ada");
        assert!(!d.join("out.csv.part").exists(), ".part harus dibersihkan");
    }

    #[test]
    fn overwrite_benar_benar_mengganti() {
        let d = dir("over");
        let f = d.join("out.sql");
        fs::write(&f, b"lama").unwrap();
        let mut o = OutputFile::create(f.to_str().unwrap(), true).unwrap();
        o.writer().write_all(b"baru").unwrap();
        o.commit().unwrap();
        assert_eq!(fs::read(&f).unwrap(), b"baru");
    }
}
