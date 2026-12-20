// Preferences: berbagian (Startup, Appearance, Updates). Setiap perubahan
// langsung berlaku dan langsung tersimpan.
import { applyDebugBarPref } from "../debugbar";
import { el, modal } from "../dialogs";
import { loadPrefs, setPref } from "../prefs";
import { applyTheme, currentTheme, THEMES, type ThemeName } from "../theme";
import { autoUpdateEnabled, setAutoUpdateEnabled } from "./auto-update";

export function preferencesDialog(): void {
  const body = el("div", { class: "stack" });

  // --- Startup ---
  const autoConnect = el("input", { type: "checkbox", id: "pref-autoconnect" }) as HTMLInputElement;
  autoConnect.checked = loadPrefs().autoConnect;
  autoConnect.onchange = () => {
    setPref("autoConnect", autoConnect.checked);
  };
  body.append(
    el("h3", { class: "pref-head", text: "Startup" }),
    el("label", { class: "pref-row", for: "pref-autoconnect" }, [
      autoConnect,
      el("span", {}, [
        el("strong", { text: "Connect to the last connection on start" }),
        el("span", {
          class: "hint",
          text: "Reopens the last connection, database, tabs, and column widths.",
        }),
      ]),
    ]),
  );

  // --- Appearance ---
  const group = el("div", { class: "theme-list" });
  let selected: ThemeName = currentTheme();
  const render = () => {
    group.innerHTML = "";
    for (const t of THEMES) {
      const input = el("input", { type: "radio", name: "theme", value: t.id }) as HTMLInputElement;
      input.checked = t.id === selected;
      input.onchange = () => {
        selected = t.id;
        applyTheme(t.id);
        render();
      };
      const row = el("label", { class: "theme-row" }, [input, el("span", { text: t.label })]);
      if (t.id === selected) row.classList.add("on");
      group.append(row);
    }
  };
  render();
  body.append(
    el("h3", { class: "pref-head", text: "Appearance" }),
    group,
    el("p", { class: "hint", text: "Applied immediately and remembered next time the app starts." }),
  );

  // --- Troubleshooting ---
  const debugBar = el("input", { type: "checkbox", id: "pref-debugbar" }) as HTMLInputElement;
  debugBar.checked = loadPrefs().showDebugBar;
  debugBar.onchange = () => {
    setPref("showDebugBar", debugBar.checked);
    // Langsung berlaku: pengguna yang menyalakannya perlu melihat bilahnya sekarang.
    applyDebugBarPref(debugBar.checked);
  };
  body.append(
    el("h3", { class: "pref-head", text: "Troubleshooting" }),
    el("label", { class: "pref-row", for: "pref-debugbar" }, [
      debugBar,
      el("span", {}, [
        el("strong", { text: "Show the debug bar" }),
        el("span", {
          class: "hint",
          text: "Shows the current scenario, connection, and row count at the bottom of the window. Off by default.",
        }),
      ]),
    ]),
  );

  // --- Updates ---
  const autoBox = el("input", { type: "checkbox" }) as HTMLInputElement;
  autoBox.checked = autoUpdateEnabled();
  autoBox.onchange = () => {
    setAutoUpdateEnabled(autoBox.checked);
  };
  body.append(
    el("h3", { class: "pref-head", text: "Updates" }),
    el("label", { class: "pref-row" }, [autoBox, el("span", {}, [el("strong", { text: "Download updates automatically" })])]),
    el("p", {
      class: "hint",
      text:
        "Checked at start and every few hours, downloaded and installed in the background. " +
        "Installing waits until no query is running and nothing is left unsaved.",
    }),
  );

  modal({
    title: "Preferences",
    body,
    buttons: [
      { label: "Close" },
      {
        label: "Reset to Light",
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: true,
        onClick: () => {
          selected = "light";
          applyTheme("light");
          render();
          return;
        },
      },
    ],
  });
}
