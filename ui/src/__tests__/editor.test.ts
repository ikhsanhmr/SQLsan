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
