// Unduhan dan pemasangan pembaruan otomatis.
//
// - Pemeriksaan dan unduhan berjalan sendiri di latar belakang, sekali setelah
//   aplikasi dibuka lalu setiap beberapa jam, dan kegagalannya tidak
//   memunculkan dialog apa pun.
// - Pemasangan juga berjalan sendiri, tanpa tombol: begitu unduhan selesai dan
//   tanda tangannya terverifikasi, aplikasi memasangnya pada kesempatan pertama
//   yang aman. Aman berarti tidak ada kueri atau kerja admin berjalan dan tidak
//   ada isian yang belum disimpan.
// - Pemasangan MSI meminta izin Windows (UAC). Jendela izin itu tidak bisa
//   dijawab tanpa orang di depan layar, jadi pemasangan MSI ditunda ke saat
//   aplikasi ditutup.
// - Satu kegagalan pemasangan menghentikan percobaan otomatis untuk versi itu,
//   supaya tidak ada lingkaran pasang, gagal, pasang lagi.
// - Dua instance SQLsan bisa hidup bersamaan (tidak ada kunci satu-instance),
//   jadi pemasangan diklaim lewat berkas penanda: instance kedua tidak
//   menjalankan installer kedua.
//
// Tanda tangan tidak pernah dilewati: plugin memverifikasi unduhan dengan
// kunci publik di `tauri.conf.json` saat mengunduh, dan memverifikasinya lagi
// saat memasang.
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";

export type AutoUpdatePhase =
  | "idle"
  | "off"
  | "checking"
  | "downloading"
  | "ready"
  | "uptodate"
  | "failed"
  /** Versi ini gagal dipasang sebelumnya; tidak ditawarkan lagi sampai versi berikutnya. */
  | "blocked";

/** Bagaimana pemasangan otomatis akan berjalan untuk unduhan yang siap. */
export type AutoInstall =
  | "idle"
  | "waiting"
  | "installing"
  | "on-exit"
  /** Instance lain sedang memasang pembaruan. */
  | "other-instance";

export type AutoUpdateSnapshot = {
  phase: AutoUpdatePhase;
  version: string | null;
  downloaded: number;
  total: number | null;
  error: string | null;
  auto: AutoInstall;
};

/** Jenis pemasangan aplikasi yang sedang berjalan, dibaca dari biner. */
export type InstallerKind = "nsis" | "msi" | "unknown";

export type InstallOutcome =
  | { ok: true }
  | { ok: false; reason: "not-ready" | "busy" | "blocked" | "failed"; message?: string };

