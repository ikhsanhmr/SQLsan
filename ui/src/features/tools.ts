// Alat tahap 2 & 3: EXPLAIN/profiler, query builder, ER diagram, sinkronisasi, backup terjadwal.
import { applyPickedFolder } from "../backup-folder";
import { api, type BackupJob, type DataDiff, type DatabaseInfo, type QuerySpec, type SchemaDiff } from "../api";
import { confirmDialog, describeError, el, errorModal, modal, toast } from "../dialogs";
import { destructiveSql, needsConfirmation } from "../lib";
import { erdSvgText, externalRelationNote, layoutErd, pilihTetangga, renderErdSvg, tabelAwal, zoomBerikut } from "../erd";
import { buildSpec, type BuilderFilterRow, type BuilderJoinRow, type BuilderOrderRow } from "./builder-spec";

export async function explainDialog(sql: string) {
  const pre = el("pre", { class: "code" });
  pre.textContent = "Loading…";
  const timing = el("p", { class: "hint" });
  const load = async (mode: "explain" | "analyze" | "profile") => {
    pre.textContent = "Loading…";
    try {
      // ANALYZE dan profile MENJALANKAN pernyataannya; guard yang sama dengan
      // eksekusi biasa berlaku, jadi minta konfirmasi lebih dulu di klien.
      let confirmed = false;
      let reasons: string[] = [];
      let danger = false;
      try {
        const v = await api.classify(sql);
        reasons = v.requires_confirmation ? v.reasons : [];
        danger = v.destructive === true;
      } catch {
        reasons = needsConfirmation(sql);
        danger = reasons.length > 0;
      }
      // Konfirmasi berlaku untuk ketiga mode, termasuk EXPLAIN.
      if (reasons.length) {
        confirmed = await confirmDialog("Confirm statement", reasons.join("\n") + "\n\n" + sql, danger, "Run statement");
        if (!confirmed) {
          pre.textContent = "Cancelled.";
          return;
        }
      }
      if (mode === "profile") {
        const { timing: t } = await api.profile(sql, 5000, confirmed);
        timing.textContent = `First row ${t.first_row_ms} ms · total ${t.total_ms} ms · ${t.rows} rows`;
        pre.textContent = (await api.explain(sql)).body;
      } else {
        const r = mode === "explain" ? await api.explain(sql) : await api.analyze(sql, confirmed);
        pre.textContent = r.body;
        timing.textContent = mode === "explain" ? "EXPLAIN FORMAT=JSON" : "EXPLAIN ANALYZE";
      }
    } catch (e) {
      pre.textContent = describeError(e);
    }
  };
  void load("explain");
  modal({
    title: "EXPLAIN & profiler",
    wide: true,
    body: el("div", {}, [timing, pre]),
    buttons: [
      { label: "Close" },
      // Ketiganya mengisi hasil di dalam dialog. Sebelum kontrak ini dinyatakan
      // eksplisit, menekannya justru menutup dialog dan hasilnya tidak pernah
      // terlihat.
      { label: "EXPLAIN", keepOpen: true, onClick: () => load("explain") },
      { label: "ANALYZE", keepOpen: true, onClick: () => load("analyze") },
      { label: "Measure time", primary: true, keepOpen: true, onClick: () => load("profile") },
    ],
  });
}

