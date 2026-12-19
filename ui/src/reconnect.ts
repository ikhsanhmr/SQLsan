// Jalankan aksi; kalau koneksi putus, sambung ulang sekali lalu ulangi.
//
// Dipisah dari main.ts supaya bisa diuji tanpa memuat seluruh aplikasi:
// perilaku "sekali lagi, bukan berkali-kali" dan janji yang ditampilkan ke
// pengguna adalah bagian yang harus terbukti, bukan diasumsikan.
export type ReconnectDeps<T> = {
  run: () => Promise<T>;
  /** Galat ini berarti koneksi putus, bukan kueri yang salah. */
  isLost: (error: unknown) => boolean;
  /** Ada koneksi yang bisa disambung ulang. */
  canReconnect: () => boolean;
  /** Sambung ulang; benar bila berhasil. */
  reconnect: () => Promise<boolean>;
  onStatus?: (message: string) => void;
};

export async function withReconnectOnce<T>(deps: ReconnectDeps<T>): Promise<T> {
  try {
    return await deps.run();
  } catch (error) {
    if (!deps.canReconnect() || !deps.isLost(error)) throw error;
    deps.onStatus?.("Connection lost. Reconnecting…");
    const ok = await deps.reconnect();
    if (!ok) throw error;
    deps.onStatus?.("Reconnected. Retrying the query…");
    return await deps.run();
  }
}
