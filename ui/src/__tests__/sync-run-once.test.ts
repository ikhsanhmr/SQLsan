// Tiga cacat dari kontrak keepOpen: tombol Run yang tetap mati sesudah Compare
// berhasil, dan dialog yang tetap terbuka sesudah skrip dijalankan sehingga
// pernyataan yang sama bisa dikirim dua kali.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({
  api: {
    compareSchema: vi.fn(async () => ({
      source_db: "app",
      target_db: "app2",
      tables: [] as {
        table: string;
        only_in_source: boolean;
        only_in_target: boolean;
        column_changes: string[];
        index_changes: string[];
        fk_changes: string[];
      }[],
    })),
    schemaSyncScript: vi.fn(async () => "-- script\nALTER TABLE `app2`.`t` ADD COLUMN `c` INT;"),
    applySyncScript: vi.fn(async () => 1),
    createTable: vi.fn(async () => undefined),
    loadDesign: vi.fn(async () => ({
      database: "app",
      name: "pesanan",
      columns: [
        {
          name: "id",
          data_type: "BIGINT",
          nullable: false,
          default: null,
          auto_increment: true,
          comment: "",
          charset: null,
          collation: null,
        },
      ],
      indexes: [{ name: "PRIMARY", columns: ["id"], kind: "primary" }],
      foreign_keys: [],
      engine: "InnoDB",
      charset: "utf8mb4",
      collation: "utf8mb4_unicode_ci",
      comment: "",
    })),
    previewAlterTable: vi.fn(async () => ["ALTER TABLE `pesanan` ADD COLUMN `catatan` TEXT"]),
    alterTable: vi.fn(async () => ["ALTER TABLE `pesanan` ADD COLUMN `catatan` TEXT"]),
    previewCreateTable: vi.fn(async () => "CREATE TABLE `app`.`baru` (`id` INT)"),
    keyColumns: vi.fn(async () => ["id"]),
    compareData: vi.fn(async () => ({
      table: "pesanan",
      key_columns: ["id"],
      only_in_source: ["1"],
      only_in_target: [],
      different: [],
      rows_compared: 1,
      truncated: false,
      limit: 20000,
      script: "-- 1 row to insert\nINSERT INTO `pesanan` (`id`) VALUES (1);",
    })),
  },
}));
vi.mock("../api", () => ({ api }));

import { dataSyncDialog, syncDialog } from "../features/tools";

const flush = async () => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
};

const btn = (label: string) => {
  const b = [...document.querySelectorAll<HTMLButtonElement>(".modal button")].find(
    (x) => x.textContent?.trim() === label,
  );
  if (!b) throw new Error(`tombol tidak ada: ${label}`);
  return b;
};

describe("skrip dijalankan sekali", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("T1: sesudah Compare berhasil, 'Run this script' hidup tanpa menekan apa pun lagi", async () => {
    syncDialog([{ name: "app" } as never, { name: "app2" } as never], [], "app");
    await flush();
    const jalankan = btn("Run this script");
    expect(jalankan.disabled).toBe(true);
    btn("Compare").click();
    await flush();
    // Modal harus menunggu handler Compare (yang mengembalikan promise-nya)
    // sebelum menghitung ulang keadaan tombol.
    expect(document.querySelector(".modal .code")?.textContent).toContain("ALTER TABLE");
    expect(btn("Run this script").disabled).toBe(false);
  });

  it("T2: sesudah 'Run this script' berhasil, dialog tertutup dan tidak bisa dijalankan dua kali", async () => {
    syncDialog([{ name: "app" } as never, { name: "app2" } as never], [], "app");
    await flush();
    btn("Compare").click();
    await flush();
    btn("Run this script").click();
    await flush();
    btn("Run sync").click();
    await flush();
    expect(api.applySyncScript).toHaveBeenCalledTimes(1);
    // Tidak ada dialog tersisa, jadi panggilan kedua tidak mungkin.
    expect(document.querySelectorAll(".overlay").length).toBe(0);
  });

  it("T3: sesudah 'Run' data sync berhasil, dialog tertutup dan INSERT tidak terkirim dua kali", async () => {
    dataSyncDialog("pesanan", "app", []);
    await flush();
    btn("Compare").click();
    await flush();
    btn("Run").click();
    await flush();
    btn("Run sync").click();
    await flush();
    expect(api.applySyncScript).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll(".overlay").length).toBe(0);
  });

  it("ringkasan memakai bentuk jamak yang benar", async () => {
    api.compareSchema.mockResolvedValueOnce({
      source_db: "app",
      target_db: "app2",
      tables: [
        { table: "t", only_in_source: false, only_in_target: false, column_changes: ["x"], index_changes: [], fk_changes: [] },
      ],
    });
    syncDialog([{ name: "app" } as never, { name: "app2" } as never, { name: "app3" } as never], [], "app");
    await flush();
    btn("Compare").click();
    await flush();
    const teks = [...document.querySelectorAll(".modal .hint")].map((p) => p.textContent ?? "");
    expect(teks.join(" ")).toContain("1 table differs out of 1 table.");
  });

  it("T3b: kalau sinkron gagal, dialog tetap terbuka dan pesannya tampil", async () => {
    api.applySyncScript.mockRejectedValueOnce(new Error("deadlock found"));
    dataSyncDialog("pesanan", "app", []);
    await flush();
    btn("Compare").click();
    await flush();
    btn("Run").click();
    await flush();
    btn("Run sync").click();
    await flush();
    // dialog galat muncul di atas dialog data sync, yang tetap ada
    expect(document.querySelectorAll(".overlay").length).toBeGreaterThanOrEqual(1);
    const judul = [...document.querySelectorAll(".modal strong")].map((s) => s.textContent);
    expect(judul).toContain("Sync table data pesanan");
  });
});

