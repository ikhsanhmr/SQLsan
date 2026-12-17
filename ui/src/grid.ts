// Grid hasil query dengan render virtual, sortir, filter, dan edit baris.
import type { ResultSet, RowEdit } from "./api";
import { api } from "./api";
import { confirmDialog, el, errorModal, modal, toast } from "./dialogs";
import { cellText, filterRows, isNull, sortRows, visibleRange, type Cell, type SortSpec } from "./lib";

const ROW_H = 26;

export type GridHandlers = {
  onPage: (page: number) => void;
  getEditable: () => boolean;
  database: string;
  table: string;
  keyColumns: string[];
};

export class ResultGrid {
  readonly root: HTMLElement;
  private rs: ResultSet | null = null;
  private sort: SortSpec | null = null;
  private filter = "";
  private page = 1;
  private pageSize = 200;
  private body!: HTMLElement;
  private head!: HTMLElement;
  private spacer!: HTMLElement;
  private status!: HTMLElement;
  private selected: number | null = null;
  private pending = new Map<number, RowEdit>();

  constructor(private handlers: GridHandlers) {
    this.root = el("div", { class: "grid" });
    this.head = el("div", { class: "grid-head" });
    this.spacer = el("div", { class: "grid-spacer" });
    this.body = el("div", { class: "grid-body" });
    this.status = el("div", { class: "grid-status" });
    const scroll = el("div", { class: "grid-scroll" }, [this.spacer, this.body]);
    scroll.onscroll = () => this.render();
    this.body.parentElement!.appendChild(this.body);
    this.root.append(this.head, scroll, this.status);
    this.renderEmpty();
  }

  setHandlers(h: GridHandlers) {
    this.handlers = h;
  }

  setPageSize(n: number) {
    this.pageSize = n;
  }

  getPageSize() {
    return this.pageSize;
  }

  setPage(p: number) {
    this.page = p;
  }

  setResult(rs: ResultSet) {
    this.rs = rs;
    this.sort = null;
    this.filter = "";
    this.selected = null;
    this.pending.clear();
    this.render();
  }

  private renderEmpty() {
    this.head.innerHTML = "";
    this.body.innerHTML = "";
    this.spacer.style.height = "0px";
    this.status.textContent = "Belum ada hasil.";
  }

  private view(): Cell[][] {
    if (!this.rs) return [];
    return sortRows(filterRows(this.rs.rows, this.filter), this.sort);
  }

  private render() {
    if (!this.rs) {
      this.renderEmpty();
      return;
    }
    const rows = this.view();
    const cols = this.rs.columns;
    this.head.innerHTML = "";
    const headRow = el("div", { class: "grid-row head-row" });
    headRow.append(el("div", { class: "grid-cell rownum", text: "#" }));
    cols.forEach((c, i) => {
      const sorted = this.sort?.column === i;
      const cell = el("div", {
        class: `grid-cell${sorted ? " sorted" : ""}`,
        text: c.name + (sorted ? (this.sort!.descending ? " ▼" : " ▲") : ""),
        title: `${c.name} · ${c.type_name}`,
      });
      cell.onclick = () => {
        this.sort = { column: i, descending: sorted ? !this.sort!.descending : false };
        this.render();
      };
      headRow.append(cell);
    });
    this.head.append(headRow);

    this.spacer.style.height = `${rows.length * ROW_H}px`;
    const scrollEl = this.body.parentElement as HTMLElement;
    const { start, end } = visibleRange(scrollEl.scrollTop, scrollEl.clientHeight, ROW_H, rows.length);
    this.body.innerHTML = "";
    this.body.style.transform = `translateY(${start * ROW_H}px)`;
    for (let r = start; r < end; r++) {
      const row = el("div", { class: `grid-row${this.selected === r ? " selected" : ""}` });
      row.append(el("div", { class: "grid-cell rownum", text: String(r + 1) }));
      rows[r].forEach((cell, ci) => {
        const editable = this.handlers.getEditable() && this.handlers.keyColumns.length > 0;
        const div = el("div", {
          class: `grid-cell${isNull(cell) ? " null" : ""}${editable ? " editable" : ""}`,
          text: isNull(cell) ? "NULL" : cellText(cell),
          title: isNull(cell) ? "NULL" : cellText(cell),
        });
        if (editable) div.ondblclick = () => this.editCell(rows[r], cols[ci].name, cell);
        row.append(div);
      });
      row.onclick = () => {
        this.selected = r;
        this.render();
      };
      this.body.append(row);
    }
    const affected = this.rs.rows_affected;
    const bits = [
      `${rows.length} baris ditampilkan`,
      `${this.rs.elapsed_ms} ms`,
      affected > 0 ? `${affected} baris terpengaruh` : "",
      this.rs.truncated ? "hasil dipotong (batas baris)" : "",
      this.filter ? `filter: "${this.filter}"` : "",
    ].filter(Boolean);
    this.status.innerHTML = "";
    this.status.append(el("span", { text: bits.join(" · ") }));
    const pager = el("span", { class: "pager" });
    const prev = el("button", { text: "◀", title: "Halaman sebelumnya" });
    prev.onclick = () => this.handlers.onPage(Math.max(1, this.page - 1));
    const next = el("button", { text: "▶", title: "Halaman berikutnya" });
    next.onclick = () => this.handlers.onPage(this.page + 1);
    pager.append(
      prev,
      el("span", { text: ` hal ${this.page} ` }),
      next,
      el("span", { text: "  ukuran " }),
    );
    const size = el("select") as HTMLSelectElement;
    for (const n of [50, 100, 200, 500, 1000]) {
      const o = el("option", { value: String(n), text: String(n) }) as HTMLOptionElement;
      if (n === this.pageSize) o.selected = true;
      size.append(o);
    }
    size.onchange = () => {
      this.pageSize = Number(size.value);
      this.handlers.onPage(1);
    };
    pager.append(size);
    const filterInput = el("input", { type: "search", placeholder: "cari di hasil…" }) as HTMLInputElement;
    filterInput.value = this.filter;
    filterInput.oninput = () => {
      this.filter = filterInput.value;
      this.render();
    };
    pager.append(filterInput);
    this.status.append(pager);
  }

