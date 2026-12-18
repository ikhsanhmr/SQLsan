// Nilai kombo database di satu tempat.
//
// Kombo database hanya boleh disetel ke nilai yang benar-benar punya <option>.
// Nilai kosong tanpa opsi membuat kombo tampak kosong tanpa pilihan aktif, dan
// judul koneksi berhenti menyebut database apa pun. Kalau sesi memang tidak
// punya database terpilih (mis. USE gagal dan server kembali ke bawaan), kombo
// menampilkan pilihan jujur "(server default)".

/** Label pilihan saat sesi tidak punya database terpilih. */
export const SERVER_DEFAULT_LABEL = "(server default)";

/**
 * Setel database aktif pada kombo.
 *
 * - `name` berisi nama database: opsi ditambahkan kalau belum ada, lalu dipilih.
 * - `name` kosong: opsi "(server default)" dipakai sebagai pilihan aktif.
 */
export function applyDatabaseSelection(combo: HTMLSelectElement, name: string): void {
  const has = (value: string) => [...combo.options].some((o) => o.value === value);
  if (name) {
    if (!has(name)) combo.append(new Option(name, name));
    combo.value = name;
    return;
  }
  if (!has("")) combo.prepend(new Option(SERVER_DEFAULT_LABEL, ""));
  combo.value = "";
}
