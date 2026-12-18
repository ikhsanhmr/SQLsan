// Pembaca CSV untuk dialog impor: tanda kutip, kutip ganda, CRLF, dan BOM.
// Fungsi murni supaya bisa diuji tanpa DOM.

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

export function parseCsv(text: string, delimiter = ","): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let started = false;

  const endField = () => {
    row.push(field);
    field = "";
    started = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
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
      continue;
    }
    if (ch === delimiter) {
      endField();
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
      continue;
    }
    field += ch;
    started = true;
  }
  if (started || field !== "" || row.length) endRow();
  // baris kosong di akhir berkas bukan data
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

/** Lebar kolom seragam: baris pendek diisi string kosong. */
export function normalizeRows(rows: string[][], width: number): string[][] {
  return rows.map((r) => (r.length === width ? r : [...r.slice(0, width), ...Array(Math.max(0, width - r.length)).fill("")]));
}
