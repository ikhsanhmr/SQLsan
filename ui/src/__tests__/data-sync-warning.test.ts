// Hasil banding data yang terpotong: kalimatnya, tampilannya, dan label tombol
// aksi utama. Semua ini menjaga satu hal: pengguna tidak boleh menjalankan
// sinkron dari hasil yang tidak lengkap tanpa melihat peringatannya.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { compareData } = vi.hoisted(() => ({ compareData: vi.fn() }));
vi.mock("../api", () => ({ api: { compareData } }));

import { dataSyncDialog, dataSyncSummary, dataSyncTruncationWarning } from "../features/tools";
import type { DataDiff } from "../api";

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

const utuh: DataDiff = {
  table: "pesanan",
  key_columns: ["id"],
  only_in_source: ["1"],
  only_in_target: ["2"],
  different: [],
  rows_compared: 2,
  truncated: false,
  limit: 20000,
  script: "-- Data sync for table pesanan\nINSERT INTO `pesanan` (`id`) VALUES (1);",
};

const css = () => readFileSync(resolve(__dirname, "../style.css"), "utf8");

describe("data sync: hasil terpotong", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    compareData.mockReset();
  });

  it("tidak memberi peringatan saat bacaan lengkap", () => {
    expect(dataSyncTruncationWarning(utuh)).toBeNull();
  });

  it("memakai kalimat lengkap yang disetujui, tanpa menyuruh mengubah batas", () => {
    const w = dataSyncTruncationWarning({ ...utuh, truncated: true });
    expect(w).toBe(
      "This comparison read only the first 20,000 rows on each side, so the list below is incomplete. " +
        "Rows past that point were never compared: something listed as only in the source may already exist in the target. " +
        "The script leaves out any change that depends on those unread rows, so running it will not make the two tables match. " +
        "If you need a complete result, compare the table in smaller pieces.",
    );
    // "20000" tanpa pemisah ribuan, dan tidak ada lagi saran "raise the limit".
    expect(w).not.toContain("raise the limit");
    expect(w).not.toContain("20000");
  });

  it("ringkasan memakai pemisah ribuan dan tidak memuat kata non-Inggris", () => {
    const s = dataSyncSummary(utuh);
    expect(s).toContain("Rows compared: 2");
    expect(s).toContain("limit 20,000 per side");
    expect(s).toContain("Different: 0");
    expect(s).not.toContain("Berbeda");
  });

  it("kotak peringatan memakai kelas yang punya latar dan garis di stylesheet", () => {
    const cssText = css();
    // Kelas yang dipakai dialog harus benar-benar punya aturan latar + garis
    // peringatan, bukan hanya nama yang mirip.
    const aturan = (kelas: string) => {
      const i = cssText.indexOf(`.${kelas}`);
      expect(i, `aturan .${kelas} tidak ada di style.css`).toBeGreaterThan(-1);
      return cssText.slice(i, cssText.indexOf("}", i));
    };
    expect(aturan("data-sync-warning")).toContain("font-weight: 600");
    const dasar = aturan("notice-warn");
    expect(dasar).toContain("background: var(--warn-bg)");
    expect(dasar).toContain("border: 1px solid var(--warn-border)");
    expect(dasar).toContain("color: var(--warn-text)");
    // Peringatan di dialog konfirmasi terpisah dari blok kode: blok kode tetap
    // monospace, peringatannya tidak.
    const konfirmasi = aturan("confirm-warning");
    expect(konfirmasi).toContain("font-weight: 600");
    expect(konfirmasi).not.toContain("mono");
  });

  it("tombol aksi dialog pertama berubah jadi 'Run partial sync' saat terpotong", async () => {
    compareData.mockResolvedValue({ ...utuh, truncated: true });
    dataSyncDialog("pesanan", "app", []);
    await flush();
    const compareBtn = [...document.querySelectorAll<HTMLButtonElement>(".modal button")].find(
      (b) => b.textContent?.trim() === "Compare",
    );
    expect(compareBtn).toBeTruthy();
    compareBtn!.click();
    await flush();
    const utama = document.querySelector<HTMLButtonElement>(".modal-foot button.primary");
    expect(utama?.textContent?.trim()).toBe("Run partial sync");
    const kotak = document.querySelector<HTMLElement>(".data-sync-warning");
    expect(kotak?.style.display).not.toBe("none");
    expect(kotak?.textContent).toContain("20,000 rows on each side");
    expect(kotak?.textContent?.startsWith("⚠")).toBe(true);
  });

  it("dialog konfirmasi memisahkan peringatan dari blok SQL", async () => {
    compareData.mockResolvedValue({ ...utuh, truncated: true });
    dataSyncDialog("pesanan", "app", []);
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>(".modal button")]
      .find((b) => b.textContent?.trim() === "Compare")!
      .click();
    await flush();
    document.querySelector<HTMLButtonElement>(".modal-foot button.primary")!.click();
    await flush();
    // Dialog konfirmasi adalah modal teratas.
    const modals = document.querySelectorAll<HTMLElement>(".modal");
    const konfirmasi = modals[modals.length - 1];
    const peringatan = konfirmasi.querySelector<HTMLElement>(".confirm-warning");
    const kode = konfirmasi.querySelector<HTMLElement>(".confirm-text");
    expect(peringatan).toBeTruthy();
    expect(kode).toBeTruthy();
    expect(peringatan!.textContent).toContain("20,000 rows on each side");
    // Peringatan bukan bagian dari blok kode.
    expect(kode!.textContent).not.toContain("20,000 rows");
    expect(kode!.textContent).toContain("INSERT INTO");
    expect(peringatan!.classList.contains("notice-warn")).toBe(true);
  });

  it("kalimat 'tidak punya kunci' hanya muncul saat backend menolak karena itu", async () => {
    compareData.mockRejectedValue(
      new Error("table `tanpa_kunci` has no primary/unique key, data sync skipped"),
    );
    dataSyncDialog("tanpa_kunci", "app", []);
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>(".modal button")]
      .find((b) => b.textContent?.trim() === "Compare")!
      .click();
    await flush();
    const kotak = document.querySelector<HTMLElement>(".data-sync-nokey");
    expect(kotak?.style.display).toBe("block");
    expect(kotak?.textContent).toContain("no primary or unique key");
    // Kalimat statis tidak boleh mengklaim hal yang sama tanpa syarat.
    const hint = document.querySelector<HTMLElement>(".modal .hint");
    expect(hint?.textContent).not.toContain("needs a primary/unique key");
  });

  it("tabel berkunci tidak diberi kalimat 'tidak punya kunci'", async () => {
    compareData.mockResolvedValue(utuh);
    dataSyncDialog("pesanan", "app", []);
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>(".modal button")]
      .find((b) => b.textContent?.trim() === "Compare")!
      .click();
    await flush();
    expect(document.querySelector<HTMLElement>(".data-sync-nokey")?.style.display).toBe("none");
    expect(document.querySelector<HTMLElement>(".modal .hint")?.textContent).not.toContain(
      "needs a primary/unique key",
    );
  });

  it("kegagalan lain tidak meminjam kalimat 'tidak punya kunci'", async () => {
    compareData.mockRejectedValue(new Error("connection reset by peer"));
    dataSyncDialog("pesanan", "app", []);
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>(".modal button")]
      .find((b) => b.textContent?.trim() === "Compare")!
      .click();
    await flush();
    expect(document.querySelector<HTMLElement>(".data-sync-nokey")?.style.display).toBe("none");
  });

  it("tanpa pemotongan, tombol tetap 'Run' dan tidak ada peringatan", async () => {
    compareData.mockResolvedValue(utuh);
    dataSyncDialog("pesanan", "app", []);
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>(".modal button")]
      .find((b) => b.textContent?.trim() === "Compare")!
      .click();
    await flush();
    expect(document.querySelector(".modal-foot button.primary")?.textContent?.trim()).toBe("Run");
    expect(document.querySelector<HTMLElement>(".data-sync-warning")?.style.display).toBe("none");
  });
});
