// Penjagaan tutup jendela, jalan keluar Tab dari editor, dan menu baris lewat
// papan ketik. Semuanya hal yang bisa menghilangkan pekerjaan atau mengunci
// pengguna papan ketik, jadi dikunci dengan tes.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SqlEditor } from "../editor";

const mainSrc = readFileSync(resolve(__dirname, "../main.ts"), "utf8");
const browseSrc = readFileSync(resolve(__dirname, "../features/browse.ts"), "utf8");
const gridSrc = readFileSync(resolve(__dirname, "../grid.ts"), "utf8");
const editorSrc = readFileSync(resolve(__dirname, "../editor.ts"), "utf8");

describe("penjagaan tutup jendela", () => {
  it("mendengarkan permintaan tutup dari backend", () => {
    expect(mainSrc).toContain('listen("close-requested"');
    expect(mainSrc).toContain("guardWindowClose()");
  });

  it("membatalkan tutup lebih dulu, jadi Escape atau klik luar berarti batal", () => {
    const handler = mainSrc.slice(mainSrc.indexOf("async function handleCloseRequest"));
    const cancel = handler.indexOf("api.cancelClose()");
    const closeWindow = handler.indexOf("closeWindowNow()");
    expect(cancel).toBeGreaterThanOrEqual(0);
    expect(closeWindow).toBeGreaterThan(cancel);
  });

  it("menawarkan tiga pilihan: batal, tutup tanpa menyimpan, simpan dan tutup", () => {
    for (const label of ['"Cancel"', '"Close without saving"', '"Save and close"']) {
      expect(mainSrc).toContain(label);
    }
  });

  it("menyebut jumlah tab yang belum tersimpan", () => {
    expect(mainSrc).toContain("has unsaved changes");
    expect(mainSrc).toContain("editor.tabsList().filter((t) => t.dirty)");
  });

  it("menyimpan tab sebelum menutup pada pilihan simpan", () => {
    const save = mainSrc.slice(mainSrc.indexOf('label: "Save and close"'));
    expect(save.slice(0, 200)).toContain("persistTabs()");
  });
});

