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
}
