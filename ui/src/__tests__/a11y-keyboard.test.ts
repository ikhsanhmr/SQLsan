// Papan ketik: menu bisa dipakai tanpa tetikus, dan kombo database tidak pernah
// disetel ke nilai kosong tanpa opsi.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { el, menuKeyboard } from "../dialogs";

const mainSrc = readFileSync(resolve(__dirname, "../main.ts"), "utf8");

function menuWith(items: string[], opener: HTMLElement) {
  const menu = el("div", { class: "ctxmenu", role: "menu" });
  for (const label of items) menu.append(el("button", { type: "button", role: "menuitem", text: label }));
  document.body.append(opener, menu);
  let closed = false;
  const close = () => {
    closed = true;
    menu.remove();
  };
  menuKeyboard(menu, opener, close);
  vi.runAllTimers();
  return { menu, closed: () => closed };
}

describe("menu dengan papan ketik", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
  });

  it("memindahkan fokus ke item pertama saat menu dibuka", () => {
    const opener = el("button", { type: "button", text: "Tools" }) as HTMLButtonElement;
    const { menu } = menuWith(["Preferences…", "About"], opener);
    expect(document.activeElement).toBe(menu.querySelector("button"));
  });

  it("panah bawah dan atas berpindah item, berputar di ujung", () => {
    const opener = el("button", { type: "button", text: "Tools" }) as HTMLButtonElement;
    const { menu } = menuWith(["Satu", "Dua"], opener);
    const items = [...menu.querySelectorAll("button")];
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(items[0]);
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
  });

  it("Escape menutup menu dan mengembalikan fokus ke pembukanya", () => {
    const opener = el("button", { type: "button", text: "Tools" }) as HTMLButtonElement;
    const { menu, closed } = menuWith(["Preferences…", "About"], opener);
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(closed()).toBe(true);
    expect(document.querySelector(".ctxmenu")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe("kombo database di main.ts", () => {
  it("memakai applyDatabaseSelection, bukan nilai kosong langsung", () => {
    expect(mainSrc).toContain("applyDatabaseSelection(dbCombo, previous)");
    expect(mainSrc).not.toContain('switchDatabase(state.currentDb, "")');
    expect(mainSrc).not.toContain('switchDatabase(layout.database, "")');
  });

  it("menyimpan database sesi setelah connect untuk dipakai saat USE gagal", () => {
    expect(mainSrc).toContain("state.sessionDb = cfg?.default_database ?? \"\"");
    expect(mainSrc).toContain("void switchDatabase(state.currentDb, state.sessionDb)");
    expect(mainSrc).toContain("void switchDatabase(layout.database, state.sessionDb)");
  });

  it("judul menyebut (server default) saat sesi tidak punya database", () => {
    expect(mainSrc).toContain('state.currentDb || "(server default)"');
  });
});

describe("menu di aplikasi", () => {
  it("ketiga menu memakai menuKeyboard", () => {
    const gridSrc = readFileSync(resolve(__dirname, "../grid.ts"), "utf8");
    // Grid menyerahkan pemulihan fokus ke penutupnya sendiri (baris bisa sudah
    // dibangun ulang), jadi opener-nya null; dua menu lain memakai elemen pembuka.
    expect(gridSrc).toContain("menuKeyboard(menu, null, close)");
    expect(mainSrc).toContain("menuKeyboard(menu, anchor, close)");
  });
});
