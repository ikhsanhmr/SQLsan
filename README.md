# SQLsan

GUI client MySQL/MariaDB gratis dan open source (MIT) untuk Windows 10/11 64-bit.
Alur kerjanya terinspirasi SQLyog, tetapi ditulis dari nol: Rust + Tauri 2,
CodeMirror 6, driver `sqlx`. Tidak ada kode, ikon, logo, atau nama SQLyog yang dipakai.

## Download (Windows 10/11 64-bit)

Installer selalu ada di halaman rilis terbaru:

**https://github.com/ikhsanhmr/SQLsan/releases/latest**

| Berkas | Isi |
| --- | --- |
| `SQLsan_0.1.2_x64-setup.exe` | installer NSIS (disarankan, paling kecil) |
| `SQLsan_0.1.2_x64.msi` | installer MSI untuk pemasangan lewat GPO/manual |
| `SQLsan_0.1.2_x64-setup.exe.sha256` | checksum SHA256 berkas .exe |
| `SQLsan_0.1.2_x64.msi.sha256` | checksum SHA256 berkas .msi |

Cara pasang:

1. Buka halaman rilis di atas, unduh `SQLsan_0.1.2_x64-setup.exe`.
2. Verifikasi checksum (opsional, PowerShell):
   `Get-FileHash .\SQLsan_0.1.2_x64-setup.exe -Algorithm SHA256`
   lalu bandingkan dengan isi berkas `.sha256`.
3. Jalankan installer.

**Peringatan SmartScreen.** Installer ini tidak ditandatangani secara digital
(tidak ada sertifikat code signing), jadi Windows menampilkan
"Windows protected your PC" saat pertama dijalankan. Sertifikat self-signed
tidak menolong: Microsoft menggolongkannya sama seperti berkas tanpa tanda
tangan.

Yang bekerja adalah menghapus Mark of the Web pada berkas installer:

- Cara 1: klik kanan installer, pilih **Properties**, centang **Unblock**, lalu **OK**.
- Cara 2 (PowerShell): `Unblock-File .\SQLsan_0.1.2_x64-setup.exe`

Setelah itu jalankan installer seperti biasa. Kalau installer dijalankan dari
sesi PowerShell, pemeriksaan SmartScreen juga tidak berjalan.

Sejak 0.1.1 aplikasi punya tombol pembaruan sendiri (lihat bagian
"Pembaruan aplikasi"), jadi pembaruan normalnya lewat tombol itu dan tidak
membawa Mark of the Web. Kalau kamu memasang ulang secara manual dengan
installer yang baru diunduh, berkas itu membawa Mark of the Web lagi sehingga
langkah Unblock perlu diulang.

Kalau **Smart App Control** di Windows 11 berstatus **On**, aplikasi tanpa
sertifikat diblokir total dan cara di atas tidak menolong. Cek di
Settings > Windows Security > App & browser control > Smart App Control.

Semua cara di atas adalah yang kamu lakukan sendiri pada berkas yang kamu
unduh. Saya tidak bisa menjanjikan peringatan itu hilang untuk semua orang di
semua konfigurasi Windows. Kalau muncul peringatan lain yang tidak menyebut
nama aplikasi ini, jangan dilanjutkan.

Installer butuh **WebView2**. Windows 11 sudah memuatnya; di Windows 10
installer akan mengunduh WebView2 kalau belum ada (butuh koneksi internet
saat pemasangan).

Installer ini dibuat otomatis oleh GitHub Actions (`.github/workflows/release.yml`)
setiap kali tag `v*` didorong. Selama belum ada rilis di halaman Releases,
artinya build Windows belum pernah selesai dan installer belum tersedia.

## Pembaruan aplikasi (otomatis, tanpa tombol pasang)

Pembaruan berjalan sendiri: SQLsan memeriksa manifest, mengunduh installer di
latar belakang, lalu memasangnya sendiri pada kesempatan pertama yang aman
(tidak ada kueri berjalan, tidak ada tab dengan perubahan belum disimpan), dan
aplikasi terbuka lagi setelah pemasangan. Tidak ada wizard dan tidak ada tombol
Install now; tombol pembaruan di toolbar hanya menampilkan keadaan dan tombol
**Check now** untuk memeriksa lebih awal.

Installer NSIS dipasang saat aplikasi dipakai. Installer MSI meminta izin
Windows (UAC), jadi pemasangannya menunggu aplikasi ditutup dan tidak membuka
aplikasi lagi sesudahnya. Rinciannya, termasuk penjagaan dua instance dan
catatan percobaan per versi, ada di `docs/auto-update.md`.

