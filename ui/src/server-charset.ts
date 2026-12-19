// Peringatan charset server.
//
// MariaDB memasang character_set_server = latin1 pada banyak pemasangan, dan
// MySQL bisa disetel begitu oleh administrator. SQLsan sendiri memakai utf8mb4
// untuk koneksinya dan untuk DDL dari Table Designer, tetapi tabel yang dibuat
// lewat skrip pengguna tanpa DEFAULT CHARSET akan mewarisi latin1: teks non-Latin
// dan emoji gagal disimpan, dan pesannya datang dari server tanpa menyebut
// sebabnya. Peringatan ini muncul sekali saat menyambung, bukan setiap kueri.

export function charsetWarning(charset: string | null | undefined): string | null {
  const value = (charset ?? "").trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith("utf8mb4")) return null;
  return `This server's default character set is ${value}. Tables you create with your own script will store text in ${value}, so emoji and non-Latin text may fail. The table designer writes utf8mb4 explicitly; keep that, or ask the administrator to set character_set_server to utf8mb4.`;
}