export function builderDialog(databases: DatabaseInfo[], db: string, onSql: (sql: string) => void) {
  const dbSel = el("select") as HTMLSelectElement;
  for (const d of databases) dbSel.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
  dbSel.value = db;

  // Tabel dipilih dari daftar tabel database, bukan diketik: nama tabel yang
  // salah ketik hanya akan terlihat sebagai galat SQL dari server.
  const tableSel = el("select") as HTMLSelectElement;
  tableSel.append(el("option", { value: "", text: "Pick a table…" }) as HTMLOptionElement);
  let tableNames: string[] = [];

  const columns = el("input", { type: "text", placeholder: "col1,col2 (empty = *)" }) as HTMLInputElement;
  const distinct = el("input", { type: "checkbox" }) as HTMLInputElement;
  const errorLine = el("p", { class: "danger" });

  const ops: [string, string][] = [
    ["eq", "equals"], ["ne", "not equal"], ["gt", "greater than"], ["gte", ">="],
    ["lt", "<"], ["lte", "<="], ["like", "matches pattern (LIKE)"], ["in", "one of"],
    ["is_null", "NULL"], ["is_not_null", "not NULL"],
  ];
  const opOptions = (): HTMLSelectElement => {
    const sel = el("select") as HTMLSelectElement;
    for (const [v, l] of ops) sel.append(el("option", { value: v, text: l }) as HTMLOptionElement);
    return sel;
  };

  const filterHost = el("div", { class: "rows" });
  const joinHost = el("div", { class: "rows" });
  const orderHost = el("div", { class: "rows" });
  const filters: { row: HTMLElement; read: () => BuilderFilterRow }[] = [];
  const joins: { row: HTMLElement; read: () => BuilderJoinRow }[] = [];
  const orders: { row: HTMLElement; read: () => BuilderOrderRow }[] = [];

  const removeBtn = (host: HTMLElement, row: HTMLElement, list: { row: HTMLElement }[]) => {
    const btn = el("button", { type: "button", class: "icon", title: "Remove", text: "🗑" });
    btn.onclick = () => {
      const i = list.findIndex((x) => x.row === row);
      if (i >= 0) list.splice(i, 1);
      row.remove();
      void host;
    };
    return btn;
  };

  const addFilter = () => {
    const col = el("input", { type: "text", placeholder: "filter column" }) as HTMLInputElement;
    const op = opOptions();
    const value = el("input", { type: "text", placeholder: "value" }) as HTMLInputElement;
    const raw = el("input", { type: "checkbox" }) as HTMLInputElement;
    const row = el("div", { class: "drow" });
    const entry = { row, read: () => ({ column: col.value, op: op.value, value: value.value, value2: "", raw: raw.checked }) };
    filters.push(entry);
    row.append(col, op, value, el("label", { class: "check" }, [raw, el("span", { text: "raw" })]), removeBtn(filterHost, row, filters));
    filterHost.append(row);
  };

  const addJoin = () => {
    const table = el("select") as HTMLSelectElement;
    table.append(el("option", { value: "", text: "join table…" }) as HTMLOptionElement);
    for (const name of tableNames) table.append(el("option", { value: name, text: name }) as HTMLOptionElement);
    const kind = el("select") as HTMLSelectElement;
    for (const [v, l] of [["inner", "INNER JOIN"], ["left", "LEFT JOIN"]]) {
      kind.append(el("option", { value: v, text: l }) as HTMLOptionElement);
    }
    const left = el("input", { type: "text", placeholder: "this table's column" }) as HTMLInputElement;
    const right = el("input", { type: "text", placeholder: "joined table's column" }) as HTMLInputElement;
    const row = el("div", { class: "drow" });
    const entry = {
      row,
      read: () => ({
        table: table.value,
        left_column: left.value,
        right_column: right.value,
        kind: kind.value === "left" ? ("left" as const) : ("inner" as const),
      }),
    };
    joins.push(entry);
    row.append(kind, table, left, right, removeBtn(joinHost, row, joins));
    joinHost.append(row);
  };

  const addOrder = () => {
    const col = el("input", { type: "text", placeholder: "order by column" }) as HTMLInputElement;
    const desc = el("input", { type: "checkbox" }) as HTMLInputElement;
    const row = el("div", { class: "drow" });
    const entry = { row, read: () => ({ column: col.value, descending: desc.checked }) };
    orders.push(entry);
    row.append(col, el("label", { class: "check" }, [desc, el("span", { text: "descending" })]), removeBtn(orderHost, row, orders));
    orderHost.append(row);
  };

  const limit = el("input", { type: "number", value: "100", min: "0" }) as HTMLInputElement;
  const offset = el("input", { type: "number", placeholder: "0", min: "0" }) as HTMLInputElement;

  // Daftar tabel mengikuti database yang dipilih; JOIN memakai daftar yang sama.
  const loadTables = async () => {
    tableSel.length = 1;
    try {
      const objs = await api.loadObjects(dbSel.value);
      tableNames = objs.tables.map((t) => t.name);
    } catch (e) {
      tableNames = [];
      errorLine.textContent = describeError(e);
    }
    for (const name of tableNames) tableSel.append(el("option", { value: name, text: name }) as HTMLOptionElement);
  };
  dbSel.onchange = () => void loadTables();
  void loadTables();

  const addRow = (label: string, host: HTMLElement, add: () => void) => {
    const btn = el("button", { type: "button", class: "page-results-btn", text: `+ ${label}` });
    btn.onclick = add;
    const section = el("div", { class: "form" }, [el("div", { class: "hint", text: label }), host, btn]);
    return section;
  };

  addFilter();
  addOrder();

  // Flag untuk tombol yang hanya tetap terbuka kalau aksinya gagal.
  let selesai = false;
  modal({
    title: "Query builder",
    wide: true,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Database" }), dbSel]),
      el("label", { class: "field" }, [el("span", { text: "Table" }), tableSel]),
      el("label", { class: "field" }, [el("span", { text: "Columns" }), columns]),
      el("label", { class: "check" }, [distinct, el("span", { text: "Distinct rows (DISTINCT)" })]),
      el("p", {
        class: "hint",
        text: "LIKE takes a pattern: use % for any number of characters, for example an%.",
      }),
      addRow("Filters", filterHost, addFilter),
      addRow("Joins", joinHost, addJoin),
      addRow("Order by", orderHost, addOrder),
      el("label", { class: "field" }, [el("span", { text: "LIMIT" }), limit]),
      el("label", { class: "field" }, [el("span", { text: "OFFSET" }), offset]),
      errorLine,
    ]),
    buttons: [
      { label: "Cancel" },
      {
        label: "Build SQL",
        primary: true,
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: () => !selesai,
        onClick: async () => {
          const built = buildSpec({
            database: dbSel.value,
            table: tableSel.value,
            columns: columns.value,
            distinct: distinct.checked,
            filters: filters.map((f) => f.read()),
            joins: joins.map((j) => j.read()),
            order: orders.map((o) => o.read()),
            limit: limit.value,
            offset: offset.value,
          });
          if (built.error !== undefined) {
            // Isian yang belum lengkap disebut di dalam dialog; dialognya tetap
            // terbuka supaya yang kurang bisa langsung diperbaiki.
            errorLine.textContent = built.error;
            return;
          }
          errorLine.textContent = "";
          try {
            onSql(await api.buildQuery(built.spec));
          } catch (e) {
            errorLine.textContent = describeError(e);
            return;
          }
          selesai = true;
          return;
            },
    },
    ],
  });
}

