#!/usr/bin/env node
// Gagal kalau versi aplikasi tidak sama di semua tempat.
//
// Rilis 0.1.15 terbit dengan Cargo.lock mencatat sqlsan-db 0.1.14 dan
// ui/package-lock.json masih 0.1.14, padahal Cargo.toml dan tauri.conf.json
// sudah 0.1.15. Pemeriksaan yang ada sebelumnya hanya membandingkan tiga
// berkas (tauri.conf.json, src-tauri/Cargo.toml, ui/package.json), jadi
// lockfile yang tertinggal tidak pernah tertangkap. Skrip ini membaca
// sembilan tempat, termasuk lockfile, dan menyebut yang berbeda.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const akar = process.cwd();
const baca = (jalur) => readFileSync(join(akar, jalur), "utf8");
const json = (jalur) => JSON.parse(baca(jalur));

const sumber = [];
const catat = (nama, versi) => sumber.push({ nama, versi });

const workspace = baca("Cargo.toml").match(/\[workspace\.package\][\s\S]*?version\s*=\s*"([^"]+)"/);
catat("Cargo.toml (workspace.package)", workspace ? workspace[1] : "(tidak ditemukan)");

const kunciLock = (teks, paket) => {
  const m = teks.match(new RegExp(`name = "${paket}"\\nversion = "([^"]+)"`));
  return m ? m[1] : "(tidak ditemukan)";
};
catat("Cargo.lock (sqlsan-db)", kunciLock(baca("Cargo.lock"), "sqlsan-db"));

const tauriToml = baca("src-tauri/Cargo.toml").match(/^version\s*=\s*"([^"]+)"/m);
catat("src-tauri/Cargo.toml", tauriToml ? tauriToml[1] : "(tidak ditemukan)");

const lockDesktop = baca("src-tauri/Cargo.lock");
catat("src-tauri/Cargo.lock (sqlsan)", kunciLock(lockDesktop, "sqlsan"));
catat("src-tauri/Cargo.lock (sqlsan-db)", kunciLock(lockDesktop, "sqlsan-db"));

catat("src-tauri/tauri.conf.json", json("src-tauri/tauri.conf.json").version);
catat("ui/package.json", json("ui/package.json").version);

const packageLock = json("ui/package-lock.json");
catat("ui/package-lock.json", packageLock.version);
catat('ui/package-lock.json (packages[""])', packageLock.packages?.[""]?.version ?? "(tidak ada)");

for (const { nama, versi } of sumber) {
  console.log(`${versi === sumber[0].versi ? "OK  " : "BEDA"} ${nama}: ${versi}`);
}

const beda = sumber.filter((s) => s.versi !== sumber[0].versi);
if (beda.length > 0) {
  console.error(`\nVersi tidak sama. Acuan ${sumber[0].nama} = ${sumber[0].versi}.`);
  for (const s of beda) console.error(`  ${s.nama} = ${s.versi}`);
  process.exit(1);
}
console.log(`\nSemua versi sama: ${sumber[0].versi}`);