export type AutoUpdater = {
  /** Mulai jadwal pemeriksaan. Aman dipanggil lebih dari sekali. */
  start: () => void;
  stop: () => void;
  /** Periksa lalu unduh sekarang juga. */
  download: () => Promise<AutoUpdateSnapshot>;
  /** Coba pasang sekarang juga kalau aman. Dipanggil ulang oleh jadwal dan oleh UI. */
  tryAutoInstall: () => Promise<void>;
  /** Apakah penutupan jendela harus memasang pembaruan lebih dulu. */
  willInstallOnExit: () => boolean;
  /** Pasang saat aplikasi ditutup, tanpa membuka aplikasi lagi sesudahnya. */
  installOnExit: () => Promise<InstallOutcome>;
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
/** Jarak antar percobaan pemasangan otomatis selama aplikasi terbuka. */
export const AUTO_INSTALL_RETRY_MS = 60 * 1000;
/** Lama pemberitahuan terlihat sebelum jendela hilang karena pemasangan. */
export const AUTO_INSTALL_NOTICE_MS = 4000;

// Pilihan pengguna disimpan di tempat yang sama dengan tema: localStorage
// milik jendela aplikasi.
const STORAGE_KEY = "sqlsan.auto-update";
/** Catatan percobaan pemasangan yang gagal, per versi. */
export const ATTEMPT_KEY = "sqlsan.update-attempt";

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
  auto: "idle",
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
  /** Pasang paket tersimpan. `restartAfterInstall: false` dipakai jalur
   *  pasang-saat-tutup supaya aplikasi yang baru ditutup tidak terbuka lagi. */
  install: (options?: { restartAfterInstall?: boolean }) => Promise<void>;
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

type Attempt = { version: string; at: string; reason: string };

/** Percobaan pemasangan yang gagal untuk sebuah versi, kalau ada. */
export function readAttempt(): Attempt | null {
  try {
    const raw = localStorage.getItem(ATTEMPT_KEY);
    if (raw === null || raw === "") return null;
    const parsed = JSON.parse(raw) as Partial<Attempt>;
    if (typeof parsed.version !== "string" || parsed.version === "") return null;
    return {
      version: parsed.version,
      at: typeof parsed.at === "string" ? parsed.at : "",
      reason: typeof parsed.reason === "string" ? parsed.reason : "",
    };
  } catch {
    // Catatan yang rusak tidak boleh memblokir pembaruan selamanya.
    return null;
  }
}

function writeAttempt(attempt: Attempt): void {
  try {
    localStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
  } catch {
    // Tanpa penyimpanan, penjagaan lingkaran hanya berlaku untuk sesi ini.
  }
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
  /** Jenis pemasangan aplikasi ini: MSI meminta izin Windows. */
  installerKind?: () => InstallerKind | Promise<InstallerKind>;
  /** Isian yang belum dikirim; pemasangan menunggu sampai kosong. */
  hasUnsavedInput?: () => boolean;
  /** Pemberitahuan singkat yang terlihat sebelum jendela hilang. */
  onNotice?: (text: string) => void;
  /** Klaim pemasangan supaya dua instance tidak memasang bersamaan. */
  claimInstall?: (version: string) => Promise<boolean>;
  releaseInstall?: () => Promise<void>;
  /** Lama pemberitahuan terlihat; nol dipakai oleh uji. */
  noticeDelayMs?: number;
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
  let installing = false;
  /** Versi yang pemasangannya sudah dijalankan; jangan diulang untuk versi itu. */
  let installedVersion: string | null = null;
  let startupTimer = 0;
  let intervalTimer = 0;
  let retryTimer = 0;
  let installTimer = 0;
  const noticeDelayMs = options.noticeDelayMs ?? AUTO_INSTALL_NOTICE_MS;

  const emit = (patch: Partial<AutoUpdateSnapshot>): AutoUpdateSnapshot => {
    snapshot = { ...snapshot, ...patch };
    options.onState(snapshot);
    return snapshot;
  };

  const attemptFailed = (version: string): boolean => {
    const attempt = readAttempt();
    return attempt !== null && attempt.version === version;
  };

  const notify = (text: string): void => {
    options.onNotice?.(text);
  };

  const sleep = (ms: number): Promise<void> =>
    ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

  const isBusy = async (): Promise<boolean> => {
    try {
      return await options.isBusy();
    } catch {
      // Tidak bisa dipastikan: pemasangan ditahan, bukan ditebak.
      return true;
    }
  };

  const installerKind = async (): Promise<InstallerKind> => {
    if (!options.installerKind) return "unknown";
    try {
      return await options.installerKind();
    } catch {
      return "unknown";
    }
  };

  const hasUnsavedInput = (): boolean => options.hasUnsavedInput?.() === true;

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

  /** Versi unduhan yang siap dipasang, dari jalur cache atau jalur plugin. */
  const readyVersion = (): string | null => {
    if (cachedVersion !== null) return cachedVersion;
    if (pending !== null && snapshot.phase === "ready") return pending.version;
    return null;
  };

  /**
   * Memasang unduhan yang sudah siap.
   *
   * `restartAfterInstall` dimatikan pada jalur pasang-saat-tutup, supaya
   * aplikasi yang baru ditutup pengguna tidak terbuka sendiri.
   */
  const installReady = async (options_: {
    restartAfterInstall: boolean;
    checkBusy: boolean;
    notice: boolean;
  }): Promise<InstallOutcome> => {
    const version = readyVersion();
    if (version === null) {
      return { ok: false, reason: "not-ready" };
    }
    if (attemptFailed(version)) {
      return { ok: false, reason: "blocked" };
    }
    if (installing) {
      return { ok: false, reason: "busy" };
    }
    if (options_.checkBusy && ((await isBusy()) || hasUnsavedInput())) {
      return { ok: false, reason: "busy" };
    }
    // Dua instance SQLsan bisa hidup bersamaan. Klaim pemasangan lewat berkas
    // penanda supaya hanya satu yang menjalankan installer.
    if (options.claimInstall) {
      let claimed = false;
      try {
        claimed = await options.claimInstall(version);
      } catch {
        claimed = false;
      }
      if (!claimed) {
        emit({ auto: "other-instance" });
        return { ok: false, reason: "busy" };
      }
    }
    installing = true;
    try {
      // Simpan dulu, baru akhiri proses: pemasangan tidak memberi kesempatan
      // beforeunload berjalan.
      options.beforeInstall?.();
      if (options_.notice) {
        notify(
          `Installing SQLsan ${version}. SQLsan closes while the installer runs and opens again when it finishes.`,
        );
        await sleep(noticeDelayMs);
        // Pekerjaan bisa dimulai selama pemberitahuan tampil; kalau begitu,
        // pemasangan ditunda lagi alih-alih memotongnya.
        if (options_.checkBusy && ((await isBusy()) || hasUnsavedInput())) {
          emit({ auto: "waiting" });
          await releaseClaim();
          return { ok: false, reason: "busy" };
        }
      }
      emit({ auto: "installing" });
      if (options.cache && cachedVersion !== null) {
        await options.cache.install({ restartAfterInstall: options_.restartAfterInstall });
        cachedVersion = null;
      } else {
        // Tanpa paket tersimpan, jalur plugin yang dipakai.
        await pending!.install({ restartAfterInstall: options_.restartAfterInstall });
      }
      // Kalau pemasangan kembali tanpa menutup proses (bukan Windows), jangan
      // mencoba memasang unduhan yang sama berulang kali.
      installedVersion = version;
      emit({ auto: "installing" });
      return { ok: true };
    } catch (error) {
      // Satu kegagalan menghentikan percobaan otomatis untuk versi ini.
      const message = String(error).slice(0, 200);
      writeAttempt({ version, at: new Date().toISOString(), reason: message });
      await releasePending();
      // Paket yang gagal dipasang ikut dibuang: kalau tidak, percobaan
      // berikutnya membaca berkas yang sama dan gagal di titik yang sama.
      await discardCache();
      await releaseClaim();
      logFailure(`update install failed: ${message}`);
      emit({ phase: "failed", error: message, auto: "idle" });
      return { ok: false, reason: "failed", message };
    } finally {
      installing = false;
    }
  };

  const releaseClaim = async (): Promise<void> => {
    if (!options.releaseInstall) return;
    try {
      await options.releaseInstall();
    } catch {
      // Penanda akan dianggap basi oleh instance berikutnya.
    }
  };

  /** Satu percobaan pemasangan otomatis, kalau memang aman sekarang. */
  const maybeAutoInstall = async (): Promise<void> => {
    if (installing) return;
    const version = readyVersion();
    if (version === null) return;
    if (installedVersion === version) return;
    if (attemptFailed(version)) {
      await releasePending();
      emit({ phase: "blocked", version, auto: "idle" });
      return;
    }
    const kind = await installerKind();
    if (kind === "msi") {
      // MSI meminta izin Windows; jendela izin itu hanya bisa dijawab kalau
      // ada orang di depan layar, jadi pemasangannya menunggu aplikasi ditutup.
      emit({ auto: "on-exit" });
      return;
    }
    if ((await isBusy()) || hasUnsavedInput()) {
      emit({ auto: "waiting" });
      return;
    }
    const outcome = await installReady({ restartAfterInstall: true, checkBusy: true, notice: true });
    if (!outcome.ok && outcome.reason === "busy") {
      // Klaim gagal berarti instance lain sedang memasang; itu bukan "menunggu
      // pekerjaan", jadi statusnya dibiarkan apa adanya.
      if (snapshot.auto !== "other-instance") emit({ auto: "waiting" });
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
    emit({ phase: "checking", error: null, downloaded: 0, total: null, auto: "idle" });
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
        emit({
          phase: "ready",
          version: saved.version,
          downloaded: saved.bytes,
          total: saved.bytes,
          error: null,
        });
        await maybeAutoInstall();
        return snapshot;
      } catch (error) {
        const message = String(error).slice(0, 200);
        logFailure(`update download failed: ${message}`);
        // Paket tersimpan yang tidak bisa dibaca tidak boleh dipakai lagi.
        await discardCache();
        scheduleRetry();
        return emit({ phase: "failed", error: message, auto: "idle" });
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
      emit({ phase: "ready", downloaded: total ?? downloaded, total, error: null });
      await maybeAutoInstall();
      // Hasil pemasangan otomatis ikut dilaporkan: unduhan yang langsung
      // dipasang bukan lagi "siap dipasang".
      return snapshot;
    } catch (error) {
      // Tanpa dialog: kegagalan hanya dicatat, lalu dicoba lagi pada jadwal
      // berikutnya.
      await releasePending();
      const message = String(error).slice(0, 200);
      logFailure(`update download failed: ${message}`);
      scheduleRetry();
      return emit({ phase: "failed", error: message, auto: "idle" });
    } finally {
      working = false;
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
      // Paket yang tersimpan dari sesi sebelumnya langsung ditawarkan; kalau
      // aman, pemasangan berjalan tanpa menunggu jaringan.
      await maybeAutoInstall();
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
    // Unduhan yang siap tetapi tertahan (kueri berjalan, isian belum disimpan)
    // dicoba lagi secara berkala, tanpa menunggu 6 jam.
    installTimer = window.setInterval(() => {
      void maybeAutoInstall();
    }, AUTO_INSTALL_RETRY_MS);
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
    if (installTimer !== 0) {
      window.clearInterval(installTimer);
      installTimer = 0;
    }
    if (unlisten !== null) {
      unlisten();
      unlisten = null;
    }
  };

  const willInstallOnExit = (): boolean => {
    const version = readyVersion();
    return version !== null && snapshot.auto === "on-exit" && installedVersion !== version;
  };

  const installOnExit = async (): Promise<InstallOutcome> => {
    const outcome = await installReady({
      restartAfterInstall: false,
      // Kueri yang masih berjalan tidak dipotong oleh pemasangan: pembaruan
      // dicoba lagi pada pembukaan berikutnya.
      checkBusy: true,
      notice: false,
    });
    if (outcome.ok) {
      await releaseClaim();
    }
    return outcome;
  };

  if (!autoUpdateEnabled()) {
    snapshot = { ...EMPTY, phase: "off" };
  }

  return {
    start,
    stop,
    download,
    tryAutoInstall: maybeAutoInstall,
    willInstallOnExit,
    installOnExit,
    snapshot: () => snapshot,
  };
}
