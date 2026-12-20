// Manajer koneksi: simpan, tes, edit, hapus. Password masuk Windows Credential Manager.
import { api, type ConnectionConfig, type SslMode } from "../api";
import { confirmDialog, describeError, el, errorModal, modal, toast } from "../dialogs";

/// Catatan perbaikan pengaturan yang lahir saat memuat connections.json.
/// Ditampilkan sebagai satu baris peringatan di dialog, bukan dialog modal:
/// pengguna yang koneksinya tiba-tiba memakai port lain berhak tahu sebabnya.
let loadNotes: string[] = [];

export function setLoadNotes(notes: string[]): void {
  loadNotes = notes;
}

/// Catatan milik satu koneksi. Catatan dari backend berbentuk
/// "<nama koneksi>: <pesan>", jadi dicocokkan lewat awalannya; koneksi dengan
/// nama sama akan sama-sama ditandai, dan itu lebih baik daripada tidak
/// ditandai sama sekali.
export function notesForConnection(name: string): string[] {
  const prefix = `${name}: `;
  return loadNotes.filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length));
}

export function emptyConnection(): ConnectionConfig {
  return {
    id: "",
    name: "new connection",
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    default_database: "",
    ssl_mode: "preferred",
    ssl_ca_path: null,
    read_only: false,
    ssh: null,
    connect_timeout_secs: 10,
  };
}

const portOk = (n: number) => Number.isFinite(n) && n > 0 && n <= 65535;

/// Semua masalah pada konfigurasi koneksi (dipakai untuk menandai kolom formulir).
export function validationIssues(cfg: ConnectionConfig): string[] {
  const out: string[] = [];
  if (!cfg.host.trim()) out.push("Host is required.");
  if (!cfg.user.trim()) out.push("User is required.");
  if (!portOk(cfg.port)) out.push("Port must be between 1 and 65535.");
  if ((cfg.ssl_mode === "verify_ca" || cfg.ssl_mode === "verify_identity") && !(cfg.ssl_ca_path ?? "").trim()) {
    out.push("A CA certificate path is required to verify the server certificate.");
  }
  if (cfg.ssh) {
    if (!cfg.ssh.host.trim()) out.push("SSH host is required when the SSH tunnel is enabled.");
    if (!portOk(cfg.ssh.port)) out.push("SSH port must be between 1 and 65535.");
    if (!cfg.ssh.user.trim()) out.push("SSH user is required.");
    if (cfg.ssh.auth !== "password" && !cfg.ssh.private_key_path.trim()) {
      out.push("SSH private key path is required.");
    }
    if (!cfg.ssh.remote_host.trim()) out.push("Database host as seen from SSH is required.");
    if (!portOk(cfg.ssh.remote_port)) out.push("Database port as seen from SSH must be between 1 and 65535.");
  }
  return out;
}

/// Validasi minimum sebelum menyimpan; pesan pertama yang gagal dikembalikan.
export function validate(cfg: ConnectionConfig): string | null {
  const issues = validationIssues(cfg);
  return issues.length ? issues[0] : null;
}

type Field = { wrap: HTMLElement; input: HTMLInputElement; error: HTMLElement };

function field(label: string, inputEl: HTMLInputElement): Field {
  const error = el("span", { class: "field-error" });
  error.style.display = "none";
  const wrap = el("label", { class: "field" }, [el("span", { text: label }), inputEl, error]);
  return { wrap, input: inputEl, error };
}

function input(value: string, type = "text", ariaLabel?: string): HTMLInputElement {
  const attrs: Record<string, string> = { type, value };
  if (ariaLabel) attrs["aria-label"] = ariaLabel;
  return el("input", attrs) as HTMLInputElement;
}