  private async editCell(row: Cell[], column: string, old: Cell) {
    const key = this.handlers.keyColumns;
    const idx = (name: string) => this.rs!.columns.findIndex((c) => c.name === name);
    const keyPairs: [string, Cell][] = key.map((k) => [k, row[idx(k)]]);
    const input = el("input", { type: "text", value: isNull(old) ? "" : cellText(old) }) as HTMLInputElement;
    const setNull = el("input", { type: "checkbox" }) as HTMLInputElement;
    const body = el("div", {}, [
      el("label", { class: "field" }, [el("span", { text: `Kolom ${column}` }), input]),
      el("label", { class: "check" }, [setNull, el("span", { text: "Set NULL" })]),
      el("p", {
        class: "hint",
        text: `Baris dikenali dari kunci: ${key.join(", ")}. Pratinjau SQL akan ditampilkan sebelum disimpan.`,
      }),
    ]);
    let edited: Cell = old;
    const close = modal({
      title: "Ubah nilai sel",
      body,
      buttons: [
        { label: "Batal" },
        {
          label: "Pratinjau & simpan",
          primary: true,
          onClick: () => {
            edited = setNull.checked ? { t: "null" } : { t: "text", v: input.value };
            void this.submitEdit({
              database: this.handlers.database,
              table: this.handlers.table,
              kind: "update",
              key: keyPairs,
              values: [[column, edited]],
            });
            return true;
          },
        },
      ],
    });
    void close;
  }

  async submitEdit(edit: RowEdit) {
    try {
      const sql = await api.previewEdit(edit);
      const ok = await confirmDialog("Pratinjau SQL", sql);
      if (!ok) return;
      await api.applyEdit(edit);
      toast("Perubahan disimpan.");
      this.handlers.onPage(this.page);
    } catch (e) {
      errorModal("Gagal menyimpan perubahan", e);
    }
  }

  async deleteSelected() {
    if (this.selected === null || !this.rs) {
      toast("Pilih baris dulu.", "err");
      return;
    }
    const rows = this.view();
    const row = rows[this.selected];
    if (!row) return;
    const idx = (name: string) => this.rs!.columns.findIndex((c) => c.name === name);
    const keyPairs: [string, Cell][] = this.handlers.keyColumns.map((k) => [k, row[idx(k)]]);
    await this.submitEdit({
      database: this.handlers.database,
      table: this.handlers.table,
      kind: "delete",
      key: keyPairs,
      values: [],
    });
  }

  async insertRow(values: [string, Cell][]) {
    await this.submitEdit({
      database: this.handlers.database,
      table: this.handlers.table,
      kind: "insert",
      key: [],
      values,
    });
  }

  currentSql(): string {
    return this.rs?.sql ?? "";
  }

  currentDatabase(): string {
    return this.handlers.database;
  }

  currentTable(): string {
    return this.handlers.table;
  }
}