describe("T4: DDL dijalankan sekali", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("Create table: setelah berhasil, dialog designer tertutup dan tidak bisa dijalankan dua kali", async () => {
    const { designTableDialog } = await import("../features/designer");
    api.createTable.mockResolvedValue(undefined);
    api.previewCreateTable.mockResolvedValue("CREATE TABLE `app`.`baru` (`id` INT)");
    void designTableDialog("app", null, () => undefined);
    await flush();
    // dialog pertama: nama tabel
    const nama = document.querySelector<HTMLInputElement>(".modal input[type='text']")!;
    nama.value = "baru";
    document.querySelector<HTMLButtonElement>(".modal-foot button.primary")!.click();
    await flush();
    btn("Create table").click();
    await flush();
    btn("Apply changes").click();
    await flush();
    expect(api.createTable).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll(".overlay").length).toBe(0);
  });
});

describe("T5: Apply ALTER pada tabel yang sudah ada", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("ALTER terkirim sekali dan dialog designer tertutup setelah berhasil", async () => {
    const { designTableDialog } = await import("../features/designer");
    void designTableDialog("app", "pesanan", () => undefined);
    await flush();
    btn("Apply ALTER").click();
    await flush();
    btn("Apply changes").click();
    await flush();
    expect(api.alterTable).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll(".overlay").length).toBe(0);
  });

  it("kalau ALTER gagal, dialog tetap terbuka dengan pesannya", async () => {
    const { designTableDialog } = await import("../features/designer");
    api.alterTable.mockRejectedValueOnce(new Error("duplicate column name"));
    void designTableDialog("app", "pesanan", () => undefined);
    await flush();
    btn("Apply ALTER").click();
    await flush();
    btn("Apply changes").click();
    await flush();
    expect(api.alterTable).toHaveBeenCalledTimes(1);
    const judul = [...document.querySelectorAll(".modal strong")].map((s) => s.textContent ?? "");
    expect(judul.join(" ")).toContain("pesanan");
  });
});

describe("penyegaran sesudah sinkron berhasil", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("sync schema memanggil penyegar sekali setelah skrip dijalankan", async () => {
    const segarkan = vi.fn();
    syncDialog([{ name: "app" } as never, { name: "app2" } as never], [], "app", segarkan);
    await flush();
    btn("Compare").click();
    await flush();
    expect(segarkan).not.toHaveBeenCalled();
    btn("Run this script").click();
    await flush();
    btn("Run sync").click();
    await flush();
    expect(segarkan).toHaveBeenCalledTimes(1);
  });

  it("sync data memanggil penyegar sekali setelah baris dikirim", async () => {
    const segarkan = vi.fn();
    dataSyncDialog("pesanan", "app", [], segarkan);
    await flush();
    btn("Compare").click();
    await flush();
    btn("Run").click();
    await flush();
    btn("Run sync").click();
    await flush();
    expect(segarkan).toHaveBeenCalledTimes(1);
  });

  it("kalau sinkron gagal, penyegar tidak dipanggil", async () => {
    const segarkan = vi.fn();
    api.applySyncScript.mockRejectedValueOnce(new Error("deadlock found"));
    dataSyncDialog("pesanan", "app", [], segarkan);
    await flush();
    btn("Compare").click();
    await flush();
    btn("Run").click();
    await flush();
    btn("Run sync").click();
    await flush();
    expect(segarkan).not.toHaveBeenCalled();
  });
});
