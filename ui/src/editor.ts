// Tab editor SQL dengan CodeMirror 6.
import { autocompletion, closeBrackets, completeFromList } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { sql } from "@codemirror/lang-sql";
import { HighlightStyle, bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { el } from "./dialogs";
import { currentTheme } from "./theme";

// Warna sintaks datang dari variabel tema (--syn-*), bukan nilai tetap, supaya
// tema gelap tidak memakai palet terang.
const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--syn-keyword)", fontWeight: "600" },
  { tag: tags.string, color: "var(--syn-string)" },
  { tag: tags.number, color: "var(--syn-number)" },
  { tag: tags.comment, color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: tags.operator, color: "var(--syn-operator)" },
]);

/**
 * Tema CodeMirror mengikuti tema aplikasi. Tanpa ini CodeMirror menganggap
 * dirinya terang: aturan bawaannya `&light .cm-activeLine` (dua kelas) menang
 * atas `.cm-activeLine` di style.css (satu kelas), jadi baris kursor tetap
 * berlatar terang di tema gelap dan variabel --cm-active-line tidak pernah
 * terpakai. Dengan `{ dark: true }` aturan `&dark` yang dipakai, dan tema ini
 * memberi `.cm-activeLine` kekhususan yang sama sehingga variabel tema menang.
 */
function editorTheme(): Extension {
  return EditorView.theme(
    {
      "&": { backgroundColor: "var(--surface)", color: "var(--text)" },
      ".cm-content": { caretColor: "var(--text)" },
      ".cm-gutters": {
        backgroundColor: "var(--gutter-bg)",
        color: "var(--gutter-text)",
        borderRight: "1px solid var(--border-soft)",
      },
      ".cm-activeLine": { backgroundColor: "var(--cm-active-line)" },
      ".cm-activeLineGutter": { backgroundColor: "var(--cm-active-line)" },
      ".cm-selectionBackground": { backgroundColor: "var(--sel)" },
    },
    { dark: currentTheme() !== "light" },
  );
}

/** Satu Compartment dipakai semua tab: tema bisa diganti tanpa membuat state baru. */
const themeCompartment = new Compartment();

