// Dialog sederhana: modal, konfirmasi, input, dan tampilan teks panjang.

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

export type ModalButton = {
  label: string;
  primary?: boolean;
  /** Kembalikan false untuk membatalkan penutupan dialog. */
  onClick?: (close: () => void) => unknown;
};

export type ModalOptions = { title: string; body: Node; buttons?: ModalButton[]; wide?: boolean };

export function modal(opts: ModalOptions): () => void {
  const overlay = el("div", { class: "overlay" });
  const box = el("div", { class: `modal${opts.wide ? " wide" : ""}` });
  const titleId = `modal-title-${Math.random().toString(36).slice(2, 8)}`;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", titleId);
  const previouslyFocused = document.activeElement as HTMLElement | null;
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
    previouslyFocused?.focus?.();
  };
  const focusables = () =>
    [...box.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
      (e) => !e.hasAttribute("disabled"),
    );
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      close();
      return;
    }
    if (ev.key === "Tab") {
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
    const btn = el("button", { class: b.primary ? "primary" : "", text: b.label });
    btn.onclick = async () => {
      const r = b.onClick ? await b.onClick(close) : undefined;
      if (r !== false) close();
    };
    foot.append(btn);
  }
  const x = el("button", { class: "icon", text: "✕", title: "Close" });
  x.onclick = close;
  head.append(x);
  box.append(head, body, foot);
  overlay.append(box);
  overlay.onclick = (ev) => {
    if (ev.target === overlay) close();
  };
  document.body.append(overlay);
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
      body: el("p", { class: danger ? "danger" : "", text: message }),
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
    const input = el("input", { type: "text", value }) as HTMLInputElement;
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
  const msg = err instanceof Error ? err.message : String(err);
  textModal(title, msg);
}

export function toast(message: string, kind: "ok" | "err" = "ok") {
  const t = el("div", { class: `toast ${kind}`, text: message });
  document.body.append(t);
  setTimeout(() => t.remove(), kind === "err" ? 9000 : 3500);
}
