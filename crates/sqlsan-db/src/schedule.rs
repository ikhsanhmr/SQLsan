//! Backup terjadwal: model job, penyimpanan JSON, dan perhitungan jadwal.

use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::error::{DbError, DbResult};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackupJob {
    pub id: String,
    pub name: String,
    /// Id koneksi tersimpan (bukan password).
    pub connection_id: String,
    #[serde(default)]
    pub connection_name: String,
    pub database: String,
    pub output_dir: String,
    /// Interval dalam menit. Minimal 5.
    pub every_minutes: u32,
    pub enabled: bool,
    pub include_data: bool,
    pub last_run: Option<DateTime<Utc>>,
    pub last_result: Option<String>,
    /// Waktu percobaan TERAKHIR yang berhasil. Dipisah dari `last_run` (waktu
    /// percobaan terakhir, berhasil atau gagal) supaya pengguna bisa membedakan
    /// "jadwal jalan tapi selalu gagal" dari "jadwal tidak jalan sama sekali".
    #[serde(default)]
    pub last_success: Option<DateTime<Utc>>,
    /// Jumlah berkas backup job ini yang disimpan di folder tujuan. Berkas yang
    /// lebih tua dipangkas sesudah backup berhasil. Tidak pernah nol: minimal 1.
    #[serde(default = "keep_bawaan")]
    pub keep: u32,
    /// Benar hanya bila folder tujuan sudah dipilih lewat dialog folder di versi
    /// aplikasi ini. Job lama (dibuat sebelum pemeriksaan itu ada) bernilai false
    /// setelah dimuat, sehingga jadwalnya tidak dijalankan sampai pengguna memilih
    /// foldernya lagi.
    #[serde(default)]
    pub folder_approved: bool,
}

impl BackupJob {
    pub fn new(name: &str, connection_id: &str, database: &str, output_dir: &str) -> Self {
        BackupJob {
            id: format!("job-{}", Utc::now().timestamp_millis()),
            name: name.to_string(),
            connection_id: connection_id.to_string(),
            connection_name: String::new(),
            database: database.to_string(),
            output_dir: output_dir.to_string(),
            every_minutes: 1_440,
            enabled: true,
            include_data: true,
            last_run: None,
            last_result: None,
            last_success: None,
            keep: keep_bawaan(),
            // Job baru dianggap belum disetujui; app_save_backup_job menaikkannya
            // setelah folder tujuan lolos pemeriksaan dialog.
            folder_approved: false,
        }
    }

    /// Perbaiki satu entri JSON job sebelum diurai. Dipakai saat memuat
    /// backup-jobs.json: satu kolom rusak tidak boleh menghilangkan semua jadwal.
    pub fn fix_json_entry(entry: &mut serde_json::Value, notes: &mut Vec<String>) {
        let Some(obj) = entry.as_object_mut() else {
            notes.push("a backup job entry that is not an object was skipped".to_string());
            return;
        };
        let label = obj
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("(unnamed job)")
            .to_string();
        if let Some(v) = obj.get("keep") {
            let n = v.as_i64().unwrap_or(0);
            if n < 1 {
                notes.push(format!("{label}: keep {n} is below 1, set to 1"));
                obj.insert("keep".to_string(), serde_json::Value::from(1u32));
            } else if n > i64::from(KEEP_MAKS) {
                notes.push(format!(
                    "{label}: keep {n} is above {KEEP_MAKS}, set to {KEEP_MAKS}"
                ));
                obj.insert("keep".to_string(), serde_json::Value::from(KEEP_MAKS));
            }
        }
        if let Some(v) = obj.get_mut("every_minutes") {
            let n = v.as_i64().unwrap_or(0);
            if n < 5 {
                notes.push(format!("{label}: every_minutes {n} is below 5, set to 5"));
                *v = serde_json::Value::from(5u32);
            }
        }
        let id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        if id.trim().is_empty() {
            let new_id = format!("job-recovered-{}", Utc::now().timestamp_millis());
            notes.push(format!("{label}: empty id replaced with {new_id}"));
            obj.insert("id".to_string(), serde_json::Value::from(new_id));
        }
    }

