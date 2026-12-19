// Object browser: database → tabel/view/procedure/function/trigger/event.
import { api, type DatabaseObjects, type ObjectInfo } from "../api";
import { copyText } from "../copy";
import { el, errorModal, menuKeyboard, modal, placeMenu, toast } from "../dialogs";

export type BrowseActions = {
  openTable: (db: string, table: string) => void;
  showDdl: (db: string, name: string, kind: string) => void;
  designTable: (db: string, table: string) => void;
  exportTable: (db: string, table: string) => void;
  importCsv: (db: string, table: string) => void;
  newTable: (db: string) => void;
};

const sections: { key: keyof DatabaseObjects; label: string; kind: string }[] = [
  { key: "tables", label: "Tables", kind: "table" },
  { key: "views", label: "View", kind: "view" },
  { key: "procedures", label: "Procedure", kind: "procedure" },
  { key: "functions", label: "Function", kind: "function" },
  { key: "triggers", label: "Trigger", kind: "trigger" },
  { key: "events", label: "Event", kind: "event" },
];

export function renderTree(host: HTMLElement, databases: string[], actions: BrowseActions) {
  host.innerHTML = "";
  if (databases.length === 0) {
    host.append(el("p", { class: "hint", text: "Connected, but no database is readable yet." }));
    return;
  }
  for (const db of databases) {
    const wrap = el("div", { class: "tree-db", role: "treeitem", "aria-expanded": "false" });
    const caret = el("span", { class: "caret", text: "▸" });
    // Nama database panjang: satu baris dengan elipsis, nama penuh di tooltip.
    const header = el("div", { class: "tree-row db", tabindex: "0", title: db }, [
      caret,
      el("span", { class: "db-name", text: db, title: db }),
    ]);
    const body = el("div", { class: "tree-body", role: "group" });
    body.style.display = "none";
    let loaded = false;
    // Menu baris database: tiga butir, karena di sinilah orang paling sering
    // ingin menyegarkan daftar objek atau menyalin nama database.
    const openDbMenu = (ev: MouseEvent | null) => {
      document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
      const menu = el("div", { class: "ctxmenu" });
      const item = (label: string, run: () => void) => {
        const b = el("button", { type: "button", text: label });
        b.onclick = () => {
          menu.remove();
          run();
        };
        menu.append(b);
      };
      item("Refresh", () => {
        // Tutup dulu lalu klik: klik berikutnya membuka dan memuat ulang objek.
        loaded = false;
        body.innerHTML = "";
        body.style.display = "none";
        caret.textContent = "▸";
        wrap.setAttribute("aria-expanded", "false");
        header.click();
      });
      item("Copy name", () => {
        void copyText(db).then((ok) => toast(ok ? "Database name copied." : "Could not copy the name.", ok ? "ok" : "err"));
      });
      item("New table…", () => void actions.newTable(db));
      const rect = header.getBoundingClientRect();
      placeMenu(menu, ev ? ev.clientX : rect.left + 24, ev ? ev.clientY : rect.bottom);
      const close = () => {
        menu.remove();
        document.removeEventListener("click", close);
        header.focus();
      };
      menuKeyboard(menu, header, close);
      setTimeout(() => document.addEventListener("click", close), 0);
    };
    header.oncontextmenu = (ev) => {
      ev.preventDefault();
      openDbMenu(ev);
    };
    header.onkeydown = (ev) => {
      if (ev.key === "ContextMenu" || (ev.shiftKey && ev.key === "F10")) {
        ev.preventDefault();
        openDbMenu(null);
      }
    };
    header.onclick = async () => {
      const open = body.style.display !== "none";
      body.style.display = open ? "none" : "block";
      caret.textContent = open ? "▸" : "▾";
      wrap.setAttribute("aria-expanded", String(!open));
      if (loaded || open) return;
      loaded = true;
      body.append(el("p", { class: "hint", text: "Loading objects…" }));
      try {
        const objs = await api.loadObjects(db);
        body.innerHTML = "";
        for (const s of sections) {
          const items = objs[s.key] as ObjectInfo[];
          if (!items.length) continue;
          const sec = el("div", { class: "tree-section" });
          sec.append(el("div", { class: "tree-row section", text: `${s.label} (${items.length})` }));
          for (const it of items) {
            const rowEl = el("div", { class: "tree-row item", role: "treeitem", tabindex: "0", title: it.name });
            rowEl.append(el("span", { class: "obj", text: it.name }));
            if (it.row_estimate !== null && it.kind === "table") {
              rowEl.append(el("span", { class: "hint", text: ` ~${it.row_estimate}` }));
            }
            rowEl.onclick = () => {
              if (s.kind === "table" || s.kind === "view") actions.openTable(db, it.name);
              else actions.showDdl(db, it.name, s.kind);
            };
            rowEl.onkeydown = (ev) => {
              if (ev.key === "Enter") rowEl.click();
              // WCAG 2.1.1: aksi baris juga harus bisa dicapai tanpa mouse.
              if (ev.key === "ContextMenu" || (ev.shiftKey && ev.key === "F10")) {
                ev.preventDefault();
                openContextMenuAt(rowEl, db, it.name, s.kind, actions);
              }
            };
            rowEl.oncontextmenu = (ev) => {
              ev.preventDefault();
              openContextMenu(ev, db, it.name, s.kind, actions);
            };
            sec.append(rowEl);
          }
          body.append(sec);
        }
        if (!body.children.length) body.append(el("p", { class: "hint", text: "No objects." }));
      } catch (e) {
        body.innerHTML = "";
        body.append(el("p", { class: "danger", text: `Failed to load objects: ${String(e)}` }));
      }
    };
    header.onkeydown = (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        header.click();
      }
    };
    wrap.append(header, body);
    host.append(wrap);
  }
}

