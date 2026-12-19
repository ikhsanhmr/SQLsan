// Diagram ER: penataan tidak boleh membuat kotak tabel bertumpuk, relasi ke
// luar database harus terlihat sebagai catatan, dan SVG yang disimpan memuat
// panah serta nama kolom penghubung.
import { describe, expect, it } from "vitest";

import { erdNodeHeight, erdSize, erdSvgText, externalRelationNote, layoutErd, renderErdSvg, ERD_MAX_COLUMNS, ERD_NODE_WIDTH } from "../erd";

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
    // Rute siku, bukan diagonal yang menembus kotak tabel.
    expect(garis[0].getAttribute("d")).toMatch(/^M \d+ \d+ H \d+ V \d+ H \d+$/);
    expect(svg.querySelector("marker#erd-arrow")).not.toBeNull();
    expect(svg.querySelector(".erd-edge-label")?.textContent).toBe("users.user_id");
    expect([...svg.querySelectorAll(".erd-col")].some((t) => t.textContent === "+2 more")).toBe(true);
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
