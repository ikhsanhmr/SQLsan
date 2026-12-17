// Pemeriksaan pembaruan aplikasi lewat tauri-plugin-updater.
// Alur: cek versi -> tampilkan versi baru -> unduh dengan progres -> pasang -> restart.
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

import { el, errorModal, modal } from "../dialogs";

type Phase = "checking" | "available" | "downloading" | "installing" | "uptodate" | "error";

export async function updateDialog(): Promise<void> {
  const status = el("p", { class: "hint", text: "Checking for updates…" });
  const detail = el("p", { class: "hint", text: "" });
  const notes = el("pre", { class: "code", text: "" });
  notes.style.display = "none";
  const bar = el("progress") as HTMLProgressElement;
  bar.max = 100;
  bar.value = 0;
  bar.style.display = "none";
  const body = el("div", { class: "stack" }, [status, detail, bar, notes]);

  let update: Update | null = null;
  let phase: Phase = "checking";

  const close = modal({
    title: "Check for updates",
    body,
    buttons: [
      { label: "Close" },
      {
        label: "Download & install",
        primary: true,
        onClick: async () => {
          if (phase !== "available" || !update) return true;
          const u: Update = update;
          phase = "downloading";
          bar.style.display = "block";
          status.textContent = `Downloading version ${u.version}…`;
          let total = 0;
          let done = 0;
          try {
            await u.downloadAndInstall((event) => {
              if (event.event === "Started") {
                total = event.data.contentLength ?? 0;
                status.textContent = total
                  ? `Downloading version ${u.version}… 0%`
                  : `Downloading version ${u.version}…`;
              } else if (event.event === "Progress") {
                done += event.data.chunkLength;
                if (total > 0) {
                  const pct = Math.min(100, Math.round((done / total) * 100));
                  bar.value = pct;
                  status.textContent = `Downloading version ${u.version}… ${pct}%`;
                }
              } else if (event.event === "Finished") {
                phase = "installing";
                bar.value = 100;
                status.textContent = "Download finished. Installing…";
              }
            });
            status.textContent = "Update installed. Restarting…";
            await relaunch();
          } catch (e) {
            phase = "error";
            status.textContent = "Update failed.";
            errorModal("Update failed", e);
          }
          return false;
        },
      },
    ],
  });
  void close;

  try {
    const current = await getVersion();
    update = await check();
    if (!update) {
      phase = "uptodate";
      status.textContent = `You are on the latest version (${current}).`;
      detail.textContent = "No newer release was found on the update endpoint.";
      return;
    }
    phase = "available";
    status.textContent = `Version ${update.version} is available. You have ${current}.`;
    detail.textContent = "The installer is downloaded in the background, then the app restarts.";
    if (update.body && update.body.trim()) {
      notes.textContent = update.body.trim();
      notes.style.display = "block";
    }
  } catch (e) {
    phase = "error";
    status.textContent = "Could not check for updates.";
    detail.textContent =
      "The update endpoint could not be read. On a private repository the release files are not reachable without credentials.";
    errorModal("Update check failed", e);
  }
}