Manifest yang dibaca:
`https://github.com/ikhsanhmr/SQLsan/releases/latest/download/latest.json`

Manifest itu dibuat otomatis oleh `.github/workflows/release.yml` dan diunggah
bersama installer di setiap rilis, berikut berkas `.sig` (tanda tangan minisign)
dan `latest.json`.

Penandatanganan:

- Public key ada di `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`).
- Private key **tidak** ada di repo. Workflow membacanya dari secret
  `TAURI_SIGNING_PRIVATE_KEY` (dan `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` kalau
  kuncinya diberi sandi). Tanpa secret itu, workflow sengaja gagal sebelum build.

**Penting soal repo privat:** selama repo GitHub masih privat, alamat
`releases/latest/download/latest.json` tidak bisa diakses tanpa kredensial.
Akibatnya pemeriksaan pembaruan akan gagal (biasanya 404, tercatat di
`logs/update.log`) dan tidak ada pembaruan yang bisa dipasang. Aplikasi tidak menyimpan token GitHub, jadi repo
privat dan pembaruan otomatis tidak bisa dipakai bersamaan. Kalau repo dijadikan
publik, semua yang dibutuhkan sudah siap: manifest, tanda tangan, dan endpoint.
Selama masih privat, pembaruan dilakukan dengan mengunduh installer baru dari
halaman Releases.

## Status fitur (jujur, apa adanya)

Kolom "Teruji di mesin pengembangan" hanya berisi hal yang benar-benar dijalankan
dan lulus pada server MySQL 8.0.46 dan MariaDB 10.6.23 sungguhan. Yang belum
teruji ditandai, bukan disembunyikan.

| Fitur | Status kode | Teruji di mesin pengembangan |
| --- | --- | --- |
| Manajer koneksi (simpan, tes, edit, hapus) | lengkap | inti koneksi teruji; penyimpanan password **belum** (butuh Windows) |
| SSL (mode + CA) | lengkap | belum (server tes tanpa TLS) |
| SSH tunnel | lengkap (klien `ssh` bawaan, private key) | **belum** (tidak ada server SSH di sini) |
| Object browser (tabel, view, procedure, function, trigger, event) | lengkap | ya |
| Editor SQL multi-tab (highlight, autocomplete, jalankan semua/seleksi) | lengkap | typecheck + build; interaksi UI belum diuji otomatis |
| Batalkan query | lengkap (`KILL QUERY`) | ya, kedua server |
| Format SQL (rapikan kata kunci + klausa) | lengkap (sederhana) | unit test |
| Riwayat query per koneksi | lengkap (localStorage, 200 entri) | unit test |
| Grid hasil: sortir, filter, render virtual, paginasi | lengkap | logika grid teruji unit |
| Edit baris + pratinjau SQL, tolak tabel tanpa primary key | lengkap | ya, kedua server |
| Ekspor CSV / JSON / SQL | lengkap | ya, kedua server |
| Desain tabel visual (kolom, index, FK, pratinjau ALTER) | lengkap | ya, kedua server |
| Backup (SQL dump) + restore | lengkap untuk tabel, view, dan trigger | ya (dump → database dihapus → restore → isi sama). **Procedure, function, dan event tidak ikut di dump** |

| Backup (SQL dump) + restore | lengkap (tabel, view, trigger, procedure, function, event) | ya (dump → database dihapus → restore → isi sama; routine dan event ikut dipulihkan) |
| Impor CSV | lengkap | ya |
| Manajemen user + hak akses | sebagian: daftar user, lihat grants, buat user | ya (daftar user + grants). **Hapus user dan ubah hak akses (GRANT/REVOKE) belum ada**; `crates/sqlsan-db/src/admin.rs` hanya punya list_users, grants, create_user, dan run_admin_sql untuk SQL manual |

