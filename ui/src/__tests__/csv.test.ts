// Uji impor CSV: baris kosong bukan catatan. Angka "N data row(s)" harus sama
// dengan jumlah edit yang benar-benar dikirim ke backend, dan laporan server
// yang mustahil (lebih banyak baris terpengaruh daripada yang dikirim) harus
// tampil apa adanya.
import { beforeEach, describe, expect, it, vi } from "vitest";

const applyEdit = vi.fn(async (_edit: unknown) => 1);
let applyBatchResult = { statements: [] as string[], affected: 0 };
const applyBatch = vi.fn(async (edits: unknown[]) => ({ ...applyBatchResult, affected: applyBatchResult.affected || edits.length }));
vi.mock("../api", () => ({
  api: {
    columns: async () => [],
    applyEdit: (edit: unknown) => applyEdit(edit),
    applyBatch: (edits: unknown[]) => applyBatch(edits),
  },
}));

import { parseCsv } from "../csv";
import { importCsvDialog } from "../features/csv-import";
import type { DatabaseInfo } from "../api";

/** Baris data = semua baris setelah baris nama kolom. */
const dataRows = (text: string) => parseCsv(text).slice(1);

describe("parseCsv: baris kosong bukan catatan", () => {
  it("baris kosong di tengah tidak dihitung", () => {
    const rows = dataRows("id,nama,kota\n1,a,aceh\n\n2,b,aceh\n");
    expect(rows.map((r) => r[0])).toEqual(["1", "2"]);
  });

  it("baris kosong di akhir tidak dihitung", () => {
    expect(dataRows("id,nama,kota\n1,a,aceh\n2,b,aceh\n\n\n").length).toBe(2);
  });

  it("baris yang hanya berisi spasi atau tab tidak dihitung", () => {
    const rows = dataRows("id,nama\n1,a\n   \n\t\n2,b\n");
    expect(rows.map((r) => r[0])).toEqual(["1", "2"]);
  });

  it("baris kosong ber-CRLF juga tidak dihitung", () => {
    expect(dataRows("id,nama\r\n1,a\r\n\r\n2,b\r\n").length).toBe(2);
  });

  it("berkas normal sebagai pembanding: semua baris terbaca", () => {
    expect(dataRows("id,nama\n1,a\n2,b\n").map((r) => r[1])).toEqual(["a", "b"]);
  });

  it("berkas yang hanya berisi baris kosong tidak menghasilkan catatan", () => {
    expect(parseCsv("\n \n\t\n\r\n")).toEqual([]);
  });

  it("baris pemisah tetap catatan: pengguna menulis kolom kosong", () => {
    expect(parseCsv("a,b\n,\n")).toEqual([
      ["a", "b"],
      ["", ""],
    ]);
  });

  it('nilai kosong bertanda kutip ("" ) tetap catatan', () => {
    expect(parseCsv('a,b\n""\n').length).toBe(2);
  });

  it("CSV satu kolom: baris kosong di tengah adalah data, di akhir dibuang", () => {
    // Satu kolom berarti baris kosong adalah nilai kosong yang disengaja:
    // NULL kalau "Empty field means NULL" menyala, string kosong kalau tidak.
    expect(parseCsv("v\n1\n\n2\n")).toEqual([["v"], ["1"], [""], ["2"]]);
    expect(parseCsv("v\n1\n\n2\n\n\n")).toEqual([["v"], ["1"], [""], ["2"]]);
    expect(parseCsv('v\n1\n""\n2\n').length).toBe(4);
  });
});

type Sent = { values: [string, { t: string; v?: unknown }][] }[];

function summaryText(): string {
  const p = [...document.querySelectorAll("p.hint")].find((n) =>
    /data row\(s\)|no data rows|file is empty/.test(n.textContent ?? ""),
  );
  return p?.textContent ?? "";
}

function toastText(): string {
  return [...document.querySelectorAll(".toast")].map((n) => n.textContent).join(" | ");
}

async function openWith(text: string, opts: { header?: boolean } = {}) {
  document.body.innerHTML = "";
  importCsvDialog([{ name: "app_db" } as unknown as DatabaseInfo], "app_db", "t");
  if (opts.header === false) {
    const box = document.querySelector("#csv-header") as HTMLInputElement;
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 10));
  }
  const input = document.querySelector('input[aria-label="CSV file"]') as HTMLInputElement;
  const file = new File([text], "data.csv", { type: "text/csv" });
  // jsdom belum tentu punya Blob.arrayBuffer(); dialog hanya butuh byte UTF-8.
  Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode(text).buffer });
  Object.defineProperty(input, "files", { value: [file] });
  input.dispatchEvent(new Event("change"));
  await new Promise((r) => setTimeout(r, 20));
}

async function clickImport() {
  const btn = [...document.querySelectorAll<HTMLButtonElement>(".modal-foot button")].find(
    (b) => b.textContent === "Import",
  );
  expect(btn).toBeTruthy();
  btn!.click();
  await new Promise((r) => setTimeout(r, 20));
}

const sent = (): Sent => (applyBatch.mock.calls[0]?.[0] as unknown as Sent) ?? [];

