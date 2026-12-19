// Diagram ER: penataan tidak boleh membuat kotak tabel bertumpuk, relasi ke
// luar database harus terlihat sebagai catatan, dan SVG yang disimpan memuat
// panah serta nama kolom penghubung.
import { describe, expect, it } from "vitest";

import { blocked, erdNodeHeight, erdSize, erdSvgText, externalRelationNote, labelWidth, layoutErd, renderErdSvg, ERD_MAX_COLUMNS, ERD_NODE_WIDTH } from "../erd";

const manyColumns = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);

describe("layoutErd", () => {
  it("kotak tabel tidak bertumpuk walaupun satu tabel punya banyak kolom", () => {
    const { nodes } = layoutErd(
      [
        { name: "a", columns: manyColumns(12) },
        { name: "b", columns: ["id"] },
        { name: "c", columns: manyColumns(9) },
        { name: "d", columns: ["id", "x"] },
        { name: "e", columns: manyColumns(10) },
      ],
      [],
      { columns: 2 },
    );
    // Setiap pasangan kotak: tidak boleh beririsan.
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i];
        const b = nodes[j];
        const overlapX = a.x < b.x + ERD_NODE_WIDTH && b.x < a.x + ERD_NODE_WIDTH;
        const overlapY = a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlapX && overlapY, `${a.name} vs ${b.name}`).toBe(false);
      }
    }
  });

  it("kolom yang tidak digambar dihitung, bukan dibuang diam-diam", () => {
    const { nodes } = layoutErd([{ name: "lebar", columns: manyColumns(11) }], []);
    expect(nodes[0].columns).toHaveLength(ERD_MAX_COLUMNS);
    expect(nodes[0].hidden).toBe(11 - ERD_MAX_COLUMNS);
    expect(nodes[0].height).toBe(erdNodeHeight(11));
  });

  it("relasi ke tabel di database lain masuk daftar terpisah, bukan hilang", () => {
    const { edges, external } = layoutErd(
      [
        { name: "orders", columns: ["id", "user_id"] },
        { name: "users", columns: ["id"] },
      ],
      [
        { table: "orders", ref_table: "users", columns: ["user_id"] },
        { table: "orders", ref_table: "auth.tenants", columns: ["tenant_id"] },
      ],
    );
    expect(edges.map((e) => e.to)).toEqual(["users"]);
    expect(external.map((e) => e.to)).toEqual(["auth.tenants"]);
    expect(external[0].external).toBe(true);
  });

  it("tabel dengan relasi terbanyak diletakkan lebih dulu, sisanya urut nama", () => {
    const { nodes } = layoutErd(
      [
        { name: "zebra", columns: ["id"] },
        { name: "pusat", columns: ["id"] },
        { name: "anak1", columns: ["id", "pusat_id"] },
        { name: "anak2", columns: ["id", "pusat_id"] },
      ],
      [
        { table: "anak1", ref_table: "pusat", columns: ["pusat_id"] },
        { table: "anak2", ref_table: "pusat", columns: ["pusat_id"] },
      ],
      { columns: 2 },
    );
    expect(nodes[0].name).toBe("pusat");
  });
});

function segments(d: string): [number, number, number, number][] {
  const parts = d.trim().split(/\s+/);
  let x = 0;
  let y = 0;
  let i = 0;
  const out: [number, number, number, number][] = [];
  while (i < parts.length) {
    const cmd = parts[i++];
    if (cmd === "M") {
      x = Number(parts[i++]);
      y = Number(parts[i++]);
    } else if (cmd === "H") {
      const nx = Number(parts[i++]);
      out.push([x, y, nx, y]);
      x = nx;
    } else if (cmd === "V") {
      const ny = Number(parts[i++]);
      out.push([x, y, x, ny]);
      y = ny;
    }
  }
  return out;
}

function segmenMemotongKotak(
  seg: [number, number, number, number],
  box: { x: number; y: number; w: number; h: number },
): boolean {
  const [ax, ay, bx, by] = seg;
  const lo = Math.min(ax, bx);
  const hi = Math.max(ax, bx);
  const top = Math.min(ay, by);
  const bottom = Math.max(ay, by);
  return lo < box.x + box.w && hi > box.x && top < box.y + box.h && bottom > box.y;
}

