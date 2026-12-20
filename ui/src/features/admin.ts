// Manajemen user, process list, dan variabel server.
import { api } from "../api";
import { confirmDialog, describeError, el, errorModal, modal, promptDialog, toast } from "../dialogs";

export async function usersDialog() {
  const list = el("div", { class: "rows" });
  const grants = el("pre", { class: "code" });
  grants.textContent = "Select a user to see grants.";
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
            grants.textContent = describeError(e);
          }
        };
        // Hapus user dan ubah hak akses: keduanya menampilkan SQL lebih dulu.
        const priv = el("button", { class: "icon", text: "🔑", title: "Change privileges" });
        priv.onclick = (ev) => {
          ev.stopPropagation();
          void privilegeDialog(u.user, u.host, () => void load());
        };
        const drop = el("button", { class: "icon", text: "🗑", title: "Drop user" });
        drop.onclick = async (ev) => {
          ev.stopPropagation();
          const sql = await api.dropUserPreview(u.user, u.host);
          if (!(await confirmDialog("Drop user", sql, true, "Drop user"))) return;
          try {
            await api.dropUser(u.user, u.host);
            toast(`User ${u.user}@${u.host} dropped.`);
            void load();
          } catch (e) {
            errorModal("Failed to drop user", e);
          }
        };
        r.append(priv, drop);
        list.append(r);
      }
    } catch (e) {
      list.append(el("p", { class: "danger", text: describeError(e) }));
    }
  };
  void load();
  const newUser = async () => {
    const name = await promptDialog("New user", "User name", "");
    if (!name) return;
    const host = (await promptDialog("New user", "Host (e.g. % or localhost)", "%")) ?? "%";
    const pw = await promptDialog("New user", "Password", "");
    if (pw === null) return;
    // SQL disusun backend (quote_string), bukan di UI: password berisi backslash
    // atau tanda kutip tidak boleh merusak pernyataan.
    let sql = "";
    try {
      // pratinjau tidak memerlukan sandi: sandi hanya dikirim saat Confirm
      sql = await api.previewCreateUser(name, host, null);
    } catch (e) {
      errorModal("Failed to prepare the statement", e);
      return;
    }
    if (!(await confirmDialog("Run this statement", sql, false, "Run statement"))) return;
    try {
      await api.createUser(name, host, pw, null);
      toast("User created.");
      void load();
    } catch (e) {
      errorModal("Failed to create user", e);
    }
  };
  modal({
    title: "Users & privileges",
    wide: true,
    body: el("div", { class: "split" }, [list, grants]),
    buttons: [
      { label: "Close" },
      // Rantai kotak isian dan konfirmasi tampil DI ATAS dialog ini; tanpa
      // keepOpen, menutup kotak terakhir (termasuk saat dibatalkan) ikut
      // menutup dialog privileges.
      { label: "＋ New user", keepOpen: true, onClick: newUser },
    ],
  });
}

