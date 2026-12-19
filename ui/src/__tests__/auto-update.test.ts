// Unduhan pembaruan otomatis: yang diuji adalah pemisahan tahap unduh dan
// tahap pasang, penjagaan saat ada kueri berjalan, dan pilihan pengguna.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { checkMock } = vi.hoisted(() => ({ checkMock: vi.fn() }));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: checkMock,
}));

import {
  AUTO_UPDATE_INTERVAL_MS,
  AUTO_UPDATE_RETRY_MS,
  AUTO_UPDATE_STARTUP_DELAY_MS,
  autoUpdateEnabled,
  createAutoUpdater,
  setAutoUpdateEnabled,
  type AutoUpdateSnapshot,
  type AutoUpdater,
} from "../features/auto-update";

type FakeUpdate = {
  version: string;
  close: ReturnType<typeof vi.fn>;
  download: ReturnType<typeof vi.fn>;
  install: ReturnType<typeof vi.fn>;
};

function fakeUpdate(version = "0.1.4"): FakeUpdate {
  return {
    version,
    close: vi.fn(async () => {}),
    download: vi.fn(async (onEvent?: (event: unknown) => void) => {
      onEvent?.({ event: "Started", data: { contentLength: 1000 } });
      onEvent?.({ event: "Progress", data: { chunkLength: 400 } });
      onEvent?.({ event: "Progress", data: { chunkLength: 600 } });
      onEvent?.({ event: "Finished" });
    }),
    install: vi.fn(async () => {}),
  };
}

let active: AutoUpdater | null = null;