export async function erdDialog(db: string) {
  try {
    const { tables, fks } = await api.erd(db);
    const semua = tables.map((t) => t.name).sort((a, b) => a.localeCompare(b));
    // Skema besar tidak terbaca kalau semuanya digambar sekaligus. Pilihan awal:
    // semua tabel kalau jumlahnya masih wajar, selain itu tabel pertama saja -
    // tetangganya ikut otomatis, jadi pengguna tetap melihat konteksnya.
    // Skema besar: mulai dari tabel yang paling banyak terhubung, bukan yang
    // pertama menurut abjad - diagram pertama harus memperlihatkan struktur.
    const awal = tabelAwal(tables, fks);
    const dipilihAwal = semua.length <= 20 ? semua : awal ? [awal] : [];
    const dipilih = new Set<string>(dipilihAwal);

    const tombol = (teks: string, judul: string, aksi: () => void) => {
      const b = el("button", { text: teks }) as HTMLButtonElement;
      b.title = judul;
      b.onclick = aksi;
      return b;
    };
    const daftar = el("div", { class: "erd-picker" });
    const kotak = new Map<string, HTMLInputElement>();
    for (const nama of semua) {
      const cb = el("input", { type: "checkbox", value: nama }) as HTMLInputElement;
      cb.checked = dipilih.has(nama);
      cb.onchange = () => {
        if (cb.checked) dipilih.add(nama);
        else dipilih.delete(nama);
        gambar();
      };
      kotak.set(nama, cb);
      daftar.append(el("label", { class: "erd-pick" }, [cb, el("span", { text: nama })]));
    }

    const wrap = el("div", { class: "erd-wrap" });
    const info = el("p", { class: "hint" });
    const catatan = el("div", {});
    let skala = 1;
    let geserX = 0;
    let geserY = 0;
    let svgSekarang: SVGSVGElement | null = null;

    const terapkan = () => {
      if (!svgSekarang) return;
      svgSekarang.style.transform = `translate(${geserX}px, ${geserY}px) scale(${skala})`;
      svgSekarang.style.transformOrigin = "0 0";
    };
    const zoom = (arah: 1 | -1) => {
      skala = zoomBerikut(skala, arah);
      terapkan();
    };

    // Geser dengan menyeret kanvas, perbesar dengan roda atau tombol. Diagram
    // yang hanya bisa dilihat tidak bisa dipakai untuk skema besar.
    let menyeret = false;
    let awalX = 0;
    let awalY = 0;
    wrap.addEventListener("pointerdown", (e) => {
      menyeret = true;
      awalX = e.clientX - geserX;
      awalY = e.clientY - geserY;
      wrap.setPointerCapture(e.pointerId);
    });
    wrap.addEventListener("pointermove", (e) => {
      if (!menyeret) return;
      geserX = e.clientX - awalX;
      geserY = e.clientY - awalY;
      terapkan();
    });
    wrap.addEventListener("pointerup", (e) => {
      menyeret = false;
      wrap.releasePointerCapture(e.pointerId);
    });
    wrap.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        zoom(e.deltaY < 0 ? 1 : -1);
      },
      { passive: false },
    );

    const gambar = () => {
      const { tampil, dipotong } = pilihTetangga(tables, fks, [...dipilih]);
      const subset = tables.filter((t) => tampil.includes(t.name));
      const { nodes, edges, external } = layoutErd(subset, fks);
      const svg = renderErdSvg(nodes, edges);
      svgSekarang = svg;
      wrap.replaceChildren(svg);
      terapkan();
      catatan.replaceChildren();
      if (external.length) {
        catatan.append(el("p", { class: "erd-note", text: externalRelationNote(external) }));
      }
      info.textContent =
        `${dipilih.size} of ${semua.length} tables picked; ${nodes.length} drawn ` +
        `(picked tables plus their foreign-key neighbours), ${edges.length} relations` +
        (external.length ? `, ${external.length} outside` : "") +
        (dipotong > 0
          ? `. ${dipotong} more neighbour(s) are not shown; pick a table to see them.`
          : ".");
    };

    const body = el("div", {}, [
      catatan,
      el("div", { class: "erd-tools" }, [
        tombol("＋", "Zoom in", () => zoom(1)),
        tombol("−", "Zoom out", () => zoom(-1)),
        tombol("Reset view", "Reset zoom and pan", () => {
          skala = 1;
          geserX = 0;
          geserY = 0;
          terapkan();
        }),
        tombol("Pick all", "Show every table in this database", () => {
          for (const nama of semua) {
            dipilih.add(nama);
            kotak.get(nama)!.checked = true;
          }
          gambar();
        }),
        tombol("Clear pick", "Show nothing until you pick a table", () => {
          dipilih.clear();
          for (const cb of kotak.values()) cb.checked = false;
          gambar();
        }),
      ]),
      el("details", { class: "erd-picker-box" }, [
        el("summary", { text: `Tables to show (${semua.length})` }),
        daftar,
      ]),
      info,
      wrap,
    ]);
    const legend = el("div", { class: "erd-legend" }, [
      el("span", { class: "erd-legend-item" }, [
        el("span", { class: "erd-legend-line" }),
        el("span", { text: "relation (column in the source table → column it references)" }),
      ]),
      el("span", { class: "erd-legend-item" }, [
        el("span", { class: "erd-legend-arrow", text: "→" }),
        el("span", { text: "the arrow points at the referenced table" }),
      ]),
      el("span", { class: "erd-legend-item" }, [el("span", { text: "PK = primary key, FK = foreign key" })]),
    ]);
    body.append(legend);
    gambar();

    modal({
      title: `ER diagram · ${db}`,
      body,
      wide: true,
      noAutofocus: true,
      buttons: [
        { label: "Close" },
        {
          label: "Save SVG",
          primary: true,
          // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
          keepOpen: true,
          onClick: async () => {
            if (!svgSekarang) return;
            try {
              const path = await api.pickSavePath("Save diagram as SVG", `${db}-erd.svg`);
              if (!path) return;
              const bytes = await api.writeTextFile(path, erdSvgText(svgSekarang));
              toast(`Diagram saved (${bytes} bytes).`);
            } catch (e) {
              errorModal("Failed to save the diagram", e);
            }
            return;
          },
        },
      ],
    });
  } catch (e) {
    errorModal("Failed to build diagram", e);
  }
}

