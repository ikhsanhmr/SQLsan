import { describe, expect, it } from "vitest";

import { applyPickedFolder } from "../backup-folder";

describe("folder tujuan backup", () => {
  it("memakai folder hasil dialog", () => {
    expect(applyPickedFolder("C:\\lama", "C:\\dump")).toBe("C:\\dump");
  });

  it("dialog dibatalkan: folder lama tidak berubah", () => {
    expect(applyPickedFolder("C:\\lama", null)).toBe("C:\\lama");
    expect(applyPickedFolder("C:\\lama", undefined)).toBe("C:\\lama");
  });

  it("string kosong tidak pernah menggantikan folder lama", () => {
    expect(applyPickedFolder("C:\\lama", "")).toBe("C:\\lama");
    expect(applyPickedFolder("C:\\lama", "   ")).toBe("C:\\lama");
  });
});
