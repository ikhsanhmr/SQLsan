// Kontrak dialog: tombol yang mengisi hasil DI DALAM dialog harus menyatakan
// keepOpen. Tanpa itu dialognya menutup sendiri dan hasilnya ditulis ke elemen
// yang sudah dilepas - persis cacat yang membuat jalur banding schema mati.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: {
  explain: vi.fn(async () => ({ body: "-> Table scan on orders" })),
  analyze: vi.fn(async () => ({ body: "-> Table scan on orders" })),
  profile: vi.fn(async () => ({ timing: { first_row_ms: 1, total_ms: 2, rows: 1 } })),
  classify: vi.fn(async () => ({ requires_confirmation: false, reasons: [], destructive: false })),
  compareSchema: vi.fn(async () => ({ source_db: "app", target_db: "app2", tables: [] })),
  schemaSyncScript: vi.fn(async () => "-- SQLsan schema sync script\nALTER TABLE `app2`.`t` ADD COLUMN `c` INT;"),
  processList: vi.fn(async () => []),
  loadJobs: vi.fn(async () => []),
  previewCreateUser: vi.fn(async () => "CREATE USER 'bob'@'%' IDENTIFIED BY 'x'"),
  createUser: vi.fn(async () => undefined),
  loadUsers: vi.fn(async () => []),
  privileges: vi.fn(async () => []),
  keyColumns: vi.fn(async () => ["id"]),
  compareData: vi.fn(),
  applySyncScript: vi.fn(),
  saveJob: vi.fn(async () => undefined),
  databases: vi.fn(async () => []),
} }));
vi.mock("../api", () => ({ api }));

import { explainDialog, syncDialog } from "../features/tools";
import { processListDialog, usersDialog } from "../features/admin";

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

const modalCount = () => document.querySelectorAll(".overlay").length;

function btn(label: string): HTMLButtonElement {
  const b = [...document.querySelectorAll<HTMLButtonElement>(".modal button")].find(
    (x) => x.textContent?.trim() === label,
  );
  if (!b) throw new Error(`tombol tidak ada: ${label}`);
  return b;
}

describe("kontrak dialog: tombol yang mengisi hasil tidak menutup dialognya", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("EXPLAIN & profiler: EXPLAIN, ANALYZE, dan Measure time tetap membuka dialog", async () => {
    explainDialog("SELECT 1");
    await flush();
    for (const label of ["EXPLAIN", "ANALYZE", "Measure time"]) {
      btn(label).click();
      await flush();
      expect(modalCount(), `${label} menutup dialog`).toBe(1);
      expect(document.querySelector(".modal .code")?.textContent).toContain("Table scan");
    }
    expect(api.explain).toHaveBeenCalledTimes(3);
  });

  it("Compare & sync schema: Compare tidak menutup dialog dan skripnya tampil", async () => {
    syncDialog([{ name: "app" } as never, { name: "app2" } as never], [], "app");
    await flush();
    btn("Compare").click();
    await flush();
    expect(modalCount()).toBe(1);
    expect(document.querySelector(".modal .code")?.textContent).toContain("ALTER TABLE");
    expect(api.schemaSyncScript).toHaveBeenCalled();
  });

  it("Process list: Reload tetap membuka dialog dan memuat ulang daftarnya", async () => {
    processListDialog();
    await flush();
    api.processList.mockClear();
    btn("Reload").click();
    await flush();
    expect(modalCount()).toBe(1);
    expect(api.processList).toHaveBeenCalled();
  });

  it("Users & privileges: rantai 'New user' selesai dan dialog asalnya tetap ada", async () => {
    usersDialog();
    await flush();
    btn("＋ New user").click();
    await flush();
    // tiga kotak isian berturut-turut, lalu satu konfirmasi
    const isi = (v: string) => {
      const input = document.querySelector<HTMLInputElement>(".modal input[type='text']")!;
      input.value = v;
      const primary = document.querySelector<HTMLButtonElement>(".modal-foot button.primary")!;
      primary.click();
    };
    isi("bob");
    await flush();
    isi("%");
    await flush();
    isi("rahasia");
    await flush();
    const konfirmasi = [...document.querySelectorAll<HTMLButtonElement>(".modal button")].find(
      (b) => b.textContent?.trim() === "Run statement",
    )!;
    konfirmasi.click();
    await flush();
    // dialog privileges masih ada, dan pengguna baru dibuat
    expect(api.createUser).toHaveBeenCalledWith("bob", "%", "rahasia", null);
    const judul = [...document.querySelectorAll(".modal strong")].map((s) => s.textContent);
    expect(judul).toContain("Users & privileges");
  });


});
