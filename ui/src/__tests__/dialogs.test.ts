import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { explainError } from "../errors";
import { confirmDialog, copyMessageText, describeError, el, errorModal, modal } from "../dialogs";

describe("modal aksesibilitas", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("punya role dialog, aria-modal, dan label judul", () => {
    const close = modal({ title: "Delete connection", body: el("p", { text: "x" }) });
    const box = document.querySelector(".modal") as HTMLElement;
    expect(box.getAttribute("role")).toBe("dialog");
    expect(box.getAttribute("aria-modal")).toBe("true");
    const labelId = box.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId as string)?.textContent).toBe("Delete connection");
    close();
  });

  it("dialog tanpa isian tidak menarik fokus ke tombol aksi kalau diminta", async () => {
    // Diagram ER: fokus harus di dialog, bukan di tombol Save SVG.
    const close = modal({
      title: "Diagram",
      body: el("p", { text: "isi" }),
      buttons: [{ label: "Close" }, { label: "Save SVG", primary: true }],
      noAutofocus: true,
    });
    await new Promise((r) => setTimeout(r, 5));
    const box = document.querySelector(".modal") as HTMLElement;
    expect(document.activeElement).toBe(box);
    // Fokus tidak ada di tombol aksi mana pun.
    expect((document.activeElement as HTMLElement).tagName).not.toBe("BUTTON");
    close();
  });

  it("dialog biasa tetap memfokuskan tombol aksi utamanya", async () => {
    const close = modal({
      title: "Konfirmasi",
      body: el("p", { text: "isi" }),
      buttons: [{ label: "Cancel" }, { label: "Run", primary: true }],
    });
    await new Promise((r) => setTimeout(r, 5));
    expect((document.activeElement as HTMLElement).textContent?.trim()).toBe("Run");
    close();
  });

  it("Escape menutup dialog dan mengembalikan fokus", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "open";
    document.body.append(trigger);
    trigger.focus();
    const close = modal({ title: "T", body: el("p", { text: "x" }) });
    expect(document.querySelector(".overlay")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".overlay")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    close();
  });

  it("Tab dari elemen terakhir kembali ke elemen pertama", () => {
    const close = modal({
      title: "T",
      body: el("p", { text: "x" }),
      buttons: [{ label: "Close" }, { label: "Save", primary: true }],
    });
    const items = [...document.querySelectorAll<HTMLElement>(".modal button")];
    const last = items[items.length - 1];
    last.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(items[0]);
    close();
  });

  it("Escape hanya menutup dialog teratas", () => {
    const closeFirst = modal({ title: "First", body: el("p", { text: "a" }) });
    const closeSecond = modal({ title: "Second", body: el("p", { text: "b" }) });
    expect(document.querySelectorAll(".overlay")).toHaveLength(2);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelectorAll(".overlay")).toHaveLength(1);
    expect(document.querySelector(".modal strong")?.textContent).toBe("First");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelectorAll(".overlay")).toHaveLength(0);
    closeFirst();
    closeSecond();
  });

  it("tombol dialog nonaktif selama aksi berjalan", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const close = modal({
      title: "Busy",
      body: el("p", { text: "x" }),
      buttons: [{ label: "Cancel" }, { label: "Run", primary: true, onClick: async () => { await gate; } }],
    });
    const run = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find((b) => b.textContent === "Run")!;
    run.click();
    await Promise.resolve();
    const disabled = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].map((b) => b.disabled);
    expect(disabled).toEqual([true, true]);
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector(".overlay")).toBeNull();
    close();
  });

  it("dialog konfirmasi memakai pre-wrap untuk SQL", () => {
    const p = confirmDialog("Delete", "DELETE FROM t\nWHERE id = 1", true, "Delete row");
    const body = document.querySelector(".modal-body .confirm-text") as HTMLElement;
    expect(body).not.toBeNull();
    // jsdom tidak memuat style.css, jadi kelas + aturan CSS-nya yang diperiksa;
    // nilai hasil hitung diperiksa di harness peramban.
    expect(body.className).toContain("confirm-text");
    const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");
    expect(css).toMatch(/\.confirm-text\s*\{[^}]*white-space:\s*pre-wrap/);
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find((b) => b.textContent === "Cancel")!;
    cancel.click();
    void p;
  });

  it("describeError merapikan Error, string, dan galat IPC", () => {
    // Galat yang tidak cocok pola mana pun tetap menyebut langkah berikutnya,
    // jadi bentuknya "<langkah>\n\nDetails: <pesan server>".
    expect(describeError(new Error("boom"))).toMatch(/^That did not finish\.[\s\S]*Details: boom$/);
    expect(describeError("Error: bad")).toMatch(/Details: bad$/);
    expect(describeError({ message: "ipc failed" })).toMatch(/Details: ipc failed$/);
    expect(describeError(null)).toMatch(/Details: Unknown error\.$/);
  });

  it("teks yang disalin memuat pesan server apa adanya, tanpa kalimat saran", () => {
    const err = new Error("Data too long for column 'name' at row 1");
    const teks = copyMessageText("Failed to save changes", explainError(err));
    expect(teks).toBe("Failed to save changes\n\nData too long for column 'name' at row 1");
    expect(teks).not.toContain("What to do next");
    expect(teks).not.toContain("That did not finish");

    // Pesan protokol yang sudah diterjemahkan: yang disalin tetap teks asli,
    // karena itulah yang dibutuhkan orang yang dimintai bantuan.
    const protokol = explainError(new Error("expected to read 826 bytes, got 46 bytes at EOF"));
    expect(protokol.message).not.toBe(protokol.raw);
    expect(copyMessageText("Query failed", protokol)).toContain("expected to read 826 bytes");
  });

  it("tombol Copy message menyalin teks asli ke papan klip", async () => {
    const writes: string[] = [];
    Object.assign(navigator, {
      clipboard: { writeText: async (t: string) => { writes.push(t); } },
    });
    errorModal("Failed to save changes", new Error("Data too long for column 'name' at row 1"));
    const tombol = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find(
      (b) => b.textContent?.trim() === "Copy message",
    ) as HTMLButtonElement;
    expect(tombol).toBeTruthy();
    tombol.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(writes[0]).toContain("Data too long for column 'name' at row 1");
    expect(writes[0]).not.toContain("What to do next");
  });

  it("galat yang cocok pola tetap memakai saran pola itu, bukan saran cadangan", () => {
    const teks = describeError(new Error("Access denied for user 'x' (1045)"));
    expect(teks).toMatch(/^Access denied/);
    expect(teks).toMatch(/Details: Access denied for user/);
    expect(teks).not.toContain("That did not finish");
  });

  it("confirmDialog mengembalikan true hanya kalau dikonfirmasi", async () => {
    const p = confirmDialog("Delete", "Sure?", true, "Delete row");
    const primary = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find((b) =>
      b.classList.contains("primary"),
    ) as HTMLButtonElement;
    primary.click();
    await expect(p).resolves.toBe(true);
  });

  it("tombol Cancel di confirmDialog mengembalikan false", async () => {
    const p = confirmDialog("Delete", "Sure?", true, "Delete row");
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find(
      (b) => b.textContent?.trim() === "Cancel",
    ) as HTMLButtonElement;
    cancel.click();
    await expect(p).resolves.toBe(false);
    vi.restoreAllMocks();
  });
});
