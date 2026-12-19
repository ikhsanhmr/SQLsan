// Pembaruan otomatis: yang diuji adalah pemisahan tahap unduh dan tahap pasang,
// pemasangan yang berjalan sendiri hanya saat aman, penantian saat tutup untuk
// MSI, catatan percobaan per versi, dan pilihan pengguna.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { checkMock } = vi.hoisted(() => ({ checkMock: vi.fn() }));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: checkMock,
}));

import {
  ATTEMPT_KEY,
  AUTO_INSTALL_RETRY_MS,
  AUTO_UPDATE_INTERVAL_MS,
  AUTO_UPDATE_RETRY_MS,
  AUTO_UPDATE_STARTUP_DELAY_MS,
  autoUpdateEnabled,
  createAutoUpdater,
  readAttempt,
  setAutoUpdateEnabled,
  type AutoUpdateSnapshot,
  type AutoUpdater,
  type InstallerKind,
} from "../features/auto-update";

type FakeUpdate = {
  version: string;
  close: ReturnType<typeof vi.fn>;
  download: ReturnType<typeof vi.fn>;
  install: ReturnType<typeof vi.fn>;
};

function fakeUpdate(version = "0.1.14"): FakeUpdate {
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

type Options = {
  isBusy?: () => Promise<boolean>;
  kind?: InstallerKind;
  unsaved?: () => boolean;
  cache?: {
    check?: () => Promise<string | null>;
    fetch: () => Promise<{ version: string; bytes: number } | null>;
    cached: () => Promise<string | null>;
    install: (options?: { restartAfterInstall?: boolean }) => Promise<void>;
    discard?: () => Promise<void>;
  };
  claimInstall?: (version: string) => Promise<boolean>;
  releaseInstall?: () => Promise<void>;
};

function makeUpdater(options: Options = {}) {
  const states: AutoUpdateSnapshot[] = [];
  const notices: string[] = [];
  const saves: number[] = [];
  const logged: string[] = [];
  const updater = createAutoUpdater({
    isBusy: options.isBusy ?? (async () => false),
    onState: (snapshot) => states.push({ ...snapshot }),
    logFailure: (message) => logged.push(message),
    beforeInstall: () => saves.push(Date.now()),
    installerKind: () => options.kind ?? "nsis",
    hasUnsavedInput: options.unsaved ?? (() => false),
    onNotice: (text) => notices.push(text),
    cache: options.cache,
    claimInstall: options.claimInstall,
    releaseInstall: options.releaseInstall,
    noticeDelayMs: 0,
  });
  active = updater;
  return { updater, states, notices, saves, logged };
}

/** Biarkan rantai promise selesai tanpa menunggu timer. */
async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    await Promise.resolve();
  }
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