function hitsBox(
  seg: [number, number, number, number],
  box: { x: number; y: number; height: number },
): boolean {
  const [ax, ay, bx, by] = seg;
  const lo = Math.min(ax, bx);
  const hi = Math.max(ax, bx);
  const top = Math.min(ay, by);
  const bottom = Math.max(ay, by);
  return lo < box.x + ERD_NODE_WIDTH && hi > box.x && top < box.y + box.height && bottom > box.y;
}

describe("rute relasi tidak melewati kotak tabel", () => {
  it("garis pesanan->kurir tidak melintasi kotak kategori di antaranya", () => {
    const { nodes, edges } = layoutErd(
      [
        { name: "pesanan", columns: ["id", "kategori_id", "kurir_id"] },
        { name: "kategori", columns: ["id"] },
        { name: "kurir", columns: ["id"] },
      ],
      [
        { table: "pesanan", ref_table: "kategori", columns: ["kategori_id"] },
        { table: "pesanan", ref_table: "kurir", columns: ["kurir_id"] },
      ],
      { columns: 3 },
    );
    const svg = renderErdSvg(nodes, edges);
    const paths = [...svg.querySelectorAll("path.erd-edge")];
    expect(paths).toHaveLength(2);
    const kategori = nodes.find((n) => n.name === "kategori")!;
    for (const p of paths) {
      const d = p.getAttribute("d") ?? "";
      for (const seg of segments(d)) {
        expect(hitsBox(seg, kategori), `${d} memotong kotak kategori`).toBe(false);
      }
    }
  });

  it("rute yang terhalang memakai jalur belok sendiri, bukan garis lurus", () => {
    const { nodes, edges } = layoutErd(
      [
        { name: "pesanan", columns: ["id", "kategori_id", "kurir_id"] },
        { name: "kategori", columns: ["id"] },
        { name: "kurir", columns: ["id"] },
      ],
      [
        // Sejak rute berangkat dari baris kolom FK-nya, yang menentukan lurus
        // atau tidak adalah kesejajaran baris: "id" ada di baris pertama kedua
        // kotak, jadi rute ini boleh lurus.
        { table: "pesanan", ref_table: "kategori", columns: ["id"] },
        { table: "pesanan", ref_table: "kurir", columns: ["kurir_id"] },
      ],
      { columns: 3 },
    );
    // pesanan di kiri, kategori di tengah, kurir di kanan: rute pesanan->kurir
    // terhalang kotak kategori.
    expect(nodes.map((n) => n.name)).toEqual(["pesanan", "kategori", "kurir"]);
    const svg = renderErdSvg(nodes, edges);
    const paths = [...svg.querySelectorAll("path.erd-edge")].map((p) => p.getAttribute("d") ?? "");
    const lurus = paths.filter((d) => segments(d).length === 1);
    const belok = paths.filter((d) => segments(d).length >= 4);
    expect(lurus).toHaveLength(1);
    expect(belok).toHaveLength(1);
    // Jalur belok memakai jalur di atas kotak teratas, bukan menyusup di antara
    // baris: y-nya di atas kotak mana pun.
    const titik = belok[0].match(/-?\d+/g)!.map(Number);
    const yMin = Math.min(...nodes.map((n) => n.y));
    expect(Math.min(titik[1], ...titik.filter((_, i) => i % 2 === 1))).toBeLessThan(yMin);
  });

  it("blocked() mengenali kotak yang menghalangi dan mengabaikan sumber/tujuan", () => {
    const nodes = [
      { name: "a", x: 0, y: 0, height: 60 },
      { name: "tengah", x: 260, y: 0, height: 60 },
      { name: "b", x: 520, y: 0, height: 60 },
    ];
    expect(blocked(nodes, "a", "b", 20, ERD_NODE_WIDTH, 520)).toBe(true);
    expect(blocked(nodes, "a", "tengah", 20, ERD_NODE_WIDTH, 260)).toBe(false);
  });
});

