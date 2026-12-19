// Grid hasil query: render virtual, sortir, filter, pilih baris, edit, salin sel.
// Prinsip penting:
//  - kontrol (kotak cari, pager) dibuat sekali di konstruktor, render hanya mengisi baris;
//  - pilihan disimpan sebagai id baris yang stabil, bukan indeks hasil sortir;
//  - edit/hapus hanya memakai tabel dari metadata kolom hasil (bukan tabel terakhir dibuka).
import type { ResultSet, RowEdit } from "./api";
import { api } from "./api";
import { confirmDialog, describeError, el, errorModal, menuKeyboard, modal, placeMenu, toast } from "./dialogs";
import { ROW_HEIGHT, cellText, filterRows, isNull, resultTable, sortRows, visibleRange, type Cell, type SortSpec } from "./lib";
import { copyText, rowsToText, type CopyFormat } from "./copy";
import { buildWhere } from "./where";
import { hasZeroDate, ZERO_DATE_NOTICE } from "./zero-date";

export { ROW_HEIGHT };

/// Keterangan kolom di kepala grid: nama, label tipe, dan tipe persis server
/// bila berbeda. P3-14: hasil ekspresi memakai label keluarga (number/text/...),
/// jadi tipe aslinya ditampilkan di sini supaya informasinya tidak hilang.
export function columnTooltip(c: { name: string; type_name: string; server_type?: string }): string {
  const asli = c.server_type && c.server_type !== c.type_name ? ` (${c.server_type})` : "";
  return `${c.name} · ${c.type_name}${asli}`;
}

/** Lebar bilah sempit: jsdom tidak punya matchMedia, jadi harus dijaga. */
function isNarrowViewport(): boolean {
  const mm = typeof window !== "undefined" ? window.matchMedia : undefined;
  return typeof mm === "function" ? mm.call(window, "(max-width: 1100px)").matches : false;
}

// Pesan "hasil bukan dari satu tabel": satu kalimat akibat, satu kalimat
// langkah berikutnya. Tanpa langkahnya pengguna hanya tahu bahwa tombolnya tidak
// bekerja, bukan kueri seperti apa yang harus dijalankan supaya bisa.
export const SINGLE_TABLE_CELLS =
  "Cells can only be edited in a result from one table. Run a query that selects from one table, then edit the cell.";
export const SINGLE_TABLE_DELETE =
  "Rows can only be deleted from a result from one table. Run a query that selects from one table, then delete the row.";
export const SINGLE_TABLE_INSERT =
  "Rows can only be added to a result from one table. Run a query that selects from one table, then add the row.";

