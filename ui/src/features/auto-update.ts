// Unduhan pembaruan otomatis.
//
// Tahap unduh dan tahap pasang dipisah dengan sengaja:
//
// - Pemeriksaan dan unduhan berjalan sendiri di latar belakang, sekali setelah
//   aplikasi dibuka lalu setiap beberapa jam, dan kegagalannya tidak
//   memunculkan dialog apa pun.
// - Pemasangan hanya terjadi saat pengguna menekan tombol, dan ditahan selama
//   masih ada kueri berjalan (`isBusy`).
//
// Tanda tangan tidak pernah dilewati: plugin memverifikasi unduhan dengan
// kunci publik di `tauri.conf.json` saat mengunduh, dan memverifikasinya lagi
// saat memasang.
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";

export type AutoUpdatePhase = "idle" | "off" | "checking" | "downloading" | "ready" | "uptodate" | "failed";

export type AutoUpdateSnapshot = {
  phase: AutoUpdatePhase;
  version: string | null;
  downloaded: number;
  total: number | null;
  error: string | null;
};

export type InstallOutcome =
  | { ok: true }
  | { ok: false; reason: "not-ready" | "busy" | "failed"; message?: string };

export type AutoUpdater = {
  /** Mulai jadwal pemeriksaan. Aman dipanggil lebih dari sekali. */
  start: () => void;
  stop: () => void;
  /** Periksa lalu unduh sekarang juga. */
  download: () => Promise<AutoUpdateSnapshot>;
  /** Pasang unduhan yang sudah siap. Tidak pernah berjalan sendiri. */
  install: () => Promise<InstallOutcome>;
  snapshot: () => AutoUpdateSnapshot;
};

/** Jeda sebelum pemeriksaan pertama: startup tidak boleh menunggu jaringan. */
export const AUTO_UPDATE_STARTUP_DELAY_MS = 8000;
/** Jarak antar pemeriksaan selama aplikasi berjalan. */
export const AUTO_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Jeda coba ulang setelah unduhan gagal. Gangguan jaringan sesaat adalah
 *  kasus yang paling sering, dan menunggu siklus 6 jam untuk itu tidak masuk
 *  akal; Larasan dan Pentest-san memakai angka yang sama. */
export const AUTO_UPDATE_RETRY_MS = 15 * 60 * 1000;

// Pilihan pengguna disimpan di tempat yang sama dengan tema: localStorage
// milik jendela aplikasi.
const STORAGE_KEY = "sqlsan.auto-update";

const preferenceListeners = new Set<(enabled: boolean) => void>();

/** Apakah unduhan otomatis dibiarkan hidup. Bawaannya hidup. */
export function autoUpdateEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "0";
  } catch {
    // Penyimpanan tidak tersedia: fitur tetap hidup untuk sesi ini.
    return true;
  }
}

/** Simpan pilihan dan beri tahu pengontrol yang sedang berjalan. */
export function setAutoUpdateEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Penyimpanan tidak tersedia: pilihan hanya berlaku untuk sesi ini.
  }
  for (const listener of preferenceListeners) {
    listener(enabled);
  }
}

const EMPTY: AutoUpdateSnapshot = {
  phase: "idle",
  version: null,
  downloaded: 0,
  total: null,
  error: null,
};

/** Jalur paket tersimpan (sisi Rust): unduhan disimpan di folder data dan
 *  dipakai lagi pada pembukaan berikutnya. Kalau ini tidak diberikan, updater
 *  memakai jalur plugin seperti sebelumnya. */
export type UpdateCache = {
  /** Versi yang ditawarkan server, tanpa mengunduh apa pun. Dipakai untuk
   *  memutuskan apakah paket tersimpan masih bisa dipakai ulang. */
  check?: () => Promise<string | null>;
  fetch: () => Promise<{ version: string; bytes: number } | null>;
  cached: () => Promise<string | null>;
  install: () => Promise<void>;
  /** Buang paket tersimpan. Wajib setelah pemasangan gagal: tanpa ini paket
   *  yang rusak dibaca ulang pada percobaan berikutnya, dan pengguna tidak
   *  punya jalan mengunduh ulang tanpa menutup aplikasi. */
  discard?: () => Promise<void>;
};

/**
 * Apakah `a` lebih baru dari `b`? Bentuknya `x.y.z`; akhiran pra-rilis
 * diabaikan, sama seperti perbandingan versi di sisi Rust.
 */