| Manajemen user + hak akses | lengkap untuk buat/hapus user dan beri/cabut hak per database | ya (daftar user + grants; hapus user dan GRANT/REVOKE memakai SQL yang ditampilkan lebih dulu). Mengubah definisi grants yang sudah ada (mis. mengganti host) tetap lewat SQL manual |
| Process list + KILL | lengkap | ya |
| Variabel server (lihat/ubah) | lengkap | ya |
| EXPLAIN + EXPLAIN ANALYZE | lengkap | ya (MariaDB pakai `ANALYZE FORMAT=JSON`) |
| Profiler waktu (baris pertama, total) | lengkap | ya |
| Query builder visual | lengkap | ya (SQL hasilnya dijalankan ke server) |
| Diagram ER | lengkap (tata letak grid sederhana) | data ER diuji, gambar SVG belum |
| Bandingkan + sinkronkan schema | lengkap dengan catatan | ya (selisih dibuat, script diterapkan, selisih jadi nol). Skrip selalu tampil sebelum dijalankan dan bisa disalin utuh; perubahan tipe kolom diberi peringatan konversi, tabel yang desainnya tidak terbaca disebut di skrip alih-alih dilewati diam-diam |
| Bandingkan + sinkronkan data | lengkap | ya (INSERT/UPDATE/DELETE, FK dipenuhi) |
| Backup terjadwal | lengkap dengan catatan (penjadwal di aplikasi, jadwal tersimpan di `backup-jobs.json`) | logika jadwal teruji unit; eksekusi terjadwal belum diuji di Windows. Tiap jalan mencatat waktu dan hasil; hasil sukses mencatat jumlah baris dan path berkas, **bukan ukuran berkas** |

| Backup terjadwal | lengkap dengan catatan (penjadwal di aplikasi, jadwal tersimpan di `backup-jobs.json`) | logika jadwal teruji unit; eksekusi terjadwal belum diuji di Windows. Tiap jalan mencatat waktu, hasil, dan ukuran berkasnya; kegagalan dicatat apa adanya |
| Installer Windows | konfigurasi siap, dibangun di CI | **belum** dibangun/diukur di sini |

Batasan versi 0.1:

- Dump memuat struktur tabel, data, view, trigger, procedure, function, dan event.
  Klausa `DEFINER=` dibuang dari definisi routine dan event, sehingga objek dibuat
  dengan definer milik user yang menjalankan restore; kalau database tujuan
  memerlukan definer tertentu, itu harus diatur sesudah restore.
- SSH tunnel mendukung autentikasi private key dan password (password disimpan di
  Credential Manager, tidak pernah di berkas konfigurasi). Sambungan pertama ke
  server memakai kepercayaan-saat-pertama: host key baru diterima, lalu sidik
  jari SHA256-nya ditampilkan di status koneksi. Kalau host key BERUBAH, `ssh`
  menolak menyambung - itu bisa berarti server dipasang ulang atau ada penyadapan,
  dan pesannya menyebut kemungkinan itu.
- Diagram ER memakai tata letak grid sederhana, bukan tata letak otomatis yang rapi.
- Satu jendela = satu koneksi aktif.
- Setiap tab editor memakai satu koneksi server sendiri selama tab itu hidup, jadi
  `SET SESSION`, variabel `@x`, tabel sementara, dan `START TRANSACTION` bertahan
  antar perintah di tab yang sama. Batasnya 6 tab; tab yang paling lama tidak
  dipakai dilepas lebih dulu dan keadaan sesinya hilang (tab lain tidak
  terpengaruh). Menutup tab langsung melepas koneksinya.

## Angka yang benar-benar diukur

Diukur di mesin pengembangan (Linux, 1 vCPU, RAM 2 GB, tanpa mesin Windows):

- `cargo test -p sqlsan-db --lib`: **158 tes lulus**.
- `cargo test -p sqlsan-db --test edge_cases`: **6 tes lulus**.
- `cargo test -p sqlsan-db --test integration`: **57 tes**; semuanya hanya
  berjalan kalau `SQLSAN_TEST_MYSQL`/`SQLSAN_TEST_MARIADB` diset ke server
  sungguhan. Tanpa variabel itu tes GAGAL dengan pesan jelas (dulu dilaporkan
  "lulus dalam 0,00 detik" padahal tidak dijalankan); lihat
  `docs/build-dependencies.md`.
- Frontend: `tsc --noEmit` bersih, `vitest` **286 tes lulus** (37 berkas),
  `vite build` menghasilkan JS 500,54 kB (164,20 kB gzip) dan CSS 32,39 kB (7,00 kB gzip).

Prasyarat kompilasi per bagian (toolchain, WebKitGTK/GTK untuk crate
`src-tauri`, service MySQL untuk tes integrasi, dan job CI mana yang
membuktikannya) ada di `docs/build-dependencies.md`.

Angka yang **harus Anda ukur sendiri di mesin Windows** (tidak bisa diukur di sini):

1. **Ukuran installer** MSI dan NSIS. CI mencetak ukurannya di log dan
   menyimpannya sebagai artifact.
2. **Pemakaian RAM** saat idle, saat membuka tabel 100 ribu baris, dan saat
   menjalankan query besar. Pakai Task Manager → Details → kolom Working set.
