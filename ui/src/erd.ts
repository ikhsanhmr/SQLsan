// Diagram ER: penataan tabel dan gambar SVG.
//
// Satu database, baca-saja. Yang dihitung di sini murni geometri dan teks, jadi
// bisa diuji tanpa backend dan tanpa jendela.
//
// Penataan lama memakai jarak baris tetap 120 px padahal tinggi kotak tabel bisa
// 136 px (judul + enam kolom), jadi kotak tabel bertumpuk begitu satu tabel punya
// banyak kolom. Di sini tinggi baris dihitung dari kotak tertinggi di baris itu.

export type ErdTableIn = { name: string; columns: string[] };
export type ErdFkIn = { table: string; ref_table: string; columns: string[] };

export const ERD_NODE_WIDTH = 200;
export const ERD_HEADER = 26;
export const ERD_ROW = 16;
export const ERD_MAX_COLUMNS = 8;
export const ERD_GAP_X = 200;
export const ERD_GAP_Y = 40;
export const ERD_MARGIN = 40;

export type ErdNode = {
  name: string;
  x: number;
  y: number;
  columns: string[];
  /** Kolom yang tidak digambar karena melebihi batas; 0 kalau semua tampil. */
  hidden: number;
  height: number;
};

export type ErdEdge = {
  from: string;
  to: string;
  label: string;
  /** true kalau tabel tujuan bukan bagian dari database ini. */
  external: boolean;
};

/** Tinggi kotak: judul, kolom yang tampil, satu baris "+N more" kalau perlu. */
export function erdNodeHeight(columnCount: number): number {
  const shown = Math.min(columnCount, ERD_MAX_COLUMNS);
  const more = columnCount > ERD_MAX_COLUMNS ? 1 : 0;
  return ERD_HEADER + (shown + more) * ERD_ROW + 8;
}

/**
 * Susun tabel ke baris-baris. Tabel yang punya relasi lebih banyak diletakkan
 * lebih dulu supaya pusat hubungan tidak tersebar ke ujung diagram; urutan
 * sisanya menurut nama, jadi hasilnya sama setiap kali dibuka.
 */
export function layoutErd(
  tables: ErdTableIn[],
  fks: ErdFkIn[],
  options: { columns?: number } = {},
): { nodes: ErdNode[]; edges: ErdEdge[]; external: ErdEdge[] } {
  const known = new Set(tables.map((t) => t.name));
  const degree = new Map<string, number>();
  for (const t of tables) degree.set(t.name, 0);
  for (const fk of fks) {
    if (degree.has(fk.table)) degree.set(fk.table, (degree.get(fk.table) ?? 0) + 1);
    if (degree.has(fk.ref_table)) degree.set(fk.ref_table, (degree.get(fk.ref_table) ?? 0) + 1);
  }
  const ordered = [...tables].sort((a, b) => {
    const d = (degree.get(b.name) ?? 0) - (degree.get(a.name) ?? 0);
    return d !== 0 ? d : a.name.localeCompare(b.name);
  });

  const cols = Math.max(1, options.columns ?? Math.ceil(Math.sqrt(Math.max(1, ordered.length))));
  const nodes: ErdNode[] = [];
  let y = ERD_MARGIN;
  for (let start = 0; start < ordered.length; start += cols) {
    const row = ordered.slice(start, start + cols);
    const rowHeight = Math.max(...row.map((t) => erdNodeHeight(t.columns.length)));
    row.forEach((t, i) => {
      nodes.push({
        name: t.name,
        x: ERD_MARGIN + i * (ERD_NODE_WIDTH + ERD_GAP_X),
        y,
        columns: t.columns.slice(0, ERD_MAX_COLUMNS),
        hidden: Math.max(0, t.columns.length - ERD_MAX_COLUMNS),
        height: erdNodeHeight(t.columns.length),
      });
    });
    y += rowHeight + ERD_GAP_Y;
  }

  const edges: ErdEdge[] = [];
  const external: ErdEdge[] = [];
  for (const fk of fks) {
    const edge: ErdEdge = {
      from: fk.table,
      to: fk.ref_table,
      label: fk.columns.join(","),
      external: !known.has(fk.ref_table),
    };
    if (edge.external) external.push(edge);
    else edges.push(edge);
  }
  return { nodes, edges, external };
}

export function erdSize(nodes: ErdNode[]): { width: number; height: number } {
  let w = 0;
  let h = 0;
  for (const n of nodes) {
    w = Math.max(w, n.x + ERD_NODE_WIDTH);
    h = Math.max(h, n.y + n.height);
  }
  return { width: w + ERD_MARGIN, height: h + ERD_MARGIN };
}

/** Lebar label maksimum dalam karakter: kolom antar-tabel harus cukup. */
const LABEL_MAX_CHARS = 28;

/**
 * Pendekkan label yang lebih panjang dari ruang antar-kolom. Label yang
 * menembus kotak tabel berikutnya membuat namanya terpotong tanpa tanda, jadi
 * dipotong di sini dengan "…" supaya jelas bahwa namanya diringkas.
 */
export function fitLabel(text: string): string {
  return text.length <= LABEL_MAX_CHARS ? text : `${text.slice(0, LABEL_MAX_CHARS - 1)}…`;
}

/**
 * Kalimat untuk relasi yang menunjuk ke luar database. Bentuk tunggal dan jamak
 * mengikuti jumlahnya, dan kalimatnya tidak mengaku ada daftar di layar: yang
 * ada hanya kalimat ini, jadi ia menyebut nama tabelnya sendiri.
 */
