// Alat tahap 2 & 3: EXPLAIN/profiler, query builder, ER diagram, sinkronisasi, backup terjadwal.
import { applyPickedFolder } from "../backup-folder";
import { api, type BackupJob, type DatabaseInfo, type QuerySpec, type SchemaDiff } from "../api";
import { confirmDialog, describeError, el, errorModal, modal, toast } from "../dialogs";
import { buildErd, destructiveSql, erdSize, needsConfirmation } from "../lib";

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
  const table = el("input", { type: "text", placeholder: "table name" }) as HTMLInputElement;
  const columns = el("input", { type: "text", placeholder: "col1,col2 (empty = *)" }) as HTMLInputElement;
  const filterCol = el("input", { type: "text", placeholder: "filter column" }) as HTMLInputElement;
  const filterOp = el("select") as HTMLSelectElement;
  for (const [v, l] of [
    ["eq", "equals"], ["ne", "not equal"], ["gt", "greater than"], ["gte", ">="],
    ["lt", "<"], ["lte", "<="], ["like", "contains"], ["in", "one of"],
    ["is_null", "NULL"], ["is_not_null", "not NULL"],
  ]) filterOp.append(el("option", { value: v, text: l }) as HTMLOptionElement);
  const filterVal = el("input", { type: "text", placeholder: "value" }) as HTMLInputElement;
  const raw = el("input", { type: "checkbox" }) as HTMLInputElement;
  const order = el("input", { type: "text", placeholder: "order by column" }) as HTMLInputElement;
  const desc = el("input", { type: "checkbox" }) as HTMLInputElement;
  const limit = el("input", { type: "number", value: "100" }) as HTMLInputElement;
  modal({
    title: "Query builder",
    wide: true,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Database" }), dbSel]),
      el("label", { class: "field" }, [el("span", { text: "Table" }), table]),
      el("label", { class: "field" }, [el("span", { text: "Columns" }), columns]),
      el("div", { class: "toolbar" }, [filterCol, filterOp, filterVal]),
      el("label", { class: "check" }, [raw, el("span", { text: "Raw value (number/function)" })]),
      el("label", { class: "field" }, [el("span", { text: "Order by" }), order]),
      el("label", { class: "check" }, [desc, el("span", { text: "Descending" })]),
      el("label", { class: "field" }, [el("span", { text: "LIMIT" }), limit]),
    ]),
    buttons: [
      { label: "Cancel" },
      {
        label: "Build SQL",
        primary: true,
        onClick: async () => {
          const spec: QuerySpec = {
            database: dbSel.value,
            table: table.value.trim(),
            columns: columns.value.split(",").map((s) => s.trim()).filter(Boolean),
            distinct: false,
            filters: filterCol.value.trim()
              ? [{ column: filterCol.value.trim(), op: filterOp.value, value: filterVal.value, value2: "", raw: raw.checked }]
              : [],
            joins: [],
            order: order.value.trim() ? [{ column: order.value.trim(), descending: desc.checked }] : [],
            limit: Number(limit.value) || null,
            offset: null,
          };
          try {
            onSql(await api.buildQuery(spec));
          } catch (e) {
            errorModal("Failed to build SQL", e);
          }
        },
      },
    ],
  });
}

export async function erdDialog(db: string) {
  try {
    const { tables, fks } = await api.erd(db);
    const { nodes, edges } = buildErd(tables, fks);
    const size = erdSize(nodes);
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", String(size.width));
    svg.setAttribute("height", String(size.height));
    svg.setAttribute("class", "erd");
    const pos = new Map(nodes.map((n) => [n.name, n]));
    for (const e of edges) {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) continue;
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", String(a.x + 100));
      line.setAttribute("y1", String(a.y + 30));
      line.setAttribute("x2", String(b.x + 100));
      line.setAttribute("y2", String(b.y + 30));
      line.setAttribute("class", "erd-edge");
      svg.append(line);
    }
    for (const n of nodes) {
      const g = document.createElementNS(ns, "g");
      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("x", String(n.x));
      rect.setAttribute("y", String(n.y));
      rect.setAttribute("width", "200");
      rect.setAttribute("height", String(40 + Math.min(6, n.columns.length) * 16));
      rect.setAttribute("rx", "6");
      rect.setAttribute("class", "erd-node");
      const title = document.createElementNS(ns, "text");
      title.setAttribute("x", String(n.x + 10));
      title.setAttribute("y", String(n.y + 20));
      title.setAttribute("class", "erd-title");
      title.textContent = n.name;
      g.append(rect, title);
      n.columns.slice(0, 6).forEach((c, i) => {
        const t = document.createElementNS(ns, "text");
        t.setAttribute("x", String(n.x + 10));
        t.setAttribute("y", String(n.y + 40 + i * 16));
        t.setAttribute("class", "erd-col");
        t.textContent = c;
        g.append(t);
      });
      svg.append(g);
    }
    const wrap = el("div", { class: "erd-wrap" });
    wrap.append(svg);
    modal({ title: `ER diagram · ${db} (${nodes.length} tables, ${edges.length} relations)`, body: wrap, wide: true });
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
      el("p", { class: "hint", text: "The script is always shown first; nothing runs automatically." }),
    ]),
    buttons: [
      { label: "Close" },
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
          el("span", { class: "hint", text: `${j.connection_name || j.connection_id} · ${j.database} · every ${j.every_minutes} min` }),
          el("span", { class: "hint", text: j.last_run ? `last ${j.last_run} (${j.last_result ?? "-"})` : "never" }),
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
    const dir = el("input", { type: "text", placeholder: "target folder" }) as HTMLInputElement;
    modal({
      title: "New backup schedule",
      body: el("div", { class: "form" }, [
        el("label", { class: "field" }, [el("span", { text: "Name" }), name]),
        el("label", { class: "field" }, [el("span", { text: "Connection" }), connSel]),
        el("label", { class: "field" }, [el("span", { text: "Database" }), database]),
        el("label", { class: "field" }, [el("span", { text: "Every (minutes)" }), every]),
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
              enabled: true,
              include_data: true,
              last_run: null,
              last_result: null,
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
