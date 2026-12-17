// Kontrol pembaruan aplikasi: tombol ikon kecil di kanan atas jendela,
// popover kecil di bawahnya. Alur: cek versi -> tampilkan versi baru ->
// unduh dengan progres -> pasang -> tombol Restart.
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

import { el } from "../dialogs";

type Phase = "idle" | "checking" | "available" | "downloading" | "installed" | "uptodate" | "error";

const ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 4.6v5" stroke="currentColor" stroke-width="1.4"/><path d="M5.9 7.6 8 9.7l2.1-2.1" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';

export function createUpdaterControl(): HTMLElement {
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

  let phase: Phase = "idle";
  let update: Update | null = null;

  const setActions = (items: { label: string; primary?: boolean; onClick: () => void | Promise<void> }[]) => {
    actions.innerHTML = "";
    for (const item of items) {
      const b = el("button", { class: item.primary ? "primary" : "", text: item.label });
      b.onclick = () => void item.onClick();
      actions.append(b);
    }
    actions.style.display = items.length ? "flex" : "none";
  };

  const close = () => {
    pop.style.display = "none";
  };

  const runCheck = async () => {
    phase = "checking";
    status.textContent = "Checking for updates…";
    detail.textContent = "";
    notes.style.display = "none";
    bar.style.display = "none";
    setActions([]);
    try {
      const current = await getVersion();
      update = await check();
      if (!update) {
        phase = "uptodate";
        status.textContent = `You are on the latest version (${current}).`;
        detail.textContent = "";
        return;
      }
      phase = "available";
      status.textContent = `Version ${update.version} is available.`;
      detail.textContent = `You have ${current}.`;
      if (update.body && update.body.trim()) {
        notes.textContent = update.body.trim();
        notes.style.display = "block";
      }
      setActions([
        { label: "Update now", primary: true, onClick: () => void downloadAndInstall() },
        { label: "Later", onClick: close },
      ]);
    } catch (e) {
      phase = "error";
      status.textContent = "Could not check for updates.";
      detail.textContent = String(e).slice(0, 160);
    }
  };

  const downloadAndInstall = async () => {
    if (!update) return;
    const u = update;
    phase = "downloading";
    bar.style.display = "block";
    bar.value = 0;
    setActions([]);
    let total = 0;
    let done = 0;
    status.textContent = `Downloading ${u.version}…`;
    try {
      await u.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          done += event.data.chunkLength;
          if (total > 0) {
            const pct = Math.min(100, Math.round((done / total) * 100));
            bar.value = pct;
            status.textContent = `Downloading ${u.version}… ${pct}%`;
          }
        } else if (event.event === "Finished") {
          bar.value = 100;
          status.textContent = "Installing…";
        }
      });
      phase = "installed";
      status.textContent = `Version ${u.version} is installed.`;
      detail.textContent = "Restart to finish.";
      setActions([{ label: "Restart", primary: true, onClick: () => void relaunch() }]);
    } catch (e) {
      phase = "error";
      status.textContent = "Update failed.";
      detail.textContent = String(e).slice(0, 160);
    }
  };

  btn.onclick = (ev) => {
    ev.stopPropagation();
    if (pop.style.display === "none") {
      pop.style.display = "block";
      if (phase === "idle" || phase === "error" || phase === "uptodate") void runCheck();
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

  return wrap;
}
