// Grid hasil query: render virtual, sortir, filter, pilih baris, edit, salin sel.
// Prinsip penting:
//  - kontrol (kotak cari, pager) dibuat sekali di konstruktor, render hanya mengisi baris;
//  - pilihan disimpan sebagai id baris yang stabil, bukan indeks hasil sortir;
//  - edit/hapus hanya memakai tabel dari metadata kolom hasil (bukan tabel terakhir dibuka).
import type { ResultSet, RowEdit } from "./api";
import { api } from "./api";
import { confirmDialog, describeError, el, errorModal, modal, toast } from "./dialogs";
import { ROW_HEIGHT, cellText, filterRows, isNull, resultTable, sortRows, visibleRange, type Cell, type SortSpec } from "./lib";

export { ROW_HEIGHT };

export type GridHandlers = {
  onPage: (page: number) => void;
  getEditable: () => boolean;
  /** Dipanggil saat jumlah baris terpilih berubah (tombol Delete ikut aktif/nonaktif). */
  onSelectionChange?: (count: number) => void;
  /** Sumber kolom kunci; bisa diganti saat pengujian tanpa backend. */
  keyColumns?: (database: string, table: string) => Promise<string[]>;
};

export class ResultGrid {
  readonly root: HTMLElement;
  private rs: ResultSet | null = null;
  private sort: SortSpec | null = null;
  private filter = "";
  private page = 1;
  private pageSize = 200;
  private headRow!: HTMLElement;
  private scroll!: HTMLElement;
  private body!: HTMLElement;
  private spacer!: HTMLElement;
  private noRows!: HTMLElement;
  private statusText!: HTMLElement;
  private prevBtn!: HTMLButtonElement;
  private nextBtn!: HTMLButtonElement;
  private pageLabel!: HTMLElement;
  private sizeSelect!: HTMLSelectElement;
  private filterInput!: HTMLInputElement;
  private emptyState!: HTMLElement;
  private selectedId: number | null = null;
  private selectedCol: number | null = null;
  private pending = new Map<number, RowEdit>();
  private editableOverride: boolean | null = null;
  private checkedIds = new Set<number>();
  private rowIds = new Map<Cell[], number>();
  private editTarget: { database: string; table: string } | null = null;
  private keys: string[] = [];

  constructor(private handlers: GridHandlers) {
    this.root = el("div", { class: "grid", role: "grid" });
    this.root.style.setProperty("--row-h", `${ROW_HEIGHT}px`);
    this.root.setAttribute("aria-label", "Query result");

    this.headRow = el("div", { class: "grid-row head-row", role: "row" });
    const head = el("div", { class: "grid-head" }, [this.headRow]);

    this.spacer = el("div", { class: "grid-spacer" });
    this.body = el("div", { class: "grid-body" });
    this.noRows = el("div", { class: "grid-norows", role: "status" });
    this.scroll = el("div", { class: "grid-scroll" }, [this.spacer, this.body, this.noRows]);
    this.scroll.onscroll = () => this.onScroll();

    this.emptyState = el("div", { class: "empty-state" }, [
      el("strong", { text: "No results yet" }),
      el("span", { text: "Run a query with F9 or Ctrl+Enter; the rows appear here." }),
    ]);

    // kontrol bilah status: dibuat sekali supaya kotak cari tidak kehilangan fokus
    this.statusText = el("span", { class: "status-text", text: "No results yet." });
    this.prevBtn = el("button", { type: "button", text: "◀", title: "Previous page" }) as HTMLButtonElement;
    this.prevBtn.onclick = () => this.handlers.onPage(Math.max(1, this.page - 1));
    this.nextBtn = el("button", { type: "button", text: "▶", title: "Next page" }) as HTMLButtonElement;
    this.nextBtn.onclick = () => this.handlers.onPage(this.page + 1);
    this.pageLabel = el("span", { text: " page 1 " });
    this.sizeSelect = el("select", { title: "Rows per page", "aria-label": "Rows per page" }) as HTMLSelectElement;
    for (const n of [50, 100, 200, 500, 1000]) {
      const o = el("option", { value: String(n), text: String(n) }) as HTMLOptionElement;
      if (n === this.pageSize) o.selected = true;
      this.sizeSelect.append(o);
    }
    this.sizeSelect.onchange = () => {
      this.pageSize = Number(this.sizeSelect.value);
      this.handlers.onPage(1);
    };
    this.filterInput = el("input", {
      type: "search",
      placeholder: "Search in results…",
      "aria-label": "Search in results",
    }) as HTMLInputElement;
    this.filterInput.oninput = () => {
      this.filter = this.filterInput.value;
      this.scroll.scrollTop = 0;
      this.resetSelection();
      this.renderRows();
      this.updateStatus();
    };
    const pager = el("span", { class: "pager" }, [
      this.prevBtn,
      this.pageLabel,
      this.nextBtn,
      el("span", { text: "  size " }),
      this.sizeSelect,
      this.filterInput,
    ]);
    const status = el("div", { class: "grid-status" }, [this.statusText, pager]);

    this.root.append(head, this.scroll, this.emptyState, status);
    this.root.addEventListener("keydown", (ev) => this.onKey(ev as KeyboardEvent));
    this.renderEmpty();
  }