3. Waktu start aplikasi.

## Menjalankan

Prasyarat: Windows 10/11, WebView2 (sudah ada di Windows 11 dan Windows 10 terbaru),
Rust stable, Node.js 22.

`tauri.conf.json` sengaja tidak memakai `beforeDevCommand`/`beforeBuildCommand`,
jadi frontend dibangun terpisah. Ini yang membuat build di CI tidak bergantung
pada path relatif yang berbeda-beda antar mesin.

Mode pengembangan (dua terminal):

```powershell
# terminal 1: server dev Vite
cd ui
npm install
npm run dev

# terminal 2: aplikasi desktop
cd src-tauri
npx --yes @tauri-apps/cli@^2 dev
```

Membuat installer:

```powershell
cd ui
npm install
npm run build

cd ..\src-tauri
npx --yes @tauri-apps/cli@^2 build
# hasil: src-tauri\target\release\bundle\msi\*.msi dan ...\nsis\*.exe
```

## Membuka koneksi dari aplikasi lain (argumen baris perintah)

Aplikasi lain, misalnya panel Database di Larasan, bisa membuka SQLsan langsung
pada satu server dengan argumen berikut:

```
sqlsan.exe --host 127.0.0.1 --port 3306 --user root --database toko --password-file C:\temp\pw.txt
```

| Argumen | Wajib | Arti |
| --- | --- | --- |
| `--host` | ya | alamat server, mis. `127.0.0.1` |
| `--port` | ya | port server, mis. `3306` |
| `--user` | ya | nama pengguna |
| `--database` | tidak | database yang langsung dibuka |
| `--password-file` | tidak | berkas berisi sandi (satu baris, boleh diakhiri newline) |
| `--help` | tidak | tampilkan bantuan lalu keluar |

Perilaku:

- Semua argumen lengkap dan `--password-file` ada: SQLsan langsung tersambung.
- Tanpa `--password-file`: SQLsan membuka dialog koneksi dengan kolom host, port,
  user, dan database sudah terisi, lalu pengguna mengetik sandi di sana.
- Sandi **tidak pernah** diterima sebagai argumen biasa (`--password` ditolak),
  karena argumen terlihat oleh pengguna lain di daftar proses.
- Argumen tidak dikenal, port bukan angka atau di luar 1-65535, atau kombinasi
  yang tidak lengkap: SQLsan menulis pesan yang bisa dibaca ke stderr lalu keluar
  dengan kode 2 tanpa membuka jendela. Nilai argumen tidak pernah diulang di
  pesan (cukup nama flag-nya), dan tidak ada berkas log yang ditulis.
- `--password-file` sebaiknya hanya bisa dibaca pemiliknya. Perilakunya berbeda
  per sistem, dan ini disebut apa adanya:
  - Linux/macOS: berkas dengan mode longgar (mis. `chmod 644`) **ditolak**.
  - Windows: SQLsan membaca security descriptor berkas lewat API Windows
    (`GetNamedSecurityInfoW`), mengubahnya menjadi SDDL, lalu memakai DAFTAR-PUTIH:
    setiap entri yang mengizinkan harus terbukti milik akun Anda sendiri, SYSTEM,
    atau Administrators. Selain itu diperingatkan, termasuk grup domain, Everyone,
    Users, Authenticated Users, dan entri yang tidak bisa dinilai (ACE bersyarat
    atau objek). SDDL memakai SID, bukan nama grup, jadi hasilnya sama di Windows
    berbahasa apa pun.
  - Pemilik berkas ikut diperiksa, bukan dipercaya: berkas yang dimiliki akun lain
    (misalnya dibuat lebih dulu di folder yang bisa ditulis bersama) dilaporkan,
    karena pemilik selalu bisa membaca dan mengubah izinnya.
  - Kalau security descriptor atau SID akun Anda tidak bisa dibaca, atau berkasnya
    tidak punya daftar akses sama sekali, aplikasi tetap menyambung tetapi
    menampilkan peringatan. Keadaan yang tidak terbaca tidak pernah dianggap aman.
  - Pada mesin yang gabung domain, nama akun di pesan peringatan bisa muncul
    terlambat beberapa detik: SQLsan menanyakan nama SID ke Windows, dan untuk SID
    domain pertanyaan itu diteruskan ke server domain. Kalau server domain tidak
    bisa dihubungi, pesannya hanya menampilkan SID tanpa nama. Pemeriksaan izinnya
    sendiri tetap berjalan dan hasilnya tidak berubah; yang bisa lambat hanya
    tampilan namanya. Ini disengaja: pencarian nama dilakukan di jalur yang sama
    dengan penyambungan, dan memindahkannya ke latar belakang akan mengubah alur
    koneksi, jadi risikonya dicatat di sini alih-alih diperbaiki tergesa-gesa.