/** Menu baris pohon dari papan ketik: diposisikan di bawah baris, dan Escape
 *  mengembalikan fokus ke baris itu. */
function openContextMenuAt(
  row: HTMLElement,
  db: string,
  name: string,
  kind: string,
  actions: BrowseActions,
) {
  const rect = row.getBoundingClientRect();
  openContextMenu(
    { clientX: rect.left + 24, clientY: rect.bottom } as MouseEvent,
    db,
    name,
    kind,
    actions,
    row,
  );
}

function openContextMenu(
  ev: MouseEvent,
  db: string,
  name: string,
  kind: string,
  actions: BrowseActions,
  opener: HTMLElement | null = null,
) {
  document.querySelectorAll(".ctxmenu").forEach((n) => n.remove());
  const menu = el("div", { class: "ctxmenu", role: "menu" });
  const add = (label: string, fn: () => void) => {
    const b = el("button", { text: label });
    b.onclick = () => {
      menu.remove();
      fn();
    };
    menu.append(b);
  };
  add("Show DDL", () => actions.showDdl(db, name, kind));
  if (kind === "table") {
    add("Open data", () => actions.openTable(db, name));
    add("Table designer", () => actions.designTable(db, name));
    add("Export table", () => actions.exportTable(db, name));
    add("Import CSV", () => actions.importCsv(db, name));
  }
  placeMenu(menu, ev.clientX, ev.clientY);
  const close = () => {
    menu.remove();
    document.removeEventListener("click", close);
  };
  menuKeyboard(menu, opener, close);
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
    errorModal("Failed to fetch DDL", e);
  }
}

/**
 * Saring pohon yang SUDAH dirender, pada tingkat objek - bukan hanya nama
 * database. Tidak membangun ulang pohon, jadi database yang sedang dibuka tetap
 * terbuka. Database yang punya objek cocok dibuka supaya hasilnya terlihat.
 * Mengembalikan jumlah objek yang cocok.
 */
export function filterTree(host: HTMLElement, query: string): number {
  const q = query.trim().toLowerCase();
  host.querySelector(".tree-nomatch")?.remove();
  let matched = 0;
  for (const group of Array.from(host.querySelectorAll<HTMLElement>(".tree-db"))) {
    const dbName = (group.querySelector(".tree-row.db")?.textContent ?? "").toLowerCase();
    const dbHit = q !== "" && dbName.includes(q);
    let groupHits = 0;
    for (const section of Array.from(group.querySelectorAll<HTMLElement>(".tree-section"))) {
      let sectionHits = 0;
      for (const item of Array.from(section.querySelectorAll<HTMLElement>(".tree-row.item"))) {
        const hit = q === "" || dbHit || (item.textContent ?? "").toLowerCase().includes(q);
        item.style.display = hit ? "" : "none";
        if (hit) sectionHits++;
      }
      section.style.display = sectionHits ? "" : "none";
      groupHits += sectionHits;
    }
    const show = q === "" || dbHit || groupHits > 0;
    group.style.display = show ? "" : "none";
    if (show && q !== "" && groupHits > 0) {
      // Hasil pencarian harus terlihat. Database yang sudah terbuka tidak
      // ditutup; yang tertutup dibuka supaya objek yang cocok tampil.
      const body = group.querySelector<HTMLElement>(".tree-body");
      if (body && body.style.display === "none") {
        body.style.display = "block";
        group.setAttribute("aria-expanded", "true");
        const caret = group.querySelector<HTMLElement>(".caret");
        if (caret) caret.textContent = "▾";
      }
    }
    matched += dbHit ? Math.max(1, groupHits) : groupHits;
  }
  if (q !== "" && matched === 0) {
    host.append(el("p", { class: "hint tree-nomatch", text: `No object matches "${query.trim()}".` }));
  }
  return matched;
}
