// Desain tabel visual: kolom, index, foreign key + pratinjau ALTER TABLE.
import { api, type TableDesign } from "../api";
import { el, errorModal, modal, promptDialog, toast } from "../dialogs";

const row = (cells: (HTMLElement | string)[]) => el("div", { class: "drow" }, cells);

function textInput(value: string, placeholder = ""): HTMLInputElement {
  const i = el("input", { type: "text", value }) as HTMLInputElement;
  i.placeholder = placeholder;
  return i;
}

const blankColumn = (n: number): TableDesign["columns"][number] => ({
  name: `kolom_${n}`,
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
  try {
    if (table) {
      design = await api.loadDesign(db, table);
      existing = structuredClone(design);
    } else {
      const name = await promptDialog("Tabel baru", "Nama tabel", "");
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
        comment: "",
      };
    }
  } catch (e) {
    errorModal("Gagal memuat desain tabel", e);
    return;
  }

  const colsHost = el("div", { class: "design-rows" });
  const idxHost = el("div", { class: "design-rows" });
  const fkHost = el("div", { class: "design-rows" });

  const renderCols = () => {
    colsHost.innerHTML = "";
    colsHost.append(
      row([
        el("span", { class: "hdr", text: "Nama" }),
        el("span", { class: "hdr", text: "Tipe" }),
        el("span", { class: "hdr", text: "NULL" }),
        el("span", { class: "hdr", text: "Default" }),
        el("span", { class: "hdr", text: "AI" }),
        el("span", { class: "hdr", text: "Komentar" }),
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
      const del = el("button", { class: "icon", text: "🗑", title: "Hapus kolom" });
      del.onclick = () => {
        design.columns.splice(i, 1);
        renderCols();
      };
      colsHost.append(row([name, type, nullable, def, ai, comment, del]));
    });
    const add = el("button", { text: "＋ Kolom" });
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
      name.onchange = () => (ix.name = name.value.trim());
      const cols = textInput(ix.columns.join(","), "kolom1,kolom2");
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

  const body = el("div", { class: "design" }, [
    el("p", { class: "hint", text: `Database ${db}${table ? ` · tabel ${table}` : " · tabel baru"}` }),
    el("h3", { text: "Kolom" }),
    colsHost,
    el("h3", { text: "Index" }),
    idxHost,
    el("h3", { text: "Foreign key" }),
    fkHost,
  ]);

  modal({
    title: table ? `Desain tabel ${table}` : "Tabel baru",
    body,
    wide: true,
    buttons: [
      { label: "Tutup" },
      {
        label: "Pratinjau SQL",
        onClick: async () => {
          try {
            const sqls = existing ? await api.alterTable(existing, design) : [await api.createTable(design)];
            const pre = el("pre", { class: "code" });
            pre.textContent = sqls.length ? sqls.join("\n") : "-- tidak ada perubahan";
            modal({ title: "Pratinjau perubahan", body: pre, wide: true });
          } catch (e) {
            errorModal("Pratinjau gagal", e);
          }
          return false;
        },
      },
      {
        label: existing ? "Terapkan ALTER" : "Buat tabel",
        primary: true,
        onClick: async () => {
          try {
            if (existing) {
              const sqls = await api.alterTable(existing, design);
              toast(sqls.length ? `${sqls.length} pernyataan ALTER dijalankan.` : "Tidak ada perubahan.");
            } else {
              await api.createTable(design);
              toast("Tabel dibuat.");
            }
            onDone();
          } catch (e) {
            errorModal("Gagal menerapkan perubahan", e);
            return false;
          }
        },
      },
    ],
  });
}
