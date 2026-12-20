// Dialog sederhana: modal, konfirmasi, input, dan tampilan teks panjang.
import { copyText } from "./copy";
import {
  explainError,
  type ErrorExplanation,
  hasConnectionSettingsHandler,
  hasSessionLogHandler,
  openConnectionSettings,
  openSessionLog,
} from "./errors";
// Modal ditumpuk: Escape hanya menutup dialog paling atas, dan tombol dimatikan
// selama aksi asinkron berjalan supaya tidak terklik dua kali.

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) (e as any)[k] = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) e.append(typeof c === "string" ? document.createTextNode(c) : c);
  return e;
}

/** Pesan galat yang bisa dibaca dari Error, string, atau galat IPC Tauri. */
// Klasifikasi galat ada di errors.ts: pesan asli tetap utuh, saran tindakan
// ditambahkan sebagai kalimat terpisah.
export function describeError(err: unknown): string {
  const info = explainError(err);
  return info.suggestion ? `${info.suggestion}\n\nDetails: ${info.message}` : info.message;
}

export type ModalButton = {
  label: string;
  primary?: boolean;
  /**
   * Aksi tombol. Nilai kembaliannya TIDAK menentukan apa pun: apakah dialog
   * ditutup dinyatakan oleh `keepOpen`. Dulu dialog ditutup setiap kali handler
   * tidak mengembalikan false, sehingga tombol yang lupa mengembalikannya
   * menutup dialognya sendiri - termasuk dialog yang hasilnya baru muncul
   * setelah tombolnya ditekan.
   */
  onClick?: (close: () => void) => void | Promise<void>;
  /**
   * Dialog TETAP terbuka sesudah tombol ini ditekan. Dipakai tombol yang
   * mengisi hasil di dalam dialog (Compare, Reload, EXPLAIN). Tombol yang tidak
   * menyatakannya menutup dialog - perilaku bawaan yang tidak berubah.
   */
  keepOpen?: boolean | (() => boolean);
  /**
   * Dipanggil dengan elemen tombolnya. Dipakai dialog yang label aksinya baru
   * diketahui setelah hasilnya terbaca (mis. "Run" menjadi "Run partial sync").
   */
  ref?: (btn: HTMLButtonElement) => void;
  /**
   * Tombol yang tidak ada gunanya ditekan dimatikan, bukan dibiarkan hidup:
   * tombol aksi utama yang tidak melakukan apa pun membuat pengguna menyimpulkan
   * aplikasinya rusak. Diperiksa saat dirender, saat diklik, dan sesudah aksi
   * lain selesai (yang menyalakan ulang semua tombol).
   */
  disabled?: () => boolean;
};

export type ModalOptions = {
  title: string;
  body: Node;
  buttons?: ModalButton[];
  wide?: boolean;
  tone?: "danger";
  /** Jangan tarik fokus ke tombol aksi saat dialog dibuka (mis. dialog diagram). */
  noAutofocus?: boolean;
};

/** Tumpukan overlay yang terbuka; yang terakhir adalah dialog teratas. */
const openOverlays: HTMLElement[] = [];

