// Object browser: database → tabel/view/procedure/function/trigger/event.
import { api, type DatabaseObjects, type ObjectInfo } from "../api";
import { el, errorModal, modal } from "../dialogs";

export type BrowseActions = {
  openTable: (db: string, table: string) => void;
  showDdl: (db: string, name: string, kind: string) => void;
  designTable: (db: string, table: string) => void;
  exportTable: (db: string, table: string) => void;
  importCsv: (db: string, table: string) => void;
};

const sections: { key: keyof DatabaseObjects; label: string; kind: string }[] = [
  { key: "tables", label: "Tabel", kind: "table" },
  { key: "views", label: "View", kind: "view" },
  { key: "procedures", label: "Procedure", kind: "procedure" },
  { key: "functions", label: "Function", kind: "function" },
  { key: "triggers", label: "Trigger", kind: "trigger" },
  { key: "events", label: "Event", kind: "event" },
];

export function renderTree(host: HTMLElement, databases: string[], actions: BrowseActions) {
  host.innerHTML = "";
  if (databases.length === 0) {
    host.append(el("p", { class: "hint", text: "Tersambung, tapi belum ada database yang bisa dibaca." }));
    return;
  }
  for (const db of databases) {
    const wrap = el("div", { class: "tree-db" });
    const caret = el("span", { class: "caret", text: "▸" });
    const header = el("div", { class: "tree-row db" }, [caret, el("span", { text: db })]);
    const body = el("div", { class: "tree-body" });
    body.style.display = "none";
    let loaded = false;
    header.onclick = async () => {
      const open = body.style.display !== "none";
      body.style.display = open ? "none" : "block";
      caret.textContent = open ? "▸" : "▾";
      if (loaded || open) return;
      loaded = true;
      body.append(el("p", { class: "hint", text: "Memuat objek…" }));
      try {
        const objs = await api.loadObjects(db);
        body.innerHTML = "";
        for (const s of sections) {
          const items = objs[s.key] as ObjectInfo[];
          if (!items.length) continue;
          const sec = el("div", { class: "tree-section" });
          sec.append(el("div", { class: "tree-row section", text: `${s.label} (${items.length})` }));
          for (const it of items) {
            const rowEl = el("div", { class: "tree-row item" });
            rowEl.append(el("span", { class: "obj", text: it.name }));
            if (it.row_estimate !== null && it.kind === "table") {
              rowEl.append(el("span", { class: "hint", text: ` ~${it.row_estimate}` }));
            }
            rowEl.onclick = () => {
              if (s.kind === "table" || s.kind === "view") actions.openTable(db, it.name);
              else actions.showDdl(db, it.name, s.kind);
            };
            rowEl.oncontextmenu = (ev) => {
              ev.preventDefault();
              openContextMenu(ev, db, it.name, s.kind, actions);
            };
            sec.append(rowEl);
          }
          body.append(sec);
        }
        if (!body.children.length) body.append(el("p", { class: "hint", text: "Tidak ada objek." }));
      } catch (e) {
        body.innerHTML = "";
        body.append(el("p", { class: "danger", text: `Gagal memuat objek: ${String(e)}` }));
      }
    };
    wrap.append(header, body);
    host.append(wrap);
  }
}

function openContextMenu(ev: MouseEvent, db: string, name: string, kind: string, actions: BrowseActions) {
  document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
  const menu = el("div", { class: "ctxmenu" });
  menu.style.left = `${ev.clientX}px`;
  menu.style.top = `${ev.clientY}px`;
  const add = (label: string, fn: () => void) => {
    const b = el("button", { text: label });
    b.onclick = () => {
      menu.remove();
      fn();
    };
    menu.append(b);
  };
  add("Lihat DDL", () => actions.showDdl(db, name, kind));
  if (kind === "table") {
    add("Buka data", () => actions.openTable(db, name));
    add("Desain tabel", () => actions.designTable(db, name));
    add("Ekspor tabel", () => actions.exportTable(db, name));
    add("Impor CSV", () => actions.importCsv(db, name));
  }
  document.body.append(menu);
  const close = () => {
    menu.remove();
    document.removeEventListener("click", close);
  };
  setTimeout(() => document.addEventListener("click", close), 0);
}

export async function showDdl(db: string, name: string, kind: string) {
  try {
    const ddl =
      kind === "table" || kind === "view"
        ? await api.createStatement(db, name)
        : await api.objectSource(db, name, kind);
    const pre = el("pre", { class: "code" });
    pre.textContent = ddl;
    modal({ title: `DDL ${kind} ${name}`, body: pre, wide: true });
  } catch (e) {
    errorModal("Gagal mengambil DDL", e);
  }
}