## Mengetes

Tes unit (tanpa server):

```bash
cargo test -p sqlsan-db --lib
```

Tes integrasi ke server sungguhan (butuh MySQL/MariaDB yang bisa diakses):

```bash
export SQLSAN_TEST_MYSQL="127.0.0.1:3306:user:password"
export SQLSAN_TEST_MARIADB="127.0.0.1:3307:user:password"
cargo test -p sqlsan-db --test integration -- --test-threads=1
```

Tes frontend:

```bash
cd ui
npm run typecheck
npm test
```

Tes integrasi membuat database sendiri bernama `sqlsan_it_<tag>_<pid>` dan
menghapusnya lagi setelah selesai. Tes yang servernya tidak diset akan dilewati
dengan pesan jelas, bukan gagal diam-diam.

## Batas baris hasil

Satu hasil kueri dibatasi 200.000 baris (sekitar 306 MB pada perkiraan 1,6 KB per
baris, diukur dari 100.000 baris x 20 kolom teks = 163 MB). Permintaan di atas
batas ditolak dengan pesan yang menyebut perkiraan memorinya, bukan dibiarkan
berjalan lalu mematikan proses.

Untuk mengambil data besar, jangan menaikkan batas ini: pakai `LIMIT` pada kueri,
atau **Export** yang menulis seluruh hasil langsung ke berkas tanpa menahan
semuanya di grid.

## Keamanan data

- `DROP`, `TRUNCATE`, serta `DELETE`/`UPDATE` tanpa `WHERE` selalu meminta konfirmasi
  lebih dulu. Aturannya ada di `crates/sqlsan-db/src/guard.rs` dan diuji.
- Mode read-only per koneksi menolak semua pernyataan selain SELECT/SHOW/EXPLAIN.
- Edit baris hanya aktif bila tabel punya primary key atau unique key `NOT NULL`.
- Sinkronisasi schema dan data selalu menampilkan script lebih dulu; tidak ada
  yang dijalankan otomatis.
- Password koneksi disimpan di Windows Credential Manager, bukan di berkas
  konfigurasi. Berkas `%APPDATA%\SQLsan\connections.json` hanya berisi host, user,
  dan pengaturan lain tanpa password.

### Saat uninstall

Uninstaller SQLsan **tidak** menghapus dua hal ini, dan itu disengaja: kalau
SQLsan dipasang lagi, keduanya masih dipakai.

| Yang ditinggalkan | Isinya |
| --- | --- |
| `%APPDATA%\SQLsan\connections.json` | daftar koneksi: host, port, user, nama database, path kunci SSH (teks biasa, tanpa password) |
| Entri bernama `SQLsan` di Windows Credential Manager | password tiap koneksi |

Uninstaller menanyakan keduanya sebelum selesai: ia menawarkan membuka Windows
Credential Manager dan folder `%APPDATA%\SQLsan` supaya Anda bisa menghapusnya
sendiri. Kotak centang "Delete display cache only" pada uninstaller hanya
menghapus profil WebView2 (cache tampilan), bukan data di tabel ini.

## Struktur repo

```
crates/sqlsan-db/     seluruh logika database (diuji tanpa UI)
  src/session.rs      koneksi, info server, batalkan query
  src/introspect.rs   database, tabel, kolom, index, foreign key, DDL
  src/query.rs        paginasi, streaming, decoding nilai
  src/guard.rs        aturan konfirmasi dan read-only
  src/edit.rs         edit baris + pratinjau SQL
  src/export.rs       CSV / JSON / SQL
  src/ddl.rs          desain tabel (CREATE/ALTER)
  src/dump.rs         backup, restore, impor CSV
  src/admin.rs        user, process list, variabel
  src/explain.rs      EXPLAIN dan pengukuran waktu
  src/sync.rs         banding + sinkron schema & data
  src/builder.rs      query builder
  src/schedule.rs     jadwal backup
  tests/integration.rs tes ke server sungguhan
src-tauri/            shell Tauri: perintah, Credential Manager, penjadwal
ui/                   frontend TypeScript + CodeMirror 6
.github/workflows/    CI: tes database, tes frontend, build installer Windows
```

## Lisensi

MIT.