export function modal(opts: ModalOptions): () => void {
  const overlay = el("div", { class: "overlay" });
  const box = el("div", { class: `modal${opts.wide ? " wide" : ""}` });
  const titleId = `modal-title-${Math.random().toString(36).slice(2, 8)}`;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", titleId);
  const previouslyFocused = document.activeElement as HTMLElement | null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
    const i = openOverlays.indexOf(overlay);
    if (i >= 0) openOverlays.splice(i, 1);
    previouslyFocused?.focus?.();
  };
  const isTop = () => openOverlays[openOverlays.length - 1] === overlay;
  const focusables = () =>
    [...box.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
      (e) => !e.hasAttribute("disabled"),
    );
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      if (!isTop()) return; // dialog di bawahnya dibiarkan terbuka
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close();
      return;
    }
    if (ev.key === "Tab" && isTop()) {
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener("keydown", onKey, true);
  const head = el("div", { class: `modal-head${opts.tone === "danger" ? " modal-head-danger" : ""}` }, [
    el("strong", { id: titleId, text: opts.title }),
  ]);
  const body = el("div", { class: "modal-body" }, [opts.body]);
  const foot = el("div", { class: "modal-foot" });
  // Satu aksi utama per dialog: tombol primary kedua dan seterusnya diturunkan
  // jadi sekunder, supaya tidak ada dua tombol beraksen penuh bersebelahan.
  let primaryTaken = false;
  const specs = opts.buttons ?? [{ label: "Close" }];
  for (const b of specs) {
    const isPrimary = b.primary === true && !primaryTaken;
    if (isPrimary) primaryTaken = true;
    const btn = el("button", { type: "button", class: isPrimary ? "primary" : "", text: b.label });
    b.ref?.(btn);
    if (b.disabled?.()) btn.disabled = true;
    btn.onclick = async () => {
      if (btn.disabled || b.disabled?.()) return;
      // Nonaktifkan seluruh tombol selama aksi berjalan: tidak ada klik ganda,
      // dan pengguna melihat dialog sedang sibuk.
      const all = [...foot.querySelectorAll<HTMLButtonElement>("button")];
      all.forEach((x) => (x.disabled = true));
      box.setAttribute("aria-busy", "true");
      try {
        await b.onClick?.(close);
        // Boolean langsung: selalu tetap terbuka. Fungsi: diperiksa SESUDAH
        // aksi, untuk tombol yang hanya tetap terbuka kalau aksinya gagal
        // (mis. formulir yang isinya belum sah).
        const tetap = typeof b.keepOpen === "function" ? b.keepOpen() : b.keepOpen === true;
        if (!tetap) close();
      } catch (e) {
        // Judul harus menyebut apa yang gagal, bukan hanya nama tombolnya.
        errorModal(`${b.label} failed`, e);
      } finally {
        box.removeAttribute("aria-busy");
        // Tombol yang memang tidak ada gunanya tetap mati sesudah aksi lain.
        const tombol = [...foot.querySelectorAll<HTMLButtonElement>("button")];
        tombol.forEach((x, i) => {
          x.disabled = specs[i]?.disabled?.() ?? false;
        });
      }
    };
    foot.append(btn);
  }
  const x = el("button", { type: "button", class: "icon", text: "✕", title: "Close" });
  x.onclick = close;
  head.append(x);
  box.append(head, body, foot);
  overlay.append(box);
  overlay.onclick = (ev) => {
    if (ev.target === overlay && isTop()) close();
  };
  document.body.append(overlay);
  openOverlays.push(overlay);
  // fokuskan tombol utama (atau kontrol pertama) supaya pembaca layar langsung membacanya
  // Fokus awal: isian pertama kalau ada (pengguna datang untuk mengetik), lalu
  // tombol aksi utama, baru kontrol pertama. Fokus di tombol tutup membuat
  // dialog yang punya isian terasa seperti meminta pengguna menutupnya.
  const firstField = box.querySelector<HTMLElement>(
    '.modal-body input:not([type="checkbox"]):not([disabled]), .modal-body select:not([disabled]), .modal-body textarea:not([disabled])',
  );
  // Dialog yang isinya bukan formulir dan bukan pilihan (mis. diagram) tidak
  // boleh menarik fokus ke tombol aksinya: mata pengguna harus jatuh ke isi
  // dialog dulu, bukan ke tombol simpan.
  if (opts.noAutofocus) {
    box.tabIndex = -1;
    setTimeout(() => box.focus(), 0);
  } else {
    const primary =
      firstField ??
      box.querySelector<HTMLElement>(".modal-foot button.primary") ??
      focusables()[0];
    setTimeout(() => primary?.focus?.(), 0);
  }
  return close;
}

/**
 * Dialog konfirmasi. `confirmLabel` harus menyebut akibatnya ("Delete row",
 * "Apply changes"), bukan "Continue": tombol yang namanya menyebut tindakan
 * membuat pengguna tahu apa yang akan terjadi sebelum menekannya.
 */
export function confirmDialog(
  title: string,
  message: string,
  danger: boolean,
  // WAJIB: label harus menyebut akibatnya. Tidak ada nilai bawaan "Continue",
  // supaya dialog tanpa label tidak bisa dibuat sama sekali.
  confirmLabel: string,
  /**
   * Peringatan yang tampil TERPISAH di atas isi: latar dan garis peringatan,
   * bukan bagian dari blok kode. Tanpa ini peringatan tenggelam di dalam SQL
   * yang hurufnya sama.
   */
  warning?: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const isi = el("p", { class: `confirm-text${danger ? " danger" : ""}`, text: message });
    const close = modal({
      title,
      body: warning
        ? el("div", { class: "form" }, [
            el("p", { class: "notice-warn confirm-warning", text: `⚠ ${warning}` }),
            isi,
          ])
        : // pre-wrap: SQL dan daftar alasan tetap terbaca apa adanya
          isi,
      buttons: [
        { label: "Cancel", onClick: () => finish(false) },
        {
          label: confirmLabel,
          primary: true,
          onClick: () => finish(true),
        },
      ],
    });
    // klik di luar / tombol ✕ dianggap batal
    const obs = new MutationObserver(() => {
      if (!document.querySelector(".overlay")) {
        obs.disconnect();
        finish(false);
        void close;
      }
    });
    obs.observe(document.body, { childList: true });
  });
}

