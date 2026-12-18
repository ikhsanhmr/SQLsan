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
    buttons: [{ label: "Close" }, { label: "＋ New user", onClick: newUser }],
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
    buttons: [{ label: "Close" }, { label: "Reload", onClick: () => void load() }],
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