describe("pekerjaan tidak hilang lewat jalur pembaruan", () => {
  it("menyimpan tab sebelum memasang, dan tidak ada lagi tombol pasang", () => {
    const auto = readFileSync(resolve(__dirname, "../features/auto-update.ts"), "utf8");
    const upd = readFileSync(resolve(__dirname, "../features/updater.ts"), "utf8");
    // Urutannya penting: simpan dulu, baru akhiri proses.
    expect(auto.indexOf("options.beforeInstall?.()")).toBeLessThan(
      auto.indexOf("options.cache.install("),
    );
    expect(mainSrc).toContain("beforeInstall: () => persistTabs()");
    // Pemasangan berjalan sendiri: tidak ada tombol yang harus ditekan, dan
    // tidak ada relaunch dari UI (aplikasi membuka diri sendiri lewat installer).
    expect(upd).not.toContain("Install now");
    expect(upd).not.toContain("relaunch");
    // Tab yang belum tersimpan menahan pemasangan.
    expect(mainSrc).toContain("hasUnsavedInput: hasUnsavedTabs");
  });

  it("memasang saat jendela ditutup hanya lewat satu jalur tutup", () => {
    // Kedua pilihan dialog tutup memakai jalur yang sama, jadi pemasangan MSI
    // tidak terlewat pada salah satunya.
    const handler = mainSrc.slice(mainSrc.indexOf("async function handleCloseRequest"));
    expect(handler.match(/closeWindowNow\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });
});

describe("tutup tab kotor", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("tab kotor meminta konfirmasi, tab bersih tidak", async () => {
    const ed = new SqlEditor();
    const tab = ed.addTab("Query 1", "SELECT 1");
    let asked: string[] = [];
    ed.onCloseDirtyTab = async (title) => {
      asked.push(title);
      return false;
    };
    // Tab bersih: langsung tertutup tanpa bertanya.
    ed.closeTab(tab.id);
    expect(asked).toEqual([]);
    expect(ed.tabsList()).toHaveLength(0);

    const dirtyTab = ed.addTab("Query 2", "SELECT 2");
    ed.setSql("SELECT 2, 3");
    ed.closeTab(dirtyTab.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toEqual(["Query 2"]);
    // Cancel: tab dan isinya masih ada.
    expect(ed.tabsList()).toHaveLength(1);
    expect(ed.tabsList()[0].view.state.doc.toString()).toContain("SELECT 2, 3");
  });

  it("menyetujui penutupan benar-benar menutup tab", async () => {
    const ed = new SqlEditor();
    const tab = ed.addTab("Query 1", "SELECT 1");
    ed.setSql("SELECT 9");
    ed.onCloseDirtyTab = async () => true;
    ed.closeTab(tab.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(ed.tabsList()).toHaveLength(0);
  });
});

describe("jalan keluar Tab dari editor", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("Escape lalu Tab memindahkan fokus keluar, Shift+Escape lalu Shift+Tab ke sebelumnya", () => {
    // Kedua arah harus ada di keymap; tanpa ini editor jadi perangkap Tab.
    expect(editorSrc).toContain('key: "Shift-Escape"');
    expect(editorSrc).toContain('key: "Shift-Tab"');
    expect(editorSrc).toContain("this.focusPrev()");
    expect(editorSrc).toContain("this.focusOut()");
  });

  it("indentWithTab tetap dipakai: Tab tidak dicuri untuk pindah fokus", () => {
    expect(editorSrc).toContain("indentWithTab");
  });

  it("bilah status mendapat kalimat jalan keluar saat editor difokuskan", () => {
    expect(editorSrc).toContain("onFocusHint");
    expect(mainSrc).toContain("editor.onFocusHint");
    expect(mainSrc).toContain("Escape then Tab leaves the editor");
  });

  it("focusPrev memilih kontrol sebelum editor, bukan sesudahnya", () => {
    const before = document.createElement("button");
    before.textContent = "sebelum";
    const ed = new SqlEditor();
    const after = document.createElement("button");
    after.textContent = "sesudah";
    document.body.append(before, ed.root, after);
    ed.focusPrev();
    expect(document.activeElement).toBe(before);
    ed.focusOut();
    expect(document.activeElement).toBe(after);
  });
});

describe("menu baris lewat papan ketik", () => {
  it("baris pohon membuka menu dengan Shift+F10 dan tombol ContextMenu", () => {
    expect(browseSrc).toContain('ev.key === "ContextMenu"');
    expect(browseSrc).toContain("ev.shiftKey && ev.key === \"F10\"");
    expect(browseSrc).toContain("menuKeyboard(menu, opener, close)");
  });

  it("baris grid membuka menu yang sama dengan papan ketik", () => {
    expect(gridSrc).toContain('ev.key === "ContextMenu"');
    expect(gridSrc).toContain('ev.shiftKey && ev.key === "F10"');
    expect(gridSrc).toContain("this.openCellMenu(");
  });
});

describe("log pembaruan", () => {
  it("kegagalan cek, unduh, dan pasang dibedakan dan dicatat", () => {
    const src = readFileSync(resolve(__dirname, "../features/auto-update.ts"), "utf8");
    for (const line of ["update check failed", "update download failed", "update install failed"]) {
      expect(src).toContain(line);
    }
    expect(src).toContain("logFailure");
    expect(mainSrc).toContain("api.logUpdate(message)");
  });

  it("pesan galat pembaruan memetakan sebabnya, bukan teks HTTP mentah", async () => {
    const { explainUpdateFailure } = await import("../features/updater");
    expect(explainUpdateFailure("Download request failed with status: 404 Not Found")).toContain(
      "was not found on the server",
    );
    expect(explainUpdateFailure("error sending request for url (https://x)")).toContain(
      "Could not reach the update server",
    );
    expect(explainUpdateFailure("No space left on device")).toContain(
      "Not enough disk space to install the update",
    );
    expect(explainUpdateFailure("something odd")).toContain("update log");
    // Teks mentah tidak pernah diteruskan ke jendela.
    for (const raw of ["404 Not Found", "error sending request for url", "No space left on device"]) {
      expect(explainUpdateFailure(raw)).not.toContain(raw);
    }
  });

  it("popover memberi tahu aplikasi akan ditutup sebelum memasang", () => {
    const src = readFileSync(resolve(__dirname, "../features/updater.ts"), "utf8");
    expect(src).toContain("SQLsan closes while the installer runs");
  });
});