export async function syncDialog(
  databases: DatabaseInfo[],
  connections: { id: string; name: string }[],
  sourceDb: string,
  // Disegarkan setelah sinkron berhasil: tanpa ini pohon objek tetap
  // menampilkan schema sebelum sinkron, dan pengguna mengira sinkronnya gagal.
  onDone?: () => void,
) {
  const src = el("select") as HTMLSelectElement;
  for (const d of databases) src.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
  src.value = sourceDb;
  const connSel = el("select") as HTMLSelectElement;
  connSel.append(el("option", { value: "", text: "this connection (other database)" }) as HTMLOptionElement);
  for (const c of connections) connSel.append(el("option", { value: c.id, text: `connection: ${c.name}` }) as HTMLOptionElement);
  const targetDb = el("input", { type: "text", placeholder: "target database" }) as HTMLInputElement;
  const out = el("pre", { class: "code" });
  out.textContent = "No comparison yet.";
  const summary = el("p", { class: "hint" });
  // Tombol "Run this script" tidak ada gunanya sebelum ada skrip; alasannya
  // tertulis tepat di atas baris tombol.
  const runNote = el("p", { class: "hint run-blocked" });
  runNote.textContent = "Run is off until you compare: there is no script to run yet.";
  let lastScript = "";
  let lastTargetConn: string | null = null;
  // Jalur ini berakhir dengan toast, bukan isi dialog: setelah berhasil dialog
  // ditutup supaya skrip yang sama tidak bisa dijalankan dua kali. Kalau gagal
  // atau dibatalkan, dialog tetap terbuka dengan pesannya.
  let skripDijalankan = false;

  const doCompare = async () => {
    out.textContent = "Comparing…";
    try {
      const conn = connSel.value || null;
      const diff: SchemaDiff = await api.compareSchema(src.value, targetDb.value.trim(), conn);
      const changed = diff.tables.filter(
        (t) =>
          t.only_in_source ||
          t.only_in_target ||
          t.column_changes.length ||
          t.index_changes.length ||
          t.fk_changes.length,
      );
      summary.textContent = `${changed.length} ${changed.length === 1 ? "table differs" : "tables differ"} out of ${diff.tables.length} ${diff.tables.length === 1 ? "table" : "tables"}.`;
      lastScript = await api.schemaSyncScript(src.value, targetDb.value.trim(), conn);
      lastTargetConn = conn;
      out.textContent = lastScript;
      if (lastScript.trim()) {
        runNote.textContent = "";
        runNote.style.display = "none";
      } else {
        runNote.textContent = "Run is off because the comparison produced no statements: the schemas already match.";
        runNote.style.display = "block";
      }
    } catch (e) {
      lastScript = "";
      out.textContent = String(e);
      runNote.textContent =
        "Run is off because the comparison did not produce a script. Fix the problem above, then compare again.";
      runNote.style.display = "block";
    }
  };

  modal({
    title: "Compare & sync schema",
    wide: true,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Source database" }), src]),
      el("label", { class: "field" }, [el("span", { text: "Target connection" }), connSel]),
      el("label", { class: "field" }, [el("span", { text: "Target database" }), targetDb]),
      summary,
      out,
      el("p", {
        class: "hint",
        text: "The script is always shown first; nothing runs automatically. Destructive changes (DROP TABLE, DROP COLUMN, TRUNCATE, MODIFY/CHANGE, NOT NULL without a default) are listed last with the reason each one is risky.",
      }),
      // Pengguna perlu tahu batas perbandingan ini, supaya "tidak ada beda"
      // tidak dibaca sebagai "semua sama".
      el("p", {
        class: "hint",
        text: "Compared: tables, columns (type, length, nullability, default, extra, comment, charset, collation), indexes, and foreign keys. Not compared: row data (use table data sync), triggers, views, procedures, functions and events, table options such as engine and AUTO_INCREMENT, CHECK constraints, and partitioning.",
      }),
      runNote,
    ]),
    buttons: [
      { label: "Close" },
      {
        // Skrip harus bisa dibawa keluar apa adanya: pengguna sering menjalankannya
        // di klien lain atau menyimpannya sebagai catatan perubahan. Yang disalin
        // adalah teks lengkap yang tampil, bukan ringkasan.
        label: "Copy script",
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: true,
        onClick: async () => {
          if (!lastScript.trim()) {
            toast("Compare first.", "err");
            return;
          }
          try {
            await navigator.clipboard.writeText(lastScript);
            toast("Script copied in full.");
          } catch (e) {
            errorModal("Could not copy the script", e);
          }
          return;
        },
      },
      // Compare mengisi hasil di dalam dialog ini; tanpa keepOpen dialognya
      // menutup sendiri dan seluruh jalur banding schema tidak bisa dipakai.
      // Handler mengembalikan promise-nya: modal harus menunggu sampai skrip terisi
      // sebelum menghitung ulang keadaan tombol "Run this script".
      { label: "Compare", keepOpen: true, onClick: () => doCompare() },
      {
        label: "Run this script",
        primary: true,
        keepOpen: () => !skripDijalankan,
        // Tidak ada skrip, tidak ada yang bisa dijalankan: tombolnya mati,
        // bukan hidup lalu hanya memberi pesan "Compare first.".
        disabled: () => !lastScript.trim(),
        onClick: async () => {
          if (!(await confirmDialog("Run data sync", lastScript, destructiveSql(lastScript), "Run sync"))) return;
          try {
            // Backend mengembalikan jumlah baris terpengaruh, bukan jumlah pernyataan.
            const n = await api.applySyncScript(lastScript, lastTargetConn);
            toast(n === 0 ? "Sync ran but changed no rows." : `Sync changed ${n} rows.`, n === 0 ? "err" : undefined);
            // Berhasil: dialog ditutup, sehingga skrip yang sama tidak bisa
            // dikirim ulang dengan menekan tombol ini lagi.
            skripDijalankan = true;
            onDone?.();
          } catch (e) {
            errorModal("Sync failed", e);
          }
          return;
        },
      },
    ],
  });
}