describe("pembaruan otomatis", () => {
  it("mengunduh lalu memasang sendiri setelah jeda startup, tanpa tombol", async () => {
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater, states, notices, saves } = makeUpdater();

    updater.start();
    expect(checkMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    expect(checkMock).toHaveBeenCalledTimes(1);
    expect(update.download).toHaveBeenCalledTimes(1);
    // Tanpa tombol: unduhan yang siap langsung dipasang.
    expect(update.install).toHaveBeenCalledTimes(1);
    expect(update.install.mock.calls[0][0]).toEqual({ restartAfterInstall: true });
    // Pekerjaan disimpan dan pengguna diberi tahu sebelum jendela hilang.
    expect(saves).toHaveLength(1);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Installing SQLsan 0.1.14");
    expect(states.some((s) => s.phase === "downloading")).toBe(true);
    expect(states.some((s) => s.auto === "installing")).toBe(true);
  });

  it("mengulang pemeriksaan tiap beberapa jam tanpa mengunduh ulang yang sudah siap", async () => {
    checkMock.mockResolvedValue(fakeUpdate() as never);
    const { updater } = makeUpdater({ isBusy: async () => true });

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);
    expect(checkMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_INTERVAL_MS);
    expect(checkMock).toHaveBeenCalledTimes(1);
    expect(updater.snapshot().phase).toBe("ready");
    expect(updater.snapshot().auto).toBe("waiting");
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
    const { updater } = makeUpdater({ isBusy: async () => true });

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    expect(update.install).not.toHaveBeenCalled();
    expect(updater.snapshot()).toMatchObject({ phase: "ready", auto: "waiting" });
  });

  it("menahan pemasangan selama ada isian yang belum disimpan", async () => {
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater } = makeUpdater({ unsaved: () => true });

    await updater.download();

    expect(update.install).not.toHaveBeenCalled();
    expect(updater.snapshot().auto).toBe("waiting");
  });

  it("pemasangan tertunda berjalan sendiri begitu pekerjaan selesai", async () => {
    let busy = true;
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater, states } = makeUpdater({ isBusy: async () => busy });

    await updater.download();
    expect(update.install).not.toHaveBeenCalled();
    expect(states.some((s) => s.auto === "waiting")).toBe(true);

    busy = false;
    await updater.tryAutoInstall();

    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("pemasangan tertunda dicoba lagi sendiri tanpa menunggu siklus 6 jam", async () => {
    let busy = true;
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater } = makeUpdater({ isBusy: async () => busy });

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);
    expect(update.install).not.toHaveBeenCalled();

    busy = false;
    await vi.advanceTimersByTimeAsync(AUTO_INSTALL_RETRY_MS);
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("pemasangan MSI menunggu aplikasi ditutup, lalu tidak membuka aplikasi lagi", async () => {
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater } = makeUpdater({ kind: "msi" });

    await updater.download();

    expect(update.install).not.toHaveBeenCalled();
    expect(updater.snapshot().auto).toBe("on-exit");
    expect(updater.willInstallOnExit()).toBe(true);

    const outcome = await updater.installOnExit();

    expect(outcome).toEqual({ ok: true });
    expect(update.install).toHaveBeenCalledTimes(1);
    expect(update.install.mock.calls[0][0]).toEqual({ restartAfterInstall: false });
  });

  it("pemasangan saat tutup ditahan kalau masih ada kueri berjalan", async () => {
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const { updater } = makeUpdater({ kind: "msi", isBusy: async () => true });

    await updater.download();
    const outcome = await updater.installOnExit();

    expect(outcome).toEqual({ ok: false, reason: "busy" });
    expect(update.install).not.toHaveBeenCalled();
  });

  it("menolak memasang kalau belum ada unduhan yang siap", async () => {
    const { updater } = makeUpdater();

    const outcome = await updater.installOnExit();
    expect(outcome).toEqual({ ok: false, reason: "not-ready" });
    expect(updater.willInstallOnExit()).toBe(false);
    expect(checkMock).not.toHaveBeenCalled();
  });

  it("mencatat kegagalan unduhan tanpa melempar galat, lalu membuang unduhannya", async () => {
    const update = fakeUpdate();
    update.download.mockRejectedValue(new Error("network is down"));
    checkMock.mockResolvedValue(update as never);
    const { updater, logged } = makeUpdater();

    updater.start();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_STARTUP_DELAY_MS);

    expect(updater.snapshot().phase).toBe("failed");
    expect(updater.snapshot().error).toContain("network is down");
    expect(update.close).toHaveBeenCalledTimes(1);
    expect(logged.join(" ")).toContain("network is down");
    // Tidak ada unduhan yang bisa dipasang setelah gagal.
    expect(await updater.installOnExit()).toEqual({ ok: false, reason: "not-ready" });
  });

  it("kegagalan memasang dilaporkan dan menghentikan percobaan untuk versi itu", async () => {
    const update = fakeUpdate();
    let percobaan = 0;
    update.install.mockImplementation(async () => {
      percobaan += 1;
      throw new Error("installer refused");
    });
    checkMock.mockResolvedValue(update as never);
    const { updater, logged } = makeUpdater();

    await updater.download();

    expect(percobaan).toBe(1);
    expect(updater.snapshot().phase).toBe("failed");
    expect(updater.snapshot().error).toContain("installer refused");
    expect(logged.join(" ")).toContain("installer refused");
    expect(readAttempt()?.version).toBe("0.1.14");
    expect(readAttempt()?.reason).toContain("installer refused");

    // Versi yang sudah gagal tidak ditawarkan lagi, dan tidak dipasang lagi.
    const kedua = await updater.download();
    expect(kedua.phase).toBe("blocked");
    expect(percobaan).toBe(1);
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("versi berikutnya tetap dipasang walau versi sebelumnya gagal", async () => {
    localStorage.setItem(
      ATTEMPT_KEY,
      JSON.stringify({ version: "0.1.14", at: "2026-12-19T00:00:00Z", reason: "boom" }),
    );
    const update = fakeUpdate("0.1.15");
    checkMock.mockResolvedValue(update as never);
    const { updater } = makeUpdater();

    await updater.download();

    expect(updater.snapshot().phase).toBe("ready");
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("klaim pemasangan mencegah dua instance memasang bersamaan", async () => {
    const update = fakeUpdate();
    checkMock.mockResolvedValue(update as never);
    const claimInstall = vi.fn(async () => false);
    const { updater } = makeUpdater({ claimInstall });

    await updater.download();

    expect(claimInstall).toHaveBeenCalledWith("0.1.14");
    expect(update.install).not.toHaveBeenCalled();
    expect(updater.snapshot().auto).toBe("other-instance");
  });

  it("klaim pemasangan dilepas kalau pemasangan gagal, supaya tidak tertinggal", async () => {
    const update = fakeUpdate();
    update.install.mockRejectedValue(new Error("installer refused"));
    checkMock.mockResolvedValue(update as never);
    const releaseInstall = vi.fn(async () => {});
    const { updater } = makeUpdater({ claimInstall: async () => true, releaseInstall });

    await updater.download();

    expect(releaseInstall).toHaveBeenCalled();
  });

  it("memakai paket tersimpan tanpa mengunduh ulang, dan memasangnya dari disk", async () => {
    const cache = {
      fetch: vi.fn(async () => ({ version: "0.1.14", bytes: 2048 })),
      cached: vi.fn(async () => null),
      install: vi.fn(async (_options?: { restartAfterInstall?: boolean }) => {}),
    };
    const { updater, states } = makeUpdater({ cache });

    await updater.download();

    expect(cache.fetch).toHaveBeenCalledTimes(1);
    expect(checkMock).not.toHaveBeenCalled();
    expect(states[states.length - 1]).toMatchObject({ phase: "ready", version: "0.1.14" });
    expect(cache.install).toHaveBeenCalledTimes(1);
    expect(cache.install.mock.calls[0][0]).toEqual({ restartAfterInstall: true });
  });

  it("memakai paket tersimpan saat start tanpa menunggu jaringan", async () => {
    const cache = {
      fetch: vi.fn(async () => null),
      cached: vi.fn(async () => "0.1.14"),
      install: vi.fn(async () => {}),
    };
    const { updater, states } = makeUpdater({ cache });

    updater.start();
    await flush();

    expect(cache.cached).toHaveBeenCalled();
    expect(states.some((s) => s.phase === "ready" && s.version === "0.1.14")).toBe(true);
    // Paket dari sesi sebelumnya langsung dipasang, tanpa menunggu jaringan.
    expect(cache.install).toHaveBeenCalledTimes(1);
    expect(checkMock).not.toHaveBeenCalled();
  });

  it("membuang paket tersimpan yang gagal dipasang, lalu mengunduh ulang dari server", async () => {
    const cache = {
      fetch: vi.fn(async () => ({ version: "0.1.14", bytes: 2048 })),
      cached: vi.fn(async () => null),
      install: vi.fn(async (_options?: { restartAfterInstall?: boolean }): Promise<void> => {
        throw new Error("the saved update is no longer offered");
      }),
      discard: vi.fn(async () => {}),
    };
    const { updater, logged } = makeUpdater({ cache });

    await updater.download();
    expect(updater.snapshot().phase).toBe("failed");
    // Paket yang gagal dipasang dibuang; tanpa ini percobaan berikutnya membaca
    // berkas yang sama dan gagal di titik yang sama.
    expect(cache.discard).toHaveBeenCalledTimes(1);
    expect(logged.join(" ")).toContain("no longer offered");

    localStorage.removeItem(ATTEMPT_KEY);
    cache.install.mockResolvedValueOnce(undefined);
    cache.fetch.mockResolvedValueOnce({ version: "0.1.15", bytes: 4096 });
    const snap = await updater.download();
    expect(cache.fetch).toHaveBeenCalledTimes(2);
    expect(snap).toMatchObject({ phase: "ready", version: "0.1.15" });
  });

  it("kegagalan jalur paket tersimpan dicatat, bukan dilempar", async () => {
    const cache = {
      fetch: vi.fn(async () => {
        throw "Download request failed with status: 404 Not Found";
      }),
      cached: vi.fn(async () => null),
      install: vi.fn(async () => {}),
    };
    const { updater, logged } = makeUpdater({ cache });

    const snap = await updater.download();
    expect(snap.phase).toBe("failed");
    expect(logged.join(" ")).toContain("404");
  });

  it("mencoba lagi 15 menit setelah unduhan gagal, bukan menunggu siklus 6 jam", async () => {
    const gagal = fakeUpdate();
    gagal.download.mockRejectedValue(new Error("network is down"));
    const berhasil = fakeUpdate("0.1.14");
    checkMock.mockResolvedValueOnce(gagal as never).mockResolvedValueOnce(berhasil as never);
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
    expect(updater.snapshot()).toMatchObject({ phase: "ready", version: "0.1.14" });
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