// Tema aplikasi berganti (Preferences): beri tahu setiap editor yang hidup,
// termasuk yang ada di dialog, supaya baris kursor tidak tertinggal terang.
if (typeof window !== "undefined") {
  window.addEventListener("sqlsan:theme", () => {
    for (const node of document.querySelectorAll<HTMLElement>(".cm-editor")) {
      const view = EditorView.findFromDOM(node);
      view?.dispatch({ effects: themeCompartment.reconfigure(editorTheme()) });
    }
  });
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type Tab = { id: string; title: string; view: EditorView; wrap: HTMLElement; dirty: boolean };

export class SqlEditor {
  readonly root: HTMLElement;
  private tabs: Tab[] = [];
  private active = "";
  private tabBar: HTMLElement;
  private host: HTMLElement;
  private completer: () => string[] = () => [];
  /** true setelah Escape: Tab berikutnya memindahkan fokus keluar editor. */
  private tabEscape = false;
  /** true setelah Shift+Escape: Shift+Tab berikutnya memindahkan fokus ke kontrol sebelumnya. */
  private tabEscapeBack = false;
  onRun?: (sql: string, selectionOnly: boolean) => void;
  onTabsChanged?: () => void;
  onCursor?: (line: number, col: number) => void;
  /** Dipanggil saat editor mendapat fokus: dipakai bilah status untuk menulis
   *  jalan keluar Tab, supaya pengguna papan ketik tidak terjebak di editor. */
  onFocusHint?: () => void;
  /** Konfirmasi sebelum menutup tab yang belum tersimpan. Mengembalikan true
   *  kalau tab boleh ditutup. Tanpa hook ini, tab kotor tidak bisa ditutup -
   *  lebih baik tab tertinggal daripada kueri hilang tanpa peringatan. */
  onCloseDirtyTab?: (title: string) => Promise<boolean>;
  /// Dipanggil setelah sebuah tab benar-benar ditutup, dengan id tab itu.
  /// Dipakai untuk melepas koneksi tetap tab tersebut.
  onTabClosed?: (id: string) => void;

  constructor() {
    this.root = el("div", { class: "editor" });
    this.tabBar = el("div", { class: "tabbar" });
    this.host = el("div", { class: "editor-host" });
    this.root.append(this.tabBar, this.host);
    // Jalan keluar Tab dipasang di DOM editor, bukan hanya di keymap
    // CodeMirror: dengan begitu Escape lalu Tab tetap bekerja walau keymap
    // pustaka berubah urutan atau ada penangan tombol lain di atasnya.
    this.root.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        this.tabEscape = true;
        window.setTimeout(() => {
          this.tabEscape = false;
        }, 2000);
        return;
      }
      if (ev.key === "Tab" && this.tabEscape && !ev.defaultPrevented) {
        this.tabEscape = false;
        ev.preventDefault();
        this.focusOut();
      }
    });
    this.root.addEventListener("focusin", (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest(".cm-content")) this.onFocusHint?.();
    });
  }

  /** Wadah tempat EditorView hidup (dipakai mengatur tinggi dari main.ts). */
  hostEl(): HTMLElement {
    return this.host;
  }

  /** CodeMirror tidak memantau ukuran wadahnya sendiri: minta ukur ulang. */
  measure() {
    for (const t of this.tabs) t.view.requestMeasure();
  }

  setCompletions(fn: () => string[]) {
    this.completer = fn;
  }

  /** Pindahkan fokus keluar dari editor (dipakai Escape lalu Tab). */
  focusOut() {
    // Escape lalu Tab harus mendarat di hasil kueri, bukan di tombol tab hasil:
    // urutan yang diharapkan pengguna papan ketik adalah editor, lalu grid.
    // Mendarat langsung di baris grid (baris terpilih kalau ada, kalau tidak
    // baris pertama), supaya panah langsung bekerja. Wadah grid hanya dipakai
    // kalau belum ada hasil.
    const row =
      document.querySelector<HTMLElement>(".grid-body .grid-row.selected") ??
      document.querySelector<HTMLElement>(".grid-body .grid-row");
    if (row) {
      row.focus();
      return;
    }
    const grid = document.querySelector<HTMLElement>(".grid[tabindex]");
    if (grid) {
      grid.focus();
      return;
    }
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE));
    const next = nodes.find((n) => this.root.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
    (next ?? nodes[0])?.focus?.();
  }

  /** Pindahkan fokus ke kontrol sebelum editor (dipakai Shift+Escape lalu Shift+Tab). */
  focusPrev() {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE));
    const before = nodes.filter(
      (n) => this.root.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING,
    );
    (before[before.length - 1] ?? nodes[nodes.length - 1])?.focus?.();
  }

  private makeState(doc: string): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        lineNumbers(),
        themeCompartment.of(editorTheme()),
        history(),
        drawSelection(),
        highlightActiveLine(),
        bracketMatching(),
        closeBrackets(),
        highlightSelectionMatches(),
        autocompletion({
          override: [
            (ctx) => {
              const word = ctx.matchBefore(/[\w]*/);
              if (!word || (word.from === word.to && !ctx.explicit)) return null;
              const options = this.completer().map((w) => ({ label: w, type: "keyword" }));
              return completeFromList(options)(ctx);
            },
          ],
        }),
        sql(),
        syntaxHighlighting(highlight),
        placeholder("Write SQL here. Ctrl+Enter runs everything or the selected text."),
        // Tab dipakai untuk indentasi, jadi jalan keluarnya harus terlihat di
        // editor itu sendiri, bukan hanya di bilah status.
        EditorView.contentAttributes.of({
          title: "Tab indents. Press Escape then Tab to move focus to the result grid.",
          "aria-description": "Tab indents. Press Escape then Tab to move focus to the result grid.",
        }),
        keymap.of([
          {
            key: "Mod-Enter",
            run: (v) => {
              this.runActive(v);
              return true;
            },
          },
          // Escape lalu Tab memindahkan fokus keluar editor, supaya keyboard
          // tidak terjebak di dalam CodeMirror.
          {
            key: "Escape",
            run: () => {
              this.tabEscape = true;
              window.setTimeout(() => {
                this.tabEscape = false;
              }, 2000);
              return false;
            },
          },
          // Shift+Escape lalu Shift+Tab: jalan keluar ke arah sebaliknya.
          {
            key: "Shift-Escape",
            run: () => {
              this.tabEscapeBack = true;
              window.setTimeout(() => {
                this.tabEscapeBack = false;
              }, 2000);
              return false;
            },
          },
          {
            key: "Tab",
            run: () => {
              if (!this.tabEscape) return false;
              this.tabEscape = false;
              this.focusOut();
              return true;
            },
          },
          {
            key: "Shift-Tab",
            run: () => {
              if (!this.tabEscapeBack) return false;
              this.tabEscapeBack = false;
              this.focusPrev();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const t = this.tabs.find((x) => x.id === this.active);
            if (t && !t.dirty) {
              t.dirty = true;
              this.renderTabs();
            }
          }
          if (u.selectionSet || u.docChanged || u.focusChanged) {
            const head = u.state.selection.main.head;
            const line = u.state.doc.lineAt(head);
            this.onCursor?.(line.number, head - line.from + 1);
          }
        }),
      ],
    });
  }

  private runActive(view: EditorView) {
    const sel = view.state.selection.main;
    const text = sel.empty ? view.state.doc.toString() : view.state.sliceDoc(sel.from, sel.to);
    this.onRun?.(text, !sel.empty);
  }

  addTab(title: string, content = ""): Tab {
    const id = `tab-${Math.random().toString(36).slice(2, 9)}`;
    // CodeMirror memaksa .cm-editor { display: flex !important }, jadi tab yang
    // tidak aktif harus disembunyikan lewat pembungkusnya, bukan view.dom.
    const wrap = el("div", { class: "tab-pane" });
    wrap.style.display = "none";
    this.host.append(wrap);
    const view = new EditorView({ state: this.makeState(content), parent: wrap });
    const tab: Tab = { id, title, view, wrap, dirty: false };
    this.tabs.push(tab);
    this.activate(id);
    return tab;
  }

  activate(id: string) {
    this.active = id;
    for (const t of this.tabs) t.wrap.style.display = t.id === id ? "block" : "none";
    this.renderTabs();
    const t = this.tabs.find((x) => x.id === id);
    t?.view.focus();
    this.onTabsChanged?.();
  }

  tabsList(): Tab[] {
    return this.tabs;
  }

  activeTab(): Tab | undefined {
    return this.tabs.find((t) => t.id === this.active);
  }

  activeSql(): string {
    return this.activeTab()?.view.state.doc.toString() ?? "";
  }

  /// Tandai tab aktif sudah dijalankan (titik "dirty" hilang).
  markClean() {
    const t = this.activeTab();
    if (!t) return;
    t.dirty = false;
    this.renderTabs();
  }

  isDirty(): boolean {
    return this.activeTab()?.dirty ?? false;
  }

  setSql(text: string) {
    const t = this.activeTab();
    if (!t) return;
    t.view.dispatch({ changes: { from: 0, to: t.view.state.doc.length, insert: text } });
    t.dirty = true;
    this.renderTabs();
  }

  closeTab(id: string) {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    // Tab bertanda kotor tidak dibuang diam-diam: satu klik tombol silang dulu
    // membuang kueri, dan persistTabs sesudahnya justru menyimpan daftar yang
    // sudah tanpa tab itu.
    if (this.tabs[i].dirty) {
      const title = this.tabs[i].title;
      const confirm = this.onCloseDirtyTab;
      if (!confirm) return;
      void confirm(title).then((ok) => {
        if (ok) this.forceCloseTab(id);
      });
      return;
    }
    this.forceCloseTab(id);
  }

  private forceCloseTab(id: string) {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    this.tabs[i].view.destroy();
    this.tabs[i].wrap.remove();
    this.tabs.splice(i, 1);
    if (this.active === id) {
      const next = this.tabs[Math.max(0, i - 1)];
      if (next) this.activate(next.id);
      else {
        this.active = "";
        this.renderTabs();
      }
    } else this.renderTabs();
    this.onTabsChanged?.();
    this.onTabClosed?.(id);
  }

  private renderTabs() {
    this.tabBar.innerHTML = "";
    for (const t of this.tabs) {
      const tabEl = el("div", { class: `tab${t.id === this.active ? " active" : ""}` });
      const label = el("span", { text: t.title + (t.dirty ? " •" : "") });
      label.onclick = () => this.activate(t.id);
      const x = el("button", { type: "button", class: "icon", text: "✕", title: "Close tab" });
      x.onclick = (ev) => {
        ev.stopPropagation();
        this.closeTab(t.id);
      };
      tabEl.append(label, x);
      this.tabBar.append(tabEl);
    }
    const add = el("button", { type: "button", class: "icon", text: "＋", title: "New tab" });
    add.onclick = () => this.addTab(`Query ${this.tabs.length + 1}`);
    this.tabBar.append(add);
  }
}

/** Pastikan minimal satu tab editor ada (dipakai saat start dan setelah connect). */
export function ensureEditorTab(editor: SqlEditor): void {
  if (!editor.activeTab()) editor.addTab("Query 1");
}