/**
 * Kalimat yang menyebut batas baca tercapai dan apa artinya bagi hasil.
 *
 * Tanpa ini hasil banding yang terpotong terbaca seperti hasil lengkap: baris
 * "hanya ada di sumber" bisa berarti "belum pernah dibaca di target", dan
 * pengguna akan menjalankan sinkron dari kesimpulan yang salah.
 */
export function dataSyncTruncationWarning(dd: DataDiff): string | null {
  if (!dd.truncated) return null;
  // Angka batas dipakai apa adanya dari backend, dan kalimatnya tidak menyuruh
  // pengguna mengubah batas: 20000 dipaku di kode dan tidak ada kendalinya di
  // dialog ini. Yang bisa dilakukan pengguna adalah membandingkan per bagian.
  const batas = dd.limit.toLocaleString("en-US");
  return (
    `This comparison read only the first ${batas} rows on each side, so the list below is incomplete. ` +
    `Rows past that point were never compared: something listed as only in the source may already exist in the target. ` +
    `The script leaves out any change that depends on those unread rows, so running it will not make the two tables match. ` +
    `If you need a complete result, compare the table in smaller pieces.`
  );
}

/** Ringkasan hasil banding untuk dialog. Tidak ada kata yang tidak Inggris. */
export function dataSyncSummary(dd: DataDiff): string {
  return (
    `Rows compared: ${dd.rows_compared.toLocaleString("en-US")} (limit ${dd.limit.toLocaleString("en-US")} per side)\n` +
    `Only in source: ${dd.only_in_source.length}\n` +
    `Only in target: ${dd.only_in_target.length}\n` +
    `Different: ${dd.different.length}\n`
  );
}

