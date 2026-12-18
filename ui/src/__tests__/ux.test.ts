// Perilaku baru perombakan UI: baca CSV, pemetaan filter ke WHERE, salin baris,
// susunan kerja yang diingat, klasifikasi galat, dan kueri tersimpan.
import { beforeEach, describe, expect, it } from "vitest";

import { detectDelimiter, normalizeRows, parseCsv } from "../csv";
import { rowsToText, quoteSqlValue } from "../copy";
import { explainError, isConnectionLost } from "../errors";
import { emptyLayout, loadLayout, saveLayout } from "../layout";
import { loadPrefs, savePrefs } from "../prefs";
import { deleteSaved, lastQuery, listSaved, saveQuery, setLastQuery } from "../saved-queries";
import { buildWhere, columnCondition } from "../where";
import { ResultGrid } from "../grid";
import type { ResultSet } from "../api";
import type { Cell } from "../lib";

describe("pembaca CSV", () => {
  it("membaca kutip, kutip ganda, dan koma di dalam teks", () => {
    const rows = parseCsv('id,nama\n1,"Kopi, Gayo"\n2,"Kata ""kutip"" di dalam"\n');
    expect(rows).toEqual([
      ["id", "nama"],
      ["1", "Kopi, Gayo"],
      ["2", 'Kata "kutip" di dalam'],
    ]);
  });

  it("membaca CRLF dan membuang BOM", () => {
    const rows = parseCsv("\uFEFFa,b\r\n1,2\r\n");
    expect(rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("mengenali titik koma sebagai pemisah", () => {
    expect(detectDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(parseCsv("a;b\n1;2", ";")[1]).toEqual(["1", "2"]);
  });

  it("menyeragamkan lebar baris", () => {
    expect(normalizeRows([["a"], ["1", "2"]], 2)).toEqual([
      ["a", ""],
      ["1", "2"],
    ]);
  });
});

describe("filter menjadi WHERE", () => {
  const columns = [
    { name: "id", type_name: "BIGINT" },
    { name: "nama", type_name: "VARCHAR" },
  ];

  it("angka menjadi perbandingan, teks menjadi LIKE", () => {
    expect(columnCondition(columns[0], "42")).toBe("`id` = 42");
    expect(columnCondition(columns[0], ">10")).toBe("`id` > 10");
    expect(columnCondition(columns[1], "kopi")).toBe("`nama` LIKE '%kopi%'");
  });

  it("meng-escape kutip tunggal", () => {
    expect(columnCondition(columns[1], "O'Hara")).toBe("`nama` LIKE '%O''Hara%'");
  });

  it("menggabungkan filter kolom, filter global, dan sortir", () => {
    const clause = buildWhere({
      columns,
      filters: ["", "kopi"],
      global: "gayo",
      sort: { column: 0, descending: true },
    });
    expect(clause).toContain("WHERE `nama` LIKE '%kopi%'");
    expect(clause).toContain("(`nama` LIKE '%gayo%')");
    expect(clause).toContain("ORDER BY `id` DESC");
  });

  it("kosong kalau tidak ada filter maupun sortir", () => {
    expect(buildWhere({ columns, filters: ["", ""], global: "", sort: null })).toBe("");
  });
});

describe("salin baris", () => {
  const columns = ["id", "nama"];
  const rows: Cell[][] = [
    [{ t: "int", v: 1 }, { t: "text", v: 'Kopi, "Gayo"' }],
    [{ t: "int", v: 2 }, { t: "null" }],
  ];

  it("CSV memberi kutip hanya saat perlu", () => {
    expect(rowsToText("csv", "db.produk", columns, rows)).toBe('id,nama\r\n1,"Kopi, ""Gayo"""\r\n2,\r\n');
  });

  it("JSON memakai null untuk sel NULL", () => {
    expect(JSON.parse(rowsToText("json", "db.produk", columns, rows))).toEqual([
      { id: 1, nama: 'Kopi, "Gayo"' },
      { id: 2, nama: null },
    ]);
  });

  it("INSERT memakai identifier ber-backtick dan nilai SQL", () => {
    expect(rowsToText("insert", "db.produk", columns, rows)).toBe(
      "INSERT INTO `db`.`produk` (`id`, `nama`) VALUES (1, 'Kopi, \"Gayo\"');\n" +
        "INSERT INTO `db`.`produk` (`id`, `nama`) VALUES (2, NULL);",
    );
  });

  it("meng-escape kutip dan garis miring pada nilai teks", () => {
    expect(quoteSqlValue({ t: "text", v: "a'b\\c" })).toBe("'a''b\\\\c'");
  });
});

describe("susunan kerja yang diingat", () => {
  beforeEach(() => localStorage.clear());

  it("menyimpan dan membaca kembali tab, lebar kolom, dan ukuran jendela", () => {
    saveLayout(
      {
        connectionId: "c1",
        tabs: [{ title: "Query 1", sql: "SELECT 1" }],
        splitHeight: 320,
        columnWidths: { nama: 220 },
        window: { width: 1440, height: 900 },
      },
      true,
    );
    const layout = loadLayout();
    expect(layout.connectionId).toBe("c1");
    expect(layout.tabs[0].sql).toBe("SELECT 1");
    expect(layout.columnWidths.nama).toBe(220);
    expect(layout.window).toEqual({ width: 1440, height: 900 });
  });

  it("mengabaikan isi rusak tanpa melempar galat", () => {
    localStorage.setItem("sqlsan.layout", "{bukan json");
    expect(loadLayout()).toEqual(emptyLayout());
  });
});

describe("preferensi", () => {
  beforeEach(() => localStorage.clear());

  it("sambung otomatis aktif secara bawaan", () => {
    expect(loadPrefs().autoConnect).toBe(true);
  });

  it("pilihan pengguna tersimpan", () => {
    savePrefs({ autoConnect: false });
    expect(loadPrefs().autoConnect).toBe(false);
  });
});

describe("klasifikasi galat", () => {
  it("setiap kode yang diminta punya saran dan jenis", () => {
    const cases: [string, string][] = [
      ["Access denied for user 'app'@'10.0.0.5' (using password: YES) (1045)", "auth"],
      ["Unknown database 'toko_lama' (1049)", "unknown-db"],
      ["You have an error in your SQL syntax (1064)", "syntax"],
      ["Table 'toko.produk' doesn't exist (1146)", "missing-table"],
      ["Can't connect to MySQL server on 'db.internal' (2003)", "connection"],
      ["This connection is read-only", "read-only"],
    ];
    for (const [message, kind] of cases) {
      const info = explainError(new Error(message));
      expect(info.kind, message).toBe(kind);
      expect(info.suggestion.length, message).toBeGreaterThan(10);
    }
  });

  it("hanya galat koneksi yang memunculkan tombol pengaturan koneksi", () => {
    expect(explainError("Access denied for user 'x' (1045)").settings).toBe(true);
    expect(explainError("syntax error near SELECT (1064)").settings).toBe(false);
  });

  it("koneksi putus dikenali untuk sambung ulang otomatis", () => {
    expect(isConnectionLost("Lost connection to MySQL server during query (2013)")).toBe(true);
    expect(isConnectionLost("You have an error in your SQL syntax (1064)")).toBe(false);
  });
});

describe("kueri tersimpan", () => {
  beforeEach(() => localStorage.clear());

  it("menyimpan per koneksi dan menimpa nama yang sama", () => {
    saveQuery("c1", "Harian", "SELECT 1");
    saveQuery("c2", "Lain", "SELECT 2");
    saveQuery("c1", "Harian", "SELECT 3");
    expect(listSaved("c1")).toEqual([{ name: "Harian", sql: "SELECT 3", at: expect.any(Number) }]);
    expect(listSaved("c2")[0].sql).toBe("SELECT 2");
  });

  it("menghapus dan mengingat kueri terakhir", () => {
    saveQuery("c1", "A", "SELECT 1");
    expect(deleteSaved("c1", "A")).toEqual([]);
    setLastQuery("c1", "SELECT 9");
    expect(lastQuery("c1")).toBe("SELECT 9");
    expect(lastQuery("c2")).toBe("");
  });
});

describe("grid tanpa SQL", () => {
  const rs: ResultSet = {
    columns: [
      { name: "id", type_name: "INT", nullable: false, table: "produk", org_table: "produk" },
      { name: "nama", type_name: "VARCHAR", nullable: true, table: "produk", org_table: "produk" },
    ],
    rows: [
      [{ t: "int", v: 1 }, { t: "text", v: "kopi gayo" }],
      [{ t: "int", v: 2 }, { t: "text", v: "teh melati" }],
    ],
    rows_affected: 0,
    last_insert_id: 0,
    elapsed_ms: 1,
    truncated: false,
    sql: "SELECT * FROM produk",
    database: "toko",
  };

  function makeGrid() {
    const grid = new ResultGrid({ onPage: () => {}, getEditable: () => false, keyColumns: async () => ["id"] });
    document.body.append(grid.root);
    grid.setResult(rs);
    return grid;
  }

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("kotak filter per kolom menyaring baris", () => {
    makeGrid();
    const input = document.querySelectorAll<HTMLInputElement>(".grid-filter-row .col-filter")[1];
    input.value = "teh";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.querySelectorAll(".grid-body .grid-row").length).toBe(1);
    expect(document.querySelector(".grid-body")?.textContent).toContain("teh melati");
  });

  it("menyusun WHERE dari filter kolom yang aktif", () => {
    const grid = makeGrid();
    const input = document.querySelectorAll<HTMLInputElement>(".grid-filter-row .col-filter")[1];
    input.value = "kopi";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(grid.buildWhereClause()).toBe("WHERE `nama` LIKE '%kopi%'");
    expect(grid.activeFilterCount()).toBe(1);
  });

  it("menambahkan halaman berikutnya tanpa membuang baris lama", () => {
    const grid = makeGrid();
    grid.appendResult({
      ...rs,
      rows: [[{ t: "int", v: 3 }, { t: "text", v: "gula aren" }]],
    });
    expect(grid.rowCount()).toBe(3);
    expect(document.querySelector(".grid-status")?.textContent).toContain("3 rows shown");
  });

  it("tombol ambil lagi muncul hanya kalau diminta", () => {
    const grid = makeGrid();
    const btn = document.querySelector<HTMLButtonElement>(".pager .load-more")!;
    expect(btn.style.display).toBe("none");
    grid.setLoadMore(true, "Load 200 more");
    expect(btn.style.display).toBe("");
    expect(btn.textContent).toBe("Load 200 more");
    grid.setLoadMore(false);
    expect(btn.style.display).toBe("none");
  });
});
