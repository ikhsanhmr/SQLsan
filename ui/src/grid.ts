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
  private statusText = el("span");
  private pager = el("span", { class: "pager" });
  private pageLabel = el("span");
  private sizeSelect = el("select") as HTMLSelectElement;
  private filterInput = el("input", { type: "search", placeholder: "search in results…" }) as HTMLInputElement;
  private pending = new Map<number, RowEdit>();
  private editableOverride: boolean | null = null;
  private checked = new Set<number>();

  constructor(private handlers: GridHandlers) {
    this.root = el("div", { class: "grid" });
    this.head = el("div", { class: "grid-head" });
    this.spacer = el("div", { class: "grid-spacer" });
    this.body = el("div", { class: "grid-body" });
    this.status = el("div", { class: "grid-status" });
    const scroll = el("div", { class: "grid-scroll" }, [this.spacer, this.body]);
    // UI-6: kepala kolom ikut bergeser horizontal bersama isi.
    scroll.onscroll = () => {
      if (this.head.scrollLeft !== scroll.scrollLeft) this.head.scrollLeft = scroll.scrollLeft;
      this.render();
    };
    // UI-7: satu sumber tinggi baris — CSS memakai --row-h yang sama dengan ROW_H.
    this.root.style.setProperty("--row-h", `${ROW_H}px`);
    this.body.parentElement!.appendChild(this.body);

    // UI-8: kontrol pager dibangun sekali supaya kotak pencarian tidak kehilangan fokus.
    const prev = el("button", { text: "◀", title: "Previous page" });
    prev.onclick = () => this.handlers.onPage(Math.max(1, this.page - 1));
    const next = el("button", { text: "▶", title: "Next page" });
    next.onclick = () => this.handlers.onPage(this.page + 1);
    for (const n of [50, 100, 200, 500, 1000]) {
      this.sizeSelect.append(el("option", { value: String(n), text: String(n) }) as HTMLOptionElement);
    }
    this.sizeSelect.value = String(this.pageSize);
    this.sizeSelect.onchange = () => {
      this.pageSize = Number(this.sizeSelect.value);
      this.handlers.onPage(1);
    };
    this.filterInput.oninput = () => {
      this.filter = this.filterInput.value;
      // filter mengubah urutan tampilan: pilihan ikut direset (sama seperti sortir)
      this.selected = null;
      this.checked.clear();
      this.render();
    };
    this.pager.append(
      prev,
      this.pageLabel,
      next,
      el("span", { text: "  size " }),
      this.sizeSelect,
      this.filterInput,
    );
    const pager = this.pager;
    this.status.append(this.statusText, pager);
    this.root.append(this.head, scroll, this.status);
    this.renderEmpty();
  }

  setHandlers(h: GridHandlers) {
    this.handlers = h;
  }

  /** Paksa bisa/tidaknya edit (dipakai kotak "Read-Only" di bilah hasil). */
  setEditable(v: boolean | null) {
    this.editableOverride = v;
    this.render();
  }

  rowCount(): number {
    return this.view().length;
  }

  checkedCount(): number {
    return this.checked.size;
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
    this.checked.clear();
    this.render();
  }

  private renderEmpty() {
    this.head.innerHTML = "";
    this.body.innerHTML = "";
    this.spacer.style.height = "0px";
    // Jangan menulis ke wadah status: di dalamnya ada pager dan kotak pencarian.
    this.statusText.textContent = "No results yet.";
    this.pageLabel.textContent = "";
    this.filterInput.value = "";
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
    const headCheck = el("input", { type: "checkbox" }) as HTMLInputElement;
    headCheck.onchange = () => {
      if (headCheck.checked) rows.forEach((_, i) => this.checked.add(i));
      else this.checked.clear();
      this.render();
    };
    const headCheckCell = el("div", { class: "grid-cell check" });
    headCheckCell.append(headCheck);
    headRow.append(el("div", { class: "grid-cell rownum", text: "#" }), headCheckCell);
    cols.forEach((c, i) => {
      const sorted = this.sort?.column === i;
      const cell = el("div", {
        class: `grid-cell${sorted ? " sorted" : ""}`,
        text: c.name + (sorted ? (this.sort!.descending ? " ▼" : " ▲") : ""),
        title: `${c.name} · ${c.type_name}`,
      });
      cell.onclick = () => {
        this.sort = { column: i, descending: sorted ? !this.sort!.descending : false };
        // UI-9: pilihan baris mengikuti urutan tampilan, jadi sortir harus mereset
        // pilihan supaya "Delete selected rows" tidak menghapus baris lain.
        this.selected = null;
        this.checked.clear();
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
      const chk = el("input", { type: "checkbox" }) as HTMLInputElement;
      chk.checked = this.checked.has(r);
      chk.onclick = (ev) => {
        ev.stopPropagation();
        if (chk.checked) this.checked.add(r);
        else this.checked.delete(r);
      };
      const chkCell = el("div", { class: "grid-cell check" });
      chkCell.append(chk);
      row.append(el("div", { class: "grid-cell rownum", text: String(r + 1) }), chkCell);
      rows[r].forEach((cell, ci) => {
        const editable =
          (this.editableOverride ?? this.handlers.getEditable()) && this.handlers.keyColumns.length > 0;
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
      `${rows.length} rows shown`,
      `${this.rs.elapsed_ms} ms`,
      affected > 0 ? `${affected} rows affected` : "",
      this.rs.truncated ? "result truncated (row limit)" : "",
      this.filter ? `filter: "${this.filter}"` : "",
    ].filter(Boolean);
    this.statusText.textContent = bits.join(" · ");
    // N3: pernyataan tanpa hasil (INSERT/UPDATE/DDL) tidak boleh punya pager,
    // karena paging akan menjalankan ulang pernyataan itu.
    this.pager.style.display = this.rs.columns.length > 0 ? "" : "none";
    this.pageLabel.textContent = ` page ${this.page} `;
    if (this.filterInput.value !== this.filter) this.filterInput.value = this.filter;
    if (this.sizeSelect.value !== String(this.pageSize)) this.sizeSelect.value = String(this.pageSize);
  }

  private async editCell(row: Cell[], column: string, old: Cell) {
    const key = this.handlers.keyColumns;
    const idx = (name: string) => this.rs!.columns.findIndex((c) => c.name === name);
    const keyPairs: [string, Cell][] = key.map((k) => [k, row[idx(k)]]);
    const input = el("input", { type: "text", value: isNull(old) ? "" : cellText(old) }) as HTMLInputElement;
    const setNull = el("input", { type: "checkbox" }) as HTMLInputElement;
    const body = el("div", {}, [
      el("label", { class: "field" }, [el("span", { text: `Column ${column}` }), input]),
      el("label", { class: "check" }, [setNull, el("span", { text: "Set NULL" })]),
      el("p", {
        class: "hint",
        text: `Rows are matched by key: ${key.join(", ")}. The SQL preview is shown before saving.`,
      }),
    ]);
    let edited: Cell = old;
    const close = modal({
      title: "Edit cell value",
      body,
      buttons: [
        { label: "Cancel" },
        {
          label: "Preview & save",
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
      const ok = await confirmDialog("Preview SQL", sql);
      if (!ok) return;
      await api.applyEdit(edit);
      toast("Changes saved.");
      this.handlers.onPage(this.page);
    } catch (e) {
      errorModal("Failed to save changes", e);
    }
  }

  async deleteSelected() {
    if (this.selected === null || !this.rs) {
      toast("Select a row first.", "err");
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
