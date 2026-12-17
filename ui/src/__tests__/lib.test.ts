import { describe, expect, it } from "vitest";
import {
  buildErd,
  cellText,
  filterRows,
  formatBytes,
  needsConfirmation,
  pageCount,
  sortRows,
  visibleRange,
} from "../lib";

const cell = (v: string | number | null) =>
  v === null ? ({ t: "null" } as const) : typeof v === "number" ? ({ t: "int", v } as const) : ({ t: "text", v } as const);

describe("cellText", () => {
  it("menampilkan nilai sesuai tipe", () => {
    expect(cellText(cell(null))).toBe("");
    expect(cellText(cell(42))).toBe("42");
    expect(cellText({ t: "float", v: 1.5 })).toBe("1.5");
    expect(cellText({ t: "float", v: 2 })).toBe("2.0");
    expect(cellText(cell("halo"))).toBe("halo");
  });
});

describe("sortRows", () => {
  const rows = [[cell(3)], [cell(null)], [cell(1)], [cell(2)]];
  it("mengurutkan angka naik dan menaruh NULL di akhir", () => {
    expect(sortRows(rows, { column: 0, descending: false }).map((r) => cellText(r[0]))).toEqual([
      "1",
      "2",
      "3",
      "",
    ]);
  });
  it("mengurutkan turun", () => {
    expect(sortRows(rows, { column: 0, descending: true }).map((r) => cellText(r[0]))).toEqual([
      "3",
      "2",
      "1",
      "",
    ]);
  });
  it("tanpa sort tidak mengubah apa pun", () => {
    expect(sortRows(rows, null)).toBe(rows);
  });
});

describe("filterRows", () => {
  const rows = [[cell("meja")], [cell("kursi")], [cell(null)]];
  it("menyaring tanpa peduli huruf besar", () => {
    expect(filterRows(rows, "MEJ")).toHaveLength(1);
    expect(filterRows(rows, "")).toHaveLength(3);
    expect(filterRows(rows, "zzz")).toHaveLength(0);
  });
});

describe("visibleRange", () => {
  it("menghitung jendela render", () => {
    expect(visibleRange(0, 300, 30, 1000, 0)).toEqual({ start: 0, end: 10 });
    expect(visibleRange(300, 300, 30, 1000, 0)).toEqual({ start: 10, end: 20 });
    expect(visibleRange(0, 300, 30, 5, 0)).toEqual({ start: 0, end: 5 });
  });
});

describe("pageCount", () => {
  it("membulatkan ke atas", () => {
    expect(pageCount(0, 100)).toBe(1);
    expect(pageCount(100, 100)).toBe(1);
    expect(pageCount(101, 100)).toBe(2);
  });
});

describe("needsConfirmation", () => {
  it("mendeteksi pernyataan berbahaya", () => {
    expect(needsConfirmation("DROP TABLE t")).toHaveLength(1);
    expect(needsConfirmation("DELETE FROM t")).toHaveLength(1);
    expect(needsConfirmation("DELETE FROM t WHERE id = 1")).toHaveLength(0);
    expect(needsConfirmation("UPDATE t SET a = 1")).toHaveLength(1);
    expect(needsConfirmation("SELECT * FROM t")).toHaveLength(0);
  });
  it("tidak tertipu isi string", () => {
    expect(needsConfirmation("INSERT INTO log(m) VALUES ('DROP TABLE t')")).toHaveLength(0);
  });
});

describe("buildErd", () => {
  it("menyusun node dan edge", () => {
    const { nodes, edges } = buildErd(
      [
        { name: "barang", columns: ["id", "kategori_id"] },
        { name: "kategori", columns: ["id"] },
      ],
      [{ table: "barang", ref_table: "kategori", columns: ["kategori_id"] }],
    );
    expect(nodes).toHaveLength(2);
    expect(edges[0].to).toBe("kategori");
    expect(nodes[0].x).toBeLessThan(nodes[1].x);
  });
});

describe("formatBytes", () => {
  it("memakai satuan yang masuk akal", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");
  });
});