/// Ubah hak akses satu user pada satu database. SQL-nya ditampilkan lebih dulu;
/// tidak ada jalur yang mencabut atau memberi hak tanpa pratinjau.
async function privilegeDialog(user: string, host: string, setelah: () => void) {
  const cakupan = el("select", { "aria-label": "Scope" }) as HTMLSelectElement;
  cakupan.append(
    el("option", { value: "database", text: "This database (db.*)" }) as HTMLOptionElement,
    el("option", { value: "table", text: "One table (db.table)" }) as HTMLOptionElement,
    el("option", { value: "global", text: "Entire server (*.*)" }) as HTMLOptionElement,
  );
  const database = el("input", { type: "text", placeholder: "database" }) as HTMLInputElement;
  const tabel = el("input", { type: "text", placeholder: "table" }) as HTMLInputElement;
  const syncCakupan = () => {
    const v = cakupan.value;
    database.disabled = v === "global";
    tabel.disabled = v !== "table";
  };
  cakupan.onchange = syncCakupan;
  syncCakupan();
  const daftar = await api.privileges();
  const pilih = (judul: string) => {
    const sel = el("select", { multiple: "multiple", size: "8", "aria-label": judul }) as HTMLSelectElement;
    for (const p of daftar) sel.append(el("option", { value: p, text: p }) as HTMLOptionElement);
    return sel;
  };
  const beri = pilih("Privileges to grant");
  const cabut = pilih("Privileges to revoke");
  const pilihan = (sel: HTMLSelectElement) =>
    [...sel.selectedOptions].map((o) => o.value);

  // Flag untuk tombol yang hanya tetap terbuka kalau aksinya gagal.
  let selesai = false;
  modal({
    title: `Privileges · ${user}@${host}`,
    body: el("div", { class: "form" }, [
      el("label", { class: "field" }, [el("span", { text: "Scope" }), cakupan]),
      el("label", { class: "field" }, [el("span", { text: "Database" }), database]),
      el("label", { class: "field" }, [el("span", { text: "Table" }), tabel]),
      el("label", { class: "field" }, [el("span", { text: "Grant" }), beri]),
      el("label", { class: "field" }, [el("span", { text: "Revoke" }), cabut]),
      el("p", { class: "hint", text: "The GRANT/REVOKE statements are shown before anything runs." }),
    ]),
    buttons: [
      { label: "Close" },
      {
        label: "Review SQL",
        primary: true,
        // Dialog tetap terbuka: tombol ini mengisi hasil di dalam dialog.
        keepOpen: () => !selesai,
        onClick: async () => {
          const scope = cakupan.value as "global" | "database" | "table";
          const db = database.value.trim();
          const tb = tabel.value.trim();
          if (scope !== "global" && !db) {
            toast("Enter the database first.", "err");
            return;
          }
          if (scope === "table" && !tb) {
            toast("Enter the table name first.", "err");
            return;
          }
          let sql = "";
          try {
            sql = await api.privilegePreview(user, host, scope, db, tb, pilihan(beri), pilihan(cabut));
          } catch (e) {
            errorModal("Failed to prepare the statements", e);
            return;
          }
          if (!(await confirmDialog("Run these statements", sql, true, "Run statements"))) return;
          try {
            await api.applyPrivileges(sql);
            toast("Privileges updated.");
            setelah();
          } catch (e) {
            errorModal("Failed to change privileges", e);
          }
          selesai = true;
          return;
            },
    },
    ],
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
        {
          const kill = el("button", { class: "icon", text: "⛔", title: "KILL this connection" });
          kill.onclick = async () => {
            if (!(await confirmDialog("Kill process", `KILL ${p.id} (${p.user})?`, true, "Kill process"))) return;
            try {
              await api.killProcess(p.id);
              toast(`Process ${p.id} killed.`);
              void load();
            } catch (e) {
              errorModal("Failed to kill process", e);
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
    buttons: [
      { label: "Close" },
      // Reload mengisi ulang daftar di dalam dialog; dulu tombol ini menutup
      // dialognya sendiri sehingga daftar tidak pernah terlihat diperbarui.
      { label: "Reload", keepOpen: true, onClick: () => void load() },
    ],
  });
}

export async function variablesDialog() {
  const global = el("input", { type: "checkbox" }) as HTMLInputElement;
  const search = el("input", { type: "search", placeholder: "search variables…" }) as HTMLInputElement;
  const host = el("div", { class: "rows" });
  let all: { name: string; value: string }[] = [];
  const render = () => {
    host.innerHTML = "";
    const q = search.value.toLowerCase();
    for (const v of all.filter((x) => x.name.includes(q)).slice(0, 400)) {
      const r = el("div", { class: "drow" });
      r.append(el("span", { class: "mono", text: v.name }), el("span", { class: "mono", text: v.value }));
      r.onclick = async () => {
        const val = await promptDialog(`Change ${v.name}`, "New value", v.value);
        if (val === null) return;
        try {
          await api.setVariable(v.name, val, global.checked);
          toast(`${v.name} updated.`);
          await load();
        } catch (e) {
          errorModal("Failed to change variable", e);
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
    title: "Server variables",
    wide: true,
    body: el("div", {}, [
      el("div", { class: "toolbar" }, [
        el("label", { class: "check" }, [global, el("span", { text: "GLOBAL (not session)" })]),
        search,
      ]),
      host,
    ]),
    buttons: [{ label: "Close" }],
  });
}