export function externalRelationNote(external: ErdEdge[]): string {
  if (external.length === 0) return "";
  const names = [...new Set(external.map((e) => e.to))].sort();
  const daftar = names.join(", ");
  if (external.length === 1) {
    return `1 relation points outside this database: ${daftar}. It is not drawn.`;
  }
  return `${external.length} relations point outside this database: ${daftar}. They are not drawn.`;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Gambar diagram. Garis relasi berarah (panah ke tabel yang dirujuk) dan
 * diberi nama kolomnya, supaya arah dan kolom penghubung terbaca tanpa
 * menebak. Relasi ke luar database tidak digambar sebagai garis, karena
 * tabelnya tidak ada di kanvas; daftarnya dikembalikan terpisah untuk
 * ditampilkan sebagai catatan.
 */
export function renderErdSvg(nodes: ErdNode[], edges: ErdEdge[]): SVGSVGElement {
  const size = erdSize(nodes);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("xmlns", SVG_NS);
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  svg.setAttribute("class", "erd");

  const defs = document.createElementNS(SVG_NS, "defs");
  const marker = document.createElementNS(SVG_NS, "marker");
  marker.setAttribute("id", "erd-arrow");
  marker.setAttribute("viewBox", "0 0 10 10");
  marker.setAttribute("refX", "9");
  marker.setAttribute("refY", "5");
  marker.setAttribute("markerWidth", "7");
  marker.setAttribute("markerHeight", "7");
  marker.setAttribute("orient", "auto-start-reverse");
  const arrow = document.createElementNS(SVG_NS, "path");
  arrow.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
  arrow.setAttribute("class", "erd-arrow");
  marker.append(arrow);
  defs.append(marker);
  svg.append(defs);

  const pos = new Map(nodes.map((n) => [n.name, n]));
  const labelSlots = new Map<string, number>();
  for (const e of edges) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b || a === b) continue;
    // Dari sisi kanan/kiri kotak sumber ke sisi kotak tujuan, bukan dari titik
    // tengah: garis yang menembus kotak tabel menyembunyikan nama kolom.
    const fromRight = a.x <= b.x;
    const x1 = fromRight ? a.x + ERD_NODE_WIDTH : a.x;
    const y1 = a.y + ERD_HEADER - 6;
    const x2 = fromRight ? b.x : b.x + ERD_NODE_WIDTH;
    const y2 = b.y + ERD_HEADER - 6;
    // Rute siku: keluar dari sisi kotak sumber, belok di dekatnya, lalu masuk
    // ke sisi kotak tujuan. Garis diagonal menembus kotak tabel dan menutupi
    // nama kolom di dalamnya.
    const midX = fromRight ? x1 + 24 : x1 - 24;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", `M ${x1} ${y1} H ${midX} V ${y2} H ${x2}`);
    path.setAttribute("class", "erd-edge");
    path.setAttribute("fill", "none");
    path.setAttribute("marker-end", "url(#erd-arrow)");
    svg.append(path);

    // Nama kolom penghubung diletakkan dekat ujung sumber, bukan di tengah
    // garis: titik tengah sering jatuh di dalam kotak tabel lain. Halo sewarna
    // latar (paint-order di CSS) membuatnya terbaca kalau garis lewat di
    // bawahnya.
    // Label ditumpuk ke bawah di sepanjang segmen tegak, satu baris per relasi
    // dari tabel yang sama. Kalau semuanya diletakkan di y yang sama, tiga
    // relasi dari satu tabel saling menimpa dan hanya satu nama yang terbaca.
    const slot = labelSlots.get(e.from) ?? 0;
    labelSlots.set(e.from, slot + 1);
    const label = document.createElementNS(SVG_NS, "text");
    label.setAttribute("x", String(fromRight ? midX + 4 : midX - 4));
    label.setAttribute("y", String(y1 + 14 + slot * 12));
    label.setAttribute("text-anchor", fromRight ? "start" : "end");
    label.setAttribute("class", "erd-edge-label");
    // Nama tabel tujuan ikut ditulis: dengan tiga relasi dari satu tabel, label
    // tanpa nama tujuan tidak bisa dipastikan milik garis yang mana.
    label.textContent = fitLabel(`${e.to}.${e.label}`);
    svg.append(label);
  }

  for (const n of nodes) {
    const g = document.createElementNS(SVG_NS, "g");
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(n.x));
    rect.setAttribute("y", String(n.y));
    rect.setAttribute("width", String(ERD_NODE_WIDTH));
    rect.setAttribute("height", String(n.height));
    rect.setAttribute("rx", "6");
    rect.setAttribute("class", "erd-node");
    const title = document.createElementNS(SVG_NS, "text");
    title.setAttribute("x", String(n.x + 10));
    title.setAttribute("y", String(n.y + 18));
    title.setAttribute("class", "erd-title");
    title.textContent = n.name;
    g.append(rect, title);
    n.columns.forEach((c, i) => {
      const t = document.createElementNS(SVG_NS, "text");
      t.setAttribute("x", String(n.x + 10));
      t.setAttribute("y", String(n.y + ERD_HEADER + 8 + i * ERD_ROW));
      t.setAttribute("class", "erd-col");
      t.textContent = c;
      g.append(t);
    });
    if (n.hidden > 0) {
      const more = document.createElementNS(SVG_NS, "text");
      more.setAttribute("x", String(n.x + 10));
      more.setAttribute("y", String(n.y + ERD_HEADER + 8 + n.columns.length * ERD_ROW));
      more.setAttribute("class", "erd-col");
      more.textContent = `+${n.hidden} more`;
      g.append(more);
    }
    svg.append(g);
  }
  return svg;
}

/** Teks berkas .svg yang bisa disimpan atau dibuka di aplikasi lain. */
export function erdSvgText(svg: SVGSVGElement): string {
  const body = new XMLSerializer().serializeToString(svg);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}\n`;
}
