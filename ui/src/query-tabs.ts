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
    // Satu titik fokus di bilah: tab aktif yang bisa dijangkau Tab, sisanya
    // lewat panah. Tanpa ini tab yang tergulir tidak bisa dicapai tanpa tetikus.
    tab.tabIndex = isActive ? 0 : -1;
    const x = el("button", { type: "button", class: "x", text: "✕", title: `Close ${t.title}` });
    x.onclick = (ev) => {
      ev.stopPropagation();
      actions.close(t.id);
    };
    tab.append(x);
    tab.dataset.tabId = t.id;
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

  // Roda vertikal di atas bilah tab menggeser bilah secara mendatar, karena
  // tetikus biasa tidak punya roda mendatar dan scrollbar 6 px terlalu kecil
  // untuk disasar. Halaman tidak ikut tergulir.
  strip.addEventListener(
    "wheel",
    (ev: WheelEvent) => {
      if (ev.deltaY === 0 || Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
      ev.preventDefault();
      strip.scrollLeft += ev.deltaY;
    },
    { passive: false },
  );

  // Navigasi papan tunjuk: panah kiri/kanan berpindah tab, Home/End ke ujung,
  // Enter atau Space mengaktifkan tab yang sedang difokus.
  strip.addEventListener("keydown", (ev: KeyboardEvent) => {
    const items = [...strip.querySelectorAll<HTMLElement>(".qtab")];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    const at = current >= 0 ? current : items.findIndex((t) => t.classList.contains("active"));
    let next = at;
    if (ev.key === "ArrowRight") next = Math.min(items.length - 1, at + 1);
    else if (ev.key === "ArrowLeft") next = Math.max(0, at - 1);
    else if (ev.key === "Home") next = 0;
    else if (ev.key === "End") next = items.length - 1;
    else if (ev.key === "Enter" || ev.key === " ") {
      const tab = items[at];
      if (tab) {
        ev.preventDefault();
        actions.activate(tab.dataset.tabId ?? "");
      }
      return;
    } else return;
    ev.preventDefault();
    const target = items[next];
    if (!target) return;
    for (const t of items) t.tabIndex = t === target ? 0 : -1;
    target.focus();
    if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  // Tab aktif selalu terlihat, juga saat bilahnya digulir. scrollIntoView tidak
  // ada di semua lingkungan (jsdom), jadi dipanggil hanya kalau tersedia.
  const active = strip.querySelector<HTMLElement>(".qtab.active");
  if (active && typeof active.scrollIntoView === "function") {
    active.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}
