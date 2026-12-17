# Cara memasukkan repo ini ke GitHub

Repo tujuan: https://github.com/ikhsanhmr/SQLsan

Isi folder ini adalah repo git lokal yang sudah punya commit siap kirim.
Riwayatnya: 10 commit kecil, bukan satu commit raksasa.

## Pilihan 1 - satu perintah (paling mudah)

Jalankan di folder ini, di komputer Anda yang sudah login GitHub (misalnya lewat
GitHub Desktop atau `gh auth login`):

```bash
git remote add origin https://github.com/ikhsanhmr/SQLsan.git
git push -u origin main
```

Kalau `main` belum ada di repo, perintah itu tetap membuatnya.

## Pilihan 2 - lewat GitHub Desktop

1. Buka GitHub Desktop, pilih File -> Add local repository, arahkan ke folder ini.
2. Klik "Publish repository" atau "Push origin".
3. Pastikan centang "Keep this code private" sesuai keinginan Anda.

## Pilihan 3 - tanpa kredensial di komputer ini

Pakai GitHub CLI:

```bash
gh auth login          # sekali saja
gh repo set-default ikhsanhmr/SQLsan
git push -u origin main
```

## Catatan

- Password database, token, dan berkas rahasia tidak ada di repo ini.
- `node_modules`, `target`, dan `ui/dist` tidak ikut (ada di .gitignore).
- Setelah push, buka tab Actions di repo. Workflow `CI` akan menjalankan tes
  database (MySQL 8 + MariaDB 10.11), tes frontend, dan build installer Windows.
  Ukuran installer muncul di log langkah "Catat ukuran installer".
