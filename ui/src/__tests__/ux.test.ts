// Perilaku baru perombakan UI: baca CSV, pemetaan filter ke WHERE, salin baris,
// susunan kerja yang diingat, klasifikasi galat, dan kueri tersimpan.
import { beforeEach, describe, expect, it } from "vitest";

import {
  decodeCsvBytes,
  defaultMapping,
  detectDelimiter,
  duplicateTargets,
  normalizeRows,
  parseCsv,
  summarizeImport,
} from "../csv";
import { rowsToText, quoteSqlValue, toInsert, toJson } from "../copy";
import { buildFilteredQuery, duplicateColumns } from "../sqlfilter";
import { explainError, isConnectionLost, rawErrorText } from "../errors";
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

  it("menolak berkas yang bukan UTF-8 dengan pesan yang menyuruh simpan ulang", () => {
    // 0xE9 adalah "é" pada Latin-1: bukan urutan UTF-8 yang sah.
    const latin1 = new Uint8Array([0x69, 0x64, 0x2c, 0x6e, 0x61, 0x6d, 0x61, 0x0a, 0x31, 0x2c, 0x63, 0x61, 0x66, 0xe9]);
    expect(() => decodeCsvBytes(latin1, "produk.csv")).toThrow(/produk\.csv" is not valid UTF-8/);
    expect(() => decodeCsvBytes(latin1, "produk.csv")).toThrow(/Save it as CSV UTF-8/);
  });

  it("membuang BOM setelah decode dan tetap membaca header dengan benar", () => {
    const bytes = new TextEncoder().encode("\uFEFFid,nama\n1,kopi");
    const text = decodeCsvBytes(bytes, "produk.csv");
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    expect(parseCsv(text)[0]).toEqual(["id", "nama"]);
  });

  it("menolak satu catatan yang lebih besar dari batas (kutip tidak ditutup)", () => {
    expect(() => parseCsv('id,nama\n1,"kopi gayo\n2,teh', ",", 16)).toThrow(
      /One CSV record is larger than 16 bytes \(near line 2\)/,
    );
    expect(() => parseCsv('id,nama\n1,"kopi gayo\n2,teh', ",", 16)).toThrow(/quote that is never closed/);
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

  it("bilah debug mati secara bawaan", () => {
    expect(loadPrefs().showDebugBar).toBe(false);
  });

  it("pilihan pengguna tersimpan", () => {
    savePrefs({ autoConnect: false, showDebugBar: false });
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

  it("galat yang tidak cocok pola mana pun tetap menyebut langkah berikutnya", () => {
    // "Data too long for column 'name'" adalah contoh nyata galat yang tidak
    // cocok satu pola pun di RULES: dulu sarannya kosong, jadi dialog hanya
    // menampilkan pesan server tanpa satu pun langkah.
    const info = explainError(new Error("Data too long for column 'name' at row 1"));
    expect(info.kind).toBe("other");
    expect(info.suggestion.length).toBeGreaterThan(20);
    // Langkahnya nyata, bukan hanya "ada yang salah", dan tidak menebak sebab.
    expect(info.suggestion).toMatch(/fix|read/i);
    expect(info.suggestion.toLowerCase()).not.toContain("connection");
    // Pesan server tetap utuh untuk bagian detail.
    expect(info.message).toBe("Data too long for column 'name' at row 1");
  });


  it("login caching_sha2 yang gagal menyebut dua jalan keluar dan membuka pengaturan koneksi", () => {
    const info = explainError(
      new Error(
        "The server asked for a secure login (caching_sha2_password) that could not be completed on this connection. Turn on SSL in the connection settings, or ask the database administrator for a user with the mysql_native_password plugin.",
      ),
    );
    expect(info.kind).toBe("auth");
    // Tombol pengaturan koneksi muncul: jalan keluarnya ada di sana.
    expect(info.settings).toBe(true);
    expect(info.suggestion).toContain("Turn on SSL");
    expect(info.suggestion).toContain("mysql_native_password");
    expect(info.suggestion).not.toContain("mysql-rsa");
  });

  it("galat TLS/rustls menawarkan sambung ulang dan membuka pengaturan koneksi", () => {
    // Pesan asli rustls memuat URL dokumentasi dan istilah protokol.
    const mentah =
      "TLS failed: invalid peer certificate: UnknownIssuer: https://docs.rs/rustls/latest/rustls/manual/_03_howto/index.html";
    const info = explainError(new Error(mentah));
    // Tombol Reconnect muncul hanya untuk galat koneksi; ini salah satunya.
    expect(isConnectionLost(new Error(mentah))).toBe(true);
    expect(info.settings).toBe(true);
    expect(info.suggestion).toContain("SSL");
    expect(info.suggestion.toLowerCase()).toContain("reconnect");
    // URL dokumentasi tidak pernah ikut ke layar.
    expect(info.message).not.toContain("http");
  });

  it("hanya galat koneksi yang memunculkan tombol pengaturan koneksi", () => {
    expect(explainError("Access denied for user 'x' (1045)").settings).toBe(true);
    expect(explainError("syntax error near SELECT (1064)").settings).toBe(false);
  });

  it("pesan galat yang ditampilkan bebas URL pustaka dan awalan teknis", () => {
    const mentah =
      "connection failed: peer closed connection without sending TLS close_notify: https://docs.rs/rustls/latest/rustls/manual/_03_howto/index.html#unexpected-eof";
    const info = explainError(new Error(mentah));
    expect(info.message).toBe("peer closed connection without sending TLS close_notify");
    expect(info.message).not.toContain("http");
    expect(info.message).not.toContain("connection failed:");
    // Pesan mentah tetap utuh untuk log.
    expect(rawErrorText(new Error(mentah))).toBe(mentah);
  });

  it("koneksi putus dikenali untuk sambung ulang otomatis", () => {
    expect(isConnectionLost("Lost connection to MySQL server during query (2013)")).toBe(true);
    expect(isConnectionLost("You have an error in your SQL syntax (1064)")).toBe(false);
  });

  it("socket yang diputus server (EOF tanpa kode MySQL) juga koneksi putus", () => {
    // Pesan asli yang keluar saat koneksi dibunuh di tengah kueri, diukur
    // lewat crates/sqlsan-db/tests/runtime_truth.rs pada MySQL 8 dan MariaDB.
    const kasus = [
      "connection failed: peer closed connection without sending TLS close_notify: https://docs.rs/rustls/latest/rustls/manual/_03_howto/index.html#unexpected-eof",
      "connection failed: expected to read 4 bytes, got 0 bytes at EOF",
    ];
    for (const pesan of kasus) {
      expect(isConnectionLost(pesan), pesan).toBe(true);
      const info = explainError(new Error(pesan));
      expect(info.kind, pesan).toBe("connection-lost");
      expect(info.suggestion.length, pesan).toBeGreaterThan(10);
    }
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

describe("filter dibungkus sebagai tabel turunan", () => {
  const clause = "WHERE `nama` LIKE '%kopi%'\nORDER BY `id` DESC";

  it("alias dengan AS, alias tanpa AS, dan CAST semuanya sah", () => {
    for (const sql of [
      "SELECT id AS kode, nama FROM produk",
      "SELECT id kode, nama FROM produk",
      "SELECT CAST(id AS CHAR) AS kode, nama FROM produk",
    ]) {
      const r = buildFilteredQuery(sql, clause);
      expect(r.ok, sql).toBe(true);
      if (!r.ok) continue;
      expect(r.sql).toContain("AS filtered");
      expect(r.sql).toContain("WHERE `nama` LIKE '%kopi%'");
      expect(r.sql.trimEnd().endsWith(";")).toBe(true);
    }
  });

  it("alias tabel tidak mengganggu", () => {
    const r = buildFilteredQuery("SELECT p.id, p.nama FROM produk p", clause);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sql).toContain("FROM produk p\n) AS filtered");
  });

  it("LIMIT dan GROUP BY milik pengguna tetap di dalam", () => {
    const withLimit = buildFilteredQuery("SELECT * FROM produk LIMIT 50", clause);
    expect(withLimit.ok).toBe(true);
    if (withLimit.ok) {
      expect(withLimit.sql.indexOf("LIMIT 50")).toBeLessThan(withLimit.sql.indexOf("AS filtered"));
      expect(withLimit.sql).toContain("ORDER BY `id` DESC");
    }
    const grouped = buildFilteredQuery("SELECT kategori, COUNT(*) FROM produk GROUP BY kategori", clause);
    expect(grouped.ok).toBe(true);
    if (grouped.ok) expect(grouped.sql.indexOf("GROUP BY kategori")).toBeLessThan(grouped.sql.indexOf("AS filtered"));
  });

  it("komentar di ujung kueri tidak menelan tanda kurung penutup", () => {
    const r = buildFilteredQuery("SELECT * FROM produk -- ambil semua", clause);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sql).toContain("-- ambil semua\n) AS filtered");
  });

  it("titik koma di akhir dibuang sebelum dibungkus", () => {
    const r = buildFilteredQuery("SELECT * FROM produk;;", clause);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sql).toBe("SELECT * FROM (\nSELECT * FROM produk\n) AS filtered\nWHERE `nama` LIKE '%kopi%'\nORDER BY `id` DESC;");
  });

  it("UNION sekarang aman dibungkus", () => {
    const r = buildFilteredQuery("SELECT id FROM t UNION SELECT id FROM u", clause);
    expect(r.ok).toBe(true);
  });

  it("tetap menolak lebih dari satu pernyataan dan bukan SELECT", () => {
    expect(buildFilteredQuery("SELECT 1; SELECT 2", clause).ok).toBe(false);
    expect(buildFilteredQuery("UPDATE produk SET nama = 'x'", clause).ok).toBe(false);
    expect(buildFilteredQuery("", clause).ok).toBe(false);
  });

  it("mendeteksi kolom hasil dengan nama kembar", () => {
    expect(duplicateColumns(["id", "id", "nama"])).toEqual(["id"]);
    expect(duplicateColumns(["id", "nama"])).toEqual([]);
  });
});

describe("pemetaan impor CSV", () => {
  it("kolom tanpa nama yang cocok dilewati, bukan diarahkan ke kolom pertama", () => {
    const mapping = defaultMapping(["id", "nama", "saldo"], ["id", "nama", "kategori", "harga", "stok", "diperbarui"]);
    expect(mapping).toEqual([
      { source: 0, target: "id" },
      { source: 1, target: "nama" },
      { source: 2, target: "" },
    ]);
    expect(duplicateTargets(mapping)).toEqual([]);
  });

  it("menolak dua kolom sumber menuju satu kolom tujuan", () => {
    const mapping = defaultMapping(["id", "id"], ["id"]);
    expect(duplicateTargets(mapping)).toEqual(["id"]);
  });
});

describe("cacat kecil yang ditemukan penguji", () => {
  it("JSON tidak membuang kolom dengan nama kembar", () => {
    const columns = ["id", "id", "nama"];
    const rows: Cell[][] = [[{ t: "int", v: 1 }, { t: "int", v: 2 }, { t: "text", v: "kopi" }]];
    expect(JSON.parse(toJson(columns, rows))).toEqual([{ id: 1, id_2: 2, nama: "kopi" }]);
  });

  it("INSERT tanpa nama database tidak menulis identifier kosong", () => {
    expect(toInsert("produk", ["id"], [[{ t: "int", v: 1 }]])).toBe("INSERT INTO `produk` (`id`) VALUES (1);");
  });

  it("baris kosong pada CSV satu kolom tetap data, hanya baris akhir yang dibuang", () => {
    // Satu kolom berarti baris kosong adalah nilai kosong yang disengaja.
    expect(parseCsv("nama\nkopi\n\nteh\n\n")).toEqual([["nama"], ["kopi"], [""], ["teh"]]);
    // Dua kolom: baris kosong bukan catatan, dulu menjadi baris (NULL, NULL).
    expect(parseCsv("id,nama\n1,kopi\n\n2,teh\n")).toEqual([
      ["id", "nama"],
      ["1", "kopi"],
      ["2", "teh"],
    ]);
  });

  it("kegagalan impor dinomori per baris asli, bukan per jumlah yang berhasil", () => {
    const text = summarizeImport(1, [
      { row: 2, message: "duplicate entry" },
      { row: 5, message: "duplicate entry" },
    ]);
    expect(text).toBe("1 row(s) imported, 2 failed (first at row 2: duplicate entry).");
  });
});
