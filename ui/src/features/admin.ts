// Manajemen user, process list, dan variabel server.
import { api } from "../api";
import { confirmDialog, el, errorModal, modal, promptDialog, toast } from "../dialogs";

export async function usersDialog() {
  const list = el("div", { class: "rows" });
  const grants = el("pre", { class: "code" });
  grants.textContent = "Pilih user untuk melihat hak akses.";
  const load = async () => {
    list.innerHTML = "";
    try {
      const users = await api.listUsers();
      for (const u of users) {
        const r = el("div", { class: "drow" });
        r.append(el("span", { text: `${u.user}@${u.host}` }), el("span", { class: "hint", text: u.plugin }));
        r.onclick = async () => {
          try {
            grants.textContent = (await api.grants(u.user, u.host)).join("\n");
          } catch (e) {
            grants.textContent = String(e);
          }
        };
        list.append(r);
      }
    } catch (e) {
      list.append(el("p", { class: "danger", text: String(e) }));
    }
  };
  void load();
  const newUser = async () => {
    const name = await promptDialog("User baru", "Nama user", "");
    if (!name) return;
    const host = (await promptDialog("User baru", "Host (mis. % atau localhost)", "%")) ?? "%";
    const pw = await promptDialog("User baru", "Password", "");
    if (pw === null) return;
    const q = (s: string) => s.replace(/'/g, "''");
    const sql = `CREATE USER '${q(name)}'@'${q(host)}' IDENTIFIED BY '${q(pw)}';`;
    if (!(await confirmDialog("Konfirmasi", sql))) return;
    try {
      await api.adminSql(sql, true);
      toast("User dibuat.");
      void load();
    } catch (e) {
      errorModal("Gagal membuat user", e);
    }
  };
  modal({
    title: "User & hak akses",
    wide: true,
    body: el("div", { class: "split" }, [list, grants]),
    buttons: [{ label: "Tutup" }, { label: "＋ User baru", onClick: newUser }],
  });
}

export async function processListDialog() {
  const host = el("div", { class: "rows" });
  const load = async () => {
    host.innerHTML = "";
    try {
      const list = await api.processList();
      for (const p of list) {
        const r = el("div", { class: "drow" });
        r.append(
          el("span", { text: `#${p.id}` }),
          el("span", { text: p.user }),
          el("span", { text: p.command }),
          el("span", { class: "hint", text: `${p.time_secs}s` }),
          el("span", { class: "mono", text: p.info.slice(0, 80) }),
        );
        if (p.info) {
          const kill = el("button", { class: "icon", text: "⛔", title: "KILL koneksi ini" });
          kill.onclick = async () => {
            if (!(await confirmDialog("Hentikan proses", `KILL ${p.id} (${p.user})?`, true))) return;
            try {
              await api.killProcess(p.id);
              toast(`Proses ${p.id} dihentikan.`);
              void load();
            } catch (e) {
              errorModal("Gagal menghentikan proses", e);
            }
          };
          r.append(kill);
        }
        host.append(r);
      }
    } catch (e) {
      host.append(el("p", { class: "danger", text: String(e) }));
    }
  };
  void load();
  modal({
    title: "Process list",
    wide: true,
    body: host,
    buttons: [{ label: "Tutup" }, { label: "Muat ulang", onClick: () => void load() }],
  });
}

export async function variablesDialog() {
  const global = el("input", { type: "checkbox" }) as HTMLInputElement;
  const search = el("input", { type: "search", placeholder: "cari variabel…" }) as HTMLInputElement;
  const host = el("div", { class: "rows" });
  let all: { name: string; value: string }[] = [];
  const render = () => {
    host.innerHTML = "";
    const q = search.value.toLowerCase();
    for (const v of all.filter((x) => x.name.includes(q)).slice(0, 400)) {
      const r = el("div", { class: "drow" });
      r.append(el("span", { class: "mono", text: v.name }), el("span", { class: "mono", text: v.value }));
      r.onclick = async () => {
        const val = await promptDialog(`Ubah ${v.name}`, "Nilai baru", v.value);
        if (val === null) return;
        try {
          await api.setVariable(v.name, val, global.checked);
          toast(`${v.name} diubah.`);
          await load();
        } catch (e) {
          errorModal("Gagal mengubah variabel", e);
        }
      };
      host.append(r);
    }
  };
  const load = async () => {
    try {
      all = await api.variables(global.checked);
      render();
    } catch (e) {
      host.innerHTML = "";
      host.append(el("p", { class: "danger", text: String(e) }));
    }
  };
  global.onchange = () => void load();
  search.oninput = render;
  await load();
  modal({
    title: "Variabel server",
    wide: true,
    body: el("div", {}, [
      el("div", { class: "toolbar" }, [
        el("label", { class: "check" }, [global, el("span", { text: "GLOBAL (bukan session)" })]),
        search,
      ]),
      host,
    ]),
    buttons: [{ label: "Tutup" }],
  });
}
