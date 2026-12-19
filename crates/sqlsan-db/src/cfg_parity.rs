//! Penjaga agar modul yang punya dua varian `#[cfg]` di `src-tauri/src/lib.rs`
//! tidak menyimpang: fungsi yang ada di varian Windows harus ada juga di varian
//! non-Windows, dan sebaliknya.
//!
//! Alasannya konkret: modul `credential` punya varian Windows (Credential
//! Manager) dan varian non-Windows (memori proses). Menambah `get_ssh` hanya ke
//! varian Windows membuat build Linux gagal dengan "cannot find function
//! get_ssh in module credential" - dan mesin pengembang bisa saja tidak pernah
//! mengompilasi jalur itu. Clippy juga tidak akan menangkapnya. Uji ini membaca
//! teks `lib.rs` dan membandingkan kedua blok, jadi ia merah pada hari seseorang
//! menambah fungsi ke satu varian saja.
//!
//! Uji ini hidup di crate `sqlsan-db` supaya ikut langkah CI yang sudah ada
//! (`cargo test -p sqlsan-db --lib`); `src-tauri` bukan anggota workspace dan
//! ujinya tidak dijalankan CI.

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    fn baca_lib() -> String {
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/src/lib.rs");
        std::fs::read_to_string(&path).unwrap_or_else(|e| {
            panic!(
                "tidak bisa membaca {}: {e}. Uji ini membandingkan varian #[cfg] di berkas itu, \
                 jadi ia tidak boleh dilewati diam-diam.",
                path.display()
            )
        })
    }

    /// Nama modul yang punya pasangan `#[cfg(windows)] mod X` dan
    /// `#[cfg(not(windows))] mod X`.
    fn modul_berpasangan(src: &str) -> BTreeSet<String> {
        let mut win = BTreeSet::new();
        let mut non = BTreeSet::new();
        let mut sisa = src;
        while let Some(pos) = sisa.find("#[cfg(") {
            let ekor = &sisa[pos..];
            let Some(akhir) = ekor.find("mod ") else {
                break;
            };
            let kepala = ekor[..akhir].trim();
            let setelah = &ekor[akhir + 4..];
            let nama: String = setelah
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            if !nama.is_empty() {
                if kepala == "#[cfg(windows)]" {
                    win.insert(nama);
                } else if kepala == "#[cfg(not(windows))]" {
                    non.insert(nama);
                }
            }
            sisa = setelah;
        }
        win.intersection(&non).cloned().collect()
    }

    /// Isi blok `mod <nama> { ... }` yang didahului atribut `cfg` tertentu.
    fn blok<'a>(src: &'a str, cfg: &str, nama: &str) -> Option<&'a str> {
        let kepala = format!("{cfg}\nmod {nama} {{");
        let pos = src.find(&kepala)?;
        let isi = &src[pos..];
        // Modul di berkas ini ditutup oleh "}" di awal baris.
        let akhir = isi.find("\n}\n")?;
        Some(&isi[..akhir])
    }

    fn fungsi_pub(blok: &str) -> BTreeSet<String> {
        blok.lines()
            .filter_map(|l| {
                let t = l.trim();
                t.strip_prefix("pub fn ").map(|s| {
                    s.chars()
                        .take_while(|c| c.is_alphanumeric() || *c == '_')
                        .collect()
                })
            })
            .collect()
    }

    #[test]
    fn varian_cfg_untuk_windows_dan_bukan_windows_punya_fungsi_yang_sama() {
        let src = baca_lib();
        let modul = modul_berpasangan(&src);
        assert!(
            !modul.is_empty(),
            "tidak ada modul berpasangan #[cfg(windows)] / #[cfg(not(windows))] yang ditemukan; \
             pola berkas berubah dan uji ini jadi tidak memeriksa apa pun"
        );
        for nama in modul {
            let win = blok(&src, "#[cfg(windows)]", &nama)
                .unwrap_or_else(|| panic!("blok #[cfg(windows)] mod {nama} tidak ditemukan"));
            let non = blok(&src, "#[cfg(not(windows))]", &nama)
                .unwrap_or_else(|| panic!("blok #[cfg(not(windows))] mod {nama} tidak ditemukan"));
            let a = fungsi_pub(win);
            let b = fungsi_pub(non);
            assert!(
                !a.is_empty() && !b.is_empty(),
                "mod {nama}: salah satu varian tidak punya fungsi pub; uji ini tidak memeriksa apa pun"
            );
            let hanya_windows: Vec<&String> = a.difference(&b).collect();
            let hanya_non_windows: Vec<&String> = b.difference(&a).collect();
            assert!(
                hanya_windows.is_empty() && hanya_non_windows.is_empty(),
                "mod {nama} menyimpang antar varian #[cfg]: hanya di Windows {hanya_windows:?}, \
                 hanya di non-Windows {hanya_non_windows:?}. Build di platform lain akan gagal \
                 dengan \"cannot find function ... in module {nama}\"."
            );
        }
    }

    /// Nama field sebuah `struct` di teks sumber. Atribut (`#[serde(...)]`)
    /// dilewati, dan hanya baris `nama: Tipe,` yang dihitung.
    fn field_struct(src: &str, nama: &str) -> Vec<String> {
        let kepala = format!("struct {nama} {{");
        let pos = src
            .find(&kepala)
            .unwrap_or_else(|| panic!("struct {nama} tidak ditemukan di lib.rs"));
        let isi = &src[pos..];
        let akhir = isi.find("\n}\n").expect("struct tidak ditutup");
        let mut out = Vec::new();
        for baris in isi[..akhir].lines().skip(1) {
            let t = baris.trim();
            if t.is_empty() || t.starts_with('#') || t.starts_with("//") {
                continue;
            }
            if let Some((kiri, _)) = t.split_once(':') {
                let nama_field = kiri.trim().trim_end_matches(',').trim();
                if !nama_field.is_empty() && !nama_field.contains(' ') {
                    out.push(nama_field.to_string());
                }
            }
        }
        out
    }

    /// Nama field yang dipakai lewat `self.<nama>` di dalam blok `impl <tipe> {`.
    fn self_field_dipakai(src: &str, tipe: &str) -> BTreeSet<String> {
        let kepala = format!("impl {tipe} {{");
        let pos = src
            .find(&kepala)
            .unwrap_or_else(|| panic!("impl {tipe} tidak ditemukan di lib.rs"));
        let isi = &src[pos..];
        let akhir = isi.find("\n}\n").expect("impl tidak ditutup");
        let mut out = BTreeSet::new();
        let blok = &isi[..akhir];
        let mut sisa = blok;
        while let Some(i) = sisa.find("self.") {
            let ekor = &sisa[i + 5..];
            let nama: String = ekor
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            if !nama.is_empty() {
                out.insert(nama);
            }
            sisa = ekor;
        }
        out
    }

    #[test]
    fn tidak_ada_struct_dengan_field_ganda() {
        // E0124: satu field dideklarasikan dua kali membuat crate tidak bisa
        // dikompilasi sama sekali, dan mesin pengembang mungkin tidak pernah
        // mengompilasi jalur ini.
        let src = baca_lib();
        let mut diperiksa = 0usize;
        for (i, _) in src.match_indices("struct ") {
            let ekor = &src[i + 7..];
            let nama: String = ekor
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            if nama.is_empty() || !src[i..].contains("struct ".to_string().as_str()) {
                continue;
            }
            // Hanya struct dengan badan `{ ... }` yang bisa punya field ganda.
            let kepala = format!("struct {nama} {{");
            if !src.contains(&kepala) {
                continue;
            }
            let field = field_struct(&src, &nama);
            let unik: BTreeSet<&String> = field.iter().collect();
            diperiksa += 1;
            assert_eq!(
                field.len(),
                unik.len(),
                "struct {nama} mendeklarasikan field yang sama dua kali: {:?}",
                field
                    .iter()
                    .filter(|f| field.iter().filter(|g| g == f).count() > 1)
                    .collect::<BTreeSet<_>>()
            );
        }
        assert!(
            diperiksa > 0,
            "tidak ada struct yang diperiksa; pola berkas berubah"
        );
    }

    #[test]
    fn setiap_self_field_di_impl_jobinput_benar_benar_dideklarasikan() {
        // E0609: memakai `self.keep` padahal `JobInput` tidak punya field itu.
        let src = baca_lib();
        let dideklarasi: BTreeSet<String> = field_struct(&src, "JobInput").into_iter().collect();
        let dipakai = self_field_dipakai(&src, "JobInput");
        assert!(
            !dipakai.is_empty(),
            "impl JobInput tidak memakai self.* sama sekali"
        );
        let hilang: Vec<&String> = dipakai.difference(&dideklarasi).collect();
        assert!(
            hilang.is_empty(),
            "impl JobInput memakai field yang tidak dideklarasikan: {hilang:?}. \
             Ini galat E0609 saat crate dikompilasi."
        );
    }

    #[test]
    fn setiap_fungsi_modul_credential_dipakai() {
        // src-tauri adalah crate binari: `pub fn` yang tidak dipakai akan
        // ditolak clippy -D warnings (dead_code). Uji ini menyebut semuanya
        // sekaligus, supaya tidak ditemukan satu per satu di putaran CI.
        let src = baca_lib();
        let mut fungsi = BTreeSet::new();
        for cfg in ["#[cfg(windows)]", "#[cfg(not(windows))]"] {
            if let Some(b) = blok(&src, cfg, "credential") {
                fungsi.extend(fungsi_pub(b));
            }
        }
        assert!(!fungsi.is_empty(), "modul credential tidak ditemukan");
        // Buang blok modul dari teks, lalu cari pemakaiannya di sisa berkas.
        let mut luar = String::new();
        let mut sisa = src.as_str();
        while let Some(pos) = sisa.find("#[cfg(") {
            let ekor = &sisa[pos..];
            let Some(akhir) = ekor.find("mod ") else {
                break;
            };
            let nama: String = ekor[akhir + 4..]
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            let tutup = ekor.find("\n}\n").unwrap_or(ekor.len());
            luar.push_str(&sisa[..pos]);
            if nama == "credential" {
                sisa = &ekor[tutup..];
            } else {
                luar.push_str(&ekor[..tutup]);
                sisa = &ekor[tutup..];
            }
        }
        luar.push_str(sisa);
        let tidak_dipakai: Vec<&String> = fungsi
            .iter()
            .filter(|f| !luar.contains(&format!("credential::{f}(")))
            .collect();
        assert!(
            tidak_dipakai.is_empty(),
            "fungsi modul credential tidak dipakai di luar modulnya: {tidak_dipakai:?}. \
             Di crate binari ini berarti dead_code dan clippy -D warnings akan gagal."
        );
    }
}