describe("label tidak boleh dicoret garis", () => {
  it("kotak label tidak beririsan dengan segmen rute mana pun", () => {
    const { nodes, edges } = layoutErd(
      [
        { name: "pesanan", columns: ["id", "kategori_id", "kurir_id"] },
        { name: "kategori", columns: ["id"] },
        { name: "kurir", columns: ["id"] },
      ],
      [
        { table: "pesanan", ref_table: "kategori", columns: ["kategori_id"] },
        { table: "pesanan", ref_table: "kurir", columns: ["kurir_id"] },
      ],
      { columns: 3 },
    );
    const svg = renderErdSvg(nodes, edges);
    const rute = [...svg.querySelectorAll("path.erd-edge")].map((p) => segments(p.getAttribute("d") ?? ""));
    const kotakLabel = [...svg.querySelectorAll("rect.erd-label-bg")].map((r) => ({
      x: Number(r.getAttribute("x")),
      y: Number(r.getAttribute("y")),
      w: Number(r.getAttribute("width")),
      h: Number(r.getAttribute("height")),
    }));
    expect(kotakLabel.length).toBe(2);
    // Label boleh menutupi garisnya sendiri (latarnya menutupi garis itu),
    // tetapi tidak boleh disentuh segmen rute LAIN.
    kotakLabel.forEach((kotak, i) => {
      rute.forEach((segs, j) => {
        if (i === j) return;
        for (const seg of segs) {
          expect(
            segmenMemotongKotak(seg, kotak),
            `segmen ${seg.join(",")} rute ${j} memotong label ${i}`,
          ).toBe(false);
        }
      });
    });
  });

  it("label punya latar sewarna kanvas seluas teksnya", () => {
    const { nodes, edges } = layoutErd(
      [
        { name: "a", columns: ["id", "b_id"] },
        { name: "b", columns: ["id"] },
      ],
      [{ table: "a", ref_table: "b", columns: ["b_id"] }],
    );
    const svg = renderErdSvg(nodes, edges);
    const rect = svg.querySelector("rect.erd-label-bg");
    const teks = svg.querySelector("text.erd-edge-label")?.textContent ?? "";
    expect(Number(rect?.getAttribute("width"))).toBeGreaterThanOrEqual(labelWidth(teks));
  });
});

describe("poles visual diagram", () => {
  it("relasi dari satu tabel keluar di ketinggian berbeda, tidak sejajar", () => {
    const { nodes, edges } = layoutErd(
      [
        { name: "pesanan", columns: ["id", "kategori_id", "kurir_id"] },
        { name: "kategori", columns: ["id"] },
        { name: "kurir", columns: ["id"] },
      ],
      [
        { table: "pesanan", ref_table: "kategori", columns: ["kategori_id"] },
        { table: "pesanan", ref_table: "kurir", columns: ["kurir_id"] },
      ],
      { columns: 3 },
    );
    const svg = renderErdSvg(nodes, edges);
    const mulai = [...svg.querySelectorAll("path.erd-edge")].map((p) => Number(p.getAttribute("d")!.match(/-?\d+/)![0]));
    void mulai;
    const yAwal = [...svg.querySelectorAll("path.erd-edge")].map((p) => {
      const angka = p.getAttribute("d")!.match(/-?\d+/g)!.map(Number);
      return angka[1];
    });
    expect(new Set(yAwal).size).toBe(2);
  });

  it("kolom yang disembunyikan disebut namanya di tooltip +N more", () => {
    const kolom = Array.from({ length: 11 }, (_, i) => `c${i}`);
    const { nodes, edges } = layoutErd([{ name: "lebar", columns: kolom }], []);
    const svg = renderErdSvg(nodes, edges);
    const more = [...svg.querySelectorAll("text.erd-col")].find((t) => /\+3 more/.test(t.textContent ?? ""));
    expect(more).toBeTruthy();
    expect(more?.querySelector("title")?.textContent).toBe("c8, c9, c10");
  });

  it("kotak tabel punya pita kepala sendiri", () => {
    const { nodes, edges } = layoutErd([{ name: "a", columns: ["id"] }], []);
    const svg = renderErdSvg(nodes, edges);
    expect(svg.querySelector("rect.erd-node-head")).not.toBeNull();
  });

  it("label memakai kolom tujuan yang dilaporkan server, bukan tebakan id", () => {
    const { edges } = layoutErd(
      [
        { name: "pesanan", columns: ["id", "pelanggan_kode"] },
        { name: "pelanggan", columns: ["kode", "nama"] },
      ],
      [
        {
          table: "pesanan",
          ref_table: "pelanggan",
          columns: ["pelanggan_kode"],
          ref_columns: ["kode"],
        },
      ],
    );
    expect(edges[0].label).toBe("pelanggan_kode → pelanggan.kode");
  });
});

