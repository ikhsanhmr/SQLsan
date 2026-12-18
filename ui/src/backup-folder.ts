// Folder tujuan backup terjadwal: hasil dialog folder, atau nilai lama kalau
// dialog dibatalkan. Pembatalan tidak boleh mengosongkan folder yang sudah ada.
export function applyPickedFolder(current: string, picked: string | null | undefined): string {
  if (typeof picked !== "string") return current;
  const trimmed = picked.trim();
  if (!trimmed) return current;
  return trimmed;
}
