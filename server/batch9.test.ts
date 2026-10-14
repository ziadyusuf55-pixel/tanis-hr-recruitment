/**
 * Batch 9 — client-first picker and AUX day by day (unit tests; real-DB tests are in integration/).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildClientCampaignOptions, clientForPickerValue, clientIdFromValue, isNewClientValue } from "../shared/clientPicker";
import { buildDailyAux, eachDateKey } from "./auxDaily";

const clients = [
  { id: 1, name: "Apello", isActive: true, positionBased: false },
  { id: 2, name: "Quantum", isActive: true, positionBased: true },
  { id: 3, name: "Canada Appointment Setting", isActive: true, positionBased: true }, // just added, no campaign
  { id: 4, name: "Old Client", isActive: false, positionBased: false },
];
const campaigns = [
  { id: 10, name: "Solar", clientId: 1 },
  { id: 11, name: "Home Warranty", clientId: 1 },
  { id: 20, name: "Quantum", clientId: 2 },
  { id: 40, name: "Old Campaign", clientId: 4 },
  { id: 50, name: "Loose Campaign", clientId: null },
];

describe("client / campaign picker", () => {
  const flat = (v?: string) => buildClientCampaignOptions(clients, campaigns, v).flatMap(g => g.options.map(o => ({ ...o, group: g.label })));

  it("names the client first, so Apello shows as Apello, not as its campaigns", () => {
    const o = flat();
    expect(o.filter(x => x.clientId === 1).map(x => x.label)).toEqual(["Apello · Solar", "Apello · Home Warranty"]);
    expect(o.find(x => x.value === "20")!.label).toBe("Quantum");
  });

  it("a client with no campaign yet (the new Canada client) is listed and pickable", () => {
    const canada = flat().find(x => x.clientId === 3)!;
    expect(canada).toMatchObject({ value: "client:3", label: "Canada Appointment Setting", positionBased: true });
    expect(isNewClientValue(canada.value)).toBe(true);
    expect(clientIdFromValue(canada.value)).toBe(3);
  });

  it("hides inactive clients unless the agent being edited is already on one", () => {
    expect(flat().some(x => x.clientId === 4)).toBe(false);
    expect(flat("40").some(x => x.value === "40")).toBe(true);
  });

  it("keeps campaigns without a client in their own group", () => {
    expect(flat().find(x => x.value === "50")).toMatchObject({ group: "Campaigns without a client", label: "Loose Campaign" });
  });

  it("a single campaign named like its client shows just the client name", () => {
    const o = buildClientCampaignOptions([{ id: 7, name: "Acme", positionBased: false }], [{ id: 70, name: "acme", clientId: 7 }]);
    expect(o[0]!.options[0]!.label).toBe("Acme");
  });

  it("works out the client behind either kind of value", () => {
    expect(clientForPickerValue("10", clients, campaigns)?.name).toBe("Apello");
    expect(clientForPickerValue("client:3", clients, campaigns)?.name).toBe("Canada Appointment Setting");
    expect(clientForPickerValue("50", clients, campaigns)).toBeNull();
    expect(clientForPickerValue("", clients, campaigns)).toBeNull();
  });

  it("is the picker used in Add Agent, Edit Agent and Training → Transfer", () => {
    const read = (p: string) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf8");
    for (const f of ["client/src/pages/Operations.tsx", "client/src/pages/Training.tsx"]) {
      const src = read(f);
      expect(src).toContain("<ClientCampaignSelect");
      expect(src).toContain("resolveCampaignId(");
    }
    expect((read("client/src/pages/Operations.tsx").match(/<ClientCampaignSelect/g) ?? []).length).toBe(2);
  });
});

// ─── AUX day by day ───────────────────────────────────────────────────────────
const H = 3600000, M = 60000;
// A fake "US-Eastern day" key: UTC−4 for the test.
const etKey = (ms: number) => new Date(ms - 4 * H).toISOString().slice(0, 10);
const at = (date: string, hh: number, mm = 0) => Date.parse(`${date}T00:00:00Z`) + 4 * H + hh * H + mm * M; // ET wall time → ms

describe("AUX day by day", () => {
  it("lists every day of the range, even quiet ones", () => {
    expect(eachDateKey("2026-10-30", "2026-11-02")).toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
    const rows = buildDailyAux({ from: "2026-10-01", to: "2026-10-31", shifts: [], aux: [], now: 0, openCapMs: 9 * H, dateKey: etKey });
    expect(rows).toHaveLength(31);
    expect(rows.every(r => r.sessions === 0 && r.productivityPct === null)).toBe(true);
  });

  it("splits shift, break, lunch and other AUX per day and computes working time and productivity", () => {
    const d1 = "2026-10-05", d2 = "2026-10-06";
    const rows = buildDailyAux({
      from: d1, to: d2, now: at(d2, 23), openCapMs: 9 * H, dateKey: etKey,
      shifts: [{ clockIn: at(d1, 9), clockOut: at(d1, 17) }, { clockIn: at(d2, 9), clockOut: at(d2, 13) }, { clockIn: at(d2, 14), clockOut: at(d2, 18) }],
      aux: [
        { auxType: "break", startTime: at(d1, 11), endTime: at(d1, 11, 15), durationMs: null },
        { auxType: "lunch", startTime: at(d1, 13), endTime: at(d1, 14), durationMs: 60 * M },
        { auxType: "meeting", startTime: at(d1, 15), endTime: at(d1, 15, 30), durationMs: 30 * M },
        { auxType: "break", startTime: at(d2, 10), endTime: at(d2, 10, 10), durationMs: 10 * M },
      ],
    });
    const [a, b] = rows;
    expect(a).toMatchObject({ date: d1, sessions: 1, shiftMinutes: 480, totalAuxMinutes: 105, workedMinutes: 375 });
    expect(a!.auxMinutes).toEqual({ break: 15, lunch: 60, meeting: 30 });
    expect(a!.productivityPct).toBe(89.3); // 375 / (480 − 60)
    expect(b).toMatchObject({ date: d2, sessions: 2, shiftMinutes: 480, workedMinutes: 470, firstIn: at(d2, 9), lastOut: at(d2, 18) });
  });

  it("an overnight shift keeps its late AUX on the day the shift started", () => {
    const d1 = "2026-10-07";
    const rows = buildDailyAux({
      from: d1, to: "2026-10-08", now: at("2026-10-09", 0), openCapMs: 9 * H, dateKey: etKey,
      shifts: [{ clockIn: at(d1, 20), clockOut: at(d1, 20) + 8 * H }],
      aux: [{ auxType: "break", startTime: at(d1, 20) + 6 * H, endTime: null, durationMs: 15 * M }], // 02:00 next day
    });
    expect(rows[0]!.auxMinutes).toEqual({ break: 15 });
    expect(rows[1]!.totalAuxMinutes).toBe(0);
  });

  it("AUX from a shift that started before the range is not counted in it", () => {
    const rows = buildDailyAux({
      from: "2026-10-08", to: "2026-10-08", now: at("2026-10-09", 0), openCapMs: 9 * H, dateKey: etKey,
      shifts: [{ clockIn: at("2026-10-07", 20), clockOut: at("2026-10-07", 20) + 8 * H }],
      aux: [{ auxType: "lunch", startTime: at("2026-10-07", 20) + 5 * H, endTime: null, durationMs: 30 * M }],
    });
    expect(rows[0]).toMatchObject({ sessions: 0, totalAuxMinutes: 0 });
  });

  it("a forgotten open shift or AUX counts at most one shift length", () => {
    const d = "2026-10-09";
    const rows = buildDailyAux({
      from: d, to: d, now: at(d, 9) + 30 * H, openCapMs: 8 * H, dateKey: etKey,
      shifts: [{ clockIn: at(d, 9), clockOut: null }],
      aux: [{ auxType: "break", startTime: at(d, 10), endTime: null, durationMs: null }],
    });
    expect(rows[0]).toMatchObject({ stillOpen: true, shiftMinutes: 480, totalAuxMinutes: 480, workedMinutes: 0 });
  });
});

describe("brand fonts", () => {
  it("the security policy allows the Google Fonts stylesheet the app links to (Inter / Sora)", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "_core/index.ts"), "utf8");
    const html = fs.readFileSync(path.resolve(__dirname, "../client/index.html"), "utf8");
    expect(html).toContain("https://fonts.googleapis.com/css2");
    expect(src).toMatch(/style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com;/);
    expect(src).toMatch(/font-src 'self' https:;/); // the font files themselves come from fonts.gstatic.com
    expect(src).not.toMatch(/style-src[^;]*\*/);   // still no wildcard
  });
});
