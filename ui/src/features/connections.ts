// Manajer koneksi: simpan, tes, edit, hapus. Password masuk Windows Credential Manager.
import { api, type ConnectionConfig, type SslMode } from "../api";
import { el, errorModal, modal, toast } from "../dialogs";

export function emptyConnection(): ConnectionConfig {
  return {
    id: "",
    name: "koneksi baru",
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

function field(label: string, inputEl: HTMLElement): HTMLElement {
  return el("label", { class: "field" }, [el("span", { text: label }), inputEl]);
}

function input(value: string, type = "text"): HTMLInputElement {
  return el("input", { type, value }) as HTMLInputElement;
}

export function connectionDialog(existing: ConnectionConfig | null, onSaved: () => void) {
  const cfg = existing ? structuredClone(existing) : emptyConnection();
  const name = input(cfg.name);
  const host = input(cfg.host);
  const port = input(String(cfg.port), "number");
  const user = input(cfg.user);
  const db = input(cfg.default_database);
  const password = input("", "password");
  password.placeholder = existing ? "(kosongkan bila tidak diubah)" : "password database";
  const ssl = el("select") as HTMLSelectElement;
  for (const [value, label] of [
    ["disabled", "Nonaktif"],
    ["preferred", "Diutamakan"],
    ["required", "Wajib"],
    ["verify_ca", "Wajib + verifikasi CA"],
    ["verify_identity", "Wajib + verifikasi CA & host"],
  ]) {
    const o = el("option", { value, text: label }) as HTMLOptionElement;
    if (value === cfg.ssl_mode) o.selected = true;
    ssl.append(o);
  }
  const caPath = input(cfg.ssl_ca_path ?? "");
  caPath.placeholder = "path sertifikat CA (opsional)";
  const readOnly = el("input", { type: "checkbox" }) as HTMLInputElement;
  readOnly.checked = cfg.read_only;
  const sshEnable = el("input", { type: "checkbox" }) as HTMLInputElement;
  sshEnable.checked = !!cfg.ssh;
  const sshHost = input(cfg.ssh?.host ?? "");
  const sshPort = input(String(cfg.ssh?.port ?? 22), "number");
  const sshUser = input(cfg.ssh?.user ?? "");
  const sshKey = input(cfg.ssh?.private_key_path ?? "");
  const sshRemoteHost = input(cfg.ssh?.remote_host ?? "127.0.0.1");
  const sshRemotePort = input(String(cfg.ssh?.remote_port ?? 3306), "number");
  const sshBox = el("fieldset", { class: "sub" }, [
    el("legend", { text: "SSH tunnel (private key)" }),
    field("Host SSH", sshHost),
    field("Port SSH", sshPort),
    field("User SSH", sshUser),
    field("Private key (path)", sshKey),
    field("Host database dari sisi SSH", sshRemoteHost),
    field("Port database dari sisi SSH", sshRemotePort),
    el("p", {
      class: "hint",
      text: "Memakai klien ssh bawaan Windows. Hanya private key; password SSH tidak didukung. Belum diuji ke server SSH sungguhan.",
    }),
  ]);
  const syncSsh = () => {
    sshBox.style.display = sshEnable.checked ? "block" : "none";
  };
  sshEnable.onchange = syncSsh;
  syncSsh();

  const body = el("div", { class: "form" }, [
    field("Nama koneksi", name),
    field("Host", host),
    field("Port", port),
    field("User", user),
    field("Database awal (opsional)", db),
    field("Password", password),
    field("SSL", ssl),
    field("CA (opsional)", caPath),
    el("label", { class: "check" }, [readOnly, el("span", { text: "Mode read-only (tolak semua penulisan)" })]),
    el("label", { class: "check" }, [sshEnable, el("span", { text: "Pakai SSH tunnel" })]),
    sshBox,
  ]);

  const collect = (): ConnectionConfig => ({
    ...cfg,
    name: name.value.trim() || "tanpa nama",
    host: host.value.trim(),
    port: Number(port.value) || 3306,
    user: user.value.trim(),
    default_database: db.value.trim(),
    ssl_mode: ssl.value as SslMode,
    ssl_ca_path: caPath.value.trim() || null,
    read_only: readOnly.checked,
    ssh: sshEnable.checked
      ? {
          host: sshHost.value.trim(),
          port: Number(sshPort.value) || 22,
          user: sshUser.value.trim(),
          private_key_path: sshKey.value.trim(),
          remote_host: sshRemoteHost.value.trim() || "127.0.0.1",
          remote_port: Number(sshRemotePort.value) || 3306,
          local_port: 0,
        }
      : null,
  });

  modal({
    title: existing ? `Edit koneksi: ${existing.name}` : "Koneksi baru",
    body,
    wide: true,
    buttons: [
      { label: "Batal" },
      {
        label: "Tes koneksi",
        onClick: async () => {
          try {
            const info = await api.testConnection(collect(), password.value || null);
            toast(`Tersambung: ${info.version}`);
          } catch (e) {
            errorModal("Tes koneksi gagal", e);
          }
          return false;
        },
      },
      {
        label: "Simpan",
        primary: true,
        onClick: async () => {
          try {
            await api.saveConnection(collect(), password.value || null);
            toast("Koneksi disimpan.");
            onSaved();
          } catch (e) {
            errorModal("Gagal menyimpan koneksi", e);
            return false;
          }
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
    host.append(el("p", { class: "hint", text: "Belum ada koneksi tersimpan." }));
    return;
  }
  for (const c of connections) {
    const row = el("div", { class: "conn-row" });
    const main = el("div", { class: "conn-main" });
    main.append(
      el("strong", { text: c.name }),
      el("span", {
        class: "hint",
        text: `${c.user}@${c.host}:${c.port}${c.read_only ? " · read-only" : ""}${c.ssh ? " · SSH" : ""}`,
      }),
    );
    main.onclick = () => onConnect(c.id);
    const edit = el("button", { class: "icon", text: "✎", title: "Edit" });
    edit.onclick = (e) => {
      e.stopPropagation();
      onEdit(c);
    };
    const del = el("button", { class: "icon", text: "🗑", title: "Hapus" });
    del.onclick = (e) => {
      e.stopPropagation();
      onDelete(c);
    };
    row.append(main, edit, del);
    host.append(row);
  }
}