describe("dialog impor: yang dilaporkan = yang dikirim", () => {
  beforeEach(() => {
    applyBatch.mockClear();
    applyEdit.mockClear();
    applyBatchResult = { statements: [], affected: 0 };
  });

  it("baris kosong di tengah: 2 catatan di berkas, 2 edit dikirim", async () => {
    await openWith("id,nama,kota\n1,a,aceh\n\n2,b,aceh\n");
    expect(summaryText()).toContain("2 data row(s) in the file");
    await clickImport();
    expect(applyBatch).toHaveBeenCalledTimes(1);
    expect(sent().length).toBe(2);
    expect(sent().map((e) => e.values[0][1].v)).toEqual(["1", "2"]);
  });

  it("baris kosong di akhir: 2 edit dikirim", async () => {
    await openWith("id,nama,kota\n1,a,aceh\n2,b,aceh\n\n\n");
    await clickImport();
    expect(sent().length).toBe(2);
  });

  it("baris hanya spasi: 2 edit dikirim", async () => {
    await openWith("id,nama\n1,a\n   \n\t\n2,b\n");
    expect(summaryText()).toContain("2 data row(s) in the file");
    await clickImport();
    expect(sent().map((e) => e.values[0][1].v)).toEqual(["1", "2"]);
  });

  it("berkas normal: 2 edit dikirim dan laporan server dipakai", async () => {
    await openWith("id,nama\n1,a\n2,b\n");
    await clickImport();
    expect(sent().length).toBe(2);
    expect(toastText()).toContain("2 row(s) imported in one transaction.");
  });

  it("berkas yang hanya berisi baris kosong: dikatakan apa adanya, impor tidak jalan", async () => {
    await openWith("\n   \n\t\n");
    expect(summaryText()).toContain("no data rows");
    await clickImport();
    expect(applyBatch).not.toHaveBeenCalled();
    expect(toastText()).toContain("This file has no data rows to import.");
  });

  it("berkas hanya berisi baris nama kolom: tidak menawarkan impor 0 baris", async () => {
    await openWith("id,nama\n");
    expect(summaryText()).toContain("only the column-name row");
    await clickImport();
    expect(applyBatch).not.toHaveBeenCalled();
    expect(toastText()).toContain("no data rows");
  });

  it("server melaporkan lebih banyak baris daripada yang dikirim: dilaporkan apa adanya", async () => {
    applyBatchResult = { statements: [], affected: 3 };
    await openWith("id,nama\n1,a\n2,b\n");
    await clickImport();
    expect(sent().length).toBe(2);
    expect(toastText()).toContain("The server reported 3 affected rows for the 2 row(s) sent.");
  });

  // --- Pengunci perilaku: jumlah baris nyata, bukan bentuk array ---
  it("CSV satu kolom dengan baris kosong di tengah: pratinjau 3 baris, 3 edit terkirim", async () => {
    await openWith("nama\nx\n\ny\n");
    expect(summaryText()).toContain("3 data row(s) in the file");
    await clickImport();
    expect(applyBatch).toHaveBeenCalledTimes(1);
    expect(sent().length).toBe(3);
    // Baris tengah berisi nilai kosong -> NULL karena kotak NULL menyala.
    expect(sent().map((e) => e.values[0][1].t)).toEqual(["text", "null", "text"]);
    expect(sent().map((e) => e.values[0][1].v)).toEqual(["x", undefined, "y"]);
    expect(toastText()).toContain("3 row(s) imported in one transaction.");
  });

  it("CSV satu kolom tanpa header: baris kosong di tengah tetap 1 dari 3 baris", async () => {
    await openWith("x\n\ny\n", { header: false });
    expect(summaryText()).toContain("3 data row(s) in the file");
    await clickImport();
    expect(sent().length).toBe(3);
    expect(sent().map((e) => e.values[0][1].t)).toEqual(["text", "null", "text"]);
  });

  it("CSV satu kolom dengan NULL dimatikan: baris kosong menjadi string kosong", async () => {
    await openWith("nama\nx\n\ny\n");
    const nullBox = document.querySelector("#csv-null") as HTMLInputElement;
    nullBox.checked = false;
    nullBox.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 10));
    await clickImport();
    expect(sent().length).toBe(3);
    expect(sent().map((e) => e.values[0][1].t)).toEqual(["text", "text", "text"]);
    expect(sent().map((e) => e.values[0][1].v)).toEqual(["x", "", "y"]);
  });

  it("CSV dua kolom dengan baris kosong di tengah: 2 baris, 2 edit (bukan baris NULL palsu)", async () => {
    await openWith("id,nama\n1,a\n\n2,b\n");
    expect(summaryText()).toContain("2 data row(s) in the file");
    await clickImport();
    expect(sent().length).toBe(2);
    expect(sent().map((e) => e.values[0][1].v)).toEqual(["1", "2"]);
  });

  it("berkas hanya header: 0 baris data, tidak ada edit, pesan jujur", async () => {
    await openWith("id,nama\n");
    expect(summaryText()).toContain("only the column-name row");
    await clickImport();
    expect(applyBatch).not.toHaveBeenCalled();
    expect(toastText()).toContain("This file has no data rows to import.");
  });
});
