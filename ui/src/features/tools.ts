// Alat tahap 2 & 3: EXPLAIN/profiler, query builder, ER diagram, sinkronisasi, backup terjadwal.
import { applyPickedFolder } from "../backup-folder";
import { api, type BackupJob, type DatabaseInfo, type QuerySpec, type SchemaDiff } from "../api";
import { confirmDialog, describeError, el, errorModal, modal, toast } from "../dialogs";
import { destructiveSql, needsConfirmation } from "../lib";
import { erdSvgText, externalRelationNote, layoutErd, renderErdSvg } from "../erd";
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
      { label: "EXPLAIN", onClick: () => void load("explain") },
      { label: "ANALYZE", onClick: () => void load("analyze") },
      { label: "Measure time", primary: true, onClick: () => void load("profile") },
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
            return false;
          }
          errorLine.textContent = "";
          try {
            onSql(await api.buildQuery(built.spec));
          } catch (e) {
            errorLine.textContent = describeError(e);
            return false;
          }
          return true;
        },
      },
    ],
  });
}

export async function erdDialog(db: string) {
  try {
    const { tables, fks } = await api.erd(db);
    const { nodes, edges, external } = layoutErd(tables, fks);
    const svg = renderErdSvg(nodes, edges);
    const wrap = el("div", { class: "erd-wrap" });
    wrap.append(svg);
    const body = el("div", {}, [wrap]);
    if (external.length) {
      // Relasi ke tabel di database lain tidak bisa digambar karena tabelnya
      // tidak ada di kanvas; menyembunyikannya membuat diagram tampak lengkap
      // padahal tidak. Kalimatnya jujur: menyebut nama tabelnya, dan tidak
      // mengaku ada daftar di layar.
      body.prepend(el("p", { class: "erd-note", text: externalRelationNote(external) }));
    }
    // Legenda: kanvas tanpa keterangan membuat panah dan garis harus ditebak.
    const legend = el("div", { class: "erd-legend" }, [
      el("span", { class: "erd-legend-item" }, [
        el("span", { class: "erd-legend-line" }),
        // Tidak menyebut posisi tabel: pada rute belok tabel sumber bisa berada
        // di kanan atau di bawah tabel tujuan.
        el("span", { text: "relation (column in the source table → column it references)" }),
      ]),
      el("span", { class: "erd-legend-item" }, [
        el("span", { class: "erd-legend-arrow", text: "→" }),
        el("span", { text: "the arrow points at the referenced table" }),
      ]),
    ]);
    body.append(legend);
    modal({
      title:
        `ER diagram · ${db} (${nodes.length} tables, ${edges.length} relations` +
        (external.length ? `, ${external.length} outside)` : ")"),
      body,
      wide: true,
      // Diagram bukan formulir: fokus tidak ditarik ke tombol Save SVG.
      noAutofocus: true,
      buttons: [
        { label: "Close" },
        {
          label: "Save SVG",
          primary: true,
          onClick: async () => {
            try {
              const path = await api.pickSavePath("Save diagram as SVG", `${db}-erd.svg`);
              if (!path) return false;
              const bytes = await api.writeTextFile(path, erdSvgText(svg));
              toast(`Diagram saved (${bytes} bytes).`);
            } catch (e) {
              errorModal("Failed to save the diagram", e);
            }
            return false;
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
  let lastScript = "";
  let lastTargetConn: string | null = null;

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
      summary.textContent = `${changed.length} tables differ out of ${diff.tables.length} tables.`;
      lastScript = await api.schemaSyncScript(src.value, targetDb.value.trim(), conn);
      lastTargetConn = conn;
      out.textContent = lastScript;
    } catch (e) {
      out.textContent = String(e);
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
    ]),
    buttons: [
      { label: "Close" },
      {
        // Skrip harus bisa dibawa keluar apa adanya: pengguna sering menjalankannya
        // di klien lain atau menyimpannya sebagai catatan perubahan. Yang disalin
        // adalah teks lengkap yang tampil, bukan ringkasan.
        label: "Copy script",
        onClick: async () => {
          if (!lastScript.trim()) {
            toast("Compare first.", "err");
            return false;
          }
          try {
            await navigator.clipboard.writeText(lastScript);
            toast("Script copied in full.");
          } catch (e) {
            errorModal("Could not copy the script", e);
          }
          return false;
        },
      },
      { label: "Compare", onClick: () => void doCompare() },
      {
        label: "Run this script",
        primary: true,
        onClick: async () => {
          if (!lastScript.trim()) {
            toast("Compare first.", "err");
            return false;
          }
          if (!(await confirmDialog("Run data sync", lastScript, destructiveSql(lastScript), "Run sync"))) return false;
          try {
            // Backend mengembalikan jumlah baris terpengaruh, bukan jumlah pernyataan.
            const n = await api.applySyncScript(lastScript, lastTargetConn);
            toast(n === 0 ? "Sync ran but changed no rows." : `Sync changed ${n} rows.`, n === 0 ? "err" : undefined);
          } catch (e) {
            errorModal("Sync failed", e);
          }
          return true;
        },
      },
    ],
  });
}

export async function dataSyncDialog(table: string, db: string, connections: { id: string; name: string }[]) {
  const connSel = el("select") as HTMLSelectElement;
  connSel.append(el("option", { value: "", text: "this connection" }) as HTMLOptionElement);
  for (const c of connections) connSel.append(el("option", { value: c.id, text: c.name }) as HTMLOptionElement);
  const targetDb = el("input", { type: "text", value: db }) as HTMLInputElement;
  const out = el("pre", { class: "code" });
  out.textContent = "Compare first.";
  let script = "";
  let targetConn: string | null = null;
  modal({
    title: `Sync table data ${table}`,
    wide: true,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Target connection" }), connSel]),
      el("label", { class: "field" }, [el("span", { text: "Target database" }), targetDb]),
      out,
      el("p", { class: "hint", text: "The table needs a primary/unique key. The script is shown first." }),
    ]),
    buttons: [
      { label: "Close" },
      {
        label: "Compare",
        onClick: async () => {
          try {
            targetConn = connSel.value || null;
            const dd = await api.compareData(table, db, targetDb.value.trim(), targetConn, 20000);
            script = dd.script;
            out.textContent =
              `Rows compared: ${dd.rows_compared}\n` +
              `Only in source: ${dd.only_in_source.length}\n` +
              `Only in target: ${dd.only_in_target.length}\n` +
              `Berbeda: ${dd.different.length}\n` +
              (dd.truncated ? "(result truncated)\n" : "") +
              `\n${dd.script}`;
          } catch (e) {
            out.textContent = String(e);
          }
          return false;
        },
      },
      {
        label: "Run",
        primary: true,
        onClick: async () => {
          if (!script.trim()) {
            toast("Compare first.", "err");
            return false;
          }
          if (!(await confirmDialog("Run data sync", script, destructiveSql(script), "Run sync"))) return false;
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
          } catch (e) {
            errorModal("Data sync failed", e);
          }
          return true;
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
          onClick: async () => {
            // Folder hasil dialog dipakai apa adanya: backend memeriksa folder ini
            // terhadap daftar path yang disetujui. Pembatalan dialog tidak
            // mengosongkan folder yang sudah ada (lihat applyPickedFolder).
            const p = await api.pickFolder("Choose the backup folder");
            dir.value = applyPickedFolder(dir.value, p);
            return false;
          },
        },
        {
          label: "Save",
          primary: true,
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
              return false;
            }
          },
        },
      ],
    });
  };

  modal({
    title: "Scheduled backups",
    wide: true,
    body: host,
    buttons: [{ label: "Close" }, { label: "＋ Schedule", onClick: addJob }],
  });
}
