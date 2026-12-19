import { beforeEach, describe, expect, it } from "vitest";

import { ensureEditorTab, SqlEditor } from "../editor";

describe("tab editor saat start", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("ensureEditorTab membuat satu tab dan memasang CodeMirror", () => {
    const editor = new SqlEditor();
    document.body.append(editor.root);
    expect(editor.tabsList().length).toBe(0);
    ensureEditorTab(editor);
    expect(editor.tabsList().length).toBe(1);
    expect(document.querySelector(".cm-editor")).not.toBeNull();
  });

  it("ensureEditorTab tidak menambah tab kalau sudah ada", () => {
    const editor = new SqlEditor();
    document.body.append(editor.root);
    ensureEditorTab(editor);
    ensureEditorTab(editor);
    expect(editor.tabsList().length).toBe(1);
  });

  it("editor bisa menerima teks setelah tab dibuat", () => {
    const editor = new SqlEditor();
    document.body.append(editor.root);
    ensureEditorTab(editor);
    editor.setSql("SELECT 1;");
    expect(editor.activeSql()).toContain("SELECT 1;");
  });
});

describe("tab yang ditutup", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("memanggil onTabClosed dengan id tab yang ditutup", () => {
    const editor = new SqlEditor();
    document.body.append(editor.root);
    ensureEditorTab(editor);
    const id = editor.activeTab()!.id;
    const ditutup: string[] = [];
    editor.onTabClosed = (tabId) => ditutup.push(tabId);
    editor.closeTab(id);
    expect(ditutup).toEqual([id]);
  });

  it("tab yang masih kotor tidak melepas koneksinya sebelum dikonfirmasi", () => {
    const editor = new SqlEditor();
    document.body.append(editor.root);
    ensureEditorTab(editor);
    editor.setSql("SELECT 1;");
    const id = editor.activeTab()!.id;
    const ditutup: string[] = [];
    editor.onTabClosed = (tabId) => ditutup.push(tabId);
    editor.onCloseDirtyTab = () => Promise.resolve(false);
    editor.closeTab(id);
    expect(ditutup).toEqual([]);
  });
});
