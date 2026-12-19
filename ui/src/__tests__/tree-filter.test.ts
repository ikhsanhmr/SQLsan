// Pencarian panel objek harus menyaring pada tingkat OBJEK, tidak membangun
// ulang pohon (yang menutup database), dan tidak membiarkan pohon kosong tanpa
// penjelasan saat tidak ada yang cocok.
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadObjects = vi.fn(async () => ({
  tables: [
    { name: "pelanggan", kind: "table", row_estimate: 12 },
    { name: "barang", kind: "table", row_estimate: 5 },
  ],
  views: [{ name: "v_pelanggan_aktif", kind: "view", row_estimate: null }],
  procedures: [{ name: "sp_hitung_stok", kind: "procedure", row_estimate: null }],
  functions: [],
  triggers: [],
  events: [],
}));
vi.mock("../api", () => ({ api: { loadObjects: () => loadObjects() } }));

import { filterTree, renderTree } from "../features/browse";

const actions = {
  openTable: vi.fn(),
  showDdl: vi.fn(),
  designTable: vi.fn(),
  exportTable: vi.fn(),
  importCsv: vi.fn(),
  newTable: vi.fn(),
};

let host: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  document.body.append(host);
  loadObjects.mockClear();
});

async function openTree() {
  renderTree(host, ["toko"], actions);
  const header = host.querySelector<HTMLElement>(".tree-row.db")!;
  header.click();
  await new Promise((r) => setTimeout(r, 0));
  return header;
}

const visible = (sel: string) =>
  [...host.querySelectorAll<HTMLElement>(sel)].filter((e) => e.style.display !== "none");

describe("saring pohon objek", () => {
  it("menyaring pada tingkat objek, bukan hanya nama database", async () => {
    await openTree();
    expect(filterTree(host, "pelang")).toBeGreaterThan(0);
    const items = visible(".tree-row.item").map((e) => e.textContent);
    expect(items.join(" | ")).toContain("pelanggan");
    expect(items.join(" | ")).toContain("v_pelanggan_aktif");
    expect(items.join(" | ")).not.toContain("barang");
  });

  it("nama view dan prosedur juga bisa dicari", async () => {
    await openTree();
    filterTree(host, "v_pelanggan");
    expect(visible(".tree-row.item").map((e) => e.textContent).join(" ")).toContain("v_pelanggan_aktif");
    filterTree(host, "stok");
    expect(visible(".tree-row.item").map((e) => e.textContent).join(" ")).toContain("sp_hitung_stok");
  });

  it("database yang sedang dibuka tidak ditutup oleh pencarian", async () => {
    await openTree();
    const group = host.querySelector<HTMLElement>(".tree-db")!;
    const body = host.querySelector<HTMLElement>(".tree-body")!;
    expect(body.style.display).toBe("block");
    filterTree(host, "barang");
    expect(body.style.display).toBe("block");
    expect(group.getAttribute("aria-expanded")).toBe("true");
  });

  it("pencarian tidak memuat ulang objek (tidak membangun ulang pohon)", async () => {
    await openTree();
    const calls = loadObjects.mock.calls.length;
    filterTree(host, "pel");
    filterTree(host, "pelang");
    filterTree(host, "");
    expect(loadObjects.mock.calls.length).toBe(calls);
  });

  it("tanpa hasil: pohon diberi penjelasan, bukan kosong tanpa keterangan", async () => {
    await openTree();
    expect(filterTree(host, "zzz")).toBe(0);
    const hint = host.querySelector(".tree-nomatch");
    expect(hint?.textContent).toContain('No object matches "zzz"');
    // Menghapus pencarian menghapus penjelasannya dan menampilkan semua objek lagi.
    filterTree(host, "");
    expect(host.querySelector(".tree-nomatch")).toBeNull();
    expect(visible(".tree-row.item").length).toBe(4);
  });

  it("nama database yang cocok menampilkan seluruh objeknya", async () => {
    await openTree();
    filterTree(host, "toko");
    expect(visible(".tree-row.item").length).toBe(4);
  });
});