export function connectionDialog(
  existing: ConnectionConfig | null,
  onSaved: () => void | Promise<void>,
  opts: {
    wasConnectedId?: string;
    /** N23: sambung ulang lewat pembungkus di main.ts supaya seluruh state ikut disegarkan. */
    reconnect?: (id: string) => Promise<boolean>;
  } = {},
) {
  const wasConnectedId = opts.wasConnectedId;
  const reconnect = opts.reconnect;
  const cfg = existing ? structuredClone(existing) : emptyConnection();
  const nameF = field("Connection name", input(cfg.name, "text", "Connection name"));
  const hostF = field("Host", input(cfg.host, "text", "Host"));
  const portF = field("Port", input(String(cfg.port), "number", "Port"));
  const userF = field("User", input(cfg.user, "text", "User"));
  const dbF = field("Initial database (optional)", input(cfg.default_database, "text", "Initial database"));
  const password = input("", "password", "Password");
  password.placeholder = existing ? "(leave empty to keep current)" : "database password";
  const ssl = el("select", { "aria-label": "SSL mode" }) as HTMLSelectElement;
  for (const [value, label] of [
    ["disabled", "Disabled"],
    ["preferred", "Preferred"],
    ["required", "Required"],
    ["verify_ca", "Required + verify CA"],
    ["verify_identity", "Required + verify CA & host"],
  ]) {
    const o = el("option", { value, text: label }) as HTMLOptionElement;
    if (value === cfg.ssl_mode) o.selected = true;
    ssl.append(o);
  }
  const caF = field("CA certificate (optional)", input(cfg.ssl_ca_path ?? "", "text", "CA certificate path"));
  caF.input.placeholder = "CA certificate path (optional)";
  const readOnly = el("input", { type: "checkbox", "aria-label": "Read-only mode" }) as HTMLInputElement;
  readOnly.checked = cfg.read_only;
  const sshEnable = el("input", { type: "checkbox", "aria-label": "Use SSH tunnel" }) as HTMLInputElement;
  sshEnable.checked = !!cfg.ssh;
  const sshHostF = field("Host SSH", input(cfg.ssh?.host ?? "", "text", "SSH host"));
  const sshPortF = field("Port SSH", input(String(cfg.ssh?.port ?? 22), "number", "SSH port"));
  const sshUserF = field("User SSH", input(cfg.ssh?.user ?? "", "text", "SSH user"));
  const sshKeyF = field("Private key (path)", input(cfg.ssh?.private_key_path ?? "", "text", "SSH private key path"));
  const sshAuth = el("select", { "aria-label": "SSH authentication" }) as HTMLSelectElement;
  sshAuth.append(
    el("option", { value: "key", text: "Private key" }) as HTMLOptionElement,
    el("option", { value: "password", text: "Password (stored in Windows Credential Manager)" }) as HTMLOptionElement,
  );
  sshAuth.value = cfg.ssh?.auth === "password" ? "password" : "key";
  // field() khusus input; untuk select, labelnya disusun langsung.
  const sshAuthError = el("span", { class: "field-error" });
  sshAuthError.style.display = "none";
  const sshAuthF = {
    wrap: el("label", { class: "field" }, [el("span", { text: "Authentication" }), sshAuth, sshAuthError]),
    input: sshAuth,
    error: sshAuthError,
  };
  // Password SSH tidak pernah dibaca kembali dari penyimpanan: kolomnya kosong,
  // dan hanya dikirim kalau pengguna mengetik sesuatu.
  const sshPassword = input("", "password", "SSH password");
  const sshPasswordF = field("SSH password", sshPassword);
  const sshRemoteHostF = field("Database host as seen from SSH", input(cfg.ssh?.remote_host ?? "127.0.0.1", "text", "Database host via SSH"));
  const sshRemotePortF = field("Database port as seen from SSH", input(String(cfg.ssh?.remote_port ?? 3306), "number", "Database port via SSH"));
  // Tombol hapus kata sandi tersimpan. Dialog tidak bisa membaca apakah ada
  // kata sandi tanpa membacanya (dan membaca rahasia hanya untuk menampilkan
  // tombol bukan alasan yang cukup), jadi tombolnya selalu ada untuk koneksi
  // yang sudah tersimpan; menghapus kunci yang tidak ada tidak melakukan apa-apa.
  const hapusSsh = el("button", { type: "button", text: "Remove saved password" });
  hapusSsh.onclick = async () => {
    const id = cfg.id;
    if (!id) return;
    const setuju = await confirmDialog(
      "Remove saved password",
      "The SSH password saved for this connection will be removed. The connection itself, including its SSH settings, is not changed.",
      true,
      "Remove password",
    );
    if (!setuju) return;
    try {
      await api.deleteSshPassword(id);
      toast("Saved SSH password removed.");
    } catch (e) {
      errorModal("Could not remove the saved SSH password", describeError(e));
    }
  };

  const sshBox = el("fieldset", { class: "sub" }, [
    el("legend", { text: "SSH tunnel" }),
    sshHostF.wrap,
    sshPortF.wrap,
    sshUserF.wrap,
    sshAuthF.wrap,
    sshKeyF.wrap,
    sshPasswordF.wrap,
    hapusSsh,
    sshRemoteHostF.wrap,
    sshRemotePortF.wrap,
    el("p", {
      class: "hint",
      text: "Uses the built-in Windows ssh client. A password is stored in the OS credential store, never in the connection file. The first connection trusts the server's host key and shows its SHA256 fingerprint; a changed key is refused.",
    }),
  ]);
  const syncSsh = () => {
    sshBox.style.display = sshEnable.checked ? "flex" : "none";
    const pakaiPassword = sshAuth.value === "password";
    sshKeyF.wrap.style.display = pakaiPassword ? "none" : "";
    sshPasswordF.wrap.style.display = pakaiPassword ? "" : "none";
    // Hanya berguna kalau koneksinya sudah tersimpan (punya id) dan memakai
    // mode kata sandi.
    hapusSsh.style.display = pakaiPassword && cfg.id ? "" : "none";
  };
  sshAuth.onchange = syncSsh;
  sshEnable.onchange = syncSsh;
  syncSsh();

  const body = el("div", { class: "form" }, [
    nameF.wrap,
    hostF.wrap,
    portF.wrap,
    userF.wrap,
    dbF.wrap,
    el("label", { class: "field" }, [el("span", { text: "Password" }), password]),
    el("label", { class: "field" }, [el("span", { text: "SSL" }), ssl]),
    caF.wrap,
    el("label", { class: "check" }, [readOnly, el("span", { text: "Read-only mode (reject all writes)" })]),
    el("label", { class: "check" }, [sshEnable, el("span", { text: "Use SSH tunnel" })]),
    sshBox,
  ]);

  const collect = (): ConnectionConfig => ({
    ...cfg,
    name: nameF.input.value.trim() || "unnamed",
    host: hostF.input.value.trim(),
    port: Number(portF.input.value) || 3306,
    user: userF.input.value.trim(),
    default_database: dbF.input.value.trim(),
    ssl_mode: ssl.value as SslMode,
    ssl_ca_path: caF.input.value.trim() || null,
    read_only: readOnly.checked,
    ssh: sshEnable.checked
      ? {
          host: sshHostF.input.value.trim(),
          port: Number(sshPortF.input.value) || 22,
          user: sshUserF.input.value.trim(),
          auth: sshAuth.value === "password" ? "password" : "key",
          private_key_path: sshKeyF.input.value.trim(),
          remote_host: sshRemoteHostF.input.value.trim() || "127.0.0.1",
          remote_port: Number(sshRemotePortF.input.value) || 3306,
          local_port: 0,
        }
      : null,
  });

  // UI-21: kolom yang salah ditandai dan pesannya tampil di bawah kolom itu.
  const allFields = [nameF, hostF, portF, userF, dbF, caF, sshHostF, sshPortF, sshUserF, sshKeyF, sshRemoteHostF, sshRemotePortF];
  const fieldRules: [Field, RegExp][] = [
    [hostF, /^Host is required/],
    [portF, /^Port must/],
    [userF, /^User is required/],
    [caF, /CA certificate/],
    [sshHostF, /^SSH host/],
    [sshPortF, /^SSH port/],
    [sshUserF, /^SSH user/],
    [sshKeyF, /private key/],
    [sshRemoteHostF, /^Database host as seen/],
    [sshRemotePortF, /^Database port as seen/],
  ];
  const showProblems = (problems: string[]) => {
    for (const f of allFields) {
      f.wrap.classList.remove("invalid");
      f.error.textContent = "";
      f.error.style.display = "none";
    }
    for (const p of problems) {
      const hit = fieldRules.find(([, re]) => re.test(p));
      if (!hit) continue;
      hit[0].wrap.classList.add("invalid");
      hit[0].error.textContent = p;
      hit[0].error.style.display = "block";
    }
    if (problems.length) toast(problems[0], "err");
  };
  const checkForm = (): boolean => {
    const problems = validationIssues(collect());
    showProblems(problems);
    return problems.length === 0;
  };

  if (loadNotes.length > 0) {
    body.prepend(
      el("p", {
        class: "notice-warn",
        text: `Some saved values were repaired when the settings were loaded: ${loadNotes.join("; ")}`,
      }),
    );
  }
  // Flag untuk tombol yang hanya tetap terbuka kalau aksinya gagal.
  let selesai = false;
  modal({
    title: existing ? `Edit connection: ${existing.name}` : "New connection",
    body,
    wide: true,
    buttons: [
      { label: "Cancel" },
      {
        label: "Test connection",
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: true,
        onClick: async () => {
          if (!checkForm()) return;
          try {
            const info = await api.testConnection(collect(), password.value || null);
            toast(`Connected: ${info.version}`);
          } catch (e) {
            errorModal("Connection test failed", describeError(e));
          }
          return;
        },
      },
      {
        label: "Save",
        primary: true,
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: () => !selesai,
        onClick: async () => {
          if (!checkForm()) return;
          try {
            // F23: menyimpan koneksi yang sedang aktif memutus sesi di backend.
            // Sambung ulang otomatis supaya tampilan tidak menampilkan "tersambung"
            // padahal sesi sudah ditutup; kalau gagal, kembalikan UI ke keadaan
            // belum tersambung dan beri tahu pengguna.
            const id = await api.saveConnection(collect(), password.value || null);
            // Password SSH disimpan terpisah (kunci "ssh:<id>"), dan hanya kalau
            // pengguna mengetiknya; mengosongkan kolom tidak menghapus yang lama.
            if (sshEnable.checked && sshAuth.value === "password" && sshPassword.value) {
              await api.saveSshPassword(id, sshPassword.value);
            }
            // N23: daftar koneksi harus sudah diperbarui sebelum connect() membaca
            // read_only dari daftar itu; kalau tidak, setelan lama yang terbaca.
            await onSaved();
            if (wasConnectedId && wasConnectedId === id && reconnect) {
              // N23: jangan panggil api.connect() langsung. Pembungkus connect()
              // menyegarkan state.readOnly, state.editAllowed, daftar database,
              // kombo database, pohon objek, dan kombo Read-Only sekaligus.
              const ok = await reconnect(id);
              if (!ok) {
                // pembungkus sudah menampilkan penyebab kegagalan dan mereset tampilan
                toast("Connection saved, but reconnecting failed. See the error dialog.", "err");
                return;
              }
              toast("Connection saved. Reconnected with the new settings.");
            } else {
              toast("Connection saved.");
            }
          } catch (e) {
            errorModal("Failed to save connection", describeError(e));
            return;
          }
              selesai = true;
            },
            },
    ],
  });
}

