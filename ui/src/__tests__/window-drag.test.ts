// Bilah judul di dalam jendela: bidang kosong menyeret jendela, klik-dua-kali
// memaksimalkan, dan kontrol di dalam strip tidak ikut jadi bidang seret.
import { describe, expect, it, vi } from "vitest";

import { installWindowDrag, isDragArea, type DragWindow } from "../window-drag";

function fakeWindow(): DragWindow & { startDragging: ReturnType<typeof vi.fn>; toggleMaximize: ReturnType<typeof vi.fn> } {
  return { startDragging: vi.fn(async () => {}), toggleMaximize: vi.fn(async () => {}) };
}

function strip(): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "titlebar";
  bar.innerHTML =
    '<span class="title">SQLsan</span><div class="titlebar-status">Ready.</div>' +
    '<div class="titlebar-right"><button class="upd-btn" type="button">u</button></div>';
  document.body.append(bar);
  return bar;
}

describe("isDragArea", () => {
  it("bidang kosong dan teks judul boleh diseret, kontrol tidak", () => {
    const bar = strip();
    expect(isDragArea(bar.querySelector(".title"))).toBe(true);
    expect(isDragArea(bar.querySelector(".upd-btn"))).toBe(false);
    // Teks status bisa disalin, jadi bukan bidang seret.
    expect(isDragArea(bar.querySelector(".titlebar-status"))).toBe(false);
    expect(isDragArea(null)).toBe(false);
    bar.remove();
  });
});

describe("installWindowDrag", () => {
  it("pointerdown di bidang kosong menyeret jendela, di tombol tidak", async () => {
    const bar = strip();
    const win = fakeWindow();
    await installWindowDrag(bar, win);

    bar.querySelector(".title")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    expect(win.startDragging).toHaveBeenCalledTimes(1);

    bar.querySelector(".upd-btn")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    expect(win.startDragging).toHaveBeenCalledTimes(1);
    bar.remove();
  });

  it("klik dua kali di bidang kosong memaksimalkan, di tombol tidak", async () => {
    const bar = strip();
    const win = fakeWindow();
    await installWindowDrag(bar, win);

    bar.querySelector(".title")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(win.toggleMaximize).toHaveBeenCalledTimes(1);

    bar.querySelector(".upd-btn")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(win.toggleMaximize).toHaveBeenCalledTimes(1);
    bar.remove();
  });

  it("kegagalan dari jendela tidak dilempar ke pemanggil", async () => {
    const bar = strip();
    const win = fakeWindow();
    win.startDragging.mockRejectedValue(new Error("no window"));
    win.toggleMaximize.mockRejectedValue(new Error("no window"));
    await installWindowDrag(bar, win);
    expect(() => {
      bar.querySelector(".title")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      bar.querySelector(".title")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    }).not.toThrow();
    bar.remove();
  });
});
