import { beforeEach, describe, expect, it, vi } from "vitest";

import { confirmDialog, el, modal } from "../dialogs";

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

  it("confirmDialog mengembalikan true hanya kalau dikonfirmasi", async () => {
    const p = confirmDialog("Delete", "Sure?", true);
    const primary = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find((b) =>
      b.classList.contains("primary"),
    ) as HTMLButtonElement;
    primary.click();
    await expect(p).resolves.toBe(true);
  });

  it("tombol Cancel di confirmDialog mengembalikan false", async () => {
    const p = confirmDialog("Delete", "Sure?", true);
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find(
      (b) => b.textContent?.trim() === "Cancel",
    ) as HTMLButtonElement;
    cancel.click();
    await expect(p).resolves.toBe(false);
    vi.restoreAllMocks();
  });
});