export function promptDialog(title: string, label: string, value = ""): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    let done = false;
    const finish = (v: string | null) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const input = el("input", { type: "text", value, "aria-label": label }) as HTMLInputElement;
    modal({
      title,
      body: el("label", { class: "field" }, [el("span", { text: label }), input]),
      buttons: [
        { label: "Cancel", onClick: () => finish(null) },
        {
          label: "Save",
          primary: true,
          onClick: () => {
            result = input.value;
            finish(result);
          },
        },
      ],
    });
    const obs = new MutationObserver(() => {
      if (!document.querySelector(".overlay")) {
        obs.disconnect();
        finish(result);
      }
    });
    obs.observe(document.body, { childList: true });
    setTimeout(() => input.focus(), 30);
  });
}

export function textModal(title: string, text: string, extra?: Node) {
  const pre = el("pre", { class: "code" });
  pre.textContent = text;
  const body = el("div", {}, [pre]);
  if (extra) body.append(extra);
  return modal({ title, body, wide: true });
}

export type ErrorModalOptions = {
  /** Kalimat yang menjelaskan apa yang sedang dicoba saat galat muncul. */
  context?: string;
  /** Akibat dari kegagalan ini: apa yang TIDAK terjadi. */
  consequence?: string;
  /** Aksi yang bisa diulang; tombol "Run again" hanya muncul kalau diisi. */
  retry?: () => void;
  /** Koneksi terputus: tombol utama menjadi "Reconnect", bukan pengaturan. */
  reconnect?: () => void;
};

/**
 * Dialog galat: pesan asli, satu saran langkah berikutnya, dan tombol aksi.
 * "Open connection settings" hanya muncul untuk galat yang memang bisa
 * diperbaiki dari sana (auth, koneksi, read-only).
 */
/**
 * Teks yang disalin tombol "Copy message".
 *
 * Isinya pesan server APA ADANYA (`raw`), bukan ringkasan bahasa manusia dan
 * bukan kalimat saran: penerima pesan itu, misalnya orang yang dimintai
 * bantuan, butuh teks asli berikut nomor galatnya. Judul ikut disalin sebagai
 * satu baris konteks tentang apa yang gagal.
 */
export function copyMessageText(title: string, info: ErrorExplanation): string {
  const raw = (info.raw || info.message).trim();
  const head = title.trim();
  return head ? `${head}\n\n${raw}` : raw;
}