  setHandlers(h: GridHandlers) {
    this.handlers = h;
  }

  /** Paksa bisa/tidaknya edit (dipakai kotak "Read-Only" di bilah hasil). */
  setEditable(v: boolean | null) {
    this.editableOverride = v;
    this.renderRows();
  }

  rowCount(): number {
    return this.view().length;
  }

  checkedCount(): number {
    return this.checkedIds.size;
  }

  hasSelection(): boolean {
    return this.checkedIds.size > 0 || this.selectedId !== null;
  }

  setPageSize(n: number) {
    this.pageSize = n;
  }

  getPageSize() {
    return this.pageSize;
  }

  setPage(p: number) {
    this.page = p;
    this.pageLabel.textContent = ` page ${p} `;
    this.prevBtn.disabled = p <= 1;
  }

  setResult(rs: ResultSet) {
    this.rs = rs;
    this.sort = null;
    this.filter = "";
    this.filterInput.value = "";
    this.resetSelection();
    this.pending.clear();
    this.rowIds.clear();
    rs.rows.forEach((row, i) => this.rowIds.set(row, i));
    this.editTarget = resultTable(rs.columns, rs.database);
    this.keys = [];
    this.buildHead();
    this.renderRows();
    this.updateStatus();
    void this.loadKeys();
  }

  clear() {
    this.rs = null;
    this.sort = null;
    this.filter = "";
    this.filterInput.value = "";
    this.rowIds.clear();
    this.editTarget = null;
    this.keys = [];
    this.resetSelection();
    this.renderEmpty();
  }

  /** Muat kolom kunci untuk tabel hasil (bukan tabel yang terakhir dibuka). */
  private async loadKeys() {
    const target = this.editTarget;
    if (!target) return;
    const provider = this.handlers.keyColumns;
    if (!provider) return;
    try {
      this.keys = await provider(target.database, target.table);
    } catch {
      this.keys = [];
    }
    this.renderRows();
    this.updateStatus();
  }

  private idOf(row: Cell[]): number {
    return this.rowIds.get(row) ?? -1;
  }

  private resetSelection() {
    const had = this.hasSelection();
    this.selectedId = null;
    this.selectedCol = null;
    this.checkedIds.clear();
    if (had) this.handlers.onSelectionChange?.(0);
  }

  private canEdit(): boolean {
    const allowed = this.editableOverride ?? this.handlers.getEditable();
    return allowed && !!this.editTarget && this.keys.length > 0;
  }

  /// Gambar ulang setelah ukuran tampak berubah (resize jendela / splitter).
  redraw() {
    if (!this.rs) return;
    this.renderRows();
    this.updateStatus();
  }

  private renderEmpty() {
    this.headRow.innerHTML = "";
    this.body.innerHTML = "";
    this.spacer.style.height = "0px";
    this.emptyState.style.display = "flex";
    this.noRows.style.display = "none";
    this.scroll.style.display = "none";
    this.statusText.textContent = "No results yet.";
    this.pageLabel.textContent = " page 1 ";
    this.prevBtn.disabled = true;
    this.nextBtn.disabled = true;
    this.sizeSelect.disabled = true;
    this.filterInput.disabled = true;
  }