export async function dataSyncDialog(
  table: string,
  db: string,
  connections: { id: string; name: string }[],
  // Disegarkan setelah sinkron berhasil: grid masih menampilkan baris lama kalau
  // tidak, jadi pengguna melihat data yang sudah berubah sebagai data baru.
  onDone?: () => void,
) {
  const connSel = el("select") as HTMLSelectElement;
  connSel.append(el("option", { value: "", text: "this connection" }) as HTMLOptionElement);
  for (const c of connections) connSel.append(el("option", { value: c.id, text: c.name }) as HTMLOptionElement);
  const targetDb = el("input", { type: "text", value: db }) as HTMLInputElement;
  const out = el("pre", { class: "code" });
  out.textContent = "Compare first.";
  const warnBox = el("p", { class: "notice-warn data-sync-warning" });
  warnBox.style.display = "none";
  // Kalimat "tabel ini tidak punya kunci" hanya boleh muncul kalau backend
  // memang menolak karena itu. Kalimat yang tampil tanpa syarat memberi tahu
  // pengguna hal yang salah tentang tabelnya sendiri.
  const noKeyBox = el("p", { class: "notice-warn data-sync-nokey" });
  noKeyBox.style.display = "none";
  // Sejak awal tombol Run mati (belum ada skrip), jadi alasannya pun tampil
  // sejak awal, bukan baru setelah Compare ditekan.
  const runNote = el("p", { class: "hint run-blocked" });
  runNote.textContent = "Run is off until you compare: there is no script to run yet.";
  runNote.style.display = "block";
  let script = "";
  let truncated = false;
  let warning: string | null = null;
  let runBtn: HTMLButtonElement | null = null;
  let targetConn: string | null = null;
  // Sama seperti jalur schema: hasilnya toast, bukan isi dialog, jadi dialog
  // ditutup setelah berhasil. Untuk data ini bukan cacat tampilan - INSERT yang
  // dikirim dua kali berarti baris ganda di database pengguna.
  let dataDijalankan = false;
  modal({
    title: `Sync table data ${table}`,
    wide: true,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Target connection" }), connSel]),
      el("label", { class: "field" }, [el("span", { text: "Target database" }), targetDb]),
      warnBox,
      noKeyBox,
      out,
      el("p", { class: "hint", text: "The script is shown first. Nothing runs until you confirm." }),
      // Alasan tombol Run mati, tepat di atas baris tombol.
      runNote,
    ]),
    buttons: [
      { label: "Close" },
      {
        label: "Compare",
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: true,
        onClick: async () => {
          try {
            targetConn = connSel.value || null;
            // Tabel tanpa primary/unique key tidak dibandingkan sama sekali:
            // barisnya tidak bisa dipasangkan, jadi memanggil server hanya untuk
            // menerima penolakan adalah pekerjaan yang sia-sia.
            const kunci = await api.keyColumns(db, table);
            if (kunci.length === 0) {
              script = "";
              truncated = false;
              warning = null;
              warnBox.textContent = "";
              warnBox.style.display = "none";
              noKeyBox.textContent =
                "⚠ This table has no primary or unique key, so its rows cannot be matched. Nothing was compared and nothing can be run. " +
                "Add a primary or unique key, then compare again.";
              noKeyBox.style.display = "block";
              out.textContent = "Not compared: the table has no primary/unique key.";
              runNote.textContent =
                "Run is off because this comparison produced no statements to run.";
              runNote.style.display = "block";
              if (runBtn) runBtn.textContent = "Run";
              return;
            }
            const dd = await api.compareData(table, db, targetDb.value.trim(), targetConn, 20000);
            script = dd.script;
            noKeyBox.textContent = "";
            noKeyBox.style.display = "none";
            truncated = dd.truncated;
            warning = dataSyncTruncationWarning(dd);
            if (warning) {
              // Peringatan tampil di dialog, bukan hanya di teks hasil: ia
              // mengubah arti seluruh daftar di bawahnya.
              warnBox.textContent = `⚠ ${warning}`;
              warnBox.style.display = "block";
            } else {
              warnBox.textContent = "";
              warnBox.style.display = "none";
            }
            out.textContent =
              dataSyncSummary(dd) + (warning ? "\n(see warning above)\n" : "") + `\n${dd.script}`;
            // Tombol aksi utama harus menyebut apa yang sebenarnya dijalankan.
            if (runBtn) runBtn.textContent = truncated ? "Run partial sync" : "Run";
            if (script.trim()) {
              runNote.textContent = "";
              runNote.style.display = "none";
            } else {
              runNote.textContent =
                "Run is off because this comparison produced no statements to run: the rows already match.";
              runNote.style.display = "block";
            }
          } catch (e) {
            const pesan = String(e);
            out.textContent = pesan;
            // Penolakan karena tidak ada kunci dijawab dengan kalimat sendiri;
            // kegagalan lain (koneksi, izin) tidak boleh meminjam kalimat itu.
            if (pesan.toLowerCase().includes("primary/unique key")) {
              noKeyBox.textContent =
                "⚠ This table has no primary or unique key, so its rows cannot be matched and nothing was compared. " +
                "Add a primary or unique key, then compare again.";
              noKeyBox.style.display = "block";
            } else {
              noKeyBox.textContent = "";
              noKeyBox.style.display = "none";
            }
            script = "";
            truncated = false;
            warning = null;
            warnBox.textContent = "";
            warnBox.style.display = "none";
            if (runBtn) runBtn.textContent = "Run";
            runNote.textContent =
              "Run is off because the comparison did not produce a script. Fix the problem above, then compare again.";
            runNote.style.display = "block";
          }
          return;
        },
      },
      {
        label: "Run",
        primary: true,
        keepOpen: () => !dataDijalankan,
        // Tidak ada pernyataan, tidak ada yang bisa dijalankan: tombol mati,
        // dan alasannya tertulis di atasnya.
        disabled: () => !script.trim(),
        ref: (btn) => {
          runBtn = btn;
        },
        onClick: async () => {
          if (!script.trim()) {
            toast("Compare first.", "err");
            return;
          }
          // Hasil terpotong tidak boleh dijalankan tanpa pengguna melihat
          // kalimatnya sekali lagi, dan peringatan itu tampil terpisah di atas
          // blok SQL - bukan sebagai baris pertama di dalamnya.
          const title = truncated ? "Run partial data sync" : "Run data sync";
          if (
            !(await confirmDialog(
              title,
              script,
              destructiveSql(script),
              truncated ? "Run partial sync" : "Run sync",
              warning ?? undefined,
            ))
          )
            return;
          try {
            const affected = await api.applySyncScript(script, targetConn);
            // Backend mengembalikan jumlah baris terpengaruh; nol baris bukan
            // "berhasil menyinkronkan".
            toast(
              affected === 0
                ? "Data sync ran but changed no rows."
                : `Data sync changed ${affected} rows.`,
              affected === 0 ? "err" : undefined,
            );
            // Berhasil: dialog ditutup supaya pernyataan yang sama tidak bisa
            // dikirim ulang.
            dataDijalankan = true;
            onDone?.();
          } catch (e) {
            errorModal("Data sync failed", e);
          }
          return;
        },
      },
    ],
  });
}