    pub fn interval(&self) -> Duration {
        Duration::minutes(self.every_minutes.max(5) as i64)
    }

    pub fn file_name(&self, at: DateTime<Utc>) -> String {
        format!(
            "{}-{}.sql",
            sanitize(&self.name),
            at.format("%Y%m%d-%H%M%S")
        )
    }
}

/// Berkas backup yang disimpan per job kalau pengguna tidak menyebut angka.
/// Angka 7 sama dengan acuan Larasan.
pub fn keep_bawaan() -> u32 {
    7
}

/// Batas atas yang boleh dipilih pengguna.
pub const KEEP_MAKS: u32 = 365;

/// Periksa angka "simpan berapa berkas". Nol ditolak dengan pesan yang bisa
/// dibaca pengguna; angka di atas batas atas dijepit, bukan ditolak, karena
/// niatnya jelas (menyimpan banyak) dan menolak hanya memaksa mengulang.
pub fn validate_keep(keep: u32) -> DbResult<u32> {
    if keep == 0 {
        return Err(DbError::Denied("keep at least 1 backup".to_string()));
    }
    Ok(keep.min(KEEP_MAKS))
}

fn sanitize(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn next_run(job: &BackupJob, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    if !job.enabled {
        return None;
    }
    Some(match job.last_run {
        None => now,
        Some(last) => last + job.interval(),
    })
}

pub fn due_jobs(jobs: &[BackupJob], now: DateTime<Utc>) -> Vec<BackupJob> {
    jobs.iter()
        .filter(|j| match next_run(j, now) {
            Some(t) => t <= now,
            None => false,
        })
        .cloned()
        .collect()
}

/// Hasil satu kali jalan yang sukses, dalam bentuk yang disimpan ke jadwal dan
/// ditampilkan di dialog.
///
/// Ukuran berkas ikut dicatat: tanpa itu pengguna tidak bisa membedakan backup
/// yang benar-benar berisi data dari backup yang kosong tetapi "berhasil".
pub fn hasil_sukses(rows: u64, bytes: u64, path: &str) -> String {
    let kb = bytes as f64 / 1024.0;
    format!("ok: {rows} rows, {kb:.1} KB -> {path}")
}

pub fn record_run(job: &mut BackupJob, at: DateTime<Utc>, result: &str) {
    // Waktu percobaan dicatat untuk berhasil maupun gagal: percobaan yang gagal
    // tidak boleh diulang setiap putaran, dan jadwal berikutnya dihitung dari
    // percobaan terakhir. Waktu keberhasilan disimpan terpisah.
    job.last_run = Some(at);
    job.last_result = Some(result.to_string());
    if result == "ok" {
        job.last_success = Some(at);
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct JobStore {
    pub jobs: Vec<BackupJob>,
}

impl JobStore {
    pub fn path_default() -> PathBuf {
        let mut p = data_dir();
        p.push("sqlsan");
        p.push("backup-jobs.json");
        p
    }

    pub fn load(path: &Path) -> DbResult<JobStore> {
        if !path.exists() {
            return Ok(JobStore::default());
        }
        // Toleran per entri: satu kolom rusak (mis. every_minutes negatif)
        // tidak boleh menghilangkan semua jadwal. Setiap perbaikan dicatat.
        match crate::store::read_entries_lenient::<BackupJob>(
            path,
            Some("jobs"),
            BackupJob::fix_json_entry,
        ) {
            Ok((jobs, notes)) => {
                for note in &notes {
                    eprintln!("sqlsan: backup-jobs.json: {note}");
                }
                Ok(JobStore { jobs })
            }
            Err(e) if e == "missing" => Ok(JobStore::default()),
            Err(e) => Err(crate::DbError::Msg(e)),
        }
    }

    pub fn save(&self, path: &Path) -> DbResult<()> {
        // S16: tulis atomik (tmp + rename) supaya jadwal tidak pernah setengah tertulis.
        crate::store::write_atomic(path, serde_json::to_string_pretty(self)?.as_bytes())?;
        Ok(())
    }

    pub fn upsert(&mut self, job: BackupJob) {
        match self.jobs.iter_mut().find(|j| j.id == job.id) {
            Some(existing) => *existing = job,
            None => self.jobs.push(job),
        }
    }

    pub fn remove(&mut self, id: &str) -> bool {
        let before = self.jobs.len();
        self.jobs.retain(|j| j.id != id);
        self.jobs.len() != before
    }
}

fn data_dir() -> PathBuf {
    if let Ok(p) = std::env::var("APPDATA") {
        return PathBuf::from(p);
    }
    if let Ok(p) = std::env::var("XDG_DATA_HOME") {
        return PathBuf::from(p);
    }
    if let Ok(h) = std::env::var("HOME") {
        return PathBuf::from(h).join(".local/share");
    }
    PathBuf::from(".")
}

/// Nama file backup unik; tambahkan sufiks bila sudah ada.
pub fn unique_path(dir: &str, name: &str) -> DbResult<PathBuf> {
    if dir.trim().is_empty() {
        return Err(DbError::Msg("Backup folder is not set".into()));
    }
    let base = PathBuf::from(dir);
    std::fs::create_dir_all(&base)?;
    let mut p = base.join(name);
    let mut i = 1;
    while p.exists() {
        let stem = Path::new(name)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "backup".into());
        p = base.join(format!("{}-{}.sql", stem, i));
        i += 1;
    }
    Ok(p)
}

#[cfg(test)]
mod uji_hasil {
    use super::*;

    #[test]
    fn hasil_sukses_menyebut_baris_ukuran_dan_path() {
        let h = hasil_sukses(120, 2048, "/tmp/backup.sql");
        assert!(h.starts_with("ok: 120 rows"), "hasil: {h}");
        assert!(h.contains("2.0 KB"), "hasil: {h}");
        assert!(h.contains("/tmp/backup.sql"), "hasil: {h}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job() -> BackupJob {
        let mut j = BackupJob::new("harian toko", "conn-1", "toko", "/tmp/backup");
        j.every_minutes = 60;
        j
    }

    #[test]
    fn job_lama_dimuat_sebagai_belum_disetujui() {
        // jobs.json dari versi lama tidak punya folder_approved
        let json = r#"{"id":"j1","name":"lama","connection_id":"c1","database":"toko",
            "output_dir":"C:\\dump","every_minutes":60,"enabled":true,"include_data":true,
            "last_run":null,"last_result":null}"#;
        let j: BackupJob = serde_json::from_str(json).unwrap();
        assert!(!j.folder_approved, "job lama harus perlu persetujuan ulang");
    }

    #[test]
    fn never_run_is_due_now() {
        let now = Utc::now();
        let j = job();
        assert_eq!(next_run(&j, now), Some(now));
        assert_eq!(due_jobs(&[j], now).len(), 1);
    }

    #[test]
    fn not_due_before_interval() {
        let now = Utc::now();
        let mut j = job();
        record_run(&mut j, now - Duration::minutes(30), "ok");
        assert!(due_jobs(&[j.clone()], now).is_empty());
        record_run(&mut j, now - Duration::minutes(61), "ok");
        assert_eq!(due_jobs(&[j], now).len(), 1);
    }

    #[test]
    fn disabled_is_never_due() {
        let mut j = job();
        j.enabled = false;
        assert!(next_run(&j, Utc::now()).is_none());
        assert!(due_jobs(&[j], Utc::now()).is_empty());
    }

    #[test]
    fn store_roundtrip_and_upsert() {
        let dir = std::env::temp_dir().join(format!("sqlsan-test-{}", std::process::id()));
        let path = dir.join("jobs.json");
        let mut store = JobStore::default();
        let j = job();
        store.upsert(j.clone());
        store.save(&path).unwrap();
        let mut loaded = JobStore::load(&path).unwrap();
        assert_eq!(loaded.jobs.len(), 1);
        assert_eq!(loaded.jobs[0].name, "harian toko");
        let mut j2 = j.clone();
        j2.every_minutes = 30;
        loaded.upsert(j2);
        assert_eq!(loaded.jobs.len(), 1);
        assert_eq!(loaded.jobs[0].every_minutes, 30);
        assert!(loaded.remove(&j.id));
        assert!(!loaded.remove(&j.id));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_name_is_sanitized() {
        let j = job();
        let n = j.file_name(Utc::now());
        assert!(n.ends_with(".sql"));
        assert!(!n.contains(' '));
    }
}

/// Penjaga agar satu job tidak berjalan dua kali sekaligus.
///
/// Penjadwal (tick 60 detik) dan tombol "Run now" di UI memakai jalur yang sama.
/// Tanpa penjaga, job yang lambat bisa ditumpuk oleh tick berikutnya, dan tombol
/// di UI bisa memulai salinan ketiga. Dua backup yang menulis ke berkas yang sama
/// bukan cuma mubazir: hasilnya bisa berkas rusak.
#[derive(Default)]
pub struct Running {
    ids: std::sync::Mutex<std::collections::HashSet<String>>,
}

impl Running {
    /// True kalau job ini belum berjalan dan sekarang ditandai berjalan.
    pub fn begin(&self, id: &str) -> bool {
        match self.ids.lock() {
            Ok(mut set) => set.insert(id.to_string()),
            // Mutex beracun: menolak menjalankan lebih baik daripada menjalankan
            // dua salinan tanpa saling tahu.
            Err(_) => false,
        }
    }

    pub fn end(&self, id: &str) {
        if let Ok(mut set) = self.ids.lock() {
            set.remove(id);
        }
    }

    pub fn is_running(&self, id: &str) -> bool {
        self.ids.lock().map(|set| set.contains(id)).unwrap_or(false)
    }
}

#[cfg(test)]
mod uji_running {
    use super::*;

    #[test]
    fn satu_job_hanya_sekali_sampai_dilepas() {
        let r = Running::default();
        assert!(r.begin("job-1"));
        assert!(!r.begin("job-1"));
        assert!(r.is_running("job-1"));
        r.end("job-1");
        assert!(!r.is_running("job-1"));
        assert!(r.begin("job-1"));
    }

    #[test]
    fn dua_utas_berebut_satu_job_hanya_satu_yang_menang() {
        use std::sync::Arc;
        let r = Arc::new(Running::default());
        let menang = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut utas = Vec::new();
        for _ in 0..8 {
            let r = r.clone();
            let menang = menang.clone();
            utas.push(std::thread::spawn(move || {
                if r.begin("job-x") {
                    menang.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                }
            }));
        }
        for u in utas {
            u.join().unwrap();
        }
        assert_eq!(menang.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}

#[cfg(test)]
mod uji_record_run {
    use super::*;
    use chrono::TimeZone;

    fn jam(detik: i64) -> DateTime<Utc> {
        Utc.timestamp_opt(detik, 0).unwrap()
    }

    #[test]
    fn job_tersimpan_dengan_keep_nol_dinaikkan_ke_satu_dengan_catatan() {
        let mut entry = serde_json::json!({
            "id": "job-1", "name": "malam", "keep": 0, "every_minutes": 60
        });
        let mut notes = Vec::new();
        BackupJob::fix_json_entry(&mut entry, &mut notes);
        assert_eq!(entry["keep"], serde_json::json!(1));
        assert!(
            notes.iter().any(|n| n.contains("keep 0 is below 1")),
            "{notes:?}"
        );
    }

    #[test]
    fn kegagalan_memajukan_jadwal_tanpa_menggeser_waktu_berhasil() {
        let mut j = BackupJob::new("malam", "conn-1", "db", "/backup");
        record_run(&mut j, jam(1_000), "ok");
        assert_eq!(j.last_run, Some(jam(1_000)));
        assert_eq!(j.last_success, Some(jam(1_000)));
        record_run(&mut j, jam(2_000), "failed: connection lost");
        assert_eq!(j.last_run, Some(jam(2_000)));
        assert_eq!(j.last_success, Some(jam(1_000)));
        assert_eq!(j.last_result.as_deref(), Some("failed: connection lost"));
    }

    #[test]
    fn angka_simpan_bawaan_tujuh_dan_nol_ditolak() {
        assert_eq!(keep_bawaan(), 7);
        assert_eq!(validate_keep(1).unwrap(), 1);
        assert_eq!(validate_keep(365).unwrap(), 365);
        assert_eq!(validate_keep(400).unwrap(), 365);
        let e = validate_keep(0).unwrap_err().to_string();
        assert!(e.contains("keep at least 1 backup"), "{e}");
    }

    #[test]
    fn job_lama_tanpa_kolom_last_success_tetap_dimuat() {
        let teks = r#"{"id":"job-1","name":"a","connection_id":"c","database":"d","output_dir":"/b","every_minutes":60,"enabled":true,"include_data":true,"last_run":null,"last_result":null}"#;
        let j: BackupJob = serde_json::from_str(teks).unwrap();
        assert_eq!(j.last_success, None);
    }
}

/// Waktu pembuatan dari nama berkas backup milik `job_name`, atau None kalau
/// berkas itu bukan miliknya. Nama dibuat oleh `BackupJob::file_name`, jadi
/// bentuknya `<nama job yang disanitasi>-YYYYMMDD-HHMMSS.sql`.
pub fn job_file_stamp(job_name: &str, file_name: &str) -> Option<DateTime<Utc>> {
    let awalan = format!("{}-", sanitize(job_name));
    let sisa = file_name.strip_prefix(&awalan)?;
    let cap = sisa.strip_suffix(".sql")?;
    chrono::NaiveDateTime::parse_from_str(cap, "%Y%m%d-%H%M%S")
        .ok()
        .map(|d| d.and_utc())
}

/// Pilih berkas yang dipangkas: sisakan `keep` yang terbaru, hapus sisanya.
/// `keep` tidak pernah turun ke nol - menghapus semua berkas berarti menghapus
/// satu-satunya salinan yang dimiliki pengguna.
pub fn prune_pick(mut berkas: Vec<(PathBuf, DateTime<Utc>)>, keep: u32) -> Vec<PathBuf> {
    let simpan = keep.max(1) as usize;
    berkas.sort_by_key(|(_, waktu)| std::cmp::Reverse(*waktu));
    berkas.into_iter().skip(simpan).map(|(p, _)| p).collect()
}

/// Pangkas berkas backup milik satu job di folder tujuannya. Berkas milik job
/// lain atau berkas asing tidak pernah disentuh.
pub fn prune_dir(dir: &Path, job_name: &str, keep: u32) -> DbResult<Vec<PathBuf>> {
    let mut kandidat: Vec<(PathBuf, DateTime<Utc>)> = Vec::new();
    let entries = std::fs::read_dir(dir).map_err(DbError::Io)?;
    for entry in entries.flatten() {
        let nama = entry.file_name().to_string_lossy().to_string();
        if let Some(stamp) = job_file_stamp(job_name, &nama) {
            kandidat.push((entry.path(), stamp));
        }
    }
    let hapus = prune_pick(kandidat, keep);
    let mut terhapus = Vec::new();
    for p in hapus {
        if std::fs::remove_file(&p).is_ok() {
            terhapus.push(p);
        }
    }
    Ok(terhapus)
}

#[cfg(test)]
mod uji_prune {
    use super::*;
    use chrono::TimeZone;

    fn jam(detik: i64) -> DateTime<Utc> {
        Utc.timestamp_opt(detik, 0).unwrap()
    }

    #[test]
    fn sisakan_yang_terbaru_dan_hapus_sisanya() {
        let berkas = vec![
            (PathBuf::from("a"), jam(100)),
            (PathBuf::from("b"), jam(300)),
            (PathBuf::from("c"), jam(200)),
        ];
        let hapus = prune_pick(berkas, 2);
        assert_eq!(hapus, vec![PathBuf::from("a")]);
    }

    #[test]
    fn keep_nol_tetap_menyisakan_satu_berkas() {
        let berkas = vec![
            (PathBuf::from("a"), jam(100)),
            (PathBuf::from("b"), jam(300)),
        ];
        let hapus = prune_pick(berkas, 0);
        assert_eq!(hapus, vec![PathBuf::from("a")]);
    }

    #[test]
    fn hanya_berkas_milik_job_ini_yang_dihitung() {
        assert!(job_file_stamp("malam", "malam-20261220-010203.sql").is_some());
        // Job lain, nama tanpa cap waktu, dan ekstensi lain tidak dihitung.
        assert!(job_file_stamp("malam", "pagi-20261220-010203.sql").is_none());
        assert!(job_file_stamp("malam", "malam-cadangan.sql").is_none());
        assert!(job_file_stamp("malam", "malam-20261220-010203.zip").is_none());
        // Nama job yang disanitasi tetap cocok: spasi jadi garis bawah.
        assert!(job_file_stamp("backup malam", "backup_malam-20261220-010203.sql").is_some());
    }

    #[test]
    fn pangkas_folder_sungguhan_hanya_menyentuh_berkas_job_itu() {
        let dir = std::env::temp_dir().join(format!("sqlsan_prune_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for (nama, isi) in [
            ("malam-20261218-010000.sql", "lama"),
            ("malam-20261219-010000.sql", "tengah"),
            ("malam-20261220-010000.sql", "baru"),
            ("pagi-20261220-010000.sql", "job lain"),
            ("catatan.txt", "bukan backup"),
        ] {
            std::fs::write(dir.join(nama), isi).unwrap();
        }
        let hapus = prune_dir(&dir, "malam", 2).unwrap();
        assert_eq!(hapus.len(), 1, "harus tepat satu yang dipangkas: {hapus:?}");
        assert!(dir.join("malam-20261219-010000.sql").exists());
        assert!(dir.join("malam-20261220-010000.sql").exists());
        assert!(!dir.join("malam-20261218-010000.sql").exists());
        // Milik job lain dan berkas asing tetap utuh.
        assert!(dir.join("pagi-20261220-010000.sql").exists());
        assert!(dir.join("catatan.txt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Bentuk folder untuk dibandingkan: garis miring di akhir dibuang, garis miring
/// terbalik disamakan, dan huruf dikecilkan karena SQLsan berjalan di Windows
/// yang tidak membedakan huruf besar-kecil pada path.
fn folder_baku(p: &str) -> String {
    p.trim()
        .trim_end_matches(['/', '\\'])
        .replace('\\', "/")
        .to_lowercase()
}

/// Apakah folder tujuan sebuah job benar-benar berubah?
///
/// Salah di sini bukan sekadar catatan palsu. Catatan yang muncul padahal folder
/// tidak berubah membuat pengguna mengira ada berkas yatim; catatan yang TIDAK
/// muncul padahal folder berubah menyembunyikan berkas yang tidak akan pernah
/// dipangkas job itu lagi. Job baru (belum punya folder lama) tidak dihitung
/// berubah.
pub fn folder_berubah(lama: Option<&str>, baru: &str) -> bool {
    match lama {
        None => false,
        Some(lama) => folder_baku(lama) != folder_baku(baru),
    }
}

#[cfg(test)]
mod uji_folder_berubah {
    use super::*;

    #[test]
    fn folder_sama_persis_tidak_berubah() {
        assert!(!folder_berubah(Some("D:\\Backup"), "D:\\Backup"));
    }

    #[test]
    fn folder_berbeda_sungguhan_dihitung_berubah() {
        assert!(folder_berubah(Some("D:\\Backup"), "E:\\Backup"));
        assert!(folder_berubah(Some("D:\\Backup"), "D:\\Backup\\malam"));
    }

    #[test]
    fn job_baru_tanpa_folder_lama_tidak_berubah() {
        assert!(!folder_berubah(None, "D:\\Backup"));
    }

    #[test]
    fn garis_miring_di_akhir_dan_huruf_besar_kecil_bukan_perubahan() {
        assert!(!folder_berubah(Some("D:\\Backup\\"), "D:\\Backup"));
        assert!(!folder_berubah(Some("D:\\Backup"), "D:\\Backup\\"));
        assert!(!folder_berubah(Some("D:\\Backup"), "d:\\backup"));
        assert!(!folder_berubah(Some("D:/Backup/"), "d:\\backup"));
        assert!(!folder_berubah(Some("  D:\\Backup  "), "D:\\Backup"));
    }
}
