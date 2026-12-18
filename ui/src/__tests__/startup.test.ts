import { describe, expect, it } from "vitest";

import { planStartup } from "../startup";

const req = (over: Partial<Parameters<typeof planStartup>[0] & object> = {}) => ({
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  database: "toko" as string | null,
  has_password: false,
  ...over,
});

describe("koneksi dari argumen baris perintah", () => {
  it("tanpa argumen: jendela biasa", () => {
    expect(planStartup(null)).toEqual({ kind: "none" });
  });

  it("dengan berkas sandi: langsung menyambung", () => {
    expect(planStartup(req({ has_password: true }))).toEqual({ kind: "connect" });
  });

  it("tanpa berkas sandi: dialog koneksi terisi, bukan gagal", () => {
    expect(planStartup(req())).toEqual({
      kind: "prefill",
      host: "127.0.0.1",
      port: 3306,
      user: "root",
      database: "toko",
    });
  });

  it("database yang tidak dikirim menjadi teks kosong", () => {
    const plan = planStartup(req({ database: null }));
    expect(plan).toMatchObject({ kind: "prefill", database: "" });
  });
});