function makeUpdater(isBusy: () => Promise<boolean> = async () => false) {
  const states: AutoUpdateSnapshot[] = [];
  const updater = createAutoUpdater({
    isBusy,
    onState: (snapshot) => states.push({ ...snapshot }),
  });
  active = updater;
  return { updater, states };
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

describe("unduhan pembaruan otomatis", () => {
  it("memeriksa dan mengunduh sendiri setelah jeda startup, tanpa memasang", async () => {
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater, states } = makeUpdater();

    updater.start();
    expect(checkMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    expect(checkMock).toHaveBeenCalledTimes(1);
    expect(update.download).toHaveBeenCalledTimes(1);
    expect(update.install).not.toHaveBeenCalled();
    expect(updater.snapshot()).toMatchObject({ phase: "ready", version: "0.1.4" });
    expect(states.map((s) => s.phase)).toContain("downloading");
    // Progres terakhir memakai ukuran total dari server.
    expect(states[states.length - 1].downloaded).toBe(1000);
  });

  it("mengulang pemeriksaan tiap beberapa jam selama aplikasi berjalan", async () => {
    checkMock.mockResolvedValue(fakeUpdate() as never);
    const { updater } = makeUpdater();

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);
    expect(checkMock).toHaveBeenCalledTimes(1);

    // Unduhan sudah siap: putaran berikutnya tidak mengunduh ulang.
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_INTERVAL_MS);
    expect(checkMock).toHaveBeenCalledTimes(1);
    expect(updater.snapshot().phase).toBe("ready");
  });

  it("melaporkan versi terbaru tanpa mengunduh apa pun", async () => {
    checkMock.mockResolvedValue(null);
    const { updater } = makeUpdater();

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    expect(updater.snapshot().phase).toBe("uptodate");
    expect(updater.snapshot().version).toBeNull();
  });

  it("menahan pemasangan selama masih ada kueri berjalan", async () => {
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater } = makeUpdater(async () => true);

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    const outcome = await updater.install();
    expect(outcome).toEqual({ ok: false, reason: "busy" });
    expect(update.install).not.toHaveBeenCalled();
    expect(updater.snapshot().phase).toBe("ready");
  });

  it("memasang unduhan yang sudah siap saat pengguna memintanya", async () => {
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater } = makeUpdater();

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    const outcome = await updater.install();
    expect(outcome).toEqual({ ok: true });
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("percobaan kedua mengunduh lagi setelah pemasangan pertama gagal", async () => {
    const pertama = fakeUpdate("0.1.4");
    pertama.install.mockRejectedValue(new Error("installer refused to start"));
    const kedua = fakeUpdate("0.1.4");
    checkMock.mockResolvedValueOnce(pertama as never).mockResolvedValueOnce(kedua as never);
    const { updater } = makeUpdater();

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);
    expect(updater.snapshot().phase).toBe("ready");

    const outcome = await updater.install();
    expect(outcome).toMatchObject({ ok: false, reason: "failed" });
    // Unduhan tersimpan dilepas: tanpa ini pemeriksaan berikutnya langsung
    // kembali dan tombol Check now tidak melakukan apa pun.
    expect(pertama.close).toHaveBeenCalledTimes(1);

    await updater.download();
    expect(checkMock).toHaveBeenCalledTimes(2);
    expect(kedua.download).toHaveBeenCalledTimes(1);
    expect(updater.snapshot()).toMatchObject({ phase: "ready", version: "0.1.4" });
  });

  it("menolak memasang kalau belum ada unduhan yang siap", async () => {
    const { updater } = makeUpdater();

    const outcome = await updater.install();
    expect(outcome).toEqual({ ok: false, reason: "not-ready" });
    expect(checkMock).not.toHaveBeenCalled();
  });

  it("mencatat kegagalan unduhan tanpa melempar galat, lalu membuang unduhannya", async () => {
    const update = fakeUpdate();
    update.download.mockRejectedValue(new Error("network is down"));
    checkMock.mockResolvedValue(update as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { updater } = makeUpdater();

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    expect(updater.snapshot().phase).toBe("failed");
    expect(updater.snapshot().error).toContain("network is down");
    expect(update.close).toHaveBeenCalledTimes(1);
    // Tidak ada unduhan yang bisa dipasang setelah gagal.
    expect(await updater.install()).toEqual({ ok: false, reason: "not-ready" });
    warn.mockRestore();
  });

  it("memakai paket tersimpan tanpa mengunduh ulang, dan memasangnya dari disk", async () => {
    const cache = {
      fetch: vi.fn(async () => ({ version: "0.1.9", bytes: 2048 })),
      cached: vi.fn(async () => null),
      install: vi.fn(async () => {}),
    };
    const states: AutoUpdateSnapshot[] = [];
    const updater = createAutoUpdater({
      isBusy: async () => false,
      onState: (s) => states.push({ ...s }),
      cache,
    });
    active = updater;
    await updater.download();
    expect(cache.fetch).toHaveBeenCalledTimes(1);
    expect(checkMock).not.toHaveBeenCalled();
    expect(states[states.length - 1]).toMatchObject({ phase: "ready", version: "0.1.9" });
    const outcome = await updater.install();
    expect(outcome.ok).toBe(true);
    expect(cache.install).toHaveBeenCalledTimes(1);
  });

  it("membuang paket tersimpan yang gagal dipasang, lalu mengunduh ulang dari server", async () => {
    const cache = {
      fetch: vi.fn(async () => ({ version: "0.1.9", bytes: 2048 })),
      cached: vi.fn(async () => null),
      install: vi.fn(async () => {
        throw new Error("the saved update is no longer offered");
      }),
      discard: vi.fn(async () => {}),
    };
    const logged: string[] = [];
    const updater = createAutoUpdater({
      isBusy: async () => false,
      onState: () => {},
      logFailure: (m) => logged.push(m),
      cache,
    });
    active = updater;
    await updater.download();
    const outcome = await updater.install();
    expect(outcome).toMatchObject({ ok: false, reason: "failed" });
    // Paket yang gagal dipasang dibuang; tanpa ini percobaan berikutnya membaca
    // berkas yang sama dan gagal di titik yang sama.
    expect(cache.discard).toHaveBeenCalledTimes(1);
    expect(logged.join(" ")).toContain("no longer offered");

    // Percobaan berikutnya bertanya lagi ke backend, yang memeriksa server:
    // paket lama sudah dibuang, jadi yang datang paket baru.
    cache.fetch.mockResolvedValueOnce({ version: "0.1.10", bytes: 4096 });
    const snap = await updater.download();
    expect(cache.fetch).toHaveBeenCalledTimes(2);
    expect(snap).toMatchObject({ phase: "ready", version: "0.1.10" });
  });

  it("mencoba lagi 15 menit setelah unduhan gagal, bukan menunggu siklus 6 jam", async () => {
    const gagal = fakeUpdate();
    gagal.download.mockRejectedValue(new Error("network is down"));
    const berhasil = fakeUpdate("0.1.4");
    checkMock.mockResolvedValueOnce(gagal as never).mockResolvedValueOnce(berhasil as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { updater } = makeUpdater();

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);
    expect(updater.snapshot().phase).toBe("failed");
    expect(checkMock).toHaveBeenCalledTimes(1);

    // Belum 15 menit: belum ada percobaan baru.
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_RETRY_MS - 1000);
    expect(checkMock).toHaveBeenCalledTimes(1);

    // Lewat 15 menit: percobaan baru berjalan tanpa menunggu 6 jam.
    await vi.advanceTimersByTimeAsync(2000);
    expect(checkMock).toHaveBeenCalledTimes(2);
    expect(updater.snapshot()).toMatchObject({ phase: "ready", version: "0.1.4" });
    warn.mockRestore();
  });

  it("menawarkan paket tersimpan saat start tanpa menunggu jaringan", async () => {
    const cache = {
      fetch: vi.fn(async () => null),
      cached: vi.fn(async () => "0.1.9"),
      install: vi.fn(async () => {}),
    };
    const states: AutoUpdateSnapshot[] = [];
    const updater = createAutoUpdater({
      isBusy: async () => false,
      onState: (s) => states.push({ ...s }),
      cache,
    });
    active = updater;
    updater.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.cached).toHaveBeenCalled();
    expect(states.some((s) => s.phase === "ready" && s.version === "0.1.9")).toBe(true);
    expect(checkMock).not.toHaveBeenCalled();
  });

  it("kegagalan jalur paket tersimpan dicatat, bukan dilempar", async () => {
    const logged: string[] = [];
    const cache = {
      fetch: vi.fn(async () => {
        throw "Download request failed with status: 404 Not Found";
      }),
      cached: vi.fn(async () => null),
      install: vi.fn(async () => {}),
    };
    const updater = createAutoUpdater({
      isBusy: async () => false,
      onState: () => {},
      logFailure: (m) => logged.push(m),
      cache,
    });
    active = updater;
    const snap = await updater.download();
    expect(snap.phase).toBe("failed");
    expect(logged.join(" ")).toContain("404");
  });

  it("tidak memeriksa apa pun kalau pengguna mematikan unduhan otomatis", async () => {
    setAutoUpdateEnabled(false);
    expect(autoUpdateEnabled()).toBe(false);
    const { updater } = makeUpdater();

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    expect(checkMock).not.toHaveBeenCalled();
    expect(updater.snapshot().phase).toBe("off");
  });

  it("mengikuti perubahan pilihan saat aplikasi berjalan", async () => {
    checkMock.mockResolvedValue(null);
    const { updater } = makeUpdater();

    updater.start();
    setAutoUpdateEnabled(false);
    expect(updater.snapshot().phase).toBe("off");

    // Menyalakan lagi langsung memeriksa, tanpa menunggu jadwal berikutnya.
    setAutoUpdateEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(checkMock).toHaveBeenCalledTimes(1);
    expect(updater.snapshot().phase).toBe("uptodate");
  });
});
