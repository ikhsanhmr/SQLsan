// Siklus pemeriksaan pembaruan tidak boleh mengunduh ulang paket yang sudah ada.
// Yang diuji: keputusan memakai ulang paket tersimpan, dan pembuangan paket yang
// versinya sudah tidak ditawarkan server lagi.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { checkMock } = vi.hoisted(() => ({ checkMock: vi.fn() }));

vi.mock("@tauri-apps/plugin-updater", () => ({ check: checkMock }));

import {
  AUTO_UPDATE_INTERVAL_MS,
  AUTO_UPDATE_STARTUP_DELAY_MS,
  createAutoUpdater,
  isNewerVersion,
  type AutoUpdateSnapshot,
  type AutoUpdater,
} from "../features/auto-update";

let active: AutoUpdater | null = null;

function cacheWith(overrides: Record<string, unknown> = {}) {
  return {
    check: vi.fn(async (): Promise<string | null> => "0.1.12"),
    fetch: vi.fn(async () => ({ version: "0.1.12", bytes: 4096 })),
    cached: vi.fn(async () => null),
    install: vi.fn(async () => {}),
    discard: vi.fn(async () => {}),
    ...overrides,
  };
}

beforeEach(() => {
  checkMock.mockReset();
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  active?.stop();
  active = null;
  vi.useRealTimers();
});

describe("perbandingan versi", () => {
  it("hanya menyebut lebih baru kalau angkanya benar-benar naik", () => {
    expect(isNewerVersion("0.1.13", "0.1.12")).toBe(true);
    expect(isNewerVersion("0.2.0", "0.1.99")).toBe(true);
    expect(isNewerVersion("0.1.12", "0.1.12")).toBe(false);
    expect(isNewerVersion("0.1.11", "0.1.12")).toBe(false);
    expect(isNewerVersion("0.1.12-beta.1", "0.1.12")).toBe(false);
  });
});

describe("paket tersimpan dipakai ulang per siklus", () => {
  it("siklus 6 jam hanya menanyakan versi, tidak mengunduh ulang", async () => {
    const cache = cacheWith({ cached: vi.fn(async () => "0.1.12") });
    const states: AutoUpdateSnapshot[] = [];
    const updater = createAutoUpdater({
      // Kueri berjalan menahan pemasangan, jadi paket tersimpan tetap dipakai
      // ulang alih-alih langsung dipasang.
      isBusy: async () => true,
      onState: (s) => states.push({ ...s }),
      cache,
    });
    active = updater;

    // Pembukaan aplikasi: paket tersimpan ditawarkan tanpa jaringan.
    updater.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(states.some((s) => s.phase === "ready" && s.version === "0.1.12")).toBe(true);

    // Siklus pemeriksaan: server menawarkan versi yang sama.
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);
    expect(cache.check).toHaveBeenCalledTimes(1);
    // Inti perbaikan: tidak ada unduhan kedua untuk paket yang sudah ada.
    expect(cache.fetch).not.toHaveBeenCalled();
    expect(updater.snapshot()).toMatchObject({ phase: "ready", version: "0.1.12" });

    // Siklus berikutnya juga tidak mengunduh.
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_INTERVAL_MS);
    expect(cache.fetch).not.toHaveBeenCalled();
    expect(updater.snapshot()).toMatchObject({ phase: "ready", version: "0.1.12" });
  });

  it("mengunduh lagi hanya kalau server menawarkan versi yang lebih baru", async () => {
    const cache = cacheWith({ cached: vi.fn(async () => "0.1.12") });
    const updater = createAutoUpdater({ isBusy: async () => true, onState: () => {}, cache });
    active = updater;
    updater.start();
    await Promise.resolve();
    await Promise.resolve();

    cache.check.mockResolvedValueOnce("0.1.13");
    cache.fetch.mockResolvedValueOnce({ version: "0.1.13", bytes: 5000 });
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);
    expect(cache.fetch).toHaveBeenCalledTimes(1);
    expect(updater.snapshot()).toMatchObject({ phase: "ready", version: "0.1.13" });
  });

  it("membuang paket tersimpan kalau server tidak menawarkan apa pun lagi", async () => {
    const cache = cacheWith({ cached: vi.fn(async () => "0.1.12") });
    const updater = createAutoUpdater({ isBusy: async () => true, onState: () => {}, cache });
    active = updater;
    updater.start();
    await Promise.resolve();
    await Promise.resolve();

    cache.check.mockResolvedValueOnce(null);
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);
    expect(cache.discard).toHaveBeenCalledTimes(1);
    expect(cache.fetch).not.toHaveBeenCalled();
    expect(updater.snapshot().phase).toBe("uptodate");
  });
});
