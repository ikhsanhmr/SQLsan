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
          text: "SQLsan reopens the last connection, its database, its tabs, and the column widths.",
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
    el("p", { class: "hint", text: "The theme is applied immediately and remembered next time the app starts." }),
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
          text: "A thin line at the bottom of the window with the current scenario, connection, and row count. Only needed when tracing a problem; it is off by default.",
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
      text: "SQLsan checks for updates when it starts and every few hours, then downloads them in the background. Installing is always up to you: the app asks with a notice when the download is ready.",
    }),
  );

  modal({
    title: "Preferences",
    body,
    buttons: [
      { label: "Close" },
      {
        label: "Reset to Light",
        onClick: () => {
          selected = "light";
          applyTheme("light");
          render();
          return false;
        },
      },
    ],
  });
}