export async function scheduleDialog(connections: { id: string; name: string }[], db: string) {
  const host = el("div", { class: "rows" });
  const load = async () => {
    host.innerHTML = "";
    try {
      const jobs = await api.listJobs();
      if (!jobs.length) host.append(el("p", { class: "hint", text: "No backup schedules yet." }));
      for (const j of jobs) {
        const r = el("div", { class: "drow" });
        r.append(
          el("strong", { text: j.name }),
          el("span", { class: "hint", text: `${j.connection_name || j.connection_id} · ${j.database} · every ${j.every_minutes} min · keep ${j.keep}` }),
          el("span", {
            class: "hint",
            text: j.last_run
              ? `last try ${j.last_run} (${j.last_result ?? "-"}); last success ${j.last_success ?? "never"}`
              : "never",
          }),
        );
        if (j.folder_approved === false) {
          // Job lama: foldernya belum pernah disetujui lewat dialog di versi ini,
          // jadi jadwalnya ditahan backend sampai pengguna memilihnya lagi.
          r.append(
            el("span", {
              class: "hint",
              text: "Folder needs to be picked again before this schedule runs.",
            }),
          );
        }
        const run = el("button", { text: "Run" });
        run.onclick = async () => {
          try {
            toast(await api.runJobNow(j.id));
            void load();
          } catch (e) {
            errorModal("Scheduled backup failed", e);
          }
        };
        const del = el("button", { class: "icon", text: "🗑" });
        del.onclick = async () => {
          await api.deleteJob(j.id);
          void load();
        };
        r.append(run, del);
        host.append(r);
      }
    } catch (e) {
      host.append(el("p", { class: "danger", text: String(e) }));
    }
  };
  void load();

  const addJob = async () => {
    if (!connections.length) {
      toast("Save the connection first.", "err");
      return;
    }
    const connSel = el("select") as HTMLSelectElement;
    for (const c of connections) connSel.append(el("option", { value: c.id, text: c.name }) as HTMLOptionElement);
    const name = el("input", { type: "text", value: `backup ${db}` }) as HTMLInputElement;
    const database = el("input", { type: "text", value: db }) as HTMLInputElement;
    const every = el("input", { type: "number", value: "1440" }) as HTMLInputElement;
    // Berkas backup yang disimpan sesudah backup berhasil. 0 tidak masuk akal
    // (pengguna kehilangan semua salinan lama) dan ditolak backend.
    const keep = el("input", { type: "number", value: "7", min: "1", max: "365" }) as HTMLInputElement;
    const dir = el("input", { type: "text", placeholder: "target folder" }) as HTMLInputElement;
  // Flag untuk tombol yang hanya tetap terbuka kalau aksinya gagal.
  let selesai = false;
    modal({
      title: "New backup schedule",
      body: el("div", { class: "form" }, [
        el("label", { class: "field" }, [el("span", { text: "Name" }), name]),
        el("label", { class: "field" }, [el("span", { text: "Connection" }), connSel]),
        el("label", { class: "field" }, [el("span", { text: "Database" }), database]),
        el("label", { class: "field" }, [el("span", { text: "Every (minutes)" }), every]),
        el("label", { class: "field" }, [el("span", { text: "Keep files" }), keep]),
        el("label", { class: "field" }, [el("span", { text: "Folder" }), dir]),
      ]),
      buttons: [
        { label: "Cancel" },
        {
          label: "Choose folder",
          // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
          keepOpen: true,
          onClick: async () => {
            // Folder hasil dialog dipakai apa adanya: backend memeriksa folder ini
            // terhadap daftar path yang disetujui. Pembatalan dialog tidak
            // mengosongkan folder yang sudah ada (lihat applyPickedFolder).
            const p = await api.pickFolder("Choose the backup folder");
            dir.value = applyPickedFolder(dir.value, p);
            return;
          },
        },
        {
          label: "Save",
          primary: true,
          // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
          keepOpen: () => !selesai,
          onClick: async () => {
            const job: BackupJob = {
              id: "",
              name: name.value.trim() || "backup",
              connection_id: connSel.value,
              connection_name: connSel.options[connSel.selectedIndex].text,
              database: database.value.trim(),
              output_dir: dir.value.trim(),
              every_minutes: Number(every.value) || 1440,
              keep: Number(keep.value) || 7,
              enabled: true,
              include_data: true,
              last_run: null,
              last_result: null,
              last_success: null,
            };
            try {
              await api.saveJob(job);
              toast("Schedule saved.");
              void load();
            } catch (e) {
              errorModal("Failed to save schedule", e);
              return;
            }
              selesai = true;
            },
            },
      ],
    });
  };

  modal({
    title: "Scheduled backups",
    wide: true,
    body: host,
    buttons: [{ label: "Close" }, // Formulir jadwal tampil di atas daftar ini; daftarnya harus tetap ada
      // setelah formulir ditutup (dulu daftar ikut menutup dan tidak kembali).
      { label: "＋ Schedule", keepOpen: true,
        onClick: addJob }],
  });
}