export function renderConnectionList(
  host: HTMLElement,
  connections: ConnectionConfig[],
  onConnect: (id: string) => void,
  onEdit: (c: ConnectionConfig) => void,
  onDelete: (c: ConnectionConfig) => void,
) {
  host.innerHTML = "";
  if (connections.length === 0) {
    host.append(el("p", { class: "hint", text: "No saved connections yet." }));
    return;
  }
  for (const c of connections) {
    const row = el("div", { class: "conn-row" });
    const main = el("div", {
      class: "conn-main",
      role: "button",
      tabindex: "0",
      title: `Connect to ${c.name} (${c.user}@${c.host}:${c.port})`,
    });
    main.append(
      el("strong", { class: "name", text: c.name, title: c.name }),
      el("span", {
        class: "host",
        // Baris ini terpotong elipsis saat panel kiri sempit; nama penuhnya harus
        // tetap bisa dibaca lewat tooltip, seperti nama koneksi di atasnya.
        title: `${c.user}@${c.host}:${c.port}${c.read_only ? " · read-only" : ""}${c.ssh ? " · SSH" : ""}`,
        text: `${c.user}@${c.host}:${c.port}${c.read_only ? " · read-only" : ""}${c.ssh ? " · SSH" : ""}`,
      }),
    );
    const own = notesForConnection(c.name);
    if (own.length > 0) {
      // Satu ikon kecil, bukan kolom baru: daftar koneksi harus tetap terbaca
      // sebagai daftar nama. Teks lengkapnya ada di tooltip.
      main.append(
        el("span", {
          class: "conn-warn",
          role: "img",
          "aria-label": "Saved values were repaired",
          title: `Saved values were repaired: ${own.join("; ")}`,
          text: "⚠",
        }),
      );
    }
    main.onclick = () => onConnect(c.id);
    main.onkeydown = (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        onConnect(c.id);
      }
    };
    const edit = el("button", { type: "button", class: "icon", text: "✎", title: "Edit" });
    edit.onclick = (e) => {
      e.stopPropagation();
      onEdit(c);
    };
    const del = el("button", { type: "button", class: "icon", text: "🗑", title: "Delete" });
    del.onclick = (e) => {
      e.stopPropagation();
      onDelete(c);
    };
    row.append(main, edit, del);
    host.append(row);
  }
}
