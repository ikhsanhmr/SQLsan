// Sinkronisasi kombo Read-Only di bilah hasil dengan setelan koneksi.
// Dipisah dari main.ts supaya bisa diuji sebagai perilaku, bukan sebagai teks sumber.
export type ReadOnlyState = { readOnly: boolean; editAllowed: boolean };

export const READ_ONLY_TITLE =
  "This connection is read-only; editing is disabled in the connection settings.";
export const EDITABLE_TITLE = "Allow row editing? (a primary key is required)";

/** Samakan isi kombo dan status edit grid dengan keadaan koneksi saat ini. */
export function applyReadOnlyCombo(
  combo: HTMLSelectElement,
  st: ReadOnlyState,
  setEditable: (editable: boolean) => void,
): void {
  const editOption = combo.querySelector<HTMLOptionElement>('option[value="edit"]');
  // koneksi read-only tidak boleh "dibuat editable" dari toolbar
  if (editOption) editOption.disabled = st.readOnly;
  combo.value = st.readOnly || !st.editAllowed ? "readonly" : "edit";
  combo.title = st.readOnly ? READ_ONLY_TITLE : EDITABLE_TITLE;
  setEditable(!st.readOnly && st.editAllowed);
}

/** Nilai editAllowed yang dipilih pengguna lewat kombo. */
export function editAllowedFromCombo(value: string): boolean {
  return value === "edit";
}
