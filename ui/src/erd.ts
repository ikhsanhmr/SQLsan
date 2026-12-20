// Diagram ER: penataan tabel dan gambar SVG.
//
// Satu database, baca-saja. Yang dihitung di sini murni geometri dan teks, jadi
// bisa diuji tanpa backend dan tanpa jendela.
//
// Penataan lama memakai jarak baris tetap 120 px padahal tinggi kotak tabel bisa
// 136 px (judul + enam kolom), jadi kotak tabel bertumpuk begitu satu tabel punya
// banyak kolom. Di sini tinggi baris dihitung dari kotak tertinggi di baris itu.

export type ErdTableIn = { name: string; columns: string[]; primary_key?: string[] };
export type ErdFkIn = {
  table: string;
  ref_table: string;
  columns: string[];
  /** Kolom yang dirujuk di tabel tujuan; kosong kalau server tidak melaporkannya. */
  ref_columns?: string[];
};

export const ERD_NODE_WIDTH = 200;
export const ERD_HEADER = 26;
export const ERD_ROW = 16;
export const ERD_MAX_COLUMNS = 8;
export const ERD_GAP_X = 200;
export const ERD_GAP_Y = 40;
export const ERD_MARGIN = 40;
/** Jarak jalur belok dari tepi atas kotak teratas, dan jarak antar-jalur. */
export const ERD_LANE_TOP = 28;
export const ERD_LANE_GAP = 14;
/** Jarak ketinggian keluar antar-relasi dari satu tabel, dalam px. */
export const ERD_EXIT_GAP = 7;

export type ErdNode = {
  /// Kolom kunci primer tabel ini, untuk ditandai di dalam kotak.
  primaryKey: string[];
  /// Kolom yang menjadi kunci asing di tabel ini.
  fkColumns: string[];
  name: string;
  x: number;
  y: number;
  columns: string[];
  /** Kolom yang tidak digambar karena melebihi batas; 0 kalau semua tampil. */
  hidden: number;
  /** Nama kolom yang tidak digambar, untuk tooltip "+N more". */
  hiddenNames: string[];
  height: number;
};

/// Daftar nama kolom yang ringkas untuk label "+N more": paling banyak tiga nama,
/// dan sisanya diringkas dengan "…".
export function ringkas(names: string[], maks = 3): string {
  if (names.length <= maks) return names.join(", ");
  return `${names.slice(0, maks).join(", ")}…`;
}

