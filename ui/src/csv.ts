// Pembaca CSV untuk dialog impor: tanda kutip, kutip ganda, CRLF, dan BOM.
// Fungsi murni supaya bisa diuji tanpa DOM.

/** Batas satu catatan CSV, sama dengan batas di backend (MAX_CSV_RECORD_BYTES). */
export const MAX_CSV_RECORD_BYTES = 64 * 1024 * 1024;

/** Panjang UTF-8 dari satu karakter, untuk menghitung ukuran catatan. */
function utf8Length(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}

/**
 * Decode berkas CSV secara ketat: byte yang bukan UTF-8 ditolak, bukan diganti
 * diam-diam menjadi karakter pengganti. BOM di awal berkas dibuang.
 */
export function decodeCsvBytes(bytes: ArrayBuffer | Uint8Array, fileName = "the file"): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(view);
  } catch {
    throw new Error(
      `"${fileName}" is not valid UTF-8, so its text cannot be read reliably. Save it as CSV UTF-8 ` +
        `(Excel: Save as > CSV UTF-8) and import again.`,
    );
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function detectDelimiter(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const candidates = [",", ";", "\t", "|"];
  let best = ",";
  let bestCount = 1;
  for (const d of candidates) {
    const count = line.split(d).length;
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

export function parseCsv(text: string, delimiter = ",", maxRecordBytes = MAX_CSV_RECORD_BYTES): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  /** Indeks baris yang tidak berisi apa pun (tanpa kutip, pemisah, atau karakter bukan spasi). */
  const blanks = new Set<number>();
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let started = false;
  let blank = true;
  let recordBytes = 0;
  let line = 1;

  const endField = () => {
    row.push(field);
    field = "";
    started = false;
  };
  const endRow = () => {
    endField();
    if (blank) blanks.add(rows.length);
    rows.push(row);
    row = [];
    blank = true;
    recordBytes = 0;
    line++;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    recordBytes += utf8Length(ch);
    if (recordBytes > maxRecordBytes) {
      // Kutip yang tidak pernah ditutup akan menelan seluruh berkas; hentikan
      // dengan pesan yang menyebut barisnya.
      const limit =
        maxRecordBytes >= 1024 * 1024 ? `${Math.round(maxRecordBytes / (1024 * 1024))} MB` : `${maxRecordBytes} bytes`;
      throw new Error(
        `One CSV record is larger than ${limit} (near line ${line}). ` +
          `Check for a quote that is never closed, then import again.`,
      );
    }
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      started = true;
      blank = false;
      continue;
    }
    if (ch === delimiter) {
      endField();
      blank = false;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
      continue;
    }
    field += ch;
    started = true;
    if (!/\s/.test(ch)) blank = false;
  }
  if (started || field !== "" || row.length) endRow();

  // Baris kosong di akhir berkas selalu dibuang, seperti sebelumnya.
  while (rows.length && blanks.has(rows.length - 1)) {
    rows.pop();
    blanks.delete(rows.length);
  }
  // Berkas lebih dari satu kolom: baris kosong di mana pun bukan catatan - dulu
  // baris seperti itu menjadi baris (NULL, NULL) palsu di tabel pengguna.
  // Berkas tepat satu kolom: baris kosong di TENGAH adalah nilai kosong yang
  // disengaja (NULL kalau "Empty field means NULL", string kosong kalau tidak),
  // jadi harus tetap menjadi catatan. Lebar berkas diambil dari baris berisi.
  let width = 0;
  for (let i = 0; i < rows.length; i++) if (!blanks.has(i)) width = Math.max(width, rows[i].length);
  if (width > 1) return rows.filter((_, i) => !blanks.has(i));
  if (width === 0) return [];
  return rows;
}

export type Mapping = { source: number; target: string };

/**
 * Pemetaan awal: hanya nama yang sama persis (tanpa beda huruf besar/kecil) yang
 * dipetakan. Sisanya "Skip", bukan menebak ke kolom pertama - menebak membuat
 * beberapa kolom sumber menulis ke satu kolom tujuan.
 */
export function defaultMapping(sourceNames: string[], targets: string[]): Mapping[] {
  return sourceNames.map((name, i) => {
    const exact = targets.find((t) => t.toLowerCase() === name.trim().toLowerCase());
    return { source: i, target: exact ?? "" };
  });
}

/** Tujuan yang dipakai lebih dari satu kolom sumber. */
export function duplicateTargets(mapping: Mapping[]): string[] {
  const seen = new Map<string, number>();
  for (const m of mapping) {
    if (!m.target) continue;
    seen.set(m.target, (seen.get(m.target) ?? 0) + 1);
  }
  return [...seen.entries()].filter(([, n]) => n > 1).map(([t]) => t);
}

export type ImportFailure = { row: number; message: string };

/** Ringkasan hasil impor yang bisa dibaca, dengan nomor baris asli. */
export function summarizeImport(imported: number, failures: ImportFailure[]): string {
  if (!failures.length) return `${imported} row(s) imported.`;
  const first = failures[0];
  return `${imported} row(s) imported, ${failures.length} failed (first at row ${first.row}: ${first.message}).`;
}

/** Lebar kolom seragam: baris pendek diisi string kosong. */
export function normalizeRows(rows: string[][], width: number): string[][] {
  return rows.map((r) => (r.length === width ? r : [...r.slice(0, width), ...Array(Math.max(0, width - r.length)).fill("")]));
}