export function isNewerVersion(a: string, b: string): boolean {
  const parts = (v: string): number[] =>
    v
      .split("-")[0]
      .split(".")
      .map((p) => Number.parseInt(p, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

export function createAutoUpdater(options: {
  /** Apakah ada pekerjaan yang tidak boleh dipotong oleh pemasangan. */
  isBusy: () => Promise<boolean>;
  onState: (snapshot: AutoUpdateSnapshot) => void;
  /** Catat kegagalan agar bisa diperiksa kemudian (berkas log di folder data).
   *  Tanpa ini, kegagalan hanya masuk console dan hilang saat jendela ditutup. */
  logFailure?: (message: string) => void;
  /** Dipanggil tepat sebelum pemasangan dimulai. Pemasangan menutup proses
   *  (std::process::exit), jadi beforeunload tidak jalan dan pekerjaan yang
   *  belum disimpan harus disimpan di sini. */
  beforeInstall?: () => void;
  cache?: UpdateCache;
}): AutoUpdater {
  const logFailure = (message: string): void => {
    if (options.logFailure) options.logFailure(message);
    else console.warn(`SQLsan: ${message}`);
  };
  let snapshot: AutoUpdateSnapshot = { ...EMPTY };
  let pending: Update | null = null;
  /** Versi yang paketnya sudah tersimpan di folder data. */
  let cachedVersion: string | null = null;
  let working = false;
  let retryTimer = 0;
  let startupTimer = 0;
  let intervalTimer = 0;

  const emit = (patch: Partial<AutoUpdateSnapshot>): AutoUpdateSnapshot => {
    snapshot = { ...snapshot, ...patch };
    options.onState(snapshot);
    return snapshot;
  };

  // Sumber daya `Update` di sisi Rust harus dilepas kalau unduhannya tidak
  // dipakai, supaya pemeriksaan berikutnya tidak menumpuk sumber daya.
  const releasePending = async (): Promise<void> => {
    const current = pending;
    pending = null;
    if (current !== null) {
      try {
        await current.close();
      } catch {
        // Sudah dilepas, atau backend belum pernah membuatnya.
      }
    }
  };

  // Paket tersimpan dibuang dan versinya dilupakan. Kegagalan membuang tidak
  // boleh menutupi kegagalan aslinya, jadi hasilnya diabaikan.
  const discardCache = async (): Promise<void> => {
    cachedVersion = null;
    if (!options.cache?.discard) return;
    try {
      await options.cache.discard();
    } catch {
      // Sudah tidak ada, atau backend tidak menjawab: percobaan berikutnya
      // memeriksa ulang ke server.
    }
  };

  // Satu coba ulang per kegagalan: kalau percobaan itu juga gagal, ia menjadwalkan
  // yang berikutnya. Tanpa penjagaan ini kegagalan beruntun bisa menumpuk timer.
  const scheduleRetry = (): void => {
    if (retryTimer !== 0 || !autoUpdateEnabled()) return;
    retryTimer = window.setTimeout(() => {
      retryTimer = 0;
      runCycle();
    }, AUTO_UPDATE_RETRY_MS);
  };

  const clearRetry = (): void => {
    if (retryTimer !== 0) {
      window.clearTimeout(retryTimer);
      retryTimer = 0;
    }
  };

  const download = async (): Promise<AutoUpdateSnapshot> => {
    if (working || pending !== null) {
      return snapshot;
    }
    if (!autoUpdateEnabled()) {
      return emit({ phase: "off", version: null, downloaded: 0, total: null, error: null });
    }
    working = true;
    emit({ phase: "checking", error: null, downloaded: 0, total: null });
    if (options.cache) {
      // Unduhan disimpan di folder data, jadi unduhan yang sudah siap tidak
      // hilang saat aplikasi ditutup.
      try {
        // Siklus berikutnya tidak boleh mengunduh ulang paket yang sudah ada:
        // cukup tanya versi yang ditawarkan server, lalu pakai paket tersimpan
        // kalau versinya sama atau lebih baru.
        if (cachedVersion !== null && options.cache.check) {
          const offered = await options.cache.check();
          if (offered === null) {
            // Server tidak menawarkan apa pun lagi: paket tersimpan akan
            // ditolak saat dipasang ("no longer offered"), jadi dibuang.
            await discardCache();
            return emit({ phase: "uptodate", version: null, downloaded: 0, total: null, error: null });
          }
          if (!isNewerVersion(offered, cachedVersion)) {
            return emit({ phase: "ready", version: cachedVersion, error: null });
          }
        }
        const saved = await options.cache.fetch();
        if (saved === null) {
          return emit({ phase: "uptodate", version: null, downloaded: 0, total: null });
        }
        cachedVersion = saved.version;
        return emit({
          phase: "ready",
          version: saved.version,
          downloaded: saved.bytes,
          total: saved.bytes,
          error: null,
        });
      } catch (error) {
        const message = String(error).slice(0, 200);
        logFailure(`update download failed: ${message}`);
        // Paket tersimpan yang tidak bisa dibaca tidak boleh dipakai lagi.
        await discardCache();
        scheduleRetry();
        return emit({ phase: "failed", error: message });
      } finally {
        working = false;
      }
    }
    try {
      let found: Update | null = null;
      try {
        found = await check();
      } catch (error) {
        // Pemeriksaan dan unduhan dibedakan di log: "tidak pernah jalan" dan
        // "gagal mengunduh" dua masalah yang berbeda.
        logFailure(`update check failed: ${String(error).slice(0, 200)}`);
        throw error;
      }
      if (found === null) {
        return emit({ phase: "uptodate", version: null, downloaded: 0, total: null });
      }
      pending = found;
      emit({ phase: "downloading", version: found.version, downloaded: 0, total: null });
      let total: number | null = null;
      let downloaded = 0;
      await found.download((event: DownloadEvent) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
          emit({ downloaded: 0, total });
          return;
        }
        if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          emit({ downloaded, total });
          return;
        }
        emit({ downloaded: total ?? downloaded, total });
      });
      clearRetry();
      return emit({ phase: "ready", downloaded: total ?? downloaded, total, error: null });
    } catch (error) {
      // Tanpa dialog: kegagalan hanya dicatat, lalu dicoba lagi pada jadwal
      // berikutnya.
      await releasePending();
      const message = String(error).slice(0, 200);
      logFailure(`update download failed: ${message}`);
      scheduleRetry();
      return emit({ phase: "failed", error: message });
    } finally {
      working = false;
    }
  };

  const install = async (): Promise<InstallOutcome> => {
    const ready = pending;
    const fromCache = options.cache !== undefined && cachedVersion !== null;
    if (!fromCache && (ready === null || snapshot.phase !== "ready")) {
      return { ok: false, reason: "not-ready" };
    }
    let busy = true;
    try {
      busy = await options.isBusy();
    } catch {
      // Tidak bisa dipastikan: pemasangan ditahan, bukan ditebak.
      busy = true;
    }
    if (busy) {
      return { ok: false, reason: "busy" };
    }
    try {
      // Simpan dulu, baru akhiri proses: pemasangan tidak memberi kesempatan
      // beforeunload berjalan.
      options.beforeInstall?.();
      if (options.cache && cachedVersion !== null) {
        await options.cache.install();
        cachedVersion = null;
        return { ok: true };
      }
      // Tanpa paket tersimpan, jalur plugin yang dipakai: `ready` dijamin ada
      // oleh pemeriksaan di atas.
      await ready!.install();
      return { ok: true };
    } catch (error) {
      // Pemasangan gagal: unduhan tersimpan harus dilepas. Tanpa ini `pending`
      // tetap terisi dan setiap pemeriksaan berikutnya langsung kembali, jadi
      // tombol Check now tidak melakukan apa pun sampai aplikasi dibuka ulang.
      await releasePending();
      // Paket yang gagal dipasang ikut dibuang: kalau tidak, "Check now"
      // membaca berkas yang sama dan gagal di titik yang sama selamanya.
      await discardCache();
      const message = String(error).slice(0, 200);
      logFailure(`update install failed: ${message}`);
      emit({ phase: "failed", error: message });
      return { ok: false, reason: "failed", message };
    }
  };

  const runCycle = (): void => {
    void download();
  };

  // Pilihan pengguna yang berubah saat aplikasi berjalan: mematikan langsung
  // terlihat di popover, menyalakan lagi langsung memeriksa.
  const applyPreference = (enabled: boolean): void => {
    if (!enabled) {
      emit({ phase: "off", error: null });
      return;
    }
    if (snapshot.phase === "off") {
      emit({ phase: "idle" });
      runCycle();
    }
  };

  let unlisten: (() => void) | null = null;

  const restoreCached = async (): Promise<void> => {
    if (!options.cache) return;
    try {
      const version = await options.cache.cached();
      if (version === null) return;
      cachedVersion = version;
      emit({ phase: "ready", version, downloaded: 0, total: null, error: null });
    } catch (error) {
      // Paket tersimpan yang tidak lolos verifikasi sudah dihapus backend;
      // cukup dicatat, lalu pemeriksaan biasa berjalan seperti semula.
      logFailure(`saved update could not be used: ${String(error).slice(0, 200)}`);
    }
  };

  const start = (): void => {
    if (unlisten === null) {
      preferenceListeners.add(applyPreference);
      unlisten = () => preferenceListeners.delete(applyPreference);
    }
    if (startupTimer !== 0 || intervalTimer !== 0) {
      return;
    }
    // Paket yang tersimpan ditawarkan lebih dulu, tanpa menunggu jaringan.
    void restoreCached();
    startupTimer = window.setTimeout(() => {
      startupTimer = 0;
      runCycle();
    }, AUTO_UPDATE_STARTUP_DELAY_MS);
    intervalTimer = window.setInterval(runCycle, AUTO_UPDATE_INTERVAL_MS);
  };

  const stop = (): void => {
    clearRetry();
    if (startupTimer !== 0) {
      window.clearTimeout(startupTimer);
      startupTimer = 0;
    }
    if (intervalTimer !== 0) {
      window.clearInterval(intervalTimer);
      intervalTimer = 0;
    }
    if (unlisten !== null) {
      unlisten();
      unlisten = null;
    }
  };

  if (!autoUpdateEnabled()) {
    snapshot = { ...EMPTY, phase: "off" };
  }

  return {
    start,
    stop,
    download,
    install,
    snapshot: () => snapshot,
  };
}
