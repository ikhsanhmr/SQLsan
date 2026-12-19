// Kontrol pembaruan aplikasi: tombol ikon kecil di kanan atas jendela dan
// popover kecil di bawahnya.
//
// Kontrol ini hanya tampilan. Pemeriksaan, unduhan, dan pemasangan ada di
// `auto-update.ts`: unduhan berjalan sendiri di latar belakang, dan tombol di
// sini hanya meminta unduhan sekarang atau memasang unduhan yang sudah siap.
import { relaunch } from "@tauri-apps/plugin-process";

import { el } from "../dialogs";
import type { AutoUpdateSnapshot, AutoUpdater } from "./auto-update";

const ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 4.6v5" stroke="currentColor" stroke-width="1.4"/><path d="M5.9 7.6 8 9.7l2.1-2.1" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';

export type UpdaterControl = {
  element: HTMLElement;
  render: (snapshot: AutoUpdateSnapshot) => void;
};

/**
 * Pesan galat pembaruan dalam bahasa manusia: sebab dan langkah berikutnya.
 * Teks asli dari lapisan HTTP tidak pernah ditampilkan di jendela; ia sudah
 * dicatat di <data_dir>/logs/update.log untuk kita.
 */
export function explainUpdateFailure(raw: string): string {
  const t = (raw || "").toLowerCase();
  if (t.includes("404") || t.includes("not found")) {
    return "The update file was not found on the server. Try again later; if it keeps failing, download the update from the releases page.";
  }
  if (
    t.includes("no space") ||
    t.includes("disk") ||
    t.includes("storage") ||
    t.includes("quota")
  ) {
    return "Not enough disk space to download the update. Free some space, then try again.";
  }
  if (
    t.includes("connect") ||
    t.includes("dns") ||
    t.includes("timed out") ||
    t.includes("timeout") ||
    t.includes("error sending request") ||
    t.includes("network") ||
    t.includes("offline")
  ) {
    return "Could not reach the update server. Check your connection, then try again.";
  }
  return "The update could not be fetched. Try again; the raw message is in the update log.";
}

