//! Penyimpanan berkas yang tahan kegagalan.
//!
//! Dua jaminan:
//! 1. Penulisan atomik: isi ditulis ke `<nama>.tmp`, di-`sync_all`, lalu di-`rename`
//!    menimpa tujuan. Proses yang mati di tengah tidak pernah meninggalkan
//!    berkas tujuan berisi JSON terpotong.
//! 2. Pembacaan tidak menelan galat: berkas yang tidak bisa diparse disalin ke
//!    `<nama>.rusak-<timestamp>` dan galatnya dikembalikan, sehingga pemanggil
//!    tidak pernah menimpa data pengguna dengan daftar kosong.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;

/// Tulis `bytes` ke `path` secara atomik.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        if !dir.as_os_str().is_empty() {
            fs::create_dir_all(dir)?;
        }
    }
    let tmp = tmp_path(path);
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    // rename menimpa tujuan dalam satu langkah pada filesystem yang sama
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

fn tmp_path(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|s| s.to_os_string())
        .unwrap_or_default();
    name.push(".tmp");
    path.with_file_name(name)
}

/// Baca JSON dari `path`. Berkas yang rusak disalin ke `.<rusak>-<timestamp>`
/// sebelum galat dikembalikan; berkas asli tidak pernah dihapus atau ditimpa.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T, String> {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(String::from("missing"));
        }
        Err(e) => return Err(format!("cannot read {}: {}", path.display(), e)),
    };
    if text.trim().is_empty() {
        return Err(String::from("missing"));
    }
    match serde_json::from_str::<T>(&text) {
        Ok(v) => Ok(v),
        Err(e) => {
            let backup = backup_path(path);
            let copied = fs::copy(path, &backup).is_ok();
            Err(format!(
                "file {} is not valid JSON ({}). {}",
                path.display(),
                e,
                if copied {
                    format!("The original was copied to {}.", backup.display())
                } else {
                    String::from("The original was left untouched.")
                }
            ))
        }
    }
}

/// Baca daftar koneksi dengan toleransi per entri.
///
/// Berkas yang isinya bukan array JSON tetap ditolak seperti `read_json`, tetapi
/// satu entri yang nilainya di luar jangkauan (port negatif, port di atas 65535,
/// angka di mana seharusnya teks) tidak lagi membatalkan seluruh berkas: entri
/// itu diperbaiki di tempat, dan setiap perubahan dicatat di daftar `notes` yang
/// dikembalikan. Data pengguna tidak pernah dibuang.
pub fn read_entries_lenient<T>(
    path: &Path,
    key: Option<&str>,
    fix: impl Fn(&mut serde_json::Value, &mut Vec<String>),
) -> Result<(Vec<T>, Vec<String>), String>
where
    T: DeserializeOwned,
{
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(String::from("missing"));
        }
        Err(e) => return Err(format!("cannot read {}: {}", path.display(), e)),
    };
    if text.trim().is_empty() {
        return Err(String::from("missing"));
    }
    let mut value: serde_json::Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => {
            let backup = backup_path(path);
            let copied = fs::copy(path, &backup).is_ok();
            return Err(format!(
                "file {} is not valid JSON ({}). {}",
                path.display(),
                e,
                if copied {
                    format!("The original was copied to {}.", backup.display())
                } else {
                    String::from("The original was left untouched.")
                }
            ));
        }
    };
    let mut empty = serde_json::Value::Null;
    let container = match key {
        Some(k) => value.get_mut(k).unwrap_or(&mut empty),
        None => &mut value,
    };
    let entries = match container.as_array_mut() {
        Some(a) => a,
        None => {
            return Err(format!(
                "file {} does not contain a list of entries",
                path.display()
            ))
        }
    };
    let mut notes = Vec::new();
    let mut out = Vec::with_capacity(entries.len());
    for (i, entry) in entries.iter_mut().enumerate() {
        fix(entry, &mut notes);
        match serde_json::from_value::<T>(entry.clone()) {
            Ok(v) => out.push(v),
            Err(e) => notes.push(format!("entry {} was skipped: {}", i + 1, e)),
        }
    }
    Ok((out, notes))
}

