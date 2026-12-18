// Dialog sederhana: modal, konfirmasi, input, dan tampilan teks panjang.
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
/// Kode galat MySQL yang sering muncul, dengan saran tindakan.
const MYSQL_HINTS: [RegExp, string][] = [
  [/\b1045\b|access denied for user/i, "Access denied: check the user name, password, and the host the server sees."],
  [/\b1049\b|unknown database/i, "That database does not exist: reload the database list and pick an existing one."],
  [/\b1064\b|syntax error/i, "The statement has a syntax error: check the highlighted part and run Format SQL."],
  [/\b1146\b|doesn't exist|does not exist/i, "The table does not exist: reload the object tree, or check the selected database."],
  [/\b2003\b|can't connect|could not connect/i, "The server is not reachable: check the host, port, and that MySQL is running."],
  [/read-only/i, "This connection is read-only: change it in the connection settings and reconnect."],
];

export function describeError(err: unknown): string {
  const raw = rawErrorText(err);
  for (const [re, hint] of MYSQL_HINTS) {
    if (re.test(raw)) return `${hint}\n\nDetails: ${raw}`;
  }
  return raw;
}

function rawErrorText(err: unknown): string {
  if (err === null || err === undefined) return "Unknown error.";
  if (err instanceof Error) return err.message || err.name || "Unknown error.";
  if (typeof err === "string") return err.replace(/^Error:\s*/, "");
  if (typeof err === "object") {
    const obj = err as Record<string, unknown>;
    for (const key of ["message", "error", "detail", "reason"]) {
      const value = obj[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

export type ModalButton = {
  label: string;
  primary?: boolean;
  /** Kembalikan false untuk membatalkan penutupan dialog. */
  onClick?: (close: () => void) => unknown;
};

export type ModalOptions = { title: string; body: Node; buttons?: ModalButton[]; wide?: boolean };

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
  const head = el("div", { class: "modal-head" }, [el("strong", { id: titleId, text: opts.title })]);
  const body = el("div", { class: "modal-body" }, [opts.body]);
  const foot = el("div", { class: "modal-foot" });
  for (const b of opts.buttons ?? [{ label: "Close" }]) {
    const btn = el("button", { type: "button", class: b.primary ? "primary" : "", text: b.label });
    btn.onclick = async () => {
      if (btn.disabled) return;
      // Nonaktifkan seluruh tombol selama aksi berjalan: tidak ada klik ganda,
      // dan pengguna melihat dialog sedang sibuk.
      const all = [...foot.querySelectorAll<HTMLButtonElement>("button")];
      all.forEach((x) => (x.disabled = true));
      box.setAttribute("aria-busy", "true");
      try {
        const r = b.onClick ? await b.onClick(close) : undefined;
        if (r !== false) close();
      } catch (e) {
        errorModal(b.label, e);
      } finally {
        box.removeAttribute("aria-busy");
        all.forEach((x) => (x.disabled = false));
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
  const primary = box.querySelector<HTMLElement>(".modal-foot button.primary") ?? focusables()[0];
  setTimeout(() => primary?.focus?.(), 0);
  return close;
}

export function confirmDialog(title: string, message: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const close = modal({
      title,
      // pre-wrap: SQL dan daftar alasan tetap terbaca apa adanya
      body: el("p", { class: `confirm-text${danger ? " danger" : ""}`, text: message }),
      buttons: [
        { label: "Cancel", onClick: () => finish(false) },
        {
          label: "Continue",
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

export function errorModal(title: string, err: unknown) {
  textModal(title, describeError(err));
}

export function toast(message: string, kind: "ok" | "err" = "ok") {
  const t = el("div", { class: `toast ${kind}`, role: "status", text: message });
  document.body.append(t);
  setTimeout(() => t.remove(), kind === "err" ? 9000 : 3500);
}
