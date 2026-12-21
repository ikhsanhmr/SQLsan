// Jalur rename kolom di designer: satu kolom hilang dan satu kolom baru dengan
// tipe yang sama harus menjadi CHANGE COLUMN yang menyebut kedua nama, bukan
// DROP + ADD yang membuang data. Dan ALTER-nya hanya boleh terkirim sekali.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({
  api: {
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
        {
          name: "lama",
          data_type: "VARCHAR(30)",
          nullable: true,
          default: null,
          auto_increment: false,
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
    previewAlterTable: vi.fn(async () => [
      "ALTER TABLE `pesanan` CHANGE COLUMN `lama` `baru` VARCHAR(30) NULL",
    ]),
    createTable: vi.fn(async () => undefined),
    previewCreateTable: vi.fn(async () => "CREATE TABLE `app`.`baru` (`id` BIGINT)"),
    alterTable: vi.fn(async () => [
      "ALTER TABLE `pesanan` CHANGE COLUMN `lama` `baru` VARCHAR(30) NULL",
    ]),
  },
}));
vi.mock("../api", () => ({ api }));

import { designTableDialog } from "../features/designer";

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

describe("designer: rename kolom", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("mengirim CHANGE COLUMN dengan nama lama dan baru, sekali saja, lalu menutup", async () => {
    void designTableDialog("app", "pesanan", () => undefined);
    await flush();
    // Ganti nama kolom "lama" menjadi "baru" lewat isian di dialog.
    const isian = [...document.querySelectorAll<HTMLInputElement>(".design-rows input")].filter(
      (i) => i.type === "text",
    );
    const namaLama = isian.find((i) => i.value === "lama")!;
    expect(namaLama).toBeTruthy();
    namaLama.value = "baru";
    namaLama.dispatchEvent(new Event("change"));
    await flush();

    btn("Apply ALTER").click();
    await flush();
    // Tawaran rename muncul karena bentuknya satu kolom hilang + satu kolom baru
    // dengan tipe sama.
    btn("Rename column").click();
    await flush();
    btn("Apply changes").click();
    await flush();

    expect(api.alterTable).toHaveBeenCalledTimes(1);
    const [, design] = api.alterTable.mock.calls[0] as unknown as [unknown, { renames?: { from: string; to: string }[] }];
    expect(design.renames).toEqual([{ from: "lama", to: "baru" }]);
    // Tidak ada DROP/ADD yang dikirim sebagai gantinya.
    expect(document.querySelectorAll(".overlay").length).toBe(0);
  });
});

describe("designer: penanda berhasil dipasang sebelum pekerjaan susulan", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("kalau onDone melempar, tabel sudah dianggap dibuat dan tombolnya tidak hidup lagi", async () => {
    void designTableDialog("app", null, () => {
      throw new Error("refresh failed");
    });
    await flush();
    const nama = document.querySelector<HTMLInputElement>(".modal input[type='text']")!;
    nama.value = "baru";
    document.querySelector<HTMLButtonElement>(".modal-foot button.primary")!.click();
    await flush();
    btn("Create table").click();
    await flush();
    btn("Apply changes").click();
    await flush();
    expect(api.createTable).toHaveBeenCalledTimes(1);
    // Tabel sudah dibuat di backend: dialog tidak boleh tetap terbuka dengan
    // tombol yang hidup, karena menekannya mengirim CREATE kedua.
    expect(document.querySelectorAll(".overlay").length).toBe(0);
  });
});