fn backup_path(path: &Path) -> PathBuf {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let mut name = path
        .file_name()
        .map(|s| s.to_os_string())
        .unwrap_or_default();
    name.push(format!(".rusak-{}", stamp));
    path.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::{Deserialize, Serialize};

    #[derive(Debug, Serialize, Deserialize, PartialEq)]
    struct Rec {
        name: String,
    }

    fn tmpdir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("sqlsan-store-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn write_atomic_mengganti_isi_tanpa_sisa_tmp() {
        let dir = tmpdir("atomic");
        let f = dir.join("a.json");
        write_atomic(&f, br#"{"name":"satu"}"#).unwrap();
        write_atomic(&f, br#"{"name":"dua"}"#).unwrap();
        let rec: Rec = read_json(&f).unwrap();
        assert_eq!(rec.name, "dua");
        assert!(!dir.join("a.json.tmp").exists(), "berkas .tmp harus hilang");
    }

    #[test]
    fn json_rusak_dicadangkan_dan_berkas_asli_utuh() {
        let dir = tmpdir("corrupt");
        let f = dir.join("connections.json");
        fs::write(&f, br#"[{"name":"a"},{"name":"b"#).unwrap(); // terpotong
        let err = read_json::<Vec<Rec>>(&f).unwrap_err();
        assert!(err.contains("not valid JSON"), "pesan: {err}");
        // berkas asli tetap ada dengan isi yang sama
        assert_eq!(fs::read(&f).unwrap(), br#"[{"name":"a"},{"name":"b"#);
        // cadangan dibuat
        let backups: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".rusak-"))
            .collect();
        assert_eq!(
            backups.len(),
            1,
            "harus ada satu cadangan .rusak-<timestamp>"
        );
    }

    #[test]
    fn entri_dengan_port_aneh_dijepit_tanpa_membuang_entri_lain() {
        use crate::config::ConnectionConfig;
        let dir = tmpdir("lenient");
        let f = dir.join("connections.json");
        fs::write(
            &f,
            br#"[{"id":"a","name":"satu","host":"h","port":70000,"user":"u"},
                 {"id":"b","name":"dua","host":"h","port":-1,"user":"u"},
                 {"id":"c","name":"tiga","host":"h","port":0,"user":"u"},
                 {"id":"d","name":"empat","host":"h","port":"3306","user":"u"}]"#,
        )
        .unwrap();
        let (list, notes) =
            read_entries_lenient::<ConnectionConfig>(&f, None, ConnectionConfig::fix_json_entry)
                .unwrap();
        assert_eq!(list.len(), 4, "tidak ada entri yang hilang");
        assert!(
            list.iter().all(|c| c.port == 3306),
            "semua port dijepit ke 3306"
        );
        // Tiga entri perlu diperbaiki; port berbentuk teks "3306" sah dan tidak dicatat.
        assert_eq!(notes.len(), 3, "setiap perbaikan dicatat: {notes:?}");
        assert!(notes.iter().any(|n| n.contains("70000")));
    }

    #[test]
    fn id_kosong_diisi_dan_id_kembar_diberi_akhiran() {
        use crate::config::ConnectionConfig;
        let dir = tmpdir("ids");
        let f = dir.join("connections.json");
        fs::write(
            &f,
            br#"[{"id":"sama","name":"satu","host":"h","port":3306,"user":"u"},
                 {"id":"sama","name":"dua","host":"h","port":3306,"user":"u"},
                 {"id":"","name":"tiga","host":"h","port":3306,"user":"u"}]"#,
        )
        .unwrap();
        let (mut list, mut notes) =
            read_entries_lenient::<ConnectionConfig>(&f, None, ConnectionConfig::fix_json_entry)
                .unwrap();
        ConnectionConfig::dedupe_ids(&mut list, &mut notes);
        let ids: Vec<&str> = list.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids.len(), 3);
        assert_eq!(ids[0], "sama");
        assert_eq!(ids[1], "sama-2", "id kembar diberi akhiran, bukan dibuang");
        assert!(ids[2].starts_with("conn-recovered-"));
        assert!(notes.iter().any(|n| n.contains("duplicate id")));
    }

    #[test]
    fn berkas_hilang_dilaporkan_missing() {
        let dir = tmpdir("missing");
        let err = read_json::<Vec<Rec>>(&dir.join("nope.json")).unwrap_err();
        assert_eq!(err, "missing");
    }
}
