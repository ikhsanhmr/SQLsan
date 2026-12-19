// Klasifikasi galat: pesan asli tetap ditampilkan, ditambah saran langkah
// berikutnya dan tombol aksi (buka pengaturan koneksi / salin pesan).
export type ErrorKind =
  | "auth"
  | "connection"
  | "connection-lost"
  | "unknown-db"
  | "missing-table"
  | "syntax"
  | "read-only"
  | "constraint"
  | "other";

export type ErrorExplanation = {
  /** Pesan yang dibaca pengguna; untuk galat protokol, sudah diterjemahkan. */
  message: string;
  /** Teks mentah dari server/backend, untuk bagian detail dan log. */
  raw: string;
  /** Satu langkah berikutnya yang bisa dikerjakan pengguna. */
  suggestion: string;
  kind: ErrorKind;
  /** Galat ini bisa diperbaiki lewat pengaturan koneksi. */
  settings: boolean;
};

type Rule = {
  re: RegExp;
  kind: ErrorKind;
  suggestion: string;
  settings?: boolean;
};

// Urutan penting: pola yang paling khas lebih dulu.
const RULES: Rule[] = [
  { re: /\b2003\b|can'?t connect|could not connect|connection refused/i, kind: "connection", settings: true, suggestion: "The server is not reachable. Check the host, port, VPN or firewall, and that MySQL is running, then reconnect." },
  { re: /\b2002\b|server has gone away|gone away|\b2006\b|\b2013\b|lost connection|connection reset|broken pipe|not connected/i, kind: "connection-lost", settings: true, suggestion: "The session was dropped. Reconnect to the server; SQLsan retries the query once automatically." },
  // Kabel putus atau server memutus socket: sqlx melaporkan EOF dari TLS atau
  // jumlah byte yang kurang, tanpa kode galat MySQL. Tanpa pola ini pesannya
  // jatuh ke "other", saran langkah berikutnya kosong, dan sambung-ulang
  // otomatis (withReconnect) tidak pernah jalan.
  { re: /peer closed connection|close_notify|unexpected eof|unexpected end of (file|stream)|got 0 bytes|connection closed/i, kind: "connection-lost", settings: true, suggestion: "The server closed the connection. SQLsan reconnects and retries the query once; if it fails again, reconnect from the connection list." },
  // Galat protokol MySQL: pengguna tidak bisa berbuat apa pun dengan "expected to
  // read 826 bytes, got 46 bytes at EOF", jadi kalimatnya diterjemahkan dan teks
  // aslinya tetap disimpan untuk detail.
  { re: /expected to read .* (at eof|bytes)|got \d+ bytes at eof/i, kind: "connection-lost", settings: true, suggestion: "The connection stopped in the middle of a reply from the server, so the result was incomplete. SQLsan reconnects and retries the query once; if it happens again, check the network, VPN or proxy between you and the server." },
  { re: /packets? out of order|malformed packet|protocol error|unexpected packet/i, kind: "connection-lost", settings: true, suggestion: "The reply from the server was not a valid MySQL reply, which usually means a proxy, VPN or load balancer is rewriting traffic. SQLsan reconnects and retries once; if it repeats, connect directly without the proxy." },

  // MySQL 8 memakai caching_sha2_password sebagai plugin bawaan. Kalau jalur
  // amannya tidak bisa diselesaikan, pesannya harus menyebut dua jalan keluar
  // yang bisa ditempuh pengguna, dan tombol pengaturan koneksi ikut muncul.
  { re: /secure login|caching_sha2|mysql_native_password/i, kind: "auth", settings: true, suggestion: "The server asked for a secure login that could not be completed on this connection. Turn on SSL in the connection settings, or ask the database administrator for a user with the mysql_native_password plugin." },
  // TLS/rustls: pesan aslinya bisa memuat URL dokumentasi pustaka dan istilah
  // protokol ("peer sent no certificates", "invalid peer certificate"), dan
  // tanpa pola ini galatnya jatuh ke "other": tidak ada tombol Reconnect dan
  // tidak ada tombol pengaturan koneksi, padahal jalan keluarnya ada di sana.
  { re: /tls|ssl|certificate|handshake|rustls|self[- ]signed/i, kind: "connection-lost", settings: true, suggestion: "The secure connection could not be set up. Check the SSL mode and the certificate files in the connection settings, then reconnect." },
  { re: /\b1045\b|access denied for user/i, kind: "auth", settings: true, suggestion: "Access denied: the user name, password, or host is wrong. Check them in the connection settings and reconnect." },
  { re: /\b1130\b|is not allowed to connect/i, kind: "auth", settings: true, suggestion: "The server does not allow this host. Grant access for this host or connect from an allowed one." },
  { re: /\b1044\b|access denied for database/i, kind: "auth", settings: true, suggestion: "The user has no rights on that database. Pick another database or grant the privilege." },
  { re: /\b1049\b|unknown database/i, kind: "unknown-db", suggestion: "That database does not exist. Reload the database list and pick an existing one." },
  { re: /\b1146\b|doesn'?t exist|does not exist/i, kind: "missing-table", suggestion: "The table or view does not exist. Reload the object tree, or check the selected database." },
  { re: /\b1064\b|syntax error/i, kind: "syntax", suggestion: "The statement has a syntax error. Check the highlighted part, then run Format SQL." },
  { re: /\b1062\b|duplicate entry/i, kind: "constraint", suggestion: "A unique key already has that value. Change the value or update the existing row." },
  { re: /\b1451\b|\b1452\b|foreign key constraint/i, kind: "constraint", suggestion: "A foreign key blocks this change. Check the referenced rows before trying again." },
  { re: /\b1213\b|deadlock/i, kind: "constraint", suggestion: "The statement lost a deadlock. Run it again; if it repeats, shorten the transaction." },
  { re: /read[- ]only/i, kind: "read-only", settings: true, suggestion: "This connection is read-only. Change it in the connection settings and reconnect to write." },
];

export function rawErrorText(err: unknown): string {
  if (err === null || err === undefined) return "Unknown error.";
  if (err instanceof Error) return err.message || err.name || "Unknown error.";
  if (typeof err === "string") return err.replace(/^Error:\s*/, "");
  if (typeof err === "object") {
    const obj = err as Record<string, unknown>;
    for (const key of ["message", "error", "detail", "reason"]) {
      const value = obj[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

/// Pesan yang layak dibaca pengguna: tanpa URL dokumentasi pustaka dan tanpa
/// awalan teknis "connection failed:". Pesan mentah tetap dipakai untuk log
/// (rawErrorText), jadi tidak ada informasi yang hilang untuk penelusuran.
export function cleanMessage(raw: string): string {
  let out = raw.replace(/https?:\/\/\S+/gi, "");
  // Kalimat protokol diganti kalimat manusia; teks aslinya tetap ada di `raw`
  // dan di bagian detail dialog, jadi penelusuran tidak kehilangan apa pun.
  out = out.replace(
    /expected to read \d+ bytes,? got \d+ bytes at eof/i,
    "the server stopped sending in the middle of a reply",
  );
  out = out.replace(/packets? out of order/i, "the server sent a reply out of order");
  out = out.replace(/^connection failed:\s*/i, "");
  out = out.replace(/\s+([:,;.])/g, "$1");
  out = out.replace(/\s{2,}/g, " ");
  out = out.replace(/[\s:,-]+$/, "");
  return out.trim() === "" ? raw.trim() : out.trim();
}

export function explainError(err: unknown): ErrorExplanation {
  const raw = rawErrorText(err);
  const message = cleanMessage(raw);
  for (const rule of RULES) {
    if (rule.re.test(raw)) {
      return {
        message,
        raw,
        suggestion: rule.suggestion,
        kind: rule.kind,
        settings: rule.settings === true,
      };
    }
  }
  // Galat yang tidak cocok pola mana pun tetap mendapat satu langkah berikutnya.
  // Kalimat ini sengaja tidak menyebut sebab: sebabnya belum diketahui, dan
  // menebak sebab (mis. "jaringan putus") mengarahkan pengguna ke tempat yang
  // salah. Pesan server tetap ada di bagian detail.
  return {
    message,
    raw,
    suggestion: "That did not finish. Read the details below, fix what they name, then try again.",
    kind: "other",
    settings: false,
  };
}

/** Koneksi putus di tengah kueri: satu kali sambung ulang lalu ulangi kueri. */
export function isConnectionLost(err: unknown): boolean {
  const kind = explainError(err).kind;
  return kind === "connection-lost" || kind === "connection";
}

let settingsHandler: (() => void) | null = null;

/** main.ts mendaftarkan pembuka dialog koneksi; dialog galat memakainya. */
export function setConnectionSettingsHandler(fn: (() => void) | null): void {
  settingsHandler = fn;
}

export function hasConnectionSettingsHandler(): boolean {
  return settingsHandler !== null;
}

let logHandler: (() => void) | null = null;

/** main.ts mendaftarkan pembuka log sesi; dialog galat memakainya. */
export function setSessionLogHandler(fn: (() => void) | null): void {
  logHandler = fn;
}

export function hasSessionLogHandler(): boolean {
  return logHandler !== null;
}

export function openSessionLog(): boolean {
  if (!logHandler) return false;
  logHandler();
  return true;
}

export function openConnectionSettings(): boolean {
  if (!settingsHandler) return false;
  settingsHandler();
  return true;
}
