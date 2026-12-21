// Desain tabel visual: kolom, index, foreign key + pratinjau ALTER TABLE.
import { api, type TableDesign } from "../api";
import { confirmDialog, el, errorModal, modal, promptDialog, toast } from "../dialogs";
import { destructiveSql } from "../lib";

const row = (cells: (HTMLElement | string)[]) => el("div", { class: "drow" }, cells);

function textInput(value: string, placeholder = ""): HTMLInputElement {
  const i = el("input", { type: "text", value }) as HTMLInputElement;
  i.placeholder = placeholder;
  return i;
}

/** Aturan validasi desain tabel; dipakai sebelum pratinjau maupun penerapan. */
export function validateDesign(design: TableDesign): string[] {
  const problems: string[] = [];
  if (!design.name.trim()) problems.push("Table name is required.");
  if (!design.columns.length) problems.push("A table needs at least one column.");
  // Charset dan collation ditulis ke skrip, jadi harus berbentuk nama yang sah.
  const charset = (design.charset ?? "").trim();
  const collation = (design.collation ?? "").trim();
  if (!charset) problems.push("Table charset is required, for example utf8mb4.");
  if (!collation) problems.push("Table collation is required, for example utf8mb4_unicode_ci.");
  for (const [label, value] of [
    ["charset", charset],
    ["collation", collation],
  ]) {
    if (value && !/^[A-Za-z0-9_]+$/.test(value)) {
      problems.push(`Table ${label} may contain only letters, digits, and underscore: ${value}`);
    }
  }
  const seen = new Set<string>();
  for (const c of design.columns) {
    const name = c.name.trim();
    if (!name) problems.push("Every column needs a name.");
    else if (seen.has(name.toLowerCase())) problems.push(`Duplicate column name: ${name}.`);
    if (name) seen.add(name.toLowerCase());
    if (!c.data_type.trim()) problems.push(`Column ${name || "(unnamed)"} needs a data type.`);
  }
  for (const ix of design.indexes) {
    if (!ix.columns.length) problems.push(`Index ${ix.name || "(unnamed)"} needs at least one column.`);
    for (const col of ix.columns) {
      if (!seen.has(col.toLowerCase())) problems.push(`Index ${ix.name || "(unnamed)"} refers to unknown column ${col}.`);
    }
  }
  for (const fk of design.foreign_keys) {
    if (!fk.name.trim()) problems.push("Every foreign key needs a name.");
    if (!fk.columns.length) problems.push(`Foreign key ${fk.name || "(unnamed)"} needs at least one column.`);
    if (!fk.ref_table.trim()) problems.push(`Foreign key ${fk.name || "(unnamed)"} needs a referenced table.`);
    if (fk.ref_columns.length !== fk.columns.length) {
      problems.push(`Foreign key ${fk.name || "(unnamed)"} must map the same number of columns on both sides.`);
    }
  }
  return problems;
}

const blankColumn = (n: number): TableDesign["columns"][number] => ({
  name: `column_${n}`,
  data_type: "VARCHAR(100)",
  nullable: true,
  default: null,
  auto_increment: false,
  comment: "",
  charset: null,
  collation: null,
});

