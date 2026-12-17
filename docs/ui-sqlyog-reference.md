# Acuan tampilan SQLyog (hasil pengamatan sumber publik)

Dokumen ini mencatat apa yang **benar-benar terlihat** pada sumber publik, dan
apa yang tidak bisa dipastikan. Tidak ada aset SQLyog yang dipakai di SQLsan.

## Sumber

1. SQLyog Knowledge Base, "SQLyog User Interface"
   https://sqlyogkb.webyog.com/article/36-sqlyog-user-interface
   - gambar anotasi antarmuka: https://d33v4339jhl8k0.cloudfront.net/docs/assets/546d870be4b07e8a335a0e7c/images/5714c191c697911a6f039f92/file-NKAwvAKNLn.png
   - gambar tab koneksi: https://d33v4339jhl8k0.cloudfront.net/docs/assets/546d870be4b07e8a335a0e7c/images/5714be0290336027966769ec/file-cmh7e3jqYu.png
2. "A (not so) Quick Manual to SQLyog" (tutorial pengguna, banyak tangkapan layar)
   https://www.asiteaboutnothing.net/c_sqlyog.php
3. Halaman produk Webyog (gambaran fitur, bukan tata letak)
   https://www.webyog.com/product/sqlyog

## Yang terlihat jelas pada tangkapan layar (dipakai sebagai acuan)

- **Bilah judul**: nama aplikasi + edisi + bit, lalu `[<koneksi>/<database> - <user>@<host>]`.
- **Bilah menu**: File, Edit, Favorites, Database, Table, Others, Tools, PowerTools, Window, Help.
- **Bilah alat**: deretan ikon kecil berwarna dengan pemisah, lalu satu kotak kombo database
  ("No database selected") beserta ikon database, lalu ikon koneksi baru.
- **Tab koneksi**: tab berwarna per koneksi (mis. merah untuk produksi), tiap tab punya tanda ✕,
  dan ada tombol + di ujung kanan.
- **Panel kiri (Object Browser)**: baris filter di atas ("Filter Databases" / "Filter tables in ..."),
  lalu pohon: simpul akar `user@host`, di bawahnya database sistem dan database pengguna.
  Database terpilih tampil tebal. Ada expander +/-.
- **Panel kanan atas (SQL Window)**: strip tab berikon (Query, Query Builder, Schema Designer) dengan
  tombol +; satu baris petunjuk pintasan di atas editor
  ("Autocomplete: [Tab]->Next Tag, [Ctrl+Space]->List All Tags, ..."); editor dengan nomor baris.
- **Panel kanan bawah (Result Window)**: strip tab bernomor dan berwarna:
  1 Result, 2 Profiler, 3 Messages, 4 Table Data, 5 Info, 6 History.
- **Bilah alat hasil**: deretan ikon, kotak kombo "Read-Only", kotak centang "Limit rows",
  kotak angka "First row" dan "of rows 1000".
- **Grid**: kolom paling kiri berisi kotak centang pemilih baris (dengan centang di header),
  header abu-abu yang bisa diklik untuk mengurutkan, baris rapat dengan garis tipis dan
  warna baris berselang-seling.
- **Bilah status**: terbagi beberapa bagian: pesan ("Query batch completed successfully"),
  "Exec: 0 sec", "Total: 0.001 sec", "200 row(s)", "Ln 5, Col 16", "Connections: 1".
- **Warna dan huruf**: chrome abu-abu muda, strip tab kebiruan, teks 12 px Segoe UI,
  editor monospace dengan kata kunci biru, string merah, angka biru.

## Yang TIDAK bisa dipastikan dari sumber publik

- Ukuran jendela bawaan dan ukuran minimum.
- Tema gelap (kalau ada) dan nilainya.
- Susunan persis seluruh ikon bilah alat: gambar acuan hanya 1000 px, ikon kecil sulit dibaca satu per satu.
- Warna tab per koneksi: aturannya (otomatis atau dipilih pengguna) tidak terlihat.
- Font editor bawaan (nama dan ukuran) tidak dapat dipastikan dari tangkapan layar.

Bagian-bagian itu di SQLsan diisi dengan pilihan sendiri dan dicatat sebagai perbedaan.
