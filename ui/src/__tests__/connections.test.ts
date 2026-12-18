import { describe, expect, it } from "vitest";

import type { ConnectionConfig } from "../api";
import { validate } from "../features/connections";

const base = (over: Partial<ConnectionConfig> = {}): ConnectionConfig =>
  ({
    id: "x",
    name: "n",
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    default_database: "",
    ssl_mode: "preferred",
    ssl_ca_path: null,
    read_only: false,
    ssh: null,
    connect_timeout_secs: 10,
    ...over,
  }) as ConnectionConfig;

describe("validasi koneksi sebelum simpan", () => {
  it("menolak host kosong", () => {
    expect(validate(base({ host: "   " }))).toMatch(/Host is required/);
  });

  it("menolak user kosong", () => {
    expect(validate(base({ user: "" }))).toMatch(/User is required/);
  });

  it("menolak port di luar rentang", () => {
    expect(validate(base({ port: 0 }))).toMatch(/Port/);
    expect(validate(base({ port: 70000 }))).toMatch(/Port/);
  });

  it("menolak SSH tanpa host atau private key", () => {
    const ssh = { host: "", port: 22, user: "u", private_key_path: "/k", remote_host: "127.0.0.1", remote_port: 3306, local_port: 0 };
    expect(validate(base({ ssh }))).toMatch(/SSH host/);
    expect(validate(base({ ssh: { ...ssh, host: "bastion", private_key_path: " " } }))).toMatch(/private key/);
  });

  it("menerima koneksi yang wajar", () => {
    expect(validate(base())).toBeNull();
  });
});
