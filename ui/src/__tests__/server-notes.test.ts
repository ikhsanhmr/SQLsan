import { describe, expect, it } from "vitest";

import { SERVER_NOTES } from "../server-notes";

describe("catatan perbedaan server di dalam aplikasi (P2-11)", () => {
  it("menjelaskan NULL senyap pada JSON MariaDB", () => {
    const json = SERVER_NOTES.find((n) => /JSON/.test(n.title));
    expect(json).toBeTruthy();
    expect(json!.body).toContain("MariaDB");
    expect(json!.body).toContain("MySQL 8");
    expect(json!.body.toLowerCase()).toContain("not proof");
  });

  it("menjelaskan tanggal nol", () => {
    const zero = SERVER_NOTES.find((n) => /0000-00-00/.test(n.title));
    expect(zero).toBeTruthy();
    expect(zero!.body).toContain("NO_ZERO_DATE");
  });
});
