// Tab editor SQL dengan CodeMirror 6.
import { autocompletion, closeBrackets, completeFromList } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { sql } from "@codemirror/lang-sql";
import { HighlightStyle, bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { el } from "./dialogs";

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "#7c3aed", fontWeight: "600" },
  { tag: tags.string, color: "#0f766e" },
  { tag: tags.number, color: "#b45309" },
  { tag: tags.comment, color: "#6b7280", fontStyle: "italic" },
  { tag: tags.operator, color: "#b91c1c" },
]);

export type Tab = { id: string; title: string; view: EditorView; dirty: boolean };

export class SqlEditor {
  readonly root: HTMLElement;
  private tabs: Tab[] = [];
  private active = "";
  private tabBar: HTMLElement;
  private host: HTMLElement;
  private completer: () => string[] = () => [];
  onRun?: (sql: string, selectionOnly: boolean) => void;
  onTabsChanged?: () => void;

  constructor() {
    this.root = el("div", { class: "editor" });
    this.tabBar = el("div", { class: "tabbar" });
    this.host = el("div", { class: "editor-host" });
    this.root.append(this.tabBar, this.host);
  }

  setCompletions(fn: () => string[]) {
    this.completer = fn;
  }

  private makeState(doc: string): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        lineNumbers(),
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
        keymap.of([
          {
            key: "Mod-Enter",
            run: (v) => {
              this.runActive(v);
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
    const view = new EditorView({ state: this.makeState(content), parent: this.host });
    const tab: Tab = { id, title, view, dirty: false };
    this.tabs.push(tab);
    this.activate(id);
    return tab;
  }

  activate(id: string) {
    this.active = id;
    for (const t of this.tabs) t.view.dom.style.display = t.id === id ? "block" : "none";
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
    this.tabs[i].view.destroy();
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
  }

  private renderTabs() {
    this.tabBar.innerHTML = "";
    for (const t of this.tabs) {
      const tabEl = el("div", { class: `tab${t.id === this.active ? " active" : ""}` });
      const label = el("span", { text: t.title + (t.dirty ? " •" : "") });
      label.onclick = () => this.activate(t.id);
      const x = el("button", { class: "icon", text: "✕", title: "Close tab" });
      x.onclick = (ev) => {
        ev.stopPropagation();
        this.closeTab(t.id);
      };
      tabEl.append(label, x);
      this.tabBar.append(tabEl);
    }
    const add = el("button", { class: "icon", text: "＋", title: "New tab" });
    add.onclick = () => this.addTab(`query ${this.tabs.length + 1}`);
    this.tabBar.append(add);
  }
}

/// Pastikan selalu ada satu tab editor. Tanpa ini jendela baru punya area editor
/// kosong: pengguna tidak bisa menulis SQL sebelum menyambung ke server.
export function ensureEditorTab(editor: SqlEditor): void {
  if (!editor.activeTab()) editor.addTab("Query 1");
}
