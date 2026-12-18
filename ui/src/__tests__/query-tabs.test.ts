// Cacat 0.1.6: bilah tab meluap keluar jendela dengan 9 tab, dan tombol tambah
// serta tombol alat tab ikut tergulir sehingga tidak bisa diklik. Uji ini
// menjalankan bilah tab yang sebenarnya (src/query-tabs.ts) di jsdom.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderQueryTabStrip, type QueryTabActions } from "../query-tabs";

const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");

function nineTabs() {
  return Array.from({ length: 9 }, (_, i) => ({ id: `t${i + 1}`, title: `Query ${i + 1}`, dirty: i === 8 }));
}

function actions(): QueryTabActions {
  return { activate: vi.fn(), close: vi.fn(), add: vi.fn(), builder: vi.fn(), designer: vi.fn() };
}

let host: HTMLElement;
beforeEach(() => {
  document.head.innerHTML = `<style>${css}</style>`;
  document.body.innerHTML = "";
  host = document.createElement("div");
  host.className = "qtabs";
  document.body.append(host);
});

describe("bilah tab query", () => {
  it("9 tab: tombol tambah dan kedua tombol alat tidak berada di wadah gulir", () => {
    renderQueryTabStrip(host, nineTabs(), "t9", actions(), "/icon.png");
    const strip = host.querySelector(".qtabs-scroll")!;
    expect(strip).toBeTruthy();
    expect(strip.querySelectorAll(".qtab").length).toBe(9);
    const add = host.querySelector(".qtab-add")!;
    const tools = [...host.querySelectorAll(".qtab-tool")];
    expect(add).toBeTruthy();
    expect(tools.length).toBe(2);
    // Inti cacatnya: tombol-tombol ini dulu berada di dalam deretan yang meluap.
    expect(strip.contains(add)).toBe(false);
    for (const t of tools) expect(strip.contains(t)).toBe(false);
    expect(host.contains(add)).toBe(true);
  });

  it("wadah gulir punya overflow-x auto dan bilahnya sendiri tidak meluap", () => {
    renderQueryTabStrip(host, nineTabs(), "t1", actions(), "/icon.png");
    const strip = host.querySelector(".qtabs-scroll") as HTMLElement;
    const wrap = getComputedStyle(strip);
    expect(wrap.overflowX).toBe("auto");
    expect(getComputedStyle(host).overflow).toBe("hidden");
    // Wadah gulir dibatasi oleh lebar induknya, bukan melebar mengikuti isinya.
    expect(["0px", "0"]).toContain(getComputedStyle(strip).minWidth);
    expect(getComputedStyle(strip).flexGrow).toBe("1");
  });

  it("tombol tambah dan tombol alat tidak menyusut", () => {
    renderQueryTabStrip(host, nineTabs(), "t1", actions(), "/icon.png");
    for (const b of [host.querySelector(".qtab-add")!, ...host.querySelectorAll(".qtab-tool")]) {
      expect(getComputedStyle(b).flexShrink).toBe("0");
    }
  });

  it("tab aktif digulir ke tampilan setelah tab baru dibuka", () => {
    const spy = vi.fn();
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = spy;
    renderQueryTabStrip(host, nineTabs(), "t9", actions(), "/icon.png");
    const active = host.querySelector(".qtab.active") as HTMLElement;
    expect(active).toBeTruthy();
    expect(active.getAttribute("aria-selected")).toBe("true");
    expect(spy).toHaveBeenCalled();
    // Yang digulir harus elemen tab aktif itu sendiri.
    expect(spy.mock.contexts[0]).toBe(active);
  });

  it("tab aktif tetap terlihat walau lingkungan tidak punya scrollIntoView", () => {
    // jsdom tidak selalu menyediakan scrollIntoView; bilah tidak boleh gagal.
    delete (Element.prototype as unknown as { scrollIntoView?: () => void }).scrollIntoView;
    expect(() => renderQueryTabStrip(host, nineTabs(), "t9", actions(), "/icon.png")).not.toThrow();
    expect(host.querySelectorAll(".qtab").length).toBe(9);
  });

  it("klik tab memanggil activate, klik ✕ memanggil close tanpa activate", () => {
    const a = actions();
    renderQueryTabStrip(host, nineTabs(), "t1", a, "/icon.png");
    const tab = host.querySelectorAll<HTMLElement>(".qtab")[2];
    tab.click();
    expect(a.activate).toHaveBeenCalledWith("t3");
    const close = tab.querySelector<HTMLButtonElement>(".x")!;
    close.click();
    expect(a.close).toHaveBeenCalledWith("t3");
    expect(a.activate).toHaveBeenCalledTimes(1);
  });
});

