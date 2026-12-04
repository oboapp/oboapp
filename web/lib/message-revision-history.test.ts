import { describe, expect, it, vi } from "vitest";
import type { OboDb, SourceRevision, SourceRevisionState } from "@oboapp/db";
import { getMessageRevisionHistory } from "./message-revision-history";

const contentId = "toplo-item";
const sourceDocumentId = "legacy-source-document";
const item = {
  sourceType: "toplo-bg",
  locality: "bg.sofia",
  identifier: `https://toplo.bg/incidents/${contentId}`,
};
const firstEnd = "2026-12-03T18:00:00.000Z";
const extendedEnd = "2026-12-03T20:00:00.000Z";

function makeRevision(index: number, estimatedEnd = firstEnd): SourceRevision {
  return {
    ...item,
    id: `revision-${index}`,
    previousRevisionId: index > 1 ? `revision-${index - 1}` : null,
    observedAt: new Date(Date.UTC(2026, 11, 3, 10, index)).toISOString(),
    fingerprint: `fingerprint-${index}`,
    evidence: {
      id: contentId,
      accidentId: `accident-${index}`,
      name: "Ремонт",
      addresses: "ул. Тест",
      type: "repair",
      status: 0,
      reportedStart: "2026-12-03T09:00:00.000Z",
      estimatedEnd,
      createdAt: null,
    },
  };
}

function mockHistory(revisions: SourceRevision[], projected: SourceRevision) {
  const head = revisions.at(-1) ?? projected;
  const state: SourceRevisionState = {
    ...item,
    observedAt: head.observedAt,
    fingerprint: head.fingerprint,
    revisionId: head.id,
    processedRevisionId: head.id,
    projectedRevisionId: projected.id,
    lastOutcome: projected.id === head.id ? "applied" : "review",
  };
  const sources = { findById: vi.fn().mockResolvedValue({ ...item, url: item.identifier }) };
  const sourceRevisions = {
    findState: vi.fn().mockResolvedValue(state),
    findRevision: vi.fn(async (id: string) => {
      return revisions.find((revision) => revision.id === id) ?? null;
    }),
  };
  const db = { sources, sourceRevisions } as unknown as OboDb;
  const message = {
    source: item.sourceType,
    locality: item.locality,
    sourceDocumentId,
    toploRevisionObservedAt: projected.observedAt,
  };
  return { db, message, sources, sourceRevisions };
}

describe("getMessageRevisionHistory", () => {
  it("returns the original estimate, extension and reversion in newest-first order", async () => {
    const first = makeRevision(1);
    const extension = makeRevision(2, extendedEnd);
    const reversal = makeRevision(3);
    const { db, message, sources, sourceRevisions } = mockHistory([first, extension, reversal], reversal);

    expect(await getMessageRevisionHistory(db, message)).toEqual({
      entries: [
        { observedAt: reversal.observedAt, estimatedEnd: firstEnd },
        { observedAt: extension.observedAt, estimatedEnd: extendedEnd },
        { observedAt: first.observedAt, estimatedEnd: firstEnd },
      ],
      hasMore: false,
    });
    expect(sources.findById).toHaveBeenCalledWith(sourceDocumentId);
    expect(sourceRevisions.findState).toHaveBeenCalledWith(item);
  });

  it("excludes a newer review candidate beyond the last projected revision", async () => {
    const baseline = makeRevision(1);
    const applied = makeRevision(2, extendedEnd);
    const review = makeRevision(3, "2026-12-04T20:00:00.000Z");
    const { db, message, sourceRevisions } = mockHistory([baseline, applied, review], applied);

    expect(await getMessageRevisionHistory(db, message)).toEqual({
      entries: [
        { observedAt: applied.observedAt, estimatedEnd: extendedEnd },
        { observedAt: baseline.observedAt, estimatedEnd: firstEnd },
      ],
      hasMore: false,
    });
    expect(sourceRevisions.findRevision).not.toHaveBeenCalledWith(review.id);
  });

  it.each([
    { toploRevisionObservedAt: undefined },
    { toploRevisionObservedAt: "invalid date" },
    { source: "sofia-bg" },
  ])("skips the database when the message has no eligible revision marker", async (overrides) => {
    const baseline = makeRevision(1);
    const { db, message, sources } = mockHistory([baseline], baseline);

    expect(await getMessageRevisionHistory(db, { ...message, ...overrides })).toBeNull();
    expect(sources.findById).not.toHaveBeenCalled();
  });

  it("hides history while the message marker and projected revision disagree", async () => {
    const baseline = makeRevision(1);
    const applied = makeRevision(2, extendedEnd);
    const { db, message, sourceRevisions } = mockHistory([baseline, applied], applied);

    expect(await getMessageRevisionHistory(db, {
      ...message,
      toploRevisionObservedAt: baseline.observedAt,
    })).toBeNull();
    expect(sourceRevisions.findRevision).toHaveBeenCalledExactlyOnceWith(applied.id);
  });

  it("omits history if a linked revision belongs to another locality", async () => {
    const baseline = { ...makeRevision(1), locality: "bg.plovdiv" };
    const applied = makeRevision(2, extendedEnd);
    const { db, message } = mockHistory([baseline, applied], applied);

    expect(await getMessageRevisionHistory(db, message)).toBeNull();
  });

  it("bounds the history at the ten most recent rows", async () => {
    const revisions = Array.from({ length: 11 }, (_, index) => {
      return makeRevision(index + 1, index % 2 === 0 ? firstEnd : extendedEnd);
    });
    const { db, message, sourceRevisions } = mockHistory(revisions, revisions[10]);

    const history = await getMessageRevisionHistory(db, message);

    expect(history).toMatchObject({ hasMore: true });
    expect(history?.entries).toHaveLength(10);
    expect(history?.entries.at(-1)?.observedAt).toBe(revisions[1].observedAt);
    expect(sourceRevisions.findRevision).toHaveBeenCalledTimes(10);
  });
});
