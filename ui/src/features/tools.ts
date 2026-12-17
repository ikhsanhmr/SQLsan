// Alat tahap 2 & 3: EXPLAIN/profiler, query builder, ER diagram, sinkronisasi, backup terjadwal.
import { save } from "@tauri-apps/plugin-dialog";
import { api, type BackupJob, type DatabaseInfo, type QuerySpec, type SchemaDiff } from "../api";
import { confirmDialog, el, errorModal, modal, toast } from "../dialogs";
import { buildErd, erdSize } from "../lib";

export async function explainDialog(sql: string) {
  const pre = el("pre", { class: "code" });
  pre.textContent = "Memuat…";
  const timing = el("p", { class: "hint" });
  const load = async (mode: "explain" | "analyze" | "profile") => {
    pre.textContent = "Memuat…";
    try {
      if (mode === "profile") {
        const { timing: t } = await api.profile(sql, 5000);
        timing.textContent = `Baris pertama ${t.first_row_ms} ms · total ${t.total_ms} ms · ${t.rows} baris`;
        pre.textContent = (await api.explain(sql)).body;
      } else {
        const r = mode === "explain" ? await api.explain(sql) : await api.analyze(sql);
        pre.textContent = r.body;
        timing.textContent = mode === "explain" ? "EXPLAIN FORMAT=JSON" : "EXPLAIN ANALYZE";
      }
    } catch (e) {
      pre.textContent = String(e);
    }
  };
  void load("explain");
  modal({
    title: "EXPLAIN & profiler",
    wide: true,
    body: el("div", {}, [timing, pre]),
    buttons: [
      { label: "Tutup" },
      { label: "EXPLAIN", onClick: () => void load("explain") },
      { label: "ANALYZE", onClick: () => void load("analyze") },
      { label: "Ukur waktu", primary: true, onClick: () => void load("profile") },
    ],
  });
}

export function builderDialog(databases: DatabaseInfo[], db: string, onSql: (sql: string) => void) {
  const dbSel = el("select") as HTMLSelectElement;
  for (const d of databases) dbSel.append(el("option", { value: d.name, text: d.name }) as HTMLOptionElement);
  dbSel.value = db;
  const table = el("input", { type: "text", placeholder: "nama tabel" }) as HTMLInputElement;
  const columns = el("input", { type: "text", placeholder: "kolom1,kolom2 (kosong = *)" }) as HTMLInputElement;
  const filterCol = el("input", { type: "text", placeholder: "kolom filter" }) as HTMLInputElement;
  const filterOp = el("select") as HTMLSelectElement;
  for (const [v, l] of [
    ["eq", "sama dengan"], ["ne", "tidak sama"], ["gt", "lebih besar"], ["gte", ">="],
    ["lt", "<"], ["lte", "<="], ["like", "mengandung"], ["in", "salah satu"],
    ["is_null", "NULL"], ["is_not_null", "tidak NULL"],
  ]) filterOp.append(el("option", { value: v, text: l }) as HTMLOptionElement);
  const filterVal = el("input", { type: "text", placeholder: "nilai" }) as HTMLInputElement;
  const raw = el("input", { type: "checkbox" }) as HTMLInputElement;
  const order = el("input", { type: "text", placeholder: "urutkan kolom" }) as HTMLInputElement;
  const desc = el("input", { type: "checkbox" }) as HTMLInputElement;
  const limit = el("input", { type: "number", value: "100" }) as HTMLInputElement;
  modal({
    title: "Query builder",
    wide: true,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Database" }), dbSel]),
      el("label", { class: "field" }, [el("span", { text: "Tabel" }), table]),
      el("label", { class: "field" }, [el("span", { text: "Kolom" }), columns]),
      el("div", { class: "toolbar" }, [filterCol, filterOp, filterVal]),
      el("label", { class: "check" }, [raw, el("span", { text: "Nilai mentah (angka/fungsi)" })]),
      el("label", { class: "field" }, [el("span", { text: "Urutkan" }), order]),
      el("label", { class: "check" }, [desc, el("span", { text: "Menurun" })]),
      el("label", { class: "field" }, [el("span", { text: "LIMIT" }), limit]),
    ]),
    buttons: [
      { label: "Batal" },
      {
        label: "Buat SQL",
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
            errorModal("Gagal membuat SQL", e);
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
    modal({ title: `Diagram ER · ${db} (${nodes.length} tabel, ${edges.length} relasi)`, body: wrap, wide: true });
  } catch (e) {
    errorModal("Gagal membuat diagram", e);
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
  connSel.append(el("option", { value: "", text: "koneksi ini (database lain)" }) as HTMLOptionElement);
  for (const c of connections) connSel.append(el("option", { value: c.id, text: `koneksi: ${c.name}` }) as HTMLOptionElement);
  const targetDb = el("input", { type: "text", placeholder: "database target" }) as HTMLInputElement;
  const out = el("pre", { class: "code" });
  out.textContent = "Belum ada perbandingan.";
  const summary = el("p", { class: "hint" });
  let lastScript = "";
  let lastTargetConn: string | null = null;

  const doCompare = async () => {
    out.textContent = "Membandingkan…";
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
      summary.textContent = `${changed.length} tabel berbeda dari ${diff.tables.length} tabel.`;
      lastScript = await api.schemaSyncScript(src.value, targetDb.value.trim(), conn);
      lastTargetConn = conn;
      out.textContent = lastScript;
    } catch (e) {
      out.textContent = String(e);
    }
  };

  modal({
    title: "Bandingkan & sinkronkan schema",
    wide: true,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Database sumber" }), src]),
      el("label", { class: "field" }, [el("span", { text: "Koneksi target" }), connSel]),
      el("label", { class: "field" }, [el("span", { text: "Database target" }), targetDb]),
      summary,
      out,
      el("p", { class: "hint", text: "Script selalu ditampilkan dulu; tidak ada yang dijalankan otomatis." }),
    ]),
    buttons: [
      { label: "Tutup" },
      { label: "Bandingkan", onClick: () => void doCompare() },
      {
        label: "Jalankan script ini",
        primary: true,
        onClick: async () => {
          if (!lastScript.trim()) {
            toast("Bandingkan dulu.", "err");
            return false;
          }
          if (!(await confirmDialog("Jalankan sinkronisasi", lastScript, true))) return false;
          try {
            const n = await api.applySyncScript(lastScript, lastTargetConn);
            toast(`${n} pernyataan dijalankan.`);
          } catch (e) {
            errorModal("Sinkronisasi gagal", e);
          }
          return true;
        },
      },
    ],
  });
}