describe("externalRelationNote", () => {
  it("tunggal dan jamak mengikuti jumlah, tanpa mengaku ada daftar", () => {
    const satu = externalRelationNote([
      { from: "orders", to: "auth.tenant", label: "tenant_id", external: true },
    ]);
    expect(satu).toBe("1 relation points outside this database: auth.tenant. It is not drawn.");
    const dua = externalRelationNote([
      { from: "orders", to: "auth.tenant", label: "tenant_id", external: true },
      { from: "orders", to: "billing.invoice", label: "invoice_id", external: true },
    ]);
    expect(dua).toBe(
      "2 relations point outside this database: auth.tenant, billing.invoice. They are not drawn.",
    );
    expect(dua).not.toContain("listed");
    expect(externalRelationNote([])).toBe("");
  });
});

describe("renderErdSvg", () => {
  it("menggambar panah, nama kolom penghubung, dan tanda +N more", () => {
    const { nodes, edges } = layoutErd(
      [
        { name: "orders", columns: manyColumns(10) },
        { name: "users", columns: ["id"] },
      ],
      [{ table: "orders", ref_table: "users", columns: ["user_id"] }],
    );
    const svg = renderErdSvg(nodes, edges);
    const garis = svg.querySelectorAll("path.erd-edge");
    expect(garis).toHaveLength(1);
    expect(garis[0].getAttribute("marker-end")).toBe("url(#erd-arrow)");
    // Rute hanya mendatar atau siku; tidak pernah diagonal yang menembus kotak.
    expect(garis[0].getAttribute("d")).toMatch(/^M (-?\d+) (-?\d+)( H -?\d+)( V -?\d+)?( H -?\d+)?( V -?\d+)?( H -?\d+)?$/);
    expect(svg.querySelector("marker#erd-arrow")).not.toBeNull();
    // Arah label jelas: kolom di tabel sumber, lalu kolom yang dirujuk.
    expect(svg.querySelector(".erd-edge-label")?.textContent).toBe("user_id → users.id");
    // Teks "+N more" punya <title> berisi nama kolom, jadi dibandingkan
    // lewat awalan teksnya.
    expect([...svg.querySelectorAll(".erd-col")].some((t) => (t.textContent ?? "").startsWith("+2 more"))).toBe(true);
  });

  it("teks SVG yang disimpan bisa dibaca aplikasi lain", () => {
    const { nodes, edges } = layoutErd([{ name: "a", columns: ["id"] }], []);
    const text = erdSvgText(renderErdSvg(nodes, edges));
    expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(text).toContain(">a<");
    expect(text).toContain('viewBox="0 0 ');
  });

  it("ukuran gambar mengikuti kotak terakhir", () => {
    const { nodes } = layoutErd([{ name: "a", columns: ["id"] }, { name: "b", columns: ["id"] }], [], { columns: 1 });
    const size = erdSize(nodes);
    expect(size.height).toBeGreaterThan(nodes[1].y);
    expect(size.width).toBeGreaterThanOrEqual(nodes[0].x + ERD_NODE_WIDTH);
  });
});

describe("label kolom yang disembunyikan (P7)", () => {
  it("menyebut nama kolomnya, bukan hanya jumlahnya", async () => {
    const { ringkas } = await import("../erd");
    expect(ringkas(["status", "catatan"])).toBe("status, catatan");
  });

  it("meringkas daftar yang panjang", async () => {
    const { ringkas } = await import("../erd");
    expect(ringkas(["a", "b", "c", "d"])).toBe("a, b, c…");
  });
});
