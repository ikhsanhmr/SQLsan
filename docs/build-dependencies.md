# Dependensi build SQLsan

Berkas ini mencatat persis apa yang dibutuhkan untuk mengompilasi dan menguji
setiap bagian SQLsan, supaya hasil "lulus" di satu mesin bisa dibandingkan
dengan mesin lain. Ditulis karena crate `src-tauri` tidak bisa dikompilasi di
mesin audit (tidak ada WebKitGTK dan tidak ada akses root), sehingga bagian itu
hanya bisa diverifikasi lewat CI.

## 1. Toolchain Rust

- `rustup` + toolchain `stable` (diuji dengan cargo/rustc 1.100.1).
- Komponen: `rustfmt`, `clippy` (dipakai job Lint di CI).
- Crate `crates/sqlsan-db` tidak butuh pustaka sistem tambahan: `sqlx` di sini
  memakai `runtime-tokio` + `tls-rustls-ring`, jadi tidak perlu OpenSSL.

Perintah yang berjalan tanpa pustaka sistem:

```
cargo test -p sqlsan-db --lib            # unit test murni
cargo test -p sqlsan-db --test edge_cases
cargo clippy -p sqlsan-db --all-targets -- -D warnings
cargo fmt --all -- --check
```

## 2. Tes integrasi database

`cargo test -p sqlsan-db --test integration` membutuhkan server sungguhan:

```
SQLSAN_TEST_MYSQL="127.0.0.1:3306:sqlsan:sqlsan_pw" \
SQLSAN_TEST_MARIADB="127.0.0.1:3307:sqlsan:sqlsan_pw" \
cargo test -p sqlsan-db --test integration -- --test-threads=1
```

Kalau variabelnya tidak diset, tes GAGAL dengan pesan yang menjelaskan hal itu;
hasil hijaunya tidak bisa disalahartikan sebagai "sudah diuji". Untuk mesin
tanpa MySQL/MariaDB, jalankan dengan `SQLSAN_ALLOW_SKIP=1`: tes dilewati,
masing-masing mencetak satu baris `LEWATI` (terlihat dengan `-- --nocapture`),
dan jalur ini ditolak di CI oleh tes penjaga
`melewati_tes_integrasi_tidak_diizinkan_di_ci`.

## 3. Crate `src-tauri` (aplikasi desktop)

Butuh pustaka sistem WebKitGTK/GTK. Di Ubuntu/Debian:

```
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev pkg-config build-essential
```

Di Windows: Build Tools for Visual Studio (C++), WebView2 Runtime (sudah ada di
Windows 11 dan Windows 10 terbaru), dan untuk installer: WiX (MSI) serta NSIS
yang dipasang otomatis oleh `tauri build`.

Perintah verifikasi:

```
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npx --yes @tauri-apps/cli@^2 build --config tauri.ci.conf.json
```

Tanpa pustaka di atas, `cargo check --manifest-path src-tauri/Cargo.toml` gagal
dengan pesan seperti `No package 'glib-2.0' found`. Itu kegagalan lingkungan,
bukan kegagalan kode, jadi jangan disimpulkan sebagai bug aplikasi.

## 4. Frontend

- Node.js 22 + `npm ci` di direktori `ui`.
- `npm run typecheck` (dua konfigurasi: aplikasi dan tes), `npm test`
  (vitest + jsdom), `npm run build` (vite).

## 5. Siapa yang memverifikasi apa di CI

`.github/workflows/ci.yml`:

| Job | Yang dijalankan | Dependensi sistem |
| --- | --- | --- |
| `ui` | typecheck, build, vitest | tidak ada |
| `lint` | `cargo fmt --check`, clippy workspace, clippy `src-tauri` | WebKitGTK/GTK (dipasang di job ini) |
| `db-tests` | unit + integrasi ke MySQL 8 dan MariaDB 10.11 | service container MySQL/MariaDB |
| `installer` | build MSI + NSIS di Windows | MSVC, WebView2 |

Jadi: bagian Rust non-Tauri dan frontend bisa diverifikasi lokal; crate
`src-tauri` dan installer hanya terbukti lewat job `lint` dan `installer`.