export function createUpdaterControl(
  updater: AutoUpdater,
  hooks: {
    /** Dipanggil sebelum relaunch: relaunch juga mengakhiri proses tanpa
     *  beforeunload. */
    beforeRelaunch?: () => void;
  } = {},
): UpdaterControl {
  const wrap = el("div", { class: "upd-wrap" });
  const btn = el("button", { class: "upd-btn", title: "Check for updates" });
  btn.innerHTML = ICON;
  const pop = el("div", { class: "upd-pop" });
  pop.style.display = "none";

  const head = el("div", { class: "upd-head", text: "Updates" });
  const status = el("p", { class: "upd-status", text: "" });
  const detail = el("p", { class: "upd-detail", text: "" });
  const notes = el("pre", { class: "upd-notes", text: "" });
  notes.style.display = "none";
  const bar = el("progress") as HTMLProgressElement;
  bar.max = 100;
  bar.value = 0;
  bar.style.display = "none";
  const actions = el("div", { class: "upd-actions" });

  pop.append(head, status, detail, bar, notes, actions);
  wrap.append(btn, pop);

  const close = () => {
    pop.style.display = "none";
  };

  const setActions = (
    items: { label: string; primary?: boolean; disabled?: boolean; onClick: () => void | Promise<void> }[],
  ) => {
    actions.innerHTML = "";
    for (const item of items) {
      const b = el("button", { class: item.primary ? "primary" : "", text: item.label });
      b.disabled = item.disabled === true;
      b.onclick = () => void item.onClick();
      actions.append(b);
    }
    actions.style.display = items.length ? "flex" : "none";
  };

  const render = (snapshot: AutoUpdateSnapshot) => {
    bar.style.display = "none";
    notes.style.display = "none";
    switch (snapshot.phase) {
      case "off":
        status.textContent = "Automatic update download is turned off.";
        detail.textContent = "Turn it back on in Preferences to check and download updates automatically.";
        setActions([{ label: "Check now", onClick: () => void updater.download() }]);
        return;
      case "checking":
        status.textContent = "Checking for updates…";
        detail.textContent = "";
        setActions([]);
        return;
      case "downloading":
        bar.style.display = "block";
        if (snapshot.total !== null && snapshot.total > 0) {
          const percent = Math.min(100, Math.round((snapshot.downloaded / snapshot.total) * 100));
          bar.value = percent;
          status.textContent = `Downloading ${snapshot.version ?? "the update"}… ${percent}%`;
        } else {
          bar.value = 0;
          status.textContent = `Downloading ${snapshot.version ?? "the update"}…`;
        }
        detail.textContent = "The download runs in the background; you can keep working.";
        setActions([]);
        return;
      case "ready":
        status.textContent = `Version ${snapshot.version ?? "?"} is downloaded and ready to install.`;
        detail.textContent =
          "Installing is up to you: the app never installs an update by itself. " +
          "Installing closes SQLsan first, so save what you need before you press Install now.";
        setActions([
          { label: "Install now", primary: true, onClick: () => void install() },
          { label: "Later", onClick: close },
        ]);
        return;
      case "uptodate":
        status.textContent = "You are on the latest version.";
        detail.textContent = "";
        setActions([{ label: "Check now", onClick: () => void updater.download() }]);
        return;
      case "failed":
        // Satu kalimat untuk pengguna, satu baris mentah di log - bukan dua
        // pesan berbeda untuk kegagalan yang sama.
        status.textContent = "Update failed.";
        detail.textContent = explainUpdateFailure(snapshot.error ?? "");
        setActions([{ label: "Try again", onClick: () => void updater.download() }]);
        return;
      default:
        status.textContent = "Updates are checked automatically after the app starts.";
        detail.textContent = "";
        setActions([{ label: "Check now", onClick: () => void updater.download() }]);
        return;
    }
  };

  const install = async () => {
    status.textContent = "Installing…";
    detail.textContent = "";
    setActions([]);
    const outcome = await updater.install();
    if (outcome.ok) {
      // Di Windows pemasangan menutup aplikasi dan installer menjalankannya
      // lagi. Kalau kontrol ini masih hidup, berarti aplikasi perlu dijalankan
      // ulang sendiri.
      status.textContent = "Update installed.";
      detail.textContent = "Restart SQLsan to finish.";
      setActions([
        {
          label: "Restart",
          primary: true,
          onClick: () => {
            hooks.beforeRelaunch?.();
            void relaunch();
          },
        },
      ]);
      return;
    }
    if (outcome.reason === "busy") {
      status.textContent = "A query is still running.";
      detail.textContent = "Let the query finish or cancel it, then press Install now again.";
      setActions([{ label: "Install now", primary: true, onClick: () => void install() }]);
      return;
    }
    if (outcome.reason === "failed") {
      status.textContent = "The update could not be installed.";
      detail.textContent = explainUpdateFailure(outcome.message ?? "");
      setActions([{ label: "Check now", onClick: () => void updater.download() }]);
      return;
    }
    // Belum ada unduhan yang siap: tawarkan unduh sekarang.
    status.textContent = "No update has been downloaded yet.";
    detail.textContent = "";
    setActions([{ label: "Check now", onClick: () => void updater.download() }]);
  };

  btn.onclick = (ev) => {
    ev.stopPropagation();
    if (pop.style.display === "none") {
      pop.style.display = "block";
      render(updater.snapshot());
    } else {
      close();
    }
  };

  document.addEventListener("click", (ev) => {
    if (pop.style.display !== "none" && !wrap.contains(ev.target as Node)) close();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") close();
  });

  // Pemberitahuan bahwa unduhan siap dipasang, tanpa membuka popover: tooltip
  // tombol menyebutkannya.
  const renderWithHint = (snapshot: AutoUpdateSnapshot) => {
    btn.title =
      snapshot.phase === "ready" && snapshot.version !== null
        ? `Update ${snapshot.version} is ready to install`
        : "Check for updates";
    if (pop.style.display !== "none") render(snapshot);
  };

  return { element: wrap, render: renderWithHint };
}
