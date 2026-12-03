import type { SourceIncident } from "@oboapp/shared";
import { describe, expect, it } from "vitest";
import { classifyToploRevision, fingerprintToploIncident } from "./revision-policy";

const first: SourceIncident = {
  id: "stable-content-item",
  accidentId: "capture-local-id",
  name: "Яворов",
  addresses: "ул. Цар Иван Асен II 42",
  type: "accident",
  status: 0,
  reportedStart: "2025-11-04T08:00:00Z",
  estimatedEnd: "2026-02-27T18:00:00Z",
  createdAt: "2025-11-03T08:00:00Z",
};

describe("Toplo revision policy", () => {
  it("ignores capture-local identity, equivalent ISO dates, and incidental whitespace", () => {
    const current: SourceIncident = {
      ...first,
      accidentId: "rotated-id",
      name: " Яворов ",
      addresses: "ул. Цар Иван Асен II\u00a042",
      reportedStart: "2025-11-04T08:00:00.000Z",
      estimatedEnd: "2026-02-27T18:00:00.000Z",
    };

    expect(fingerprintToploIncident(current)).toBe(fingerprintToploIncident(first));
    expect(classifyToploRevision(first, current)).toEqual({ kind: "unchanged" });
  });

  it("recognizes large postponements and subsequent corrections back to the first estimate", () => {
    const later = { ...first, estimatedEnd: "2026-11-15T18:00:00Z" };

    expect(fingerprintToploIncident(later)).not.toBe(fingerprintToploIncident(first));
    expect(classifyToploRevision(first, later)).toEqual({
      kind: "estimate-only",
      reportedStart: "2025-11-04T08:00:00.000Z",
      previousEstimatedEnd: "2026-02-27T18:00:00.000Z",
      estimatedEnd: "2026-11-15T18:00:00.000Z",
    });
    expect(classifyToploRevision(later, first)).toEqual({
      kind: "estimate-only",
      reportedStart: "2025-11-04T08:00:00.000Z",
      previousEstimatedEnd: "2026-11-15T18:00:00.000Z",
      estimatedEnd: "2026-02-27T18:00:00.000Z",
    });
  });

  it.each<Partial<SourceIncident>>([
    { name: "Гео Милев" },
    { addresses: "ул. Цар Иван Асен II 40" },
    { type: "repair" },
    { status: 1 },
    { reportedStart: "2026-02-26T08:00:00Z" },
    { createdAt: "2026-02-26T08:00:00Z" },
  ])("retains an occurrence change for review when %o changes", (changes) => {
    const current = { ...first, ...changes };

    expect(fingerprintToploIncident(current)).not.toBe(fingerprintToploIncident(first));
    expect(classifyToploRevision(first, current)).toEqual({
      kind: "review",
      reason: "occurrence-facts-changed",
    });
  });

  it("requires matching content identity even when the scope matches", () => {
    expect(classifyToploRevision(first, { ...first, id: "another-item" })).toEqual({
      kind: "review",
      reason: "different-content-item",
    });
  });

  it("requires scope evidence beyond the fallback content identifier", () => {
    const unknownScope = { ...first, name: first.id, addresses: "" };

    expect(classifyToploRevision(unknownScope, {
      ...unknownScope,
      estimatedEnd: "2026-11-15T18:00:00Z",
    })).toEqual({ kind: "review", reason: "unverified-scope" });
  });

  it.each([null, first.reportedStart, "2025-11-03T18:00:00Z"])(
    "requires prior and current estimates after the reported start when one end is %s",
    (estimatedEnd) => {
      const current = { ...first, estimatedEnd };

      expect(classifyToploRevision(first, current)).toEqual({
        kind: "review",
        reason: "unsupported-estimate",
      });
      expect(classifyToploRevision(current, first)).toEqual({
        kind: "review",
        reason: "unsupported-estimate",
      });
    },
  );

  it.each([null, "2024-12-31T23:59:59Z"])(
    "requires a start supported by the source package when its value is %s",
    (reportedStart) => {
      const previous = { ...first, reportedStart };
      const current = { ...previous, estimatedEnd: "2026-11-15T18:00:00Z" };

      expect(classifyToploRevision(previous, current)).toEqual({
        kind: "review",
        reason: "unsupported-estimate",
      });
    },
  );

  it.each<SourceIncident["type"]>(["disrupted-heat-supply-zone", "no-heat-supply-zone"])(
    "recognizes stable %s facts and preserves a newly reported estimate for review",
    (type) => {
      const zone = { ...first, type, addresses: "", estimatedEnd: null };
      const repeat = { ...zone, accidentId: "other-zone-capture-id" };
      const current = { ...zone, estimatedEnd: "2026-11-15T18:00:00Z" };

      expect(fingerprintToploIncident(zone)).not.toBe(fingerprintToploIncident({ ...zone, type: "accident" }));
      expect(fingerprintToploIncident(repeat)).toBe(fingerprintToploIncident(zone));
      expect(classifyToploRevision(zone, repeat)).toEqual({ kind: "unchanged" });
      expect(classifyToploRevision(zone, current)).toEqual({ kind: "review", reason: "unsupported-estimate" });
    },
  );
});