  private view(): Cell[][] {
    if (!this.rs) return [];
    return sortRows(filterRows(this.rs.rows, this.filter), this.sort);
  }

  private buildHead() {
    this.headRow.innerHTML = "";
    this.emptyState.style.display = "none";
    this.scroll.style.display = "block";
    this.sizeSelect.disabled = false;
    this.filterInput.disabled = false;
    if (!this.rs) return;

    const headCheck = el("input", { type: "checkbox", "aria-label": "Select all rows" }) as HTMLInputElement;
    headCheck.onchange = () => {
      const rows = this.view();
      if (headCheck.checked) rows.forEach((row) => this.checkedIds.add(this.idOf(row)));
      else this.checkedIds.clear();
      this.renderRows();
      this.handlers.onSelectionChange?.(this.checkedIds.size);
    };
    const headCheckCell = el("div", { class: "grid-cell check", role: "columnheader" });
    headCheckCell.append(headCheck);
    this.headRow.append(
      el("div", { class: "grid-cell rownum", role: "columnheader", text: "#" }),
      headCheckCell,
    );
    this.rs.columns.forEach((c, i) => {
      const cell = el("div", {
        class: "grid-cell",
        role: "columnheader",
        tabindex: "0",
        title: `${c.name} · ${c.type_name}`,
        "aria-sort": "none",
      });
      cell.dataset.col = String(i);
      cell.append(el("span", { class: "label", text: c.name }), el("span", { class: "arrow", text: "" }));
      cell.onclick = () => this.toggleSort(i);
      cell.onkeydown = (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          this.toggleSort(i);
        }
      };
      this.headRow.append(cell);
    });
    this.updateHeadSort();
  }

  private toggleSort(column: number) {
    const same = this.sort?.column === column;
    this.sort = { column, descending: same ? !this.sort!.descending : false };
    // Pilihan direset: indeks baris bergeser setelah sortir, jadi baris terpilih
    // tidak boleh dipertahankan supaya Delete tidak mengenai baris lain.
    this.resetSelection();
    this.updateHeadSort();
    this.renderRows();
    this.updateStatus();
  }

  private updateHeadSort() {
    for (const cell of Array.from(this.headRow.querySelectorAll<HTMLElement>(".grid-cell[data-col]"))) {
      const i = Number(cell.dataset.col);
      const sorted = this.sort?.column === i;
      cell.classList.toggle("sorted", sorted);
      cell.setAttribute("aria-sort", sorted ? (this.sort!.descending ? "descending" : "ascending") : "none");
      const arrow = cell.querySelector(".arrow");
      // S17: penanda "halaman ini saja" ditaruh di kepala kolom, dekat kontrol
      // sortirnya, bukan hanya di bilah status. Sortir tetap di klien.
      const paged = this.pageSize > 0;
      if (arrow) {
        arrow.textContent = sorted ? (this.sort!.descending ? " ▼" : " ▲") : "";
        arrow.setAttribute(
          "title",
          sorted && paged
            ? "Sorted within this page only (paging is on, so other pages are not sorted)"
            : "",
        );
      }
      cell.title = sorted && paged ? `${this.rs?.columns[i]?.name ?? ""} — sorted within this page only` : "";
      cell.classList.toggle("sorted-paged", sorted && paged);
    }
  }

  private onScroll() {
    // kepala kolom mengikuti geseran horizontal badan grid
    this.headRow.style.transform = `translateX(${-this.scroll.scrollLeft}px)`;
    this.renderRows();
  }

  private renderRows() {
    if (!this.rs) {
      this.renderEmpty();
      return;
    }
    const rows = this.view();
    // hasil 0 baris: pesan tampil di dalam grid (di bawah kepala kolom), bukan bidang kosong
    this.noRows.style.display = rows.length === 0 ? "flex" : "none";
    this.noRows.replaceChildren();
    if (rows.length === 0) {
      this.body.innerHTML = "";
      this.spacer.style.height = "0px";
      this.body.setAttribute("aria-rowcount", "0");
      this.noRows.append(
        el("strong", { text: this.filter ? `No rows match "${this.filter}".` : "The query returned 0 rows." }),
        el("span", {
          text: this.filter ? "Clear the search box to see all rows again." : "Run a different query to see rows here.",
        }),
      );
      this.updateStatus();
      return;
    }
    this.spacer.style.height = `${rows.length * ROW_HEIGHT}px`;
    const { start, end } = visibleRange(this.scroll.scrollTop, this.scroll.clientHeight, ROW_HEIGHT, rows.length);
    this.body.innerHTML = "";
    this.body.style.transform = `translateY(${start * ROW_HEIGHT}px)`;
    this.body.setAttribute("role", "rowgroup");
    const editable = this.canEdit();
    for (let r = start; r < end; r++) {
      const row = rows[r];
      const id = this.idOf(row);
      const rowEl = el("div", {
        class: `grid-row${this.selectedId === id ? " selected" : ""}`,
        role: "row",
        tabindex: "0",
        "aria-rowindex": String(r + 1),
        "aria-selected": String(this.selectedId === id),
      });
      const chk = el("input", {
        type: "checkbox",
        "aria-label": `Select row ${r + 1}`,
      }) as HTMLInputElement;
      chk.checked = this.checkedIds.has(id);
      chk.onclick = (ev) => {
        ev.stopPropagation();
        if (chk.checked) this.checkedIds.add(id);
        else this.checkedIds.delete(id);
        this.handlers.onSelectionChange?.(this.checkedIds.size);
      };
      const chkCell = el("div", { class: "grid-cell check", role: "gridcell" });
      chkCell.append(chk);
      rowEl.append(el("div", { class: "grid-cell rownum", role: "gridcell", text: String(r + 1) }), chkCell);
      row.forEach((cell, ci) => {
        const selected = this.selectedId === id && this.selectedCol === ci;
        const div = el("div", {
          class: `grid-cell${isNull(cell) ? " null" : ""}${editable ? " editable" : ""}${selected ? " selected-cell" : ""}`,
          role: "gridcell",
          text: isNull(cell) ? "NULL" : cellText(cell),
          title: isNull(cell) ? "NULL" : cellText(cell),
        });
        div.dataset.col = String(ci);
        div.onclick = (ev) => {
          ev.stopPropagation();
          this.select(id, ci);
        };
        div.ondblclick = () => {
          this.select(id, ci);
          if (editable) void this.editCell(row, this.rs!.columns[ci].name, cell);
          else if (this.editTarget) toast("Editing needs a primary key in this result.", "err");
          else toast("This result is not from a single table, so cells cannot be edited.", "err");
        };
        div.oncontextmenu = (ev) => {
          ev.preventDefault();
          this.select(id, ci);
          this.openCellMenu(ev, row, this.rs!.columns[ci].name, cell, editable);
        };
        rowEl.append(div);
      });
      rowEl.onclick = () => this.select(id, null);
      rowEl.onfocus = () => {
        if (this.selectedId !== id) this.select(id, null);
      };
      this.body.append(rowEl);
    }
    this.body.setAttribute("aria-rowcount", String(rows.length));
    this.updateStatus();
  }

  private select(id: number, col: number | null) {
    this.selectedId = id;
    this.selectedCol = col;
    this.renderRows();
    // fokuskan baris terpilih supaya Ctrl+C / Delete bekerja tanpa klik kedua
    const row = this.view().findIndex((r) => this.idOf(r) === id);
    if (row >= 0) this.body.querySelector<HTMLElement>(`.grid-row[aria-rowindex="${row + 1}"]`)?.focus?.();
    this.handlers.onSelectionChange?.(this.checkedIds.size || (id >= 0 ? 1 : 0));
  }

  private onKey(ev: KeyboardEvent) {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "c") {
      if (this.selectedCol === null) return;
      ev.preventDefault();
      this.copySelectedCell();
      return;
    }
    if (ev.key === "Delete") {
      if (!this.hasSelection()) return;
      ev.preventDefault();
      void this.deleteSelected();
      return;
    }
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      const rows = this.view();
      if (!rows.length) return;
      const current = this.selectedId === null ? -1 : rows.findIndex((r) => this.idOf(r) === this.selectedId);
      const next = ev.key === "ArrowDown" ? Math.min(rows.length - 1, current + 1) : Math.max(0, current - 1);
      if (next === current) return;
      ev.preventDefault();
      this.select(this.idOf(rows[next]), this.selectedCol);
      const el2 = this.body.querySelector<HTMLElement>(`.grid-row[aria-rowindex="${next + 1}"]`);
      el2?.focus?.();
    }
  }

  private copySelectedCell() {
    if (this.selectedId === null || this.selectedCol === null || !this.rs) return;
    const row = this.view().find((r) => this.idOf(r) === this.selectedId);
    if (!row) return;
    const cell = row[this.selectedCol];
    const text = isNull(cell) ? "" : cellText(cell);
    void navigator.clipboard?.writeText(text);
    toast("Cell value copied.");
  }

  private openCellMenu(ev: MouseEvent, row: Cell[], column: string, cell: Cell, editable: boolean) {
    document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
    const menu = el("div", { class: "ctxmenu" });
    menu.style.left = `${ev.clientX}px`;
    menu.style.top = `${ev.clientY}px`;
    const add = (label: string, fn: () => void) => {
      const b = el("button", { type: "button", text: label });
      b.onclick = () => {
        menu.remove();
        fn();
      };
      menu.append(b);
    };
    add("Copy cell value", () => this.copySelectedCell());
    add("Copy row", () => {
      const text = row.map((c) => (isNull(c) ? "" : cellText(c))).join("\t");
      void navigator.clipboard?.writeText(text);
      toast("Row copied.");
    });
    if (editable) add("Edit cell…", () => void this.editCell(row, column, cell));
    add("Delete selected rows", () => void this.deleteSelected());
    document.body.append(menu);
    const close = () => {
      menu.remove();
      document.removeEventListener("click", close);
    };
    setTimeout(() => document.addEventListener("click", close), 0);
  }

  private keyPairs(row: Cell[]): [string, Cell][] {
    if (!this.rs) return [];
    const idx = (name: string) => this.rs!.columns.findIndex((c) => c.name === name);
    return this.keys.map((k) => [k, row[idx(k)]] as [string, Cell]);
  }

  private async editCell(row: Cell[], column: string, old: Cell) {
    if (!this.editTarget) return;
    const target = this.editTarget;
    const input = el("input", { type: "text", value: isNull(old) ? "" : cellText(old) }) as HTMLInputElement;
    const setNull = el("input", { type: "checkbox", "aria-label": "Set NULL" }) as HTMLInputElement;
    const body = el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: `Column ${column}` }), input]),
      el("label", { class: "check" }, [setNull, el("span", { text: "Set NULL" })]),
      el("p", {
        class: "hint",
        text: `Target ${target.database}.${target.table}, matched by key: ${this.keys.join(", ")}. The SQL preview is shown before saving.`,
      }),
    ]);
    modal({
      title: "Edit cell value",
      body,
      buttons: [
        { label: "Cancel" },
        {
          label: "Preview & save",
          primary: true,
          onClick: async (close) => {
            const edited: Cell = setNull.checked ? { t: "null" } : { t: "text", v: input.value };
            // dialog edit ditutup lebih dulu: pratinjau SQL tampil sebagai satu dialog,
            // tidak bertumpuk di atas dialog edit.
            close();
            await this.submitEdit({
              database: target.database,
              table: target.table,
              kind: "update",
              key: this.keyPairs(row),
              values: [[column, edited]],
            });
            return false;
          },
        },
      ],
    });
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
    if (!this.rs || !this.editTarget) {
      toast("This result is not from a single table, so rows cannot be deleted.", "err");
      return;
    }
    if (!this.keys.length) {
      toast("This table has no primary key, so rows cannot be deleted safely.", "err");
      return;
    }
    const target = this.editTarget;
    const rows = this.view();
    const chosen = this.checkedIds.size
      ? rows.filter((r) => this.checkedIds.has(this.idOf(r)))
      : this.selectedId !== null
        ? rows.filter((r) => this.idOf(r) === this.selectedId)
        : [];
    if (!chosen.length) {
      toast("Select a row first.", "err");
      return;
    }
    const edits: RowEdit[] = chosen.map((row) => ({
      database: target.database,
      table: target.table,
      kind: "delete" as const,
      key: this.keyPairs(row),
      values: [],
    }));
    try {
      const previews: string[] = [];
      for (const edit of edits) previews.push(await api.previewEdit(edit));
      const ok = await confirmDialog(
        edits.length === 1 ? "Delete row" : `Delete ${edits.length} rows`,
        previews.join("\n"),
        true,
      );
      if (!ok) return;
      if (edits.length === 1) await api.applyEdit(edits[0]);
      else await api.applyBatch(edits);
      toast(edits.length === 1 ? "Row deleted." : `${edits.length} rows deleted.`);
      this.resetSelection();
      this.handlers.onPage(this.page);
    } catch (e) {
      errorModal("Failed to delete rows", describeError(e));
    }
  }

  async insertRow(values: [string, Cell][]) {
    if (!this.editTarget) {
      toast("This result is not from a single table, so rows cannot be inserted.", "err");
      return;
    }
    await this.submitEdit({
      database: this.editTarget.database,
      table: this.editTarget.table,
      kind: "insert",
      key: [],
      values,
    });
  }

  private updateStatus() {
    if (!this.rs) {
      this.statusText.textContent = "No results yet.";
      return;
    }
    const rows = this.view();
    const affected = this.rs.rows_affected;
    const target = this.editTarget ? `${this.editTarget.database}.${this.editTarget.table}` : "not a single table (edit off)";
    const bits = [
      `${rows.length} rows shown`,
      `${this.rs.elapsed_ms} ms`,
      affected > 0 ? `${affected} rows affected` : "",
      this.rs.truncated ? "result truncated (row limit)" : "",
      this.filter ? `filter: "${this.filter}"` : "",
      target,
      this.checkedIds.size ? `${this.checkedIds.size} selected` : "",
      // S17: penanda sortir-per-halaman ada di kepala kolom (dekat kontrol sortir),
      // bukan di bilah status ini.
    ].filter(Boolean);
    this.statusText.textContent = bits.join(" · ");
    this.pageLabel.textContent = ` page ${this.page} `;
    this.prevBtn.disabled = this.page <= 1;
    // N3: pernyataan tanpa result set (INSERT/UPDATE/DDL) tidak boleh punya pager,
    // karena paging akan menjalankan ulang pernyataan itu.
    const showPager = this.rs.columns.length > 0;
    for (const node of [this.prevBtn, this.pageLabel, this.nextBtn, this.sizeSelect, this.filterInput]) {
      node.style.display = showPager ? "" : "none";
    }
  }

  /// Tandai hasil di grid sebagai basi (mis. query terakhir gagal atau dibatalkan).
  /// Baris lama dibuang supaya tidak disangka hasil query yang baru.
  markStale(reason: string) {
    this.rs = null;
    this.resetSelection();
    this.renderEmpty();
    this.statusText.textContent = `No results (${reason}).`;
  }

  /// Metadata kolom hasil (nama + tipe) untuk dialog "Add row".
  columnMeta(): { name: string; type_name: string }[] {
    return this.rs ? this.rs.columns.map((c) => ({ name: c.name, type_name: c.type_name })) : [];
  }

  /// Nama kolom hasil yang sedang tampil (dipakai dialog "Add row").
  columnNames(): string[] {
    return this.rs ? this.rs.columns.map((c) => c.name) : [];
  }

  currentSql(): string {
    return this.rs?.sql ?? "";
  }

  currentDatabase(): string {
    return this.editTarget?.database ?? this.rs?.database ?? "";
  }

  currentTable(): string {
    return this.editTarget?.table ?? "";
  }
}