export type GridHandlers = {
  onPage: (page: number) => void;
  getEditable: () => boolean;
  /** Dipanggil saat jumlah baris terpilih berubah (tombol Delete ikut aktif/nonaktif). */
  onSelectionChange?: (count: number) => void;
  /// Jumlah baris hasil berubah. Dipakai satu tempat untuk menurunkan keadaan
  /// tombol Export: hidup hanya kalau grid punya hasil, mati pada keadaan galat,
  /// batal, 0 baris, dan tanpa koneksi.
  onRowsChange?: (count: number) => void;
  /** Sumber kolom kunci; bisa diganti saat pengujian tanpa backend. */
  keyColumns?: (database: string, table: string) => Promise<string[]>;
  /** "Use as WHERE": kirim klausa siap tempel ke editor. */
  onUseWhere?: (clause: string) => void;
  /** "Load 200 more": ambil halaman berikutnya lalu tambahkan ke grid. */
  onLoadMore?: () => void;
  /** Lebar kolom berubah karena digeser pengguna. */
  onWidthsChanged?: (widths: Record<string, number>) => void;
  /** Keadaan kosong: satu langkah berikutnya yang bisa diklik. */
  onRunRequest?: () => void;
  /** Filter atau sortir berubah (tombol Use as WHERE ikut aktif/nonaktif). */
  onFilterChange?: () => void;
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
  private filterChip!: HTMLButtonElement;
  private sizeSelect!: HTMLSelectElement;
  private sizeLabel!: HTMLElement;
  /** Kueri membatasi barisnya sendiri (LIMIT), jadi paging tidak bisa menambah apa pun. */
  private queryLimit = false;
  private filterInput!: HTMLInputElement;
  private emptyState!: HTMLElement;
  private selectedId: number | null = null;
  private selectedCol: number | null = null;
  private pending = new Map<number, RowEdit>();
  private editableOverride: boolean | null = null;
  private checkedIds = new Set<number>();
  /// Benar saat renderRows() memulihkan fokus sendiri (bukan aksi pengguna).
  private restoringFocus = false;
  /// Teks bilah status untuk keadaan yang dipasang showNotice(), bukan hasil kueri.
  private noticeStatus: string | null = null;
  private rowIds = new Map<Cell[], number>();
  private editTarget: { database: string; table: string } | null = null;
  private keys: string[] = [];
  /** Filter per kolom, sejajar dengan this.rs.columns. */
  private colFilters: string[] = [];
  private filterRow!: HTMLElement;
  /** Lebar kolom per nama kolom, diingat lintas sesi lewat layout. */
  private colWidths: Record<string, number> = {};
  private loadMoreBtn!: HTMLButtonElement;
  /** Alasan baris yang sedang tampil tidak dapat dipercaya, atau null. */
  private staleReason: string | null = null;
  private staleBar!: HTMLElement;
  private clickTimer: number | null = null;

  constructor(private handlers: GridHandlers) {
    this.root = el("div", { class: "grid", role: "grid" });
    this.root.style.setProperty("--row-h", `${ROW_HEIGHT}px`);
    this.root.setAttribute("aria-label", "Query result");
    // Panel hasil bisa difokus sendiri: setelah memilih tab hasil, fokus masuk
    // ke sini, dan Tab berikutnya melanjutkan ke kontrol di dalam panel.
    this.root.tabIndex = 0;

    this.headRow = el("div", { class: "grid-row head-row", role: "row" });
    this.filterRow = el("div", { class: "grid-filter-row", role: "row", "aria-label": "Column filters" });
    // Penanda basi duduk di atas kepala kolom: baris lama tetap terlihat supaya
    // konteks tidak hilang, tetapi jelas tidak dapat dipercaya.
    this.staleBar = el("div", { class: "grid-stale", role: "status" });
    this.staleBar.style.display = "none";
    const head = el("div", { class: "grid-head" }, [this.staleBar, this.headRow, this.filterRow]);

    this.spacer = el("div", { class: "grid-spacer" });
    this.body = el("div", { class: "grid-body" });
    this.noRows = el("div", { class: "grid-norows", role: "status" });
    this.scroll = el("div", { class: "grid-scroll" }, [this.spacer, this.body, this.noRows]);
    this.scroll.onscroll = () => this.onScroll();

    const emptyRun = el("button", { type: "button", class: "empty-action", text: "Run (F9)" });
    emptyRun.onclick = () => this.handlers.onRunRequest?.();
    this.emptyState = el("div", { class: "empty-state" }, [
      el("strong", { text: "No results yet" }),
      el("span", { text: "Run a query with F9 or Ctrl+Enter; the rows appear here." }),
      emptyRun,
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
      placeholder: "Search loaded rows…",
      title: "Searches only the rows loaded so far, not the whole result",
      "aria-label": "Search the loaded rows",
    }) as HTMLInputElement;
    this.filterInput.oninput = () => {
      this.filter = this.filterInput.value;
      this.scroll.scrollTop = 0;
      this.resetSelection();
      this.renderRows();
      this.updateStatus();
    };
    this.loadMoreBtn = el("button", { type: "button", class: "load-more", text: "Load 200 more" }) as HTMLButtonElement;
    this.loadMoreBtn.title = "Fetch the next page and add its rows below the current ones";
    this.loadMoreBtn.style.display = "none";
    this.loadMoreBtn.onclick = () => this.handlers.onLoadMore?.();
    this.sizeLabel = el("span", { text: "  size " });
    // Chip filter: di jendela pendek teks status disembunyikan, jadi nilai filter
    // ditampilkan di sini supaya orang tidak menebak apa yang menyaring grid.
    this.filterChip = el("button", { type: "button", class: "filter-chip" }) as HTMLButtonElement;
    this.filterChip.title = "Remove the filters";
    this.filterChip.onclick = () => this.clearFilters();
    const pager = el("span", { class: "pager" }, [
      this.filterChip,
      this.loadMoreBtn,
      this.prevBtn,
      this.pageLabel,
      this.nextBtn,
      this.sizeLabel,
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

  /** Fokuskan panel hasil (dipakai saat tab Result dipilih dengan papan ketik). */
  focus() {
    this.root.focus();
  }

  setResult(rs: ResultSet) {
    // Penanda basi hanya hilang oleh hasil yang benar-benar baru, bukan oleh
    // sambungan yang pulih atau oleh tombol Run yang baru ditekan.
    this.clearStale();
    this.noticeStatus = null;
    this.rs = rs;
    this.sort = null;
    this.filter = "";
    this.colFilters = rs.columns.map(() => "");
    this.filterInput.value = "";
    this.resetSelection();
    this.pending.clear();
    this.rowIds.clear();
    rs.rows.forEach((row, i) => this.rowIds.set(row, i));
    this.notifyRows();
    this.editTarget = resultTable(rs.columns, rs.database);
    this.keys = [];
    this.buildHead();
    this.renderRows();
    this.updateStatus();
    this.handlers.onFilterChange?.();
    // Tampilan mungkin belum selesai ditata saat hasil tiba (panel baru diubah
    // ukurannya), dan render virtual menghitung baris dari tinggi tampak. Gambar
    // ulang sekali setelah tata letak selesai supaya baris tidak kosong.
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => this.redraw());
    void this.loadKeys();
  }

  clear() {
    this.rs = null;
    this.sort = null;
    this.filter = "";
    this.colFilters = [];
    this.filterInput.value = "";
    this.rowIds.clear();
    this.editTarget = null;
    this.keys = [];
    this.resetSelection();
    this.renderEmpty();
    this.notifyRows();
    this.handlers.onFilterChange?.();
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
    // Tanpa hasil tidak ada kolom; kepala kolom hanya memakan ruang panel.
    this.root.classList.add("no-result");
    this.headRow.innerHTML = "";
    this.filterRow.innerHTML = "";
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
    let rows = this.rs.rows;
    const active = this.colFilters.map((v) => v.trim());
    if (active.some(Boolean)) {
      rows = rows.filter((row) =>
        active.every((needle, i) => {
          if (!needle) return true;
          const cell = row[i];
          return cell !== undefined && cellText(cell).toLowerCase().includes(needle.toLowerCase());
        }),
      );
    }
    return sortRows(filterRows(rows, this.filter), this.sort);
  }

  private buildHead() {
    this.headRow.innerHTML = "";
    this.emptyState.style.display = "none";
    this.root.classList.remove("no-result");
    this.root.classList.remove("notice");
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
        title: columnTooltip(c),
        "aria-sort": "none",
      });
      cell.dataset.col = String(i);
      cell.append(el("span", { class: "label", text: c.name }), el("span", { class: "arrow", text: "" }));
      const grip = el("span", { class: "col-resize", title: "Drag to resize this column" });
      grip.onclick = (ev) => ev.stopPropagation();
      grip.onpointerdown = (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        const startX = (ev as PointerEvent).clientX;
        const startWidth = this.widthOf(c.name);
        const move = (e: PointerEvent) => {
          this.colWidths[c.name] = Math.max(56, Math.round(startWidth + e.clientX - startX));
          this.applyWidths();
        };
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          this.handlers.onWidthsChanged?.({ ...this.colWidths });
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      };
      cell.append(grip);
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
    this.buildFilterRow();
    this.applyWidths();
  }

  /** Baris filter di bawah kepala kolom: satu kotak per kolom, tanpa SQL. */
  private buildFilterRow() {
    this.filterRow.innerHTML = "";
    if (!this.rs) return;
    this.filterRow.append(
      el("div", { class: "grid-cell rownum" }),
      el("div", { class: "grid-cell check" }),
    );
    this.rs.columns.forEach((c, i) => {
      const wrap = el("div", {
        class: "grid-cell filter-cell",
        title: "Filters only the rows loaded so far",
      });
      const input = el("input", {
        type: "search",
        class: "col-filter",
        placeholder: "Filter",
        "aria-label": `Filter column ${c.name}`,
        title: `Filter ${c.name}: type text, or a comparison such as >10`,
      }) as HTMLInputElement;
      input.value = this.colFilters[i] ?? "";
      input.oninput = () => {
        this.colFilters[i] = input.value;
        this.scroll.scrollTop = 0;
        this.resetSelection();
        this.renderRows();
        this.updateStatus();
        this.handlers.onFilterChange?.();
      };
      wrap.append(input);
      wrap.dataset.col = String(i);
      this.filterRow.append(wrap);
    });
    this.applyWidths();
  }

  /** Tinggi baris dari computed style (satu sumber: --row-h), bukan angka cadangan. */
  private rowHeight(): number {
    const raw = getComputedStyle(this.root).getPropertyValue("--row-h").trim();
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) && n > 0 ? n : ROW_HEIGHT;
  }

  private widthOf(name: string): number {
    const w = this.colWidths[name];
    return Number.isFinite(w) && w >= 56 ? w : 150;
  }

  /** Terapkan lebar kolom yang diingat ke kepala dan badan grid. */
  private applyWidths() {
    if (!this.rs) return;
    const cells = [...this.headRow.querySelectorAll<HTMLElement>(".grid-cell[data-col]")];
    for (const cell of cells) {
      const name = this.rs.columns[Number(cell.dataset.col)]?.name;
      if (!name) continue;
      cell.style.flex = `0 0 ${this.widthOf(name)}px`;
    }
    for (const cell of this.filterRow.querySelectorAll<HTMLElement>(".filter-cell[data-col]")) {
      const name = this.rs.columns[Number(cell.dataset.col)]?.name;
      if (!name) continue;
      cell.style.flex = `0 0 ${this.widthOf(name)}px`;
    }
    for (const cell of this.body.querySelectorAll<HTMLElement>(".grid-cell[data-col]")) {
      const name = this.rs.columns[Number(cell.dataset.col)]?.name;
      if (!name) continue;
      cell.style.flex = `0 0 ${this.widthOf(name)}px`;
    }
  }

  /** Lebar kolom dari sesi sebelumnya (dipanggil main setelah hasil pertama). */
  setColumnWidths(widths: Record<string, number>) {
    this.colWidths = { ...widths };
    this.applyWidths();
  }

  /** Halaman yang sedang tampil. */
  pageNumber(): number {
    return this.page;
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
    this.handlers.onFilterChange?.();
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
    // Kepala kolom DAN baris filter harus ikut geseran horizontal badan grid,
    // kalau tidak kotak filter tampak di bawah kolom yang salah.
    const shift = `translateX(${-this.scroll.scrollLeft}px)`;
    this.headRow.style.transform = shift;
    this.filterRow.style.transform = shift;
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
      const searchOnly = this.filter.trim() !== "" && this.colFilters.every((v) => v.trim() === "");
      const filtering = this.activeFilterCount() > 0;
      this.noRows.append(
        el("strong", {
          text: searchOnly
            ? `No loaded row matches "${this.filter}".`
            : filtering
              ? "No loaded rows match the active filters."
              : "The query returned 0 rows.",
        }),
        el("span", {
          // Filter hanya menyaring baris yang sudah dimuat; jangan berpura-pura
          // seluruh hasil sudah dicari.
          text: filtering
            ? "Search and column filters only look at the rows loaded so far. Clear them to see the loaded rows again, or load more rows with \"Load 200 more\" to search further."
            : "Run a different query to see rows here.",
        }),
      );
      // Setiap keadaan kosong harus punya satu langkah yang bisa diklik.
      const action = filtering
        ? el("button", { type: "button", class: "empty-action", text: "Clear filters" })
        : el("button", { type: "button", class: "empty-action", text: "Run again" });
      if (filtering) {
        action.onclick = () => this.clearFilters();
      } else {
        action.onclick = () => this.handlers.onRunRequest?.();
      }
      this.noRows.append(action);
      this.updateStatus();
      return;
    }
    // Tinggi baris dibaca dari computed style; viewport baris memakai
    // clientHeight area scroll, yang sudah bersih dari kepala kolom dan baris
    // filter (keduanya di luar area scroll).
    const rowH = this.rowHeight();
    if (this.scroll.clientHeight > 0 && this.scroll.clientHeight < rowH) {
      // Ruang tidak cukup untuk satu baris utuh: lebih baik area kosong dengan
      // pesan daripada baris separuh yang menempel di bilah status.
      this.body.innerHTML = "";
      this.spacer.style.height = "0px";
      this.noRows.style.display = "flex";
      this.noRows.replaceChildren(
        el("strong", { text: "Not enough room to show rows." }),
        el("span", { text: "Enlarge the window or drag the splitter down to give the results more space." }),
      );
      this.updateStatus();
      return;
    }
    // Fokus harus bertahan saat baris dibangun ulang (gulir, seleksi, navigasi
    // panah). Tanpa ini baris yang difokus hilang dari DOM, fokus jatuh ke body,
    // dan cincin fokus tidak pernah tergambar.
    const focusedIndex = this.body.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).getAttribute("aria-rowindex")
      : null;
    this.spacer.style.height = `${rows.length * rowH}px`;
    // Kolom nomor baris tidak pernah dipotong: lebarnya mengikuti jumlah digit
    // nomor terbesar yang ada di hasil, bukan angka tetap 38 px yang membuat
    // "19994" menjadi "1..". Angka kecil tetap lega karena minimum 3 digit.
    const digits = Math.max(3, String(Math.max(1, rows.length)).length);
    // Lebar dalam px, bukan ch: kepala kolom memakai ukuran huruf lebih kecil,
    // sehingga lebar berbasis ch membuat kepala lebih sempit daripada sel data.
    this.root.style.setProperty("--rownum-digits", String(digits));
    this.root.style.setProperty("--rownum-width", `${Math.round((18 + digits * 6.7) * 10) / 10}px`);
    const { start, end } = visibleRange(this.scroll.scrollTop, this.scroll.clientHeight, rowH, rows.length);
    this.body.innerHTML = "";
    this.body.style.transform = `translateY(${start * rowH}px)`;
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
          // Klik = salin sel (dengan konfirmasi kecil). Dua klik tetap mengedit,
          // jadi salinan ditunda sebentar dan dibatalkan oleh dblclick.
          this.scheduleCellCopy(row, ci);
        };
        div.ondblclick = () => {
          this.cancelCellCopy();
          this.select(id, ci);
          if (editable) void this.editCell(row, this.rs!.columns[ci].name, cell);
          else if (this.editTarget) toast("Editing needs a primary key in this result.", "err");
          else toast(SINGLE_TABLE_CELLS, "err");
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
        if (this.restoringFocus) return;
        if (this.selectedId !== id) this.select(id, null);
      };
      this.body.append(rowEl);
    }
    this.body.setAttribute("aria-rowcount", String(rows.length));
    if (focusedIndex !== null) {
      const again = this.body.querySelector<HTMLElement>(`.grid-row[aria-rowindex="${focusedIndex}"]`);
      if (again && document.activeElement !== again) {
        // Pemulihan fokus bukan aksi pengguna: onfocus tidak boleh memilih ulang
        // baris, karena renderRows() juga dipakai untuk mereset pilihan.
        this.restoringFocus = true;
        again.focus({ preventScroll: true });
        this.restoringFocus = false;
      }
    }
    this.applyWidths();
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
    // Shift+Tab dari wadah grid kembali ke editor SQL: jalan pulang yang pendek
    // untuk pengguna papan ketik, tanpa harus melewati seluruh kontrol panel hasil.
    const firstRow = ev.target instanceof HTMLElement ? ev.target.closest(".grid-row") : null;
    if (ev.key === "Tab" && ev.shiftKey && (ev.target === this.root || firstRow?.getAttribute("aria-rowindex") === "1")) {
      const editor = document.querySelector<HTMLElement>(".cm-content");
      if (editor) {
        ev.preventDefault();
        editor.focus();
        return;
      }
    }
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
    // WCAG 2.1.1: menu baris harus bisa dibuka tanpa mouse.
    if (ev.key === "ContextMenu" || (ev.shiftKey && ev.key === "F10")) {
      const rows = this.view();
      if (!rows.length || !this.rs) return;
      const row = rows.find((r) => this.idOf(r) === this.selectedId) ?? rows[0];
      const col = this.selectedCol ?? 0;
      const column = this.rs.columns[col]?.name ?? "";
      const cell = row[col];
      const rowEl =
        (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".grid-row") ??
        this.body.querySelector<HTMLElement>(".grid-row");
      if (!rowEl) return;
      ev.preventDefault();
      const rect = rowEl.getBoundingClientRect();
      this.openCellMenu(
        { clientX: rect.left + 40, clientY: rect.bottom, target: rowEl } as unknown as MouseEvent,
        row,
        column,
        cell,
        this.canEdit(),
      );
      return;
    }
    // Navigasi baris: panah, Home/End, Page Up/Page Down, dan Ctrl+Home/Ctrl+End.
    const rows = this.view();
    if (!rows.length) return;
    const current = this.selectedId === null ? -1 : rows.findIndex((r) => this.idOf(r) === this.selectedId);
    const page = Math.max(1, Math.floor((this.scroll?.clientHeight ?? 300) / ROW_HEIGHT) - 1);
    let next = current;
    switch (ev.key) {
      case "ArrowDown":
        next = current < 0 ? 0 : Math.min(rows.length - 1, current + 1);
        break;
      case "ArrowUp":
        next = current < 0 ? rows.length - 1 : Math.max(0, current - 1);
        break;
      case "Home":
        // Home: kolom pertama pada baris ini. Ctrl+Home: baris pertama, kolom pertama.
        next = ev.ctrlKey || ev.metaKey ? 0 : current < 0 ? 0 : current;
        break;
      case "End":
        next = ev.ctrlKey || ev.metaKey ? rows.length - 1 : current < 0 ? rows.length - 1 : current;
        break;
      case "PageDown":
        next = Math.min(rows.length - 1, (current < 0 ? 0 : current) + page);
        break;
      case "PageUp":
        next = Math.max(0, (current < 0 ? 0 : current) - page);
        break;
      default:
        return;
    }
    // Home/End tanpa Ctrl juga memindahkan kolom, sesuai kebiasaan grid.
    let col = this.selectedCol;
    if ((ev.key === "Home" || ev.key === "End") && this.rs) {
      col = ev.key === "Home" ? 0 : this.rs.columns.length - 1;
    }
    if (next === current && col === this.selectedCol && ev.key !== "Home" && ev.key !== "End") return;
    ev.preventDefault();
    this.select(this.idOf(rows[next]), col);
    // Baris dirender hanya di sekitar viewport, dan select() membangun ulang
    // barisnya: fokus harus dipasang pada elemen BARU. Kalau baris tujuan belum
    // dirender (Ctrl+End, PageDown jauh), gulir dulu lalu fokus setelah render.
    const focusRow = () => {
      const target = this.body.querySelector<HTMLElement>(`.grid-row[aria-rowindex="${next + 1}"]`);
      if (!target) return false;
      target.focus();
      target.scrollIntoView({ block: "nearest" });
      return true;
    };
    if (focusRow()) return;
    this.scroll.scrollTop = Math.max(0, next * ROW_HEIGHT - Math.floor(this.scroll.clientHeight / 2));
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(focusRow);
    else focusRow();
  }

  private copySelectedCell() {
    if (this.selectedId === null || this.selectedCol === null || !this.rs) return;
    const row = this.view().find((r) => this.idOf(r) === this.selectedId);
    if (!row) return;
    const cell = row[this.selectedCol];
    const text = isNull(cell) ? "" : cellText(cell);
    void copyText(text).then((ok) => toast(ok ? "Cell value copied." : "Could not copy the cell.", ok ? "ok" : "err"));
  }

  private scheduleCellCopy(row: Cell[], col: number) {
    this.cancelCellCopy();
    const cell = row[col];
    const text = isNull(cell) ? "" : cellText(cell);
    this.clickTimer = window.setTimeout(() => {
      this.clickTimer = null;
      void copyText(text).then((ok) => {
        if (ok) toast(text === "" ? "NULL copied." : "Copied: " + (text.length > 40 ? text.slice(0, 40) + "…" : text));
        else toast("Could not copy the cell.", "err");
      });
    }, 220);
  }

  private cancelCellCopy() {
    if (this.clickTimer !== null) {
      window.clearTimeout(this.clickTimer);
      this.clickTimer = null;
    }
  }

  /** Baris yang dipilih untuk disalin: baris tercentang, atau baris aktif. */
  selectedRows(): Cell[][] {
    const rows = this.view();
    if (this.checkedIds.size) return rows.filter((r) => this.checkedIds.has(this.idOf(r)));
    if (this.selectedId !== null) return rows.filter((r) => this.idOf(r) === this.selectedId);
    return [];
  }

  /** Salin baris terpilih sebagai CSV, JSON, atau INSERT. */
  async copyRows(format: CopyFormat): Promise<void> {
    if (!this.rs) return toast("No results to copy.", "err");
    const rows = this.selectedRows();
    if (!rows.length) return toast("Select a row first.", "err");
    const columns = this.rs.columns.map((c) => c.name);
    const table = this.currentTable();
    if (format === "insert" && !table) {
      return toast("SQL INSERT needs a result from a single table.", "err");
    }
    const db = this.currentDatabase();
    const target = db ? `${db}.${table}` : table;
    const text = rowsToText(format, target, columns, rows);
    const ok = await copyText(text);
    toast(
      ok ? `${rows.length} row(s) copied as ${format === "insert" ? "SQL INSERT" : format.toUpperCase()}.` : "Could not copy the rows.",
      ok ? "ok" : "err",
    );
  }

  /** Klausa WHERE/ORDER BY dari filter dan sortir yang aktif (kosong bila tidak ada). */
  buildWhereClause(): string {
    if (!this.rs) return "";
    return buildWhere({
      columns: this.rs.columns.map((c) => ({ name: c.name, type_name: c.type_name })),
      filters: this.colFilters,
      global: this.filter,
      sort: this.sort,
    });
  }

  /** Buang semua filter (kolom dan kotak cari) lalu tampilkan semua baris. */
  clearFilters() {
    this.filter = "";
    this.filterInput.value = "";
    this.colFilters = (this.rs?.columns ?? []).map(() => "");
    for (const input of Array.from(this.filterRow.querySelectorAll<HTMLInputElement>(".col-filter"))) input.value = "";
    this.resetSelection();
    this.renderRows();
    this.updateStatus();
    this.handlers.onFilterChange?.();
  }

  /** Ada filter atau sortir yang bisa ditulis menjadi WHERE? */
  canUseWhere(): boolean {
    return this.activeFilterCount() > 0 || this.sort !== null;
  }

  /** Jumlah filter kolom + kotak cari yang aktif (untuk label tombol). */
  activeFilterCount(): number {
    return this.colFilters.filter((v) => v.trim()).length + (this.filter.trim() ? 1 : 0);
  }

  /** Tampilkan tombol "Load 200 more" saat halaman terakhir masih penuh. */
  setLoadMore(visible: boolean, label = "Load 200 more") {
    this.loadMoreBtn.textContent = label;
    // Tooltip mengikuti page size, bukan angka tetap.
    this.loadMoreBtn.title = `Fetch the next ${this.pageSize} rows and add them below the current ones`;
    // Permintaan "boleh tampil" disimpan: updateStatus() menyembunyikannya saat
    // hasil kosong, lalu memulihkannya dari sini ketika ada baris lagi.
    this.loadMoreBtn.dataset.wanted = visible && !this.queryLimit ? "1" : "0";
    this.loadMoreBtn.style.display = visible && !this.queryLimit ? "" : "none";
  }

  /// Kueri ber-LIMIT: paging tidak bisa menambah baris (backend tidak menempelkan
  /// OFFSET saat SQL punya LIMIT), jadi kontrol pager yang tidak berbuat apa-apa
  /// disembunyikan dan bilah status menyebut sumber batasnya.
  setQueryLimit(limited: boolean) {
    this.queryLimit = limited;
    const show = limited ? "none" : "";
    this.prevBtn.style.display = show;
    this.nextBtn.style.display = show;
    this.pageLabel.style.display = show;
    this.sizeLabel.style.display = show;
    this.sizeSelect.style.display = show;
    if (limited) this.loadMoreBtn.style.display = "none";
    this.updateStatus();
  }

  /** Tambahkan halaman berikutnya ke hasil yang sudah tampil. */
  appendResult(rs: ResultSet) {
    if (!this.rs) return this.setResult(rs);
    const base = this.rs.rows.length;
    rs.rows.forEach((row, i) => {
      this.rowIds.set(row, base + i);
      this.rs!.rows.push(row);
    });
    this.rs.truncated = rs.truncated;
    this.renderRows();
  }

  private openCellMenu(ev: MouseEvent, row: Cell[], column: string, cell: Cell, editable: boolean) {
    document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
    const menu = el("div", { class: "ctxmenu" });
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
      void copyText(text).then((ok) => toast(ok ? "Row copied." : "Could not copy the row.", ok ? "ok" : "err"));
    });
    menu.append(el("div", { class: "ctx-sep" }));
    const count = this.selectedRows().length;
    const what = count > 1 ? `${count} rows` : "row";
    add(`Copy ${what} as CSV`, () => void this.copyRows("csv"));
    add(`Copy ${what} as JSON`, () => void this.copyRows("json"));
    if (this.currentTable()) add(`Copy ${what} as SQL INSERT`, () => void this.copyRows("insert"));
    if (this.activeFilterCount() || this.sort) {
      add("Use filters as WHERE", () => this.handlers.onUseWhere?.(this.buildWhereClause()));
    }
    menu.append(el("div", { class: "ctx-sep" }));
    if (editable) add("Edit cell…", () => void this.editCell(row, column, cell));
    add("Delete selected rows", () => void this.deleteSelected());
    placeMenu(menu, ev.clientX, ev.clientY);
    // Pembuka menu adalah baris yang diklik (sel sendiri tidak bisa difokus), jadi
    // Escape mengembalikan fokus ke baris itu.
    // Pembuka menu untuk Escape: baris yang diklik, atau baris terpilih saat menu
    // dibuka dengan papan ketik (event sintetis tidak punya target).
    const opener =
      (ev.target as HTMLElement | null)?.closest<HTMLElement>(".grid-row") ??
      this.body.querySelector<HTMLElement>(".grid-row.selected") ??
      this.body.querySelector<HTMLElement>(".grid-row");
    const close = () => {
      menu.remove();
      document.removeEventListener("click", close);
      // Fokus kembali ke baris yang MASIH ada: baris pembuka bisa sudah dibangun
      // ulang, dan memfokuskan elemen yang sudah lepas dari dokumen tidak
      // melakukan apa pun (fokus jatuh ke body).
      const back =
        this.body.querySelector<HTMLElement>(".grid-row.selected") ??
        this.body.querySelector<HTMLElement>(".grid-row");
      back?.focus?.();
    };
    menuKeyboard(menu, null, close);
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
      const action =
        edit.kind === "insert" ? "Insert this row?" : edit.kind === "delete" ? "Delete this row?" : "Save this change?";
      const label = edit.kind === "insert" ? "Insert row" : edit.kind === "delete" ? "Delete row" : "Save row";
      const ok = await confirmDialog(action, sql, edit.kind === "delete", label);
      if (!ok) return;
      // Baris yang sudah diubah atau dihapus orang lain membuat UPDATE/DELETE
      // mengenai nol baris; mengklaim "saved" di situ adalah kebohongan.
      const affected = await api.applyEdit(edit);
      if (affected === 0) {
        toast(
          "No rows changed: the row may have been changed or deleted by someone else. The data has been refreshed.",
          "err",
        );
      } else {
        toast(affected === 1 ? "Changes saved." : `Changes saved in ${affected} rows.`);
        // P2-8: nilai 0000-00-00 tidak portabel ke MySQL 8. Simpan tetap
        // dilakukan; pengguna hanya diberi tahu apa yang baru saja ia simpan.
        if (hasZeroDate([...edit.values, ...edit.key].map(([, c]) => c))) {
          toast(ZERO_DATE_NOTICE, "warn");
        }
      }
      this.handlers.onPage(this.page);
    } catch (e) {
      errorModal("Failed to save changes", e);
    }
  }

  async deleteSelected() {
    if (!this.rs || !this.editTarget) {
      toast(SINGLE_TABLE_DELETE, "err");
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
        edits.length === 1 ? "Delete row" : `Delete ${edits.length} rows`,
      );
      if (!ok) return;
      const affected =
        edits.length === 1 ? await api.applyEdit(edits[0]) : (await api.applyBatch(edits)).affected;
      if (affected === 0) {
        toast(
          "No rows deleted: the row may have been deleted or changed by someone else. The data has been refreshed.",
          "err",
        );
      } else if (affected < edits.length) {
        toast(
          `${affected} of ${edits.length} rows deleted; the rest were already changed or deleted. The data has been refreshed.`,
          "err",
        );
      } else {
        toast(edits.length === 1 ? "Row deleted." : `${affected} rows deleted.`);
      }
      this.resetSelection();
      this.handlers.onPage(this.page);
    } catch (e) {
      errorModal("Failed to delete rows", describeError(e));
    }
  }

  async insertRow(values: [string, Cell][]) {
    if (!this.editTarget) {
      toast(SINGLE_TABLE_INSERT, "err");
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
      // Keadaan yang dipasang showNotice() menyebut keadaannya sendiri; render
      // ulang apa pun tidak boleh menimpanya dengan "No results yet."
      this.statusText.textContent = this.noticeStatus ?? "No results yet.";
      return;
    }
    const rows = this.view();
    const affected = this.rs.rows_affected;
    // Katalog keadaan 3: hasil kosong yang sah disebut "0 rows · 0.42 s", bukan
    // "0 rows shown" dengan satuan milidetik yang tidak berguna bagi pembaca.
    if (rows.length === 0 && !this.filter && this.activeFilterCount() === 0) {
      const seconds = (this.rs.elapsed_ms / 1000).toFixed(2);
      this.statusText.textContent = `0 rows · ${seconds} s`;
      this.root.classList.remove("filtering");
      // Tidak ada halaman lain: kontrol paginasi dan "Load more" disembunyikan,
      // bukan dibiarkan tampak bisa dipakai.
      this.prevBtn.style.display = "none";
      this.nextBtn.style.display = "none";
      this.sizeSelect.style.display = "none";
      this.sizeLabel.style.display = "none";
      this.loadMoreBtn.style.display = "none";
      return;
    }
    this.prevBtn.style.display = "";
    this.nextBtn.style.display = "";
    this.sizeSelect.style.display = "";
    this.sizeLabel.style.display = "";
    this.loadMoreBtn.style.display = this.loadMoreBtn.dataset.wanted === "1" ? "" : "none";
    const target = this.editTarget ? `${this.editTarget.database}.${this.editTarget.table}` : "not a single table (edit off)";
    // Di bilah sempit ruang pager sempit: keterangan truncation sudah ada di toolbar
    // hasil dan target edit dipakai di tempat lain, jadi keduanya tidak ditulis di
    // sini supaya tidak ada teks terpotong yang terbaca seperti kerusakan.
    const narrow = isNarrowViewport();
    const bits = [
      `${rows.length} rows shown`,
      `${this.rs.elapsed_ms} ms`,
      affected > 0 ? `${affected} rows affected` : "",
      this.rs.truncated && !narrow ? "result truncated (row limit)" : "",
      // Satu keterangan singkat: jumlah baris berasal dari LIMIT di kueri pengguna.
      this.queryLimit ? "query LIMIT" : "",
      this.filter ? `filter: "${this.filter}"` : "",
      this.colFilters.some((v) => v.trim()) ? `${this.colFilters.filter((v) => v.trim()).length} column filter(s)` : "",
      narrow ? "" : target,
      this.checkedIds.size ? `${this.checkedIds.size} selected` : "",
      // S17: penanda sortir-per-halaman ada di kepala kolom (dekat kontrol sortir),
      // bukan di bilah status ini.
    ].filter(Boolean);
    this.statusText.textContent = bits.join(" · ");
    // Penanda kelas supaya CSS bisa menampilkan keterangan filter di jendela
    // pendek: di sana teks status disembunyikan, dan filter yang aktif tidak
    // boleh jadi tak terlihat.
    const filtering = this.activeFilterCount() > 0;
    this.root.classList.toggle("filtering", filtering);
    if (filtering) {
      const search = this.filter.trim();
      const cols = this.colFilters.filter((v) => v.trim()).length;
      const parts = [search ? `filter: "${search}"` : "", cols ? `${cols} column filter(s)` : ""].filter(Boolean);
      this.filterChip.textContent = parts.join(" · ");
      this.filterChip.title = `Remove the filters: ${parts.join(" · ")}`;
    }
    this.pageLabel.textContent = ` page ${this.page} `;
    this.prevBtn.disabled = this.page <= 1;
    // Halaman berikutnya hanya mungkin kalau kueri ini bisa dipaginasi dan halaman
    // ini terisi penuh. Tanpa syarat itu tombolnya hanya janji kosong (dulu selalu
    // mati karena tidak ada yang menyalakannya).
    const fullPage = this.pageSize > 0 && this.rs.rows.length >= this.pageSize;
    this.nextBtn.disabled = !(this.rs.pageable === true && fullPage);
    // N3: pernyataan tanpa result set (INSERT/UPDATE/DDL) tidak boleh punya pager,
    // karena paging akan menjalankan ulang pernyataan itu.
    // Pager juga disembunyikan saat kueri membatasi barisnya sendiri: paging tidak
    // bisa menambah apa pun, jadi kontrolnya hanya menyesatkan.
    const showPager = this.rs.columns.length > 0 && !this.queryLimit;
    for (const node of [this.prevBtn, this.pageLabel, this.nextBtn, this.sizeLabel, this.sizeSelect, this.filterInput]) {
      node.style.display = showPager ? "" : "none";
    }
  }

  /// Tandai hasil di grid sebagai basi (mis. query terakhir gagal atau dibatalkan).
  /// Baris lama dibuang supaya tidak disangka hasil query yang baru.
  /// Keadaan grid yang bukan hasil kueri: satu judul, satu kalimat sebab, satu
  /// tombol tindakan. Hasil lama dibuang lebih dulu supaya tidak ada baris yang
  /// tampak seperti hasil keadaan baru.
  showNotice(notice: {
    title: string;
    body: string;
    status: string;
    actionLabel?: string;
    onAction?: () => void;
  }) {
    this.rs = null;
    this.root.classList.add("notice");
    this.resetSelection();
    this.renderEmpty();
    this.emptyState.replaceChildren();
    this.emptyState.append(
      el("strong", { text: notice.title }),
      el("span", { text: notice.body }),
    );
    if (notice.actionLabel && notice.onAction) {
      const action = el("button", { type: "button", class: "empty-action", text: notice.actionLabel });
      action.onclick = () => notice.onAction?.();
      this.emptyState.append(action);
    }
    this.emptyState.style.display = "flex";
    this.noticeStatus = notice.status;
    this.statusText.textContent = notice.status;
    this.notifyRows();
    // Keadaan notice tidak punya halaman: kontrol paginasi disembunyikan.
    this.prevBtn.style.display = "none";
    this.nextBtn.style.display = "none";
    this.sizeSelect.style.display = "none";
    this.sizeLabel.style.display = "none";
    this.loadMoreBtn.style.display = "none";
  }

  /// Halaman berikutnya gagal dimuat. Baris lama tidak boleh tampak seperti
  /// hasil kueri yang baru gagal (S6).
  ///
  /// Panel dan bilah status memakai pola yang sama dengan keadaan lain: satu
  /// kalimat keadaan, satu kalimat langkah berikutnya, dan bilah status memakai
  /// kalimat keadaan yang sama. Dulu keadaan ini kembali ke panel "No results
  /// yet" dan bilah status menulis "No results (last query failed)": dua bentuk
  /// untuk satu keadaan, dengan keterangan gagalnya hanya di dalam tanda kurung.
  markPageFailed() {
    this.showNotice({
      title: "Query failed. No rows are shown.",
      body: "That page did not load. The rows from the previous page were cleared; run the query again.",
      status: "Query failed.",
      actionLabel: "Run again",
      onAction: () => this.handlers.onRunRequest?.(),
    });
  }

  /// Baris yang sedang tampil ditandai basi: isinya dari kueri sebelumnya.
  /// Baris TIDAK dibuang, karena konteksnya masih berguna; yang berubah hanya
  /// keterangannya. Penanda dilepas oleh setResult() saat hasil baru tiba,
  /// bukan oleh sambungan yang pulih.
  markRowsStale(reason: string) {
    if (this.rs === null) return;
    this.staleReason = reason;
    this.root.classList.add("stale");
    this.staleBar.textContent = `${reason} The rows below come from the previous query and may be out of date.`;
    this.staleBar.style.display = "flex";
    this.statusText.textContent = `${reason} Showing the previous result.`;
  }

  clearStale() {
    if (this.staleReason === null) return;
    this.staleReason = null;
    this.root.classList.remove("stale");
    this.staleBar.style.display = "none";
    this.staleBar.textContent = "";
  }

  isStale(): boolean {
    return this.staleReason !== null;
  }

  /// Beri tahu pemanggil jumlah baris sekarang. Dipanggil dari setiap jalur yang
  /// mengubah isi grid, supaya keadaan tombol tidak bergantung pada ingatan
  /// masing-masing jalur.
  private notifyRows(): void {
    this.handlers.onRowsChange?.(this.rowCount());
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
