// Sambung ulang otomatis: satu percobaan ulang, bukan lingkaran, dan hanya
// untuk galat koneksi. Ini yang dijanjikan dialog galat kepada pengguna.
import { describe, expect, it, vi } from "vitest";
import { withReconnectOnce } from "../reconnect";

describe("sambung ulang otomatis", () => {
  it("mengulang sekali setelah koneksi putus lalu berhasil", async () => {
    const status: string[] = [];
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("connection failed: expected to read 4 bytes, got 0 bytes at EOF"))
      .mockResolvedValueOnce("rows");
    const reconnect = vi.fn(async () => true);

    const result = await withReconnectOnce({
      run,
      isLost: () => true,
      canReconnect: () => true,
      reconnect,
      onStatus: (m) => status.push(m),
    });

    expect(result).toBe("rows");
    expect(run).toHaveBeenCalledTimes(2);
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(status).toEqual(["Connection lost. Reconnecting…", "Reconnected. Retrying the query…"]);
  });

  it("berhenti setelah satu percobaan ulang, tidak berputar", async () => {
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("still down"));
    const reconnect = vi.fn(async () => true);

    await expect(
      withReconnectOnce({ run, isLost: () => true, canReconnect: () => true, reconnect }),
    ).rejects.toThrow("still down");
    expect(run).toHaveBeenCalledTimes(2);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("tidak menyambung ulang untuk galat yang bukan koneksi", async () => {
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("You have an error in your SQL syntax (1064)"));
    const reconnect = vi.fn(async () => true);

    await expect(
      withReconnectOnce({ run, isLost: () => false, canReconnect: () => true, reconnect }),
    ).rejects.toThrow("1064");
    expect(run).toHaveBeenCalledTimes(1);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it("melempar galat asli kalau sambung ulang gagal", async () => {
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("lost"));
    const reconnect = vi.fn(async () => false);

    await expect(
      withReconnectOnce({ run, isLost: () => true, canReconnect: () => true, reconnect }),
    ).rejects.toThrow("lost");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