describe("roda dan papan tunjuk di bilah tab", () => {
  function withScroll(strip: HTMLElement) {
    let pos = 0;
    Object.defineProperty(strip, "scrollLeft", {
      configurable: true,
      get: () => pos,
      set: (v: number) => {
        pos = v;
      },
    });
    return () => pos;
  }

  it("roda vertikal menggeser bilah mendatar, dan halaman tidak ikut tergulir", () => {
    renderQueryTabStrip(host, nineTabs(), "t1", actions(), "/icon.png");
    const strip = host.querySelector(".qtabs-scroll") as HTMLElement;
    const pos = withScroll(strip);
    const ev = new WheelEvent("wheel", { deltaY: 120, deltaX: 0, bubbles: true, cancelable: true });
    strip.dispatchEvent(ev);
    expect(pos()).toBe(120);
    expect(ev.defaultPrevented).toBe(true);
    // Roda mendatar asli (deltaX) tidak diubah: biarkan perilaku bawaan.
    const ev2 = new WheelEvent("wheel", { deltaY: 0, deltaX: 40, bubbles: true, cancelable: true });
    strip.dispatchEvent(ev2);
    expect(pos()).toBe(120);
    expect(ev2.defaultPrevented).toBe(false);
  });

  it("tab aktif bisa difokus, tab lain -1, panah/Home/End berpindah fokus", () => {
    renderQueryTabStrip(host, nineTabs(), "t5", actions(), "/icon.png");
    const tabs = [...host.querySelectorAll<HTMLElement>(".qtab")];
    expect(tabs.filter((t) => t.tabIndex === 0).length).toBe(1);
    const active = host.querySelector(".qtab.active") as HTMLElement;
    expect(active.tabIndex).toBe(0);
    active.focus();
    expect(document.activeElement).toBe(active);

    active.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(tabs[5]);
    expect(tabs[5].tabIndex).toBe(0);
    expect(tabs[4].tabIndex).toBe(-1);

    tabs[5].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(tabs[8]);

    tabs[8].dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(tabs[0]);
  });

  it("fokus yang berpindah menggulir tab tujuan ke tampilan", () => {
    const spy = vi.fn();
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = spy;
    renderQueryTabStrip(host, nineTabs(), "t1", actions(), "/icon.png");
    const tabs = [...host.querySelectorAll<HTMLElement>(".qtab")];
    tabs[0].focus();
    spy.mockClear();
    tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.contexts[0]).toBe(tabs[1]);
  });

  it("Enter mengaktifkan tab yang sedang difokus", () => {
    const a = actions();
    renderQueryTabStrip(host, nineTabs(), "t1", a, "/icon.png");
    const tabs = [...host.querySelectorAll<HTMLElement>(".qtab")];
    tabs[0].focus();
    tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    tabs[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(a.activate).toHaveBeenCalledWith("t2");
  });
});

describe("lebar tab", () => {
  it("tab tidak menyusut: lebar mengikuti judul, bukan min-width", () => {
    // Cacat 0.1.8: flex 0 1 auto menekan setiap tab ke 108 px sehingga label
    // "Pelanggan per kota Januari 2026" terpotong. Bilahnya sudah menggulir,
    // jadi tidak ada alasan menyusut.
    const rule = css.match(/\.qtab\s*\{[^}]*\}/);
    expect(rule, "aturan .qtab harus ada").toBeTruthy();
    expect(rule![0]).toMatch(/flex:\s*0 0 auto/);
    expect(rule![0]).not.toMatch(/flex:\s*0 1 auto/);
  });
});