export function errorModal(title: string, err: unknown, opts: ErrorModalOptions = {}) {
  const info = explainError(err);
  const body = el("div", { class: "err-body" });
  if (opts.context) body.append(el("p", { class: "err-context", text: opts.context }));
  // Akibat dari kegagalan ini, kalau pemanggil tahu: pengguna perlu tahu apa yang
  // TIDAK terjadi, bukan hanya pesan servernya.
  if (opts.consequence) body.append(el("p", { class: "err-consequence", text: opts.consequence }));
  // Ringkasan bahasa manusia tampil sebagai baris judul polos di ATAS kotak
  // pesan server. Pesan server sendiri adalah kutipan, bukan bidang isian:
  // kotak berbingkai penuh membuatnya terlihat seperti kolom yang bisa diketik.
  const summary = info.suggestion ? (info.suggestion.match(/^[^.]+\./)?.[0] ?? info.suggestion) : "";
  if (summary) body.append(el("p", { class: "err-summary", text: summary }));
  const message = el("blockquote", { class: "err-quote" });
  message.textContent = info.message;
  body.append(message);
  // Teks mentah tetap bisa dibaca: kalau pesan sudah diterjemahkan, yang asli
  // ditampilkan sebagai detail kecil, bukan disembunyikan.
  if (info.raw && info.raw.trim() !== info.message.trim()) {
    body.append(
      el("p", { class: "err-detail", text: `Technical detail: ${info.raw.trim()}` }),
    );
  }
  const rest = info.suggestion.slice(summary.length).trim();
  if (rest) {
    body.append(
      el("div", { class: "err-next" }, [
        el("strong", { text: "What to do next" }),
        el("p", { text: rest }),
      ]),
    );
  }
  const canOpenSettings = info.settings && hasConnectionSettingsHandler();
  const reconnect = opts.reconnect;
  const buttons: ModalButton[] = [];
  if (reconnect) {
    buttons.push({
      label: "Reconnect",
      // Menyambung ulang dari dalam dialog galat: dialog ditutup, perilaku lama
      // dipertahankan dan sekarang dinyatakan (bukan lewat nilai kembalian).
      onClick: () => {
        reconnect();
      },
    });
  }
  buttons.push(
    {
      label: "Copy message",
      onClick: async () => {
        const ok = await copyText(copyMessageText(title, info));
        toast(
          ok
            ? "Error message copied."
            : "The message could not be copied. Select the text in the dialog and press Ctrl+C.",
          ok ? "ok" : "err",
        );
      },
      // Dialog tetap terbuka supaya pesan masih bisa dibaca dan disalin lagi.
      keepOpen: true,
    },
    { label: "Close" },
  );
  // "Run again" hanya muncul kalau pemanggil memberi aksi yang benar-benar bisa
  // diulang; jangan pernah menawarkan tombol yang tidak melakukan apa-apa.
  if (opts.retry) {
    buttons.splice(1, 0, {
      label: "Run again",
      onClick: () => {
        opts.retry?.();
      },
    });
  }
  // Log sesi selalu ada di jendela ini (tab Messages), jadi tombolnya selalu benar.
  if (hasSessionLogHandler()) {
    buttons.splice(buttons.length - 1, 0, {
      label: "Open log",
      onClick: () => {
        openSessionLog();
      },
      keepOpen: true,
    });
  }
  if (canOpenSettings) {
    buttons.splice(1, 0, {
      label: "Open connection settings",
      onClick: () => {
        if (!openConnectionSettings()) toast("No connection is open yet. Create one first.", "err");
      },
    });
  }
  // Satu aksen saja di dialog galat, pada tombol yang paling berguna: aksi ulang
  // kalau ada, kalau tidak log sesi. Tombol lain tetap sekunder supaya tidak ada
  // dua ajakan yang bersaing.
  const accent =
    buttons.find((b) => b.label === "Reconnect") ??
    buttons.find((b) => b.label === "Run again") ??
    buttons.find((b) => b.label === "Open log") ??
    buttons.find((b) => b.label === "Open connection settings");
  if (accent) {
    accent.primary = true;
    // Tombol utama paling kanan, seperti di dialog lain: satu posisi untuk satu
    // peran, supaya tangan tidak mencari tempat berbeda tiap dialog.
    buttons.splice(buttons.indexOf(accent), 1);
    buttons.push(accent);
  }
  modal({
    tone: "danger", title, body, wide: true, buttons });
}

/** Pesan singkat di bawah tengah jendela. `ms` memperpanjang waktu tampil untuk
 * pesan yang perlu dibaca (mis. sortir grid tidak ikut masuk ke kueri). */
/** Tempatkan menu konteks di dalam jendela, memakai ukuran menu yang sebenarnya. */
export function placeMenu(menu: HTMLElement, x: number, y: number) {
  if (!menu.isConnected) document.body.append(menu);
  const rect = menu.getBoundingClientRect();
  const margin = 4;
  const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
  const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

/**
 * Menu bisa dipakai tanpa tetikus: fokus pindah ke item pertama saat menu dibuka,
 * panah atas/bawah berpindah item, Escape menutup menu dan mengembalikan fokus ke
 * pembukanya, Tab menutup menu dan melanjutkan urutan tab seperti biasa.
 */
export function menuKeyboard(menu: HTMLElement, opener: HTMLElement | null, onClose: () => void) {
  const items = () =>
    [...menu.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].filter(
      (n) => !n.hasAttribute("disabled"),
    );
  const close = () => {
    onClose();
    opener?.focus?.();
  };
  menu.addEventListener("keydown", (ev) => {
    const list = items();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      list[(at + 1) % list.length]?.focus();
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      list[(at - 1 + list.length) % list.length]?.focus();
      return;
    }
    if (ev.key === "Home") {
      ev.preventDefault();
      list[0]?.focus();
      return;
    }
    if (ev.key === "End") {
      ev.preventDefault();
      list[list.length - 1]?.focus();
      return;
    }
    if (ev.key === "Tab") close();
  });
  setTimeout(() => items()[0]?.focus(), 0);
}

export function toast(message: string, kind: "ok" | "err" | "warn" = "ok", ms?: number) {
  const t = el("div", { class: `toast ${kind}`, role: "status", text: message });
  document.body.append(t);
  // Peringatan (mis. pengaturan yang diperbaiki) bertahan lebih lama daripada
  // konfirmasi biasa, tetapi lebih singkat daripada galat: isinya perlu dibaca,
  // bukan sekadar dilihat lewat.
  setTimeout(() => t.remove(), ms ?? (kind === "err" ? 9000 : kind === "warn" ? 7000 : 3500));
}