export type ErdEdge = {
  from: string;
  to: string;
  label: string;
  /// Kolom FK di tabel sumber. Rute berangkat dari baris kolom ini, supaya
  /// garis keluar tepat di kolom yang menghubungkan. Opsional: relasi di luar
  /// database hanya dipakai untuk catatan, bukan digambar.
  column?: string;
  /// Kolom yang dirujuk di tabel tujuan; panah masuk di baris kolom itu.
  refColumn?: string;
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
/// Susun tabel berlapis mengikuti arah relasi: tabel yang dirujuk berdiri di
/// kolom kiri, tabel yang merujuknya di kolom kanan.
///
/// Pengurutan lama (grid menurut jumlah relasi) menaruh induk dan anak bercampur,
/// sehingga garis relasi harus menyeberang jauh dan mata sulit mengikuti arah
/// ketergantungan. Siklus (A menunjuk B, B menunjuk A) tidak mungkin disusun
/// sempurna; levelnya dibatasi supaya tidak naik tanpa henti.
export function susunLapis(tables: ErdTableIn[], fks: ErdFkIn[]): string[][] {
  const dikenal = new Set(tables.map((t) => t.name));
  const induk = new Map<string, string[]>();
  for (const t of tables) induk.set(t.name, []);
  for (const fk of fks) {
    if (!dikenal.has(fk.table) || !dikenal.has(fk.ref_table)) continue;
    if (fk.table === fk.ref_table) continue;
    induk.get(fk.table)!.push(fk.ref_table);
  }

  const level = new Map<string, number>();
  for (const t of tables) level.set(t.name, 0);
  // Iterasi sampai stabil, dibatasi jumlah tabel: itu batas atas panjang rantai.
  for (let putaran = 0; putaran < tables.length; putaran += 1) {
    let berubah = false;
    for (const t of tables) {
      const p = induk.get(t.name)!;
      if (p.length === 0) continue;
      const l = Math.max(...p.map((x) => (level.get(x) ?? 0) + 1));
      const dibatasi = Math.min(l, tables.length - 1);
      if (level.get(t.name) !== dibatasi) {
        level.set(t.name, dibatasi);
        berubah = true;
      }
    }
    if (!berubah) break;
  }

  // Rapatkan nomor level supaya tidak ada kolom kosong (bisa terjadi kalau ada
  // siklus atau rantai yang terputus).
  const dipakai = [...new Set(level.values())].sort((a, b) => a - b);
  const peta = new Map(dipakai.map((v, i) => [v, i]));

  const lapis: string[][] = [];
  for (const t of tables) {
    const l = peta.get(level.get(t.name) ?? 0) ?? 0;
    (lapis[l] ??= []).push(t.name);
  }
  for (const isi of lapis) isi.sort((a, b) => a.localeCompare(b));
  // Satu lintasan barycenter: urutkan tiap lapis menurut rata-rata posisi
  // induknya di lapis sebelumnya, supaya garis relasi sesedikit mungkin menyilang.
  for (let l = 1; l < lapis.length; l += 1) {
    const posisiInduk = new Map<string, number>();
    lapis[l - 1].forEach((nama, i) => posisiInduk.set(nama, i));
    const skor = new Map<string, number>();
    for (const nama of lapis[l]) {
      const p = induk.get(nama) ?? [];
      const nilai = p
        .map((x) => posisiInduk.get(x))
        .filter((v): v is number => v !== undefined);
      skor.set(nama, nilai.length ? nilai.reduce((a, b) => a + b, 0) / nilai.length : Number.MAX_SAFE_INTEGER);
    }
    lapis[l].sort((a, b) => (skor.get(a)! - skor.get(b)!) || a.localeCompare(b));
  }
  return lapis;
}

export function layoutErd(
  tables: ErdTableIn[],
  fks: ErdFkIn[],
  _options: { columns?: number } = {},
): { nodes: ErdNode[]; edges: ErdEdge[]; external: ErdEdge[] } {
  const lapis = susunLapis(tables, fks);
  const perNama = new Map(tables.map((t) => [t.name, t]));
  const nodes: ErdNode[] = [];
  // Ruang di atas baris pertama dipakai jalur belok relasi dan pita labelnya.
  // Ruang jalur di atas hanya untuk relasi yang benar-benar digambar. Dulu
  // jumlahnya diambil dari SEMUA relasi yang dikirim, jadi menampilkan 13 tabel
  // dari skema 131 relasi menyisakan ribuan piksel kosong di atas diagram.
  const relasiDigambar = fks.filter((f) => perNama.has(f.table) && perNama.has(f.ref_table)).length;
  const atas = ERD_MARGIN + ERD_LANE_TOP + relasiDigambar * ERD_LANE_GAP * 2;
  const tinggiLapis = lapis.map((isi) =>
    isi.reduce((n, nama) => n + erdNodeHeight(perNama.get(nama)!.columns.length) + ERD_GAP_Y, 0),
  );
  const tertinggi = Math.max(0, ...tinggiLapis);
  // Satu lapisan yang isinya puluhan tabel (mis. semua tabel merujuk satu tabel
  // pusat) tidak boleh menjadi satu kolom setinggi belasan ribu piksel: tidak ada
  // perbesaran yang membuatnya terbaca. Lapisan dipecah menjadi beberapa kolom,
  // dan kolom-kolom itu bersambung ke kanan.
  const MAKS_PER_KOLOM = 8;
  let kolom = 0;
  lapis.forEach((isi) => {
    const potong: string[][] = [];
    for (let i = 0; i < isi.length; i += MAKS_PER_KOLOM) {
      potong.push(isi.slice(i, i + MAKS_PER_KOLOM));
    }
    for (const bagian of potong) {
      let y = atas;
      for (const nama of bagian) {
        const t = perNama.get(nama)!;
        const tinggi = erdNodeHeight(t.columns.length);
        nodes.push({
          name: t.name,
          primaryKey: t.primary_key ?? [],
          fkColumns: fks.filter((f) => f.table === t.name).flatMap((f) => f.columns),
          x: ERD_MARGIN + kolom * (ERD_NODE_WIDTH + ERD_GAP_X),
          y,
          columns: t.columns.slice(0, ERD_MAX_COLUMNS),
          hidden: Math.max(0, t.columns.length - ERD_MAX_COLUMNS),
          hiddenNames: t.columns.slice(ERD_MAX_COLUMNS),
          height: tinggi,
        });
        y += tinggi + ERD_GAP_Y;
      }
      kolom += 1;
    }
  });

  const known = new Set(tables.map((t) => t.name));
  const edges: ErdEdge[] = [];
  const external: ErdEdge[] = [];
  for (const fk of fks) {
    // Relasi yang tidak menyentuh tabel yang digambar tidak boleh muncul sama
    // sekali: dulu fk dari tabel yang tidak digambar ikut dihitung sebagai
    // relasi "di luar", sehingga tampilan sebagian skema melaporkan puluhan
    // relasi yang tidak ada hubungannya dengan yang terlihat.
    if (!known.has(fk.table)) continue;
    // Label menyebut arah dengan jelas: kolom di tabel SUMBER, lalu kolom yang
    // dirujuk di tabel tujuan. Label lama ("kurir.kurir_id") membuat pembaca
    // mencari kurir_id di tabel kurir, padahal kolom itu ada di pesanan.
    const tujuan = fk.ref_columns && fk.ref_columns.length ? fk.ref_columns.join(",") : "id";
    const edge: ErdEdge = {
      from: fk.table,
      to: fk.ref_table,
      label: `${fk.columns.join(",")} → ${fk.ref_table}.${tujuan}`,
      column: fk.columns[0] ?? "",
      refColumn: (fk.ref_columns && fk.ref_columns[0]) || "id",
      external: !known.has(fk.ref_table),
    };
    if (edge.external) external.push(edge);
    else edges.push(edge);
  }
  return { nodes, edges, external };
}

/// Ketinggian baris kolom di dalam kotak tabel, atau null kalau kolom itu tidak
/// tergambar (bukan bagian dari tabel ini).
///
/// Kolom yang tersembunyi di balik "+N more" tetap punya baris: baris "+N more"
/// itu sendiri. Dengan begitu relasinya tidak pernah kehilangan titik keluar,
/// dan labelnya tetap menyebut nama kolomnya.
export function barisKeluar(n: ErdNode, kolom: string): number | null {
  const i = n.columns.indexOf(kolom);
  if (i >= 0) return n.y + ERD_HEADER + 8 + i * ERD_ROW;
  if (n.hidden > 0 && n.hiddenNames.includes(kolom)) {
    return n.y + ERD_HEADER + 8 + n.columns.length * ERD_ROW;
  }
  return null;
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

/** Panjang satu segmen rute, untuk memilih ruas terpanjang. */
export function panjangSegmen(seg: [number, number, number, number]): number {
  return Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
}

/** Apakah kotak label beririsan dengan salah satu segmen rute? */
export function kotakBeririsan(
  x: number,
  y: number,
  w: number,
  h: number,
  segs: [number, number, number, number][],
): boolean {
  return segs.some(([ax, ay, bx, by]) => {
    const lo = Math.min(ax, bx);
    const hi = Math.max(ax, bx);
    const top = Math.min(ay, by);
    const bottom = Math.max(ay, by);
    return lo < x + w && hi > x && top < y + h && bottom > y;
  });
}

/** Lebar perkiraan satu karakter label, dalam px (font mono 10,5 px). */
export const ERD_CHAR_W = 6.3;

/** Lebar kotak label untuk teks tertentu; dipakai untuk latar dan untuk uji. */
export function labelWidth(text: string): number {
  return Math.ceil(text.length * ERD_CHAR_W);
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

/**
 * Apakah garis mendatar dari (x1) ke (x2) pada ketinggian `y` melintasi kotak
 * tabel lain? Kotak sumber dan tujuan dikecualikan.
 */
export function blocked(
  nodes: { name: string; x: number; y: number; height: number }[],
  from: string,
  to: string,
  y: number,
  x1: number,
  x2: number,
): boolean {
  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  return nodes.some(
    (n) =>
      n.name !== from &&
      n.name !== to &&
      y > n.y &&
      y < n.y + n.height &&
      n.x < hi &&
      n.x + ERD_NODE_WIDTH > lo,
  );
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
  const topLane = Math.min(...nodes.map((n) => n.y)) - ERD_LANE_TOP;
  // Relasi dari satu tabel keluar di ketinggian yang berbeda-beda. Kalau
  // semuanya keluar di titik yang sama, dua garis berjalan sejajar beberapa
  // piksel dan terbaca sebagai satu garis ganda.
  const exits = new Map<string, number>();
  // Jumlah koneksi per sisi kotak, untuk menyebar titik keluar-masuk. Dulu semua
  // relasi dari satu kolom keluar di satu titik, jadi dua belas garis menumpuk
  // dan terbaca seperti satu garis tebal.
  const totalKeluar = new Map<string, number>();
  const totalMasuk = new Map<string, number>();
  for (const e of edges) {
    if (!pos.has(e.from) || !pos.has(e.to) || e.from === e.to) continue;
    totalKeluar.set(e.from, (totalKeluar.get(e.from) ?? 0) + 1);
    totalMasuk.set(e.to, (totalMasuk.get(e.to) ?? 0) + 1);
  }
  const masukTerpakai = new Map<string, number>();
  // Geser titik sebar supaya tetap di dalam kotak: maksimum 6 px per koneksi,
  // dan tidak melewati tepi atas/bawah kotak.
  const sebar = (indeks: number, total: number, dasar: number, tinggi: number, atas: number): number => {
    if (total <= 1) return dasar;
    const langkah = Math.min(6, (tinggi - 16) / Math.max(1, total - 1));
    const geser = (indeks - (total - 1) / 2) * langkah;
    const y = dasar + geser;
    return Math.min(atas + tinggi - 6, Math.max(atas + 6, y));
  };

  // Dua lintasan: pertama hitung dan gambar semua rute, lalu tempatkan label
  // pada ruang yang tidak dilewati segmen mana pun. Kalau label diletakkan
  // sambil menggambar, label satu rute bisa tertimpa segmen tegak rute lain.
  type Rute = { edge: ErdEdge; segs: [number, number, number, number][]; laneY: number | null; x1: number; x2: number; y1: number };
  const rute: Rute[] = [];
  let lane = 0;
  for (const e of edges) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b || a === b) continue;
    const fromRight = a.x <= b.x;
    const keluar = exits.get(e.from) ?? 0;
    exits.set(e.from, keluar + 1);
    const x1 = fromRight ? a.x + ERD_NODE_WIDTH : a.x;
    // Keluar dari baris kolom FK-nya sendiri. ERD_EXIT_GAP hanya cadangan untuk
    // kolom yang tidak ditemukan di kotak tabel, supaya relasinya tidak hilang.
    const y1Dasar =
      (e.column ? barisKeluar(a, e.column) : null) ?? a.y + ERD_HEADER - 6 + keluar * ERD_EXIT_GAP;
    const y1 = sebar(keluar, totalKeluar.get(e.from) ?? 1, y1Dasar, a.height, a.y);
    const x2 = fromRight ? b.x : b.x + ERD_NODE_WIDTH;
    // Panah masuk di baris kolom yang dirujuk, bukan di kepala kotak: pembaca
    // melihat kolom mana yang menjadi tujuan relasi.
    const masuk = masukTerpakai.get(e.to) ?? 0;
    masukTerpakai.set(e.to, masuk + 1);
    const y2Dasar = barisKeluar(b, e.refColumn ?? "id") ?? b.y + ERD_HEADER - 6;
    const y2 = sebar(masuk, totalMasuk.get(e.to) ?? 1, y2Dasar, b.height, b.y);

    // Rute lurus hanya dipakai kalau benar-benar tidak ada kotak tabel lain di
    // antaranya. Tanpa pemeriksaan ini, garis pesanan->kurir melintas di
    // belakang kotak kategori dan mata membacanya sebagai kategori->kurir.
    const lurus = Math.abs(y1 - y2) < 1 && !blocked(nodes, e.from, e.to, y1, x1, x2);
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("fill", "none");
    path.setAttribute("class", "erd-edge");
    path.setAttribute("marker-end", "url(#erd-arrow)");
    let segs: [number, number, number, number][];
    let laneY: number | null = null;
    if (lurus) {
      path.setAttribute("d", `M ${x1} ${y1} H ${x2}`);
      segs = [[x1, y1, x2, y1]];
    } else {
      // Jalur belok: keluar dari sisi kotak sumber, naik ke jalurnya sendiri di
      // atas kotak teratas, menyusur di jalur itu, lalu turun ke sisi kotak
      // tujuan. Tiap relasi memakai jalur berbeda, jadi garisnya tidak saling
      // menimpa.
      lane += 1;
      laneY = topLane - lane * ERD_LANE_GAP;
      const chX = fromRight ? x1 + 14 + lane * 6 : x1 - 14 - lane * 6;
      const tX = fromRight ? x2 - 14 - lane * 6 : x2 + 14 + lane * 6;
      path.setAttribute("d", `M ${x1} ${y1} H ${chX} V ${laneY} H ${tX} V ${y2} H ${x2}`);
      segs = [
        [x1, y1, chX, y1],
        [chX, y1, chX, laneY],
        [chX, laneY, tX, laneY],
        [tX, laneY, tX, y2],
        [tX, y2, x2, y2],
      ];
    }
    svg.append(path);
    rute.push({ edge: e, segs, laneY, x1, x2, y1 });
  }

  // Semua label duduk di pita label di ATAS semua jalur, satu baris per relasi.
  // Di sana tidak ada segmen tegak mana pun, jadi label tidak mungkin tertimpa
  // garis rute lain. Garis penunjuk pendek menghubungkan tiap label ke ruas
  // rutenya sendiri, supaya pasangan label-garis tetap terbaca.
  const jumlahJalur = lane;
  // Label yang sama untuk beberapa relasi ditulis SEKALI dengan jumlahnya.
  // Dua belas label "inti_id → inti.id" yang bertumpuk tidak terbaca siapa pun;
  // "12 tables → inti.id" mengatakan hal yang sama dalam satu baris. Garisnya
  // tetap digambar satu per satu.
  const hitungLabel = new Map<string, number>();
  for (const r of rute) hitungLabel.set(r.edge.label, (hitungLabel.get(r.edge.label) ?? 0) + 1);
  const labelSudah = new Set<string>();
  rute.forEach((r, i) => {
    const jumlah = hitungLabel.get(r.edge.label) ?? 1;
    const teksPenuh =
      jumlah > 1
        ? `${jumlah} tables ${r.edge.label.slice(r.edge.label.indexOf("→"))}`
        : r.edge.label;
    if (labelSudah.has(teksPenuh)) return;
    labelSudah.add(teksPenuh);
    const teks = fitLabel(teksPenuh);
    const lebar = labelWidth(teks);
    const tinggi = 13;
    const terpanjang = r.segs.reduce((a, b) => (panjangSegmen(b) > panjangSegmen(a) ? b : a));
    const yLabel = topLane - (jumlahJalur + i + 1) * ERD_LANE_GAP;
    const kotakY = yLabel - 10;
    const segLo = Math.min(terpanjang[0], terpanjang[2]);
    const segHi = Math.max(terpanjang[0], terpanjang[2]);
    const xLabel = Math.max(4, (segLo + segHi) / 2 - lebar / 2);

    // Penunjuk dari label ke ruasnya sendiri. Ia bagian dari rute ini, jadi
    // tidak dihitung sebagai "garis rute lain".
    const leaderX = xLabel + lebar / 2;
    const leader = document.createElementNS(SVG_NS, "path");
    leader.setAttribute("d", `M ${leaderX} ${kotakY + tinggi} V ${Math.min(terpanjang[1], terpanjang[3])}`);
    leader.setAttribute("class", "erd-leader");
    leader.setAttribute("fill", "none");
    svg.append(leader);

    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(xLabel - 2));
    rect.setAttribute("y", String(kotakY));
    rect.setAttribute("width", String(lebar + 4));
    rect.setAttribute("height", String(tinggi));
    rect.setAttribute("class", "erd-label-bg");
    const label = document.createElementNS(SVG_NS, "text");
    label.setAttribute("x", String(xLabel));
    label.setAttribute("y", String(kotakY + 10));
    label.setAttribute("text-anchor", "start");
    label.setAttribute("class", "erd-edge-label");
    label.textContent = teks;
    svg.append(rect, label);
  });

  for (const n of nodes) {
    const g = document.createElementNS(SVG_NS, "g");
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(n.x));
    rect.setAttribute("y", String(n.y));
    rect.setAttribute("width", String(ERD_NODE_WIDTH));
    rect.setAttribute("height", String(n.height));
    rect.setAttribute("rx", "6");
    rect.setAttribute("class", "erd-node");
    // Pita kepala: nama tabel diberi latar sendiri supaya terbaca sebagai
    // kepala, bukan sebagai baris kolom pertama.
    const band = document.createElementNS(SVG_NS, "rect");
    band.setAttribute("x", String(n.x));
    band.setAttribute("y", String(n.y));
    band.setAttribute("width", String(ERD_NODE_WIDTH));
    band.setAttribute("height", String(ERD_HEADER - 4));
    band.setAttribute("rx", "6");
    band.setAttribute("class", "erd-node-head");
    const title = document.createElementNS(SVG_NS, "text");
    title.setAttribute("x", String(n.x + 10));
    title.setAttribute("y", String(n.y + 18));
    title.setAttribute("class", "erd-title");
    title.textContent = n.name;
    g.append(rect, band, title);
    n.columns.forEach((c, i) => {
      const t = document.createElementNS(SVG_NS, "text");
      t.setAttribute("x", String(n.x + 10));
      t.setAttribute("y", String(n.y + ERD_HEADER + 8 + i * ERD_ROW));
      t.setAttribute("class", "erd-col");
      // Tanda kunci di dalam kotak: PK untuk kunci primer, FK untuk kunci asing.
      // Tanpa tanda ini diagram hanya gambar - pembaca tidak tahu kolom mana yang
      // menghubungkan tabel dan kolom mana yang mengidentifikasi baris.
      const pk = n.primaryKey.includes(c);
      const fk = n.fkColumns.includes(c);
      if (pk || fk) {
        const tanda = document.createElementNS(SVG_NS, "tspan");
        tanda.setAttribute("class", pk ? "erd-key erd-key-pk" : "erd-key erd-key-fk");
        tanda.textContent = pk ? "PK " : "FK ";
        t.append(tanda);
      }
      const nama = document.createElementNS(SVG_NS, "tspan");
      nama.textContent = c;
      t.append(nama);
      g.append(t);
    });
    if (n.hidden > 0) {
      const more = document.createElementNS(SVG_NS, "text");
      more.setAttribute("x", String(n.x + 10));
      more.setAttribute("y", String(n.y + ERD_HEADER + 8 + n.columns.length * ERD_ROW));
      more.setAttribute("class", "erd-col");
      // P7: "+2 more" menyebut kolomnya, bukan hanya jumlahnya. Nama yang
      // panjang dipotong supaya label tetap di dalam kotak selebar 200 px.
      more.textContent = `+${n.hidden} more: ${ringkas(n.hiddenNames)}`;
      // Nama kolom yang disembunyikan ikut disimpan sebagai tooltip: "+2 more"
      // tanpa daftar memaksa pembaca membuka tabelnya untuk tahu apa yang hilang.
      const tip = document.createElementNS(SVG_NS, "title");
      tip.textContent = n.hiddenNames.join(", ");
      more.append(tip);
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

/// Tabel yang ditampilkan untuk pilihan pengguna: tabel yang dipilih ditambah
/// tetangganya yang terhubung lewat foreign key, satu langkah ke segala arah.
///
/// Skema besar dengan 100 tabel lebih tidak terbaca kalau semuanya digambar
/// sekaligus. Tetapi tetangga juga tidak boleh tak terbatas: satu tabel pusat
/// yang dirujuk 120 tabel akan menarik ke-120-nya dan menghasilkan benang kusut.
/// Karena itu jumlah tetangga per tabel dibatasi, dan yang dipotong DILAPORKAN
/// (`dipotong`), bukan dibuang diam-diam - pengguna harus tahu ada tabel lain
/// yang tidak digambar.
export function pilihTetangga(
  tables: { name: string }[],
  fks: { table: string; ref_table: string }[],
  dipilih: string[],
  maksTetangga = 12,
): { tampil: string[]; dipotong: number } {
  const ada = new Set(tables.map((t) => t.name));
  const derajat = new Map<string, number>();
  for (const t of tables) derajat.set(t.name, 0);
  for (const fk of fks) {
    if (!ada.has(fk.table) || !ada.has(fk.ref_table)) continue;
    derajat.set(fk.table, (derajat.get(fk.table) ?? 0) + 1);
    derajat.set(fk.ref_table, (derajat.get(fk.ref_table) ?? 0) + 1);
  }
  const hasil = new Set<string>();
  let dipotong = 0;
  for (const nama of dipilih) {
    if (!ada.has(nama)) continue;
    hasil.add(nama);
    const tetangga = new Set<string>();
    for (const fk of fks) {
      if (!ada.has(fk.table) || !ada.has(fk.ref_table)) continue;
      if (fk.table === nama) tetangga.add(fk.ref_table);
      if (fk.ref_table === nama) tetangga.add(fk.table);
    }
    // Yang paling terhubung lebih dulu: tetangga yang membuka struktur, bukan
    // yang kebetulan berawalan huruf awal.
    const urut = [...tetangga].sort(
      (a, b) => (derajat.get(b)! - derajat.get(a)!) || a.localeCompare(b),
    );
    for (const t of urut.slice(0, maksTetangga)) hasil.add(t);
    dipotong += Math.max(0, urut.length - maksTetangga);
  }
  return { tampil: [...hasil].sort((a, b) => a.localeCompare(b)), dipotong };
}

/// Skala berikutnya untuk satu langkah perbesaran. Dijepit di antara batas bawah
/// dan atas supaya diagram tidak bisa diperkecil sampai hilang atau diperbesar
/// sampai satu kolom memenuhi layar.
export function zoomBerikut(skala: number, arah: 1 | -1, min = 0.2, max = 4): number {
  const langkah = 1.2;
  const baru = arah > 0 ? skala * langkah : skala / langkah;
  return Math.min(max, Math.max(min, Math.round(baru * 100) / 100));
}

/// Tabel yang dipilih sendiri saat diagram dibuka untuk skema besar.
///
/// Bukan tabel pertama menurut abjad: satu kotak dengan lima garis putus
/// terbaca seperti alat yang rusak. Yang dipilih adalah tabel dengan paling
/// banyak relasi (masuk atau keluar), karena dari situ struktur langsung
/// terlihat. Seri dipecahkan menurut abjad supaya hasilnya bisa diulang.
export function tabelAwal(
  tables: { name: string }[],
  fks: { table: string; ref_table: string }[],
): string | null {
  if (!tables.length) return null;
  const ada = new Set(tables.map((t) => t.name));
  const derajat = new Map<string, number>();
  for (const t of tables) derajat.set(t.name, 0);
  for (const fk of fks) {
    if (!ada.has(fk.table) || !ada.has(fk.ref_table)) continue;
    derajat.set(fk.table, (derajat.get(fk.table) ?? 0) + 1);
    derajat.set(fk.ref_table, (derajat.get(fk.ref_table) ?? 0) + 1);
  }
  return [...tables]
    .map((t) => t.name)
    .sort((a, b) => (derajat.get(b)! - derajat.get(a)!) || a.localeCompare(b))[0];
}
