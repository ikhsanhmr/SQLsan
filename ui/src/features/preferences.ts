// Preferences: pilihan tema. Perubahan langsung terlihat dan langsung tersimpan.
import { el, modal } from "../dialogs";
import { applyTheme, currentTheme, THEMES, type ThemeName } from "../theme";

export function preferencesDialog(): void {
  const body = el("div", { class: "stack" });
  const hint = el("p", { class: "hint", text: "The theme is applied immediately and remembered next time the app starts." });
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
  body.append(el("h3", { text: "Appearance" }), group, hint);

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
