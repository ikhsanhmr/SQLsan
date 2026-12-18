// Bilah tab query: tab digulir di wadahnya sendiri, tombol tambah dan tombol
// alat tab berada di luar wadah gulir supaya tidak pernah ikut tergulir keluar
// jendela. Dipisah dari main.ts supaya bisa diuji tanpa menjalankan aplikasi.
import { el } from "./dialogs";

export type QueryTabItem = { id: string; title: string; dirty: boolean };

export type QueryTabActions = {
  activate: (id: string) => void;
  close: (id: string) => void;
  add: () => void;
  builder: () => void;
  designer: () => void;
};

/**
 * Render ulang seluruh bilah. `iconSrc` adalah ikon aplikasi yang sama dengan
 * ikon jendela, dipakai juga sebagai ikon tab.
 */
export function renderQueryTabStrip(
  host: HTMLElement,
  tabs: QueryTabItem[],
  activeId: string,
  actions: QueryTabActions,
  iconSrc: string,
): void {
  host.innerHTML = "";
  const strip = el("div", { class: "qtabs-scroll" });
  for (const t of tabs) {
    const isActive = t.id === activeId;
    const tab = el("div", {
      class: `qtab${isActive ? " active" : ""}`,
      role: "tab",
      "aria-selected": String(isActive),
      title: t.title,
    });
    tab.append(
      el("img", { class: "ico tab-ico", src: iconSrc, alt: "", width: "13", height: "13" }),
      el("span", { class: "label", text: t.title + (t.dirty ? " •" : "") }),
    );
    const x = el("button", { type: "button", class: "x", text: "✕", title: `Close ${t.title}` });
    x.onclick = (ev) => {
      ev.stopPropagation();
      actions.close(t.id);
    };
    tab.append(x);
    tab.onclick = () => actions.activate(t.id);
    strip.append(tab);
  }
  host.append(strip);

  const add = el("button", { type: "button", class: "qtab-add", text: "＋", title: "New query tab" });
  add.onclick = () => actions.add();
  const builder = el("button", { type: "button", class: "qtab-tool", text: "⚙", title: "Query builder" });
  builder.onclick = () => actions.builder();
  const designer = el("button", { type: "button", class: "qtab-tool", text: "▦", title: "Schema designer" });
  designer.onclick = () => actions.designer();
  host.append(add, builder, designer);

  // Tab aktif selalu terlihat, juga saat bilahnya digulir. scrollIntoView tidak
  // ada di semua lingkungan (jsdom), jadi dipanggil hanya kalau tersedia.
  const active = strip.querySelector<HTMLElement>(".qtab.active");
  if (active && typeof active.scrollIntoView === "function") {
    active.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}
