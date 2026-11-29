// [fork] W35: electricity per audio minute, 1k characters and question.
import { describe, expect, it } from "vitest";
import {
  addKindBusy,
  kindEnergy,
  type KindShare,
} from "~/src/power/kind-energy";

const share = (kind: string, over: Partial<KindShare> = {}): KindShare => ({
  kind,
  requests: 4,
  units: 0,
  unitBusySeconds: 10,
  output: 0,
  input: 0,
  busySeconds: 10,
  kwh: 0.1,
  electricityUsd: 0.012,
  ...over,
});

describe("kindEnergy per unit", () => {
  it.each([
    ["transcription", 120, 0.006, "audio minute"],
    ["speech", 3000, 0.004, "1k characters"],
    ["decision", 6, 0.002, "question"],
    ["image", 3, 0.004, "image"],
  ])("prices %s", (kind, units, usd, perUnit) => {
    const [row] = kindEnergy([share(kind, { units })]);
    expect(row.perUnit).toBe(perUnit);
    expect(row.perUnitUsd).toBeCloseTo(usd, 10);
  });

  it("leaves out the energy of requests without units", () => {
    const [row] = kindEnergy([
      share("speech", { units: 1000, unitBusySeconds: 2.5 }),
    ]);
    expect(row.perUnitUsd).toBeCloseTo(0.003, 10);
  });

  it("prices per request when nothing was measured", () => {
    const [row] = kindEnergy([share("decision", { unitBusySeconds: 0 })]);
    expect(row.perUnit).toBe("request");
    expect(row.perUnitUsd).toBeCloseTo(0.003, 10);
  });

  it("costs 0 per unit when the kind took no time", () => {
    const rows = kindEnergy([
      share("chat"),
      share("decision", {
        units: 2,
        unitBusySeconds: 0,
        busySeconds: 0,
        electricityUsd: 0,
      }),
    ]);
    expect(rows[1]).toMatchObject({ perUnit: "question", perUnitUsd: 0 });
  });
});

it("addKindBusy adds the measured busy time", () => {
  const [sum] = addKindBusy([share("speech")], [share("speech")]);
  expect(sum.unitBusySeconds).toBe(20);
});
