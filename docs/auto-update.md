# Pembaruan otomatis

SQLsan memeriksa pembaruan sendiri dan **mengunduhnya di latar belakang**, tanpa pengguna menekan tombol.

## Alurnya

1. **Periksa.** Delapan detik setelah aplikasi dibuka (startup tidak menunggu jaringan), lalu setiap 6 jam selama aplikasi berjalan.
2. **Unduh.** Kalau ada versi baru, unduhannya langsung berjalan di latar belakang. Progresnya hanya terlihat di popover pembaruan, jadi tidak ada dialog yang mengganggu.
3. **Beri tahu.** Setelah unduhan selesai muncul toast: "SQLsan <versi> is downloaded and ready to install", dan tooltip tombol pembaruan menyebut hal yang sama. Popover menampilkan tombol **Install now**.
4. **Pasang.** Hanya saat pengguna menekan **Install now**.

Pemasangan tidak pernah otomatis: pengguna belum memutuskan apakah pemasangan boleh terjadi sendiri, jadi tahap unduh dan tahap pasang dipisah di `ui/src/features/auto-update.ts`. Kalau nanti diputuskan boleh, yang perlu diubah hanya tempat `install()` dipanggil; tidak ada perubahan pada tahap unduh.

Pemasangan juga ditahan selama ada kueri yang sedang berjalan. Penjaganya ada di Rust (`app_busy`), yang membaca catatan kueri berjalan di sesi (`Session::running_query_count`), jadi kueri di tab lain ikut terhitung. Kalau tombol Install now ditekan saat masih ada kueri, popover meminta kueri diselesaikan atau dibatalkan lebih dulu.

## Kegagalan

Pemeriksaan atau unduhan yang gagal tidak memunculkan dialog: kegagalannya dicatat lewat `console.warn`, statusnya terlihat di popover, dan percobaan berikutnya menyusul pada jadwal 6 jam. Unduhan yang gagal dibuang, jadi percobaan berikutnya mengunduh ulang, bukan mengulang berkas yang sama.

## Pilihan pengguna

**Preferences > Download updates automatically** mematikan pemeriksaan dan unduhan otomatis. Bawaannya hidup, dan pilihannya disimpan di `localStorage` (`sqlsan.auto-update`), tempat yang sama dengan tema aplikasi. Mematikan pilihan ini tidak mematikan tombol **Check now** di popover.

## Tanda tangan

Tidak ada jalur yang melewati verifikasi. Plugin updater memverifikasi unduhan dengan kunci publik di `tauri.conf.json` (`plugins.updater.pubkey`) saat mengunduh, dan memverifikasinya sekali lagi sebelum memasang. Kunci privat hanya ada sebagai secret GitHub Actions di `release.yml`.

## Berkas yang terlibat

| Bagian | Berkas |
| --- | --- |
| Logika unduh dan pasang | `ui/src/features/auto-update.ts` |
| Tampilan popover | `ui/src/features/updater.ts` |
| Pilihan di Preferences | `ui/src/features/preferences.ts` |
| Pemasangan dijalankan | `ui/src/main.ts` |
| Penjaga kueri berjalan | `src-tauri/src/lib.rs` (`app_busy`), `crates/sqlsan-db/src/session.rs` |
| Tes | `ui/src/__tests__/auto-update.test.ts` |
