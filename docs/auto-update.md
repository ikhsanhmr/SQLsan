# Pembaruan otomatis

SQLsan memeriksa pembaruan sendiri, **mengunduhnya di latar belakang**, dan
**memasangnya sendiri** tanpa tombol. Tidak ada wizard dan tidak ada tombol
Install now.

## Alurnya

1. **Periksa.** Delapan detik setelah aplikasi dibuka (startup tidak menunggu
   jaringan), lalu setiap 6 jam selama aplikasi berjalan.
2. **Unduh.** Kalau ada versi baru, unduhannya langsung berjalan di latar
   belakang. Progresnya hanya terlihat di popover pembaruan, jadi tidak ada
   dialog yang mengganggu.
3. **Pasang sendiri.** Begitu unduhan selesai dan tanda tangannya lolos
   verifikasi, aplikasi memasangnya pada kesempatan pertama yang aman. Aman
   berarti seluruh keadaan ini terpenuhi:
   - tidak ada kueri berjalan (`app_busy` di Rust, yang membaca
     `Session::running_query_count`, jadi kueri di tab lain ikut terhitung);
   - tidak ada tab dengan perubahan yang belum disimpan;
   - pemasangan belum diklaim instance SQLsan lain.

   Sebelum jendela hilang, susunan tab disimpan dan pemberitahuan singkat
   muncul (4 detik): "Installing SQLsan <versi>. SQLsan closes while the
   installer runs and opens again when it finishes."
4. **Selesai.** Di Windows, installer menutup SQLsan, memasang, lalu membuka
   SQLsan lagi sendiri.

Selama syarat di atas belum terpenuhi, popover menampilkan "Version <versi> is
downloaded" dan aplikasi mencoba lagi setiap 60 detik. Pemeriksaan berkala juga
tidak mengunduh ulang paket yang sudah ada.

## Dua jenis installer

Jenis pemasangan dibaca dari biner (`update_installer_kind` di Rust, memakai
`tauri::utils::platform::bundle_type()`), bukan dari nama berkas.

| Jenis | Yang terjadi |
| --- | --- |
| NSIS (`-setup.exe`, per pengguna) | Dipasang saat aplikasi dipakai, tanpa izin Windows. Installer menutup SQLsan, memasang, lalu membuka SQLsan lagi. |
| MSI (per mesin) | Windows meminta izin (UAC) saat memasang. Jendela izin itu tidak bisa dijawab tanpa orang di depan layar, jadi pemasangan menunggu aplikasi ditutup. Saat ditutup, SQLsan memasang dengan `restart_after_install(false)`: aplikasi tidak membuka diri lagi, karena pengguna baru saja menutupnya. |

MSI tetap dipasang saat aplikasi ditutup walaupun prosesnya sudah berjalan
sebagai administrator. Itu disengaja: memasang MSI saat aplikasi masih memakai
berkasnya membuat Windows Installer menutup aplikasi sendiri atau meminta
restart, dan itu menambah dialog yang tidak perlu. Menutup aplikasi lebih dulu
membuat pemasangan bersih di kedua keadaan.

MSI tetap diterbitkan dan tetap dipasang otomatis; pengguna tidak diminta
memasang ulang. Kalau jendela izin Windows tidak dijawab, pemasangan itu tidak
jadi berjalan dan versi yang sama dicoba lagi pada penutupan berikutnya.
Aplikasi tidak pernah menunggu jawaban izin sambil menggantung: prosesnya
berhenti sebelum jendela izin muncul, jadi tidak ada keadaan "menunggu" tanpa
orang di depan layar.

## Dua instance

SQLsan tidak memakai kunci satu-instance, jadi dua jendela bisa hidup
bersamaan. Supaya dua installer tidak dijalankan untuk versi yang sama,
pemasangan diklaim lewat berkas penanda `<data_dir>/updates/install.lock`
(perintah `update_install_claim` / `update_install_release`):

- Pembuatan berkasnya atomik (`create_new`), jadi hanya satu instance yang bisa
  memegangnya.
- Penanda dianggap basi kalau versinya lain atau usianya lebih dari 30 menit,
  jadi penanda yang tertinggal tidak memblokir pembaruan selamanya.
- Penanda yang versinya sudah tidak lebih baru dari aplikasi yang berjalan
  dibuang saat aplikasi dibuka (pemasangan sebelumnya sudah terjadi).

Instance yang tidak mendapat klaim menampilkan "Another SQLsan window is
installing version <versi>" dan tidak menjalankan installer.

## Kegagalan

Pemeriksaan atau unduhan yang gagal tidak memunculkan dialog: kegagalannya
dicatat ke `<data_dir>/logs/update.log`, statusnya terlihat di popover, dan
percobaan berikutnya menyusul 15 menit kemudian (bukan 6 jam), lalu pada
jadwal biasa. Unduhan yang gagal dibuang, jadi percobaan berikutnya mengunduh
ulang, bukan mengulang berkas yang sama.

Pemasangan yang gagal dicatat per versi di `localStorage`
(`sqlsan.update-attempt`). Versi yang sudah gagal dipasang **tidak dicoba
lagi**, dan popover menampilkan "Version <versi> could not be installed". Versi
berikutnya tetap dipasang seperti biasa. Ini yang menghentikan lingkaran
pasang, gagal, pasang lagi.

## Pilihan pengguna

**Preferences > Download updates automatically** mematikan pemeriksaan,
unduhan, dan pemasangan otomatis. Bawaannya hidup, dan pilihannya disimpan di
`localStorage` (`sqlsan.auto-update`), tempat yang sama dengan tema aplikasi.
Mematikan pilihan ini tidak mematikan tombol **Check now** di popover.

## Tanda tangan

Tidak ada jalur yang melewati verifikasi. Plugin updater memverifikasi unduhan
dengan kunci publik di `tauri.conf.json` (`plugins.updater.pubkey`) saat
mengunduh, dan memverifikasinya sekali lagi sebelum memasang. Paket yang
disimpan di folder data juga diverifikasi ulang setiap kali dibaca dari disk.
Kunci privat hanya ada sebagai secret GitHub Actions di `release.yml`.

## Berkas yang terlibat

| Bagian | Berkas |
| --- | --- |
| Logika unduh dan pasang | `ui/src/features/auto-update.ts` |
| Tampilan popover | `ui/src/features/updater.ts` |
| Pilihan di Preferences | `ui/src/features/preferences.ts` |
| Pemasangan saat tutup jendela | `ui/src/main.ts` (`closeWindowNow`) |
| Penjaga kueri berjalan | `src-tauri/src/lib.rs` (`app_busy`), `crates/sqlsan-db/src/session.rs` |
| Jenis installer, klaim pemasangan | `src-tauri/src/lib.rs` (`update_installer_kind`, `update_install_claim`, `update_install_release`) |
| Tes | `ui/src/__tests__/auto-update.test.ts`, `ui/src/__tests__/update-reuse.test.ts` |
