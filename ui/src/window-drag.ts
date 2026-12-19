// Seret dan klik-dua-kali pada bilah judul di dalam jendela.
//
// Jendela SQLsan memakai dekorasi bawaan Windows, jadi seret dan klik-dua-kali
// sudah bekerja di bilah judul asli. Strip .titlebar di dalam aplikasi terlihat
// seperti bilah judul (merek, nama, status), jadi pengguna mencoba menyeretnya
// juga. Modul ini membuat strip itu berperilaku sama.
//
// Sengaja TIDAK memakai atribut data-tauri-drag-region: penangan bawaan atribut
// itu dan penangan di sini akan sama-sama berjalan, dan klik-dua-kali bisa
// memaksimalkan lalu mengembalikan jendela dalam satu gerakan. Satu jalur kode
// juga bisa diuji tanpa jendela sungguhan.

export type DragWindow = {
  startDragging: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
};

/** Bagian strip yang bukan bidang seret: kontrol dan teks yang bisa disalin. */
const INTERACTIVE =
  "button, a, input, select, textarea, label, [role='button'], .upd-wrap, .titlebar-status";

/** Apakah kejadian penunjuk ini terjadi di bidang kosong bilah judul? */
export function isDragArea(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null;
  if (node === null || typeof node.closest !== "function") return false;
  return node.closest(INTERACTIVE) === null;
}

/**
 * Pasang seret dan klik-dua-kali pada `strip`. `win` bisa diberikan untuk uji;
 * tanpa itu jendela Tauri diambil sendiri, dan di luar aplikasi fungsinya
 * tidak melakukan apa pun.
 */
export async function installWindowDrag(strip: HTMLElement, win?: DragWindow): Promise<void> {
  let api = win;
  if (api === undefined) {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const current = getCurrentWindow();
      api = {
        startDragging: () => current.startDragging(),
        toggleMaximize: () => current.toggleMaximize(),
      };
    } catch {
      // Di luar aplikasi (peramban uji): tidak ada jendela yang bisa diseret.
      return;
    }
  }
  const target = api;
  strip.addEventListener("pointerdown", (event) => {
    const mouse = event as MouseEvent;
    if (mouse.button !== 0 || !isDragArea(event.target)) return;
    // Seret dimulai dari sini, bukan dari mousedown di dalam webview: tanpa ini
    // strip hanya terlihat seperti bilah judul tanpa berperilaku seperti itu.
    void target.startDragging().catch(() => {});
  });
  strip.addEventListener("dblclick", (event) => {
    if (!isDragArea(event.target)) return;
    void target.toggleMaximize().catch(() => {});
  });
}
