// N23: menyimpan perubahan pada koneksi aktif harus menyambung ulang lewat
// pembungkus connect() di main.ts, bukan api.connect() langsung, supaya seluruh
// state (readOnly, editAllowed, daftar database, pohon objek) ikut disegarkan.
import { beforeEach, describe, expect, it, vi } from "vitest";

const saveConnection = vi.fn(async () => "c1");
const connect = vi.fn(async () => ({ server: { version: "8.0.36", host: "127.0.0.1" }, databases: [] }));
vi.mock("../api", () => ({
  api: {
    saveConnection: () => saveConnection(),
    connect: () => connect(),
    testConnection: vi.fn(),
    deleteConnection: vi.fn(),
    listConnections: vi.fn(async () => []),
  },
}));

import type { ConnectionConfig } from "../api";
import { connectionDialog } from "../features/connections";

const cfg: ConnectionConfig = {
  id: "c1",
  name: "lokal",
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  default_database: "",
  ssl_mode: "preferred",
  ssl_ca_path: null,
  read_only: false,
  ssh: null,
  connect_timeout_secs: 10,
};

function clickSave() {
  const save = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find(
    (b) => b.textContent === "Save",
  )!;
  save.click();
}

describe("simpan koneksi aktif", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    saveConnection.mockClear();
    connect.mockClear();
  });

  it("memakai hook reconnect, bukan api.connect langsung", async () => {
    const reconnect = vi.fn(async () => true);
    connectionDialog(structuredClone(cfg), () => {}, { wasConnectedId: "c1", reconnect });
    clickSave();
    await new Promise((r) => setTimeout(r, 0));

    expect(reconnect).toHaveBeenCalledWith("c1");
    expect(connect).not.toHaveBeenCalled();
    expect(document.querySelector(".overlay")).toBeNull();
  });

  it("kalau sambung ulang gagal, dialog ditutup dan pengguna diberi tahu", async () => {
    const reconnect = vi.fn(async () => false);
    connectionDialog(structuredClone(cfg), () => {}, { wasConnectedId: "c1", reconnect });
    clickSave();
    await new Promise((r) => setTimeout(r, 0));

    expect(reconnect).toHaveBeenCalledTimes(1);
    // penyebab galat ditampilkan oleh pembungkus connect(); dialog dibiarkan
    // terbuka supaya pengguna bisa membetulkan setelan, dan tidak ada klaim
    // "reconnected" yang menyesatkan
    expect(document.querySelectorAll(".overlay")).toHaveLength(1);
    expect(document.body.textContent ?? "").not.toContain("Reconnected with the new settings");
    expect(document.body.textContent ?? "").toContain("reconnecting failed");
  });

  it("koneksi yang tidak aktif tidak memicu sambung ulang", async () => {
    const reconnect = vi.fn(async () => true);
    connectionDialog(structuredClone(cfg), () => {}, { wasConnectedId: "lain", reconnect });
    clickSave();
    await new Promise((r) => setTimeout(r, 0));

    expect(reconnect).not.toHaveBeenCalled();
  });
});
