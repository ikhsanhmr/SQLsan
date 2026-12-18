// Tema tampilan: light (default), dark, blue. Berlaku langsung dan disimpan di localStorage.
export type ThemeName = "light" | "dark" | "blue";

const KEY = "sqlsan.theme";

export const THEMES: { id: ThemeName; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "blue", label: "Blue" },
];

export function currentTheme(): ThemeName {
  const saved = localStorage.getItem(KEY);
  return saved === "dark" || saved === "blue" || saved === "light" ? saved : "light";
}

export function applyTheme(name: ThemeName): void {
  document.documentElement.dataset.theme = name;
  localStorage.setItem(KEY, name);
  // Editor CodeMirror menyimpan tema sebagai extension, bukan CSS: ia harus
  // diberi tahu, kalau tidak baris kursor dan warnanya tetap memakai tema lama.
  window.dispatchEvent(new CustomEvent("sqlsan:theme", { detail: name }));
}

export function initTheme(): void {
  document.documentElement.dataset.theme = currentTheme();
}