export async function designTableDialog(db: string, table: string | null, onDone: () => void) {
  let design: TableDesign;
  let existing: TableDesign | null = null;
  // Hasil jalur ini adalah toast dan tabelnya sendiri, bukan isi dialog: setelah
  // berhasil dialog ditutup supaya DDL yang sama tidak bisa dijalankan dua kali.
  // Kalau gagal atau dibatalkan, dialog tetap terbuka dengan pesannya.
  let ddlDijalankan = false;
  try {
    if (table) {
      design = await api.loadDesign(db, table);
      existing = structuredClone(design);
    } else {
      const name = await promptDialog("New table", "Table name", "");
      if (!name) return;
      design = {
        database: db,
        name,
        columns: [
          {
            name: "id",
            data_type: "BIGINT",
            nullable: false,
            default: null,
            auto_increment: true,
            comment: "",
            charset: null,
            collation: null,
          },
        ],
        indexes: [{ name: "PRIMARY", columns: ["id"], kind: "primary" }],
        foreign_keys: [],
        engine: "InnoDB",
        charset: "utf8mb4",
        // Sama dengan TableDesign::blank di backend: collation yang ada di
        // MySQL 8 dan MariaDB 10.11, jadi skrip yang sama berperilaku sama.
        collation: "utf8mb4_unicode_ci",
        comment: "",
      };
    }
  } catch (e) {
    errorModal("Failed to load table design", e);
    return;
  }

  const colsHost = el("div", { class: "design-rows" });
  const idxHost = el("div", { class: "design-rows" });
  const fkHost = el("div", { class: "design-rows" });

  const renderCols = () => {
    colsHost.innerHTML = "";
    colsHost.append(
      row([
        el("span", { class: "hdr", text: "Name" }),
        el("span", { class: "hdr", text: "Tipe" }),
        el("span", { class: "hdr", text: "NULL" }),
        el("span", { class: "hdr", text: "Default" }),
        el("span", { class: "hdr", text: "AI" }),
        el("span", { class: "hdr", text: "Comment" }),
        el("span", { class: "hdr", text: "" }),
      ]),
    );
    design.columns.forEach((c, i) => {
      const name = textInput(c.name);
      name.onchange = () => (c.name = name.value.trim());
      const type = textInput(c.data_type, "VARCHAR(100)");
      type.onchange = () => (c.data_type = type.value.trim());
      const nullable = el("input", { type: "checkbox" }) as HTMLInputElement;
      nullable.checked = c.nullable;
      nullable.onchange = () => (c.nullable = nullable.checked);
      const def = textInput(c.default ?? "");
      def.onchange = () => (c.default = def.value.trim() || null);
      const ai = el("input", { type: "checkbox" }) as HTMLInputElement;
      ai.checked = c.auto_increment;
      ai.onchange = () => (c.auto_increment = ai.checked);
      const comment = textInput(c.comment);
      comment.onchange = () => (c.comment = comment.value);
      const del = el("button", { class: "icon", text: "🗑", title: "Delete column" });
      del.onclick = () => {
        design.columns.splice(i, 1);
        renderCols();
      };
      colsHost.append(row([name, type, nullable, def, ai, comment, del]));
    });
    const add = el("button", { text: "＋ Column" });
    add.onclick = () => {
      design.columns.push(blankColumn(design.columns.length + 1));
      renderCols();
    };
    colsHost.append(add);
  };

  const renderIdx = () => {
    idxHost.innerHTML = "";
    design.indexes.forEach((ix, i) => {
      const name = textInput(ix.name);
      name.disabled = ix.kind === "primary";
      // Nama indeks primary ditentukan MySQL, bukan pengguna: sebutkan alasannya
      // supaya kotak mati itu tidak tampak seperti kolom yang rusak.
      if (ix.kind === "primary") name.title = "The primary index is always named PRIMARY; its name cannot be changed.";
      name.onchange = () => (ix.name = name.value.trim());
      const cols = textInput(ix.columns.join(","), "col1,col2");
      cols.onchange = () =>
        (ix.columns = cols.value.split(",").map((s) => s.trim()).filter(Boolean));
      const kind = el("select") as HTMLSelectElement;
      for (const k of ["primary", "unique", "index", "full_text"]) {
        const o = el("option", { value: k, text: k }) as HTMLOptionElement;
        if (k === ix.kind) o.selected = true;
        kind.append(o);
      }
      kind.onchange = () => (ix.kind = kind.value as TableDesign["indexes"][number]["kind"]);
      const del = el("button", { class: "icon", text: "🗑" });
      del.onclick = () => {
        design.indexes.splice(i, 1);
        renderIdx();
      };
      idxHost.append(row([name, cols, kind, del]));
    });
    const add = el("button", { text: "＋ Index" });
    add.onclick = () => {
      design.indexes.push({ name: `idx_${design.indexes.length + 1}`, columns: [], kind: "index" });
      renderIdx();
    };
    idxHost.append(add);
  };

  const renderFk = () => {
    fkHost.innerHTML = "";
    design.foreign_keys.forEach((fk, i) => {
      const name = textInput(fk.name);
      name.onchange = () => (fk.name = name.value.trim());
      const cols = textInput(fk.columns.join(","));
      cols.onchange = () => (fk.columns = cols.value.split(",").map((s) => s.trim()).filter(Boolean));
      const ref = textInput(fk.ref_table);
      ref.onchange = () => (fk.ref_table = ref.value.trim());
      const refCols = textInput(fk.ref_columns.join(","));
      refCols.onchange = () =>
        (fk.ref_columns = refCols.value.split(",").map((s) => s.trim()).filter(Boolean));
      const onDelete = textInput(fk.on_delete || "NO ACTION");
      onDelete.onchange = () => (fk.on_delete = onDelete.value.trim());
      const del = el("button", { class: "icon", text: "🗑" });
      del.onclick = () => {
        design.foreign_keys.splice(i, 1);
        renderFk();
      };
      fkHost.append(row([name, cols, ref, refCols, onDelete, del]));
    });
    const add = el("button", { text: "＋ Foreign key" });
    add.onclick = () => {
      design.foreign_keys.push({
        name: `fk_${design.foreign_keys.length + 1}`,
        columns: [],
        ref_table: "",
        ref_columns: [],
        on_update: "NO ACTION",
        on_delete: "NO ACTION",
      });
      renderFk();
    };
    fkHost.append(add);
  };

  renderCols();
  renderIdx();
  renderFk();

  // Charset dan collation tabel: ditampilkan sebagai pilihan yang bisa diubah,
  // bukan diwarisi diam-diam dari server. Bawaannya collation yang ada di kedua
  // server, supaya ORDER BY dan perbandingan teks tidak berubah saat skrip
  // dijalankan di server lain.
  const charsetInput = el("input", {
    type: "text",
    value: design.charset || "utf8mb4",
    "aria-label": "Table charset",
  }) as HTMLInputElement;
  charsetInput.onchange = () => (design.charset = charsetInput.value.trim());
  const collationInput = el("input", {
    type: "text",
    value: design.collation || "utf8mb4_unicode_ci",
    "aria-label": "Table collation",
  }) as HTMLInputElement;
  collationInput.onchange = () => (design.collation = collationInput.value.trim());
  const tableOptions = el("div", { class: "form" }, [
    el("p", {
      class: "hint",
      text: "Charset and collation are written into the script, so the same script behaves the same on MySQL 8 and MariaDB.",
    }),
    el("label", { class: "field" }, [el("span", { text: "Charset" }), charsetInput]),
    el("label", { class: "field" }, [el("span", { text: "Collation" }), collationInput]),
  ]);

  const body = el("div", { class: "design" }, [
    el("p", { class: "hint", text: `Database ${db}${table ? ` · table ${table}` : " · new table"}` }),
    el("h3", { text: "Table options" }),
    tableOptions,
    el("h3", { text: "Columns" }),
    colsHost,
    el("h3", { text: "Index" }),
    idxHost,
    el("h3", { text: "Foreign key" }),
    fkHost,
  ]);

  modal({
    title: table ? `Table designer ${table}` : "New table",
    body,
    wide: true,
    buttons: [
      { label: "Close" },
      {
        label: "Preview SQL",
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: true,
        onClick: async () => {
          const problems = validateDesign(design);
          if (problems.length) {
            errorModal("Check the table design", problems.join("\n"));
            return;
          }
          try {
            // Pratinjau TIDAK boleh mengeksekusi apa pun: pakai perintah preview.
            const sqls = existing
              ? await api.previewAlterTable(existing, design)
              : [await api.previewCreateTable(design)];
            const pre = el("pre", { class: "code" });
            pre.textContent = sqls.length ? sqls.join("\n") : "-- no changes";
            modal({ title: "Preview changes", body: pre, wide: true });
          } catch (e) {
            errorModal("Preview failed", e);
          }
          return;
        },
      },
      {
        label: existing ? "Apply ALTER" : "Create table",
        primary: true,
        keepOpen: () => !ddlDijalankan,
        onClick: async () => {
          const problems = validateDesign(design);
          if (problems.length) {
            errorModal("Check the table design", problems.join("\n"));
            return;
          }
          const preview = existing
            ? await api.previewAlterTable(existing, design).catch(() => [])
            : [await api.previewCreateTable(design).catch(() => "")];
          const text = preview.filter(Boolean).join("\n");
          if (!text.trim()) {
            toast(existing ? "No changes." : "Nothing to create.");
            return;
          }
          // Kolom yang akan dihapus harus disebut namanya sebelum DDL dijalankan.
          const dropped = existing
            ? (await api
                .previewAlterTable(existing, { ...design, renames: [] })
                .catch(() => []))
                .filter((x) => x.includes("DROP COLUMN"))
                .map((x) => x.replace(/.*DROP COLUMN\s+`?([^`\s,;]+)`?.*/, "$1"))
            : [];
          // B7: tawarkan rename kalau bentuknya satu kolom hilang + satu kolom baru
          // dengan tipe sama. Rename dikirim eksplisit ke backend (CHANGE COLUMN),
          // jadi isi kolom tidak hilang.
          const added = existing
            ? design.columns.filter((c) => !existing.columns.some((o) => o.name === c.name))
            : [];
          const removedCols = existing
            ? existing.columns.filter((o) => !design.columns.some((c) => c.name === o.name))
            : [];
          if (removedCols.length === 1 && added.length === 1) {
            const [oldCol] = removedCols;
            const [newCol] = added;
            if (oldCol.data_type === newCol.data_type) {
              const doRename = await confirmDialog(
                "Rename this column?",
                `Column "${oldCol.name}" is gone and "${newCol.name}" is new, with the same type.\n\nRename "${oldCol.name}" to "${newCol.name}" and keep its data? Choosing No drops the old column and its data.`,
                false,
                "Rename column",
              );
              if (doRename) {
                design.renames = [{ from: oldCol.name, to: newCol.name }];
                const renamed = await api
                  .previewAlterTable(existing!, design)
                  .catch(() => []);
                const renamedText = renamed.filter(Boolean).join("\n");
                if (!(await confirmDialog("Apply DDL", renamedText, destructiveSql(renamedText), "Apply changes"))) return;
                try {
                  const sqls = await api.alterTable(existing!, design);
                  // Sama seperti jalur utama: berhasil ditetapkan begitu backend
                  // mengonfirmasi, sebelum pekerjaan susulan yang bisa gagal.
                  ddlDijalankan = true;
                  toast(sqls.length ? `${sqls.length} ALTER statements executed.` : "No changes.");
                  try {
                    onDone();
                  } catch {
                    // penyegaran gagal bukan kegagalan DDL
                  }
                } catch (e) {
                  errorModal("Failed to apply changes", e);
                  return;
                }
                return;
              }
            }
          }
          if (dropped.length) {
            const okDrop = await confirmDialog(
              "Columns will be dropped",
              `These columns and their data will be removed:\n\n${dropped.join("\n")}\n\nRename a column instead if you only want to change its name.`,
              true,
              "Drop columns",
            );
            if (!okDrop) return;
          }
          if (!(await confirmDialog("Apply DDL", text, destructiveSql(text), "Apply changes"))) return;
          try {
            if (existing) {
              const sqls = await api.alterTable(existing, design);
              // Berhasil ditetapkan DI SINI: backend sudah mengonfirmasi. Toast
              // dan onDone adalah pekerjaan susulan yang bisa melempar; kalau
              // penandanya dipasang sesudahnya, tabel yang sudah jadi akan
              // dilaporkan gagal dan tombolnya hidup lagi.
              ddlDijalankan = true;
              toast(sqls.length ? `${sqls.length} ALTER statements executed.` : "No changes.");
            } else {
              await api.createTable(design);
              ddlDijalankan = true;
              toast("Table created.");
            }
            // Penyegaran sesudah DDL bukan bagian dari DDL: kalau callback ini
            // melempar, tabelnya tetap sudah jadi dan pengguna tidak boleh
            // diberi tahu "Failed to apply changes".
            try {
              onDone();
            } catch {
              // diabaikan dengan sengaja: DDL sudah berhasil
            }
          } catch (e) {
            errorModal("Failed to apply changes", e);
            return;
          }
        },
      },
    ],
  });
}