export async function dataSyncDialog(table: string, db: string, connections: { id: string; name: string }[]) {
  const connSel = el("select") as HTMLSelectElement;
  connSel.append(el("option", { value: "", text: "koneksi ini" }) as HTMLOptionElement);
  for (const c of connections) connSel.append(el("option", { value: c.id, text: c.name }) as HTMLOptionElement);
  const targetDb = el("input", { type: "text", value: db }) as HTMLInputElement;
  const out = el("pre", { class: "code" });
  out.textContent = "Bandingkan dulu.";
  let script = "";
  let targetConn: string | null = null;
  modal({
    title: `Sinkronkan data tabel ${table}`,
    wide: true,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Koneksi target" }), connSel]),
      el("label", { class: "field" }, [el("span", { text: "Database target" }), targetDb]),
      out,
      el("p", { class: "hint", text: "Tabel harus punya primary/unique key. Script ditampilkan dulu." }),
    ]),
    buttons: [
      { label: "Tutup" },
      {
        label: "Bandingkan",
        onClick: async () => {
          try {
            targetConn = connSel.value || null;
            const dd = await api.compareData(table, db, targetDb.value.trim(), targetConn, 20000);
            script = dd.script;
            out.textContent =
              `Baris dibandingkan: ${dd.rows_compared}\n` +
              `Hanya di sumber: ${dd.only_in_source.length}\n` +
              `Hanya di target: ${dd.only_in_target.length}\n` +
              `Berbeda: ${dd.different.length}\n` +
              (dd.truncated ? "(hasil dipotong)\n" : "") +
              `\n${dd.script}`;
          } catch (e) {
            out.textContent = String(e);
          }
          return false;
        },
      },
      {
        label: "Jalankan",
        primary: true,
        onClick: async () => {
          if (!script.trim()) {
            toast("Bandingkan dulu.", "err");
            return false;
          }
          if (!(await confirmDialog("Jalankan sinkronisasi data", script, true))) return false;
          try {
            await api.applySyncScript(script, targetConn);
            toast("Sinkronisasi data dijalankan.");
          } catch (e) {
            errorModal("Sinkronisasi data gagal", e);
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
      if (!jobs.length) host.append(el("p", { class: "hint", text: "Belum ada jadwal backup." }));
      for (const j of jobs) {
        const r = el("div", { class: "drow" });
        r.append(
          el("strong", { text: j.name }),
          el("span", { class: "hint", text: `${j.connection_name || j.connection_id} · ${j.database} · tiap ${j.every_minutes} menit` }),
          el("span", { class: "hint", text: j.last_run ? `terakhir ${j.last_run} (${j.last_result ?? "-"})` : "belum pernah" }),
        );
        const run = el("button", { text: "Jalankan" });
        run.onclick = async () => {
          try {
            toast(await api.runJobNow(j.id));
            void load();
          } catch (e) {
            errorModal("Backup terjadwal gagal", e);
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
      toast("Simpan koneksi dulu.", "err");
      return;
    }
    const connSel = el("select") as HTMLSelectElement;
    for (const c of connections) connSel.append(el("option", { value: c.id, text: c.name }) as HTMLOptionElement);
    const name = el("input", { type: "text", value: `backup ${db}` }) as HTMLInputElement;
    const database = el("input", { type: "text", value: db }) as HTMLInputElement;
    const every = el("input", { type: "number", value: "1440" }) as HTMLInputElement;
    const dir = el("input", { type: "text", placeholder: "folder tujuan" }) as HTMLInputElement;
    modal({
      title: "Jadwal backup baru",
      body: el("div", { class: "form" }, [
        el("label", { class: "field" }, [el("span", { text: "Nama" }), name]),
        el("label", { class: "field" }, [el("span", { text: "Koneksi" }), connSel]),
        el("label", { class: "field" }, [el("span", { text: "Database" }), database]),
        el("label", { class: "field" }, [el("span", { text: "Setiap (menit)" }), every]),
        el("label", { class: "field" }, [el("span", { text: "Folder" }), dir]),
      ]),
      buttons: [
        { label: "Batal" },
        {
          label: "Pilih folder",
          onClick: async () => {
            const p = await save({ defaultPath: "backup.sql" });
            if (typeof p === "string") dir.value = p.replace(/[\\/][^\\/]*$/, "");
            return false;
          },
        },
        {
          label: "Simpan",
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
              toast("Jadwal disimpan.");
              void load();
            } catch (e) {
              errorModal("Gagal menyimpan jadwal", e);
              return false;
            }
          },
        },
      ],
    });
  };

  modal({
    title: "Backup terjadwal",
    wide: true,
    body: host,
    buttons: [{ label: "Tutup" }, { label: "＋ Jadwal", onClick: addJob }],
  });
}
