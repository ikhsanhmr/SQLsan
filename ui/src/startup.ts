// Keputusan saat SQLsan dibuka dengan argumen baris perintah (mis. dari Larasan).
// Dipisah dari main.ts supaya bisa diuji tanpa DOM.
import type { StartupRequest } from "./api";

export type StartupPlan =
  | { kind: "none" }
  | { kind: "connect" }
  | { kind: "prefill"; host: string; port: number; user: string; database: string };

export function planStartup(req: StartupRequest | null): StartupPlan {
  if (!req) return { kind: "none" };
  if (req.has_password) return { kind: "connect" };
  // tanpa sandi: jangan gagal, isi dialog koneksi dengan nilai yang dikirim
  return {
    kind: "prefill",
    host: req.host,
    port: req.port,
    user: req.user,
    database: req.database ?? "",
  };
}
