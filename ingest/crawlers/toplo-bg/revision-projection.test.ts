import type { OboDb } from "@oboapp/db";
import { describe, expect, it, vi } from "vitest";
import { encodeDocumentIdForLookup } from "@/crawlers/shared/firestore";
import { projectToploEstimate, type ToploEstimateProjection } from "./revision-projection";

const identifier = "https://toplo.bg/incidents/item-1";
const [legacyId, currentId] = encodeDocumentIdForLookup(identifier);
const locality = "bg.sofia";
const name = "Ремонт";
const addresses = "ул. Тест";
const firstObserved = "2026-10-04T08:01:00.000Z";
const olderObservation = "2026-10-04T10:00:00.000Z";
const newerObservation = "2026-10-04T12:00:00.000Z";
const reportedStart = "2026-10-04T08:00:00.000Z";
const originalEnd = "2026-10-05T15:00:00.000Z";
const laterEnd = "2026-11-15T20:00:00.000Z";
const earlierEnd = "2026-10-04T14:00:00.000Z";
const originalText = "Ремонт\n\n4 октомври 2026 г. в 08:00\nул. Тест\n\nОчаквано възстановяване на 5 октомври 2026 г. в 15:00";

function projection(overrides: Partial<ToploEstimateProjection> = {}): ToploEstimateProjection {
  return {
    locality,
    identifier,
    observedAt: olderObservation,
    reportedStart,
    previousEstimatedEnd: originalEnd,
    estimatedEnd: laterEnd,
    name,
    addresses,
    ...overrides,
  };
}

function setup(sourceId = legacyId, messageSourceId = currentId) {
  const source = {
    url: identifier,
    sourceType: "toplo-bg",
    locality,
    title: name,
    timespanStart: new Date(reportedStart),
    timespanEnd: new Date(originalEnd),
    crawledAt: new Date(firstObserved),
    markdownText: originalText,
  };
  const message: Record<string, unknown> = {
    _id: "message",
    sourceDocumentId: messageSourceId,
    source: "toplo-bg",
    locality,
    text: originalText,
    markdownText: originalText,
    timespanStart: new Date(reportedStart),
    timespanEnd: new Date(originalEnd),
    notificationsSent: true,
    notificationsSentAt: "original-notification",
  };
  const event: Record<string, unknown> = {
    _id: "event",
    markdownText: originalText,
    timespanStart: reportedStart,
    timespanEnd: originalEnd,
    updatedAt: firstObserved,
    messageCount: 1,
    sources: ["toplo-bg"],
    locality,
  };
  const link = { eventId: "event", messageId: "message" };
  const compareAndUpdate = vi.fn(async (
    collection: string,
    id: string,
    field: string,
    expected: string | null,
    data: Record<string, unknown>,
  ) => {
    const record = collection === "messages" && id === "message" ? message : event;
    if (record[field] !== (expected ?? undefined)) {
      return false;
    }
    Object.assign(record, data);
    return true;
  });
  const database = {
    client: { compareAndUpdate },
    sources: { findById: vi.fn(async (id: string) => id === sourceId ? source : null) },
    messages: { findBySourceDocumentIds: vi.fn(async () => [message]) },
    eventMessages: {
      findByMessageId: vi.fn(async () => [link]),
      findByEventId: vi.fn(async () => [link]),
    },
    events: { findById: vi.fn(async () => event) },
  };
  return { db: database as unknown as OboDb, database, source, message, event, compareAndUpdate };
}

describe("Toplo estimate projection", () => {
  it.each([legacyId, currentId])("uses legacy/current identity aliases for %s and preserves delivery flags", async (sourceId) => {
    const { db, database, source, message, event, compareAndUpdate } = setup(sourceId);

    expect(await projectToploEstimate(db, projection())).toBe("applied");
    expect(await projectToploEstimate(db, projection())).toBe("applied");
    expect(database.messages.findBySourceDocumentIds).toHaveBeenCalledWith([legacyId, currentId]);
    expect(compareAndUpdate).toHaveBeenCalledTimes(2);
    expect(source.timespanEnd).toEqual(new Date(originalEnd));
    expect(message).toMatchObject({
      _id: "message",
      timespanEnd: new Date(laterEnd),
      notificationsSent: true,
      notificationsSentAt: "original-notification",
      text: expect.stringContaining("15 ноември 2026 г. в 20:00"),
    });
    expect(event).toMatchObject({
      _id: "event",
      timespanEnd: laterEnd,
      messageCount: 1,
      markdownText: message.markdownText,
    });
  });

  it("repairs partial writes and applies an earlier date without accepting a stale worker", async () => {
    const { db, message, event, compareAndUpdate } = setup();
    const apply = compareAndUpdate.getMockImplementation()!;
    compareAndUpdate.mockImplementationOnce(apply).mockRejectedValueOnce(new Error("offline"));

    await expect(projectToploEstimate(db, projection())).rejects.toThrow("offline");
    expect(message.timespanEnd).toEqual(new Date(laterEnd));
    expect(event.timespanEnd).toBe(originalEnd);
    const current = projection({
      observedAt: newerObservation,
      estimatedEnd: earlierEnd,
      intermediateEstimatedEnds: [laterEnd],
    });
    expect(await projectToploEstimate(db, current)).toBe("applied");
    expect(await projectToploEstimate(db, projection())).toBe("stale");
    expect(message.timespanEnd).toEqual(new Date(earlierEnd));
    expect(event.timespanEnd).toBe(earlierEnd);
    expect(event.markdownText).toContain("4 октомври 2026 г. в 14:00");
  });

  it("advances both observation tokens for a reversion", async () => {
    const { db, message, event } = setup();

    expect(await projectToploEstimate(db, projection())).toBe("applied");
    expect(await projectToploEstimate(db, projection({
      observedAt: newerObservation,
      previousEstimatedEnd: laterEnd,
      estimatedEnd: originalEnd,
    }))).toBe("applied");
    expect(message).toMatchObject({ text: originalText, toploRevisionObservedAt: newerObservation });
    expect(event).toMatchObject({ markdownText: originalText, toploRevisionObservedAt: newerObservation });
  });

  it("keeps the legacy event plain text and Markdown estimates in sync", async () => {
    const { db, event } = setup();
    event.plainText = originalText;

    expect(await projectToploEstimate(db, projection())).toBe("applied");
    expect(event.plainText).toEqual(event.markdownText);
    expect(event.plainText).toContain("15 ноември 2026 г. в 20:00");
  });

  it("allows retry after a competing worker initialized the observation token", async () => {
    const { db, compareAndUpdate } = setup();
    compareAndUpdate.mockResolvedValueOnce(false);

    expect(await projectToploEstimate(db, projection())).toBe("retry");
    expect(await projectToploEstimate(db, projection())).toBe("applied");
    expect(compareAndUpdate).toHaveBeenCalledTimes(3);
  });

  it("retries when another writer changed the event during projection", async () => {
    const { db, event, compareAndUpdate } = setup();
    const apply = compareAndUpdate.getMockImplementation()!;
    compareAndUpdate.mockImplementationOnce(apply).mockImplementationOnce((...args) => {
      event.updatedAt = "2026-10-04T08:02:00.000Z";
      return apply(...args);
    });

    expect(await projectToploEstimate(db, projection())).toBe("retry");
    expect(event.timespanEnd).toBe(originalEnd);
    expect(await projectToploEstimate(db, projection())).toBe("applied");
    expect(event.timespanEnd).toBe(laterEnd);
  });

  it("holds estimates while normal first-notification delivery is pending", async () => {
    const { db, message, compareAndUpdate } = setup();
    message.notificationsSent = false;

    expect(await projectToploEstimate(db, projection())).toBe("retry");
    expect(compareAndUpdate).not.toHaveBeenCalled();
  });

  it("defers a second event link or a changed source scope before writing either target", async () => {
    const { db, database, compareAndUpdate } = setup();

    expect(await projectToploEstimate(db, projection({ addresses: "ул. Друга" }))).toBe("review");
    database.eventMessages.findByEventId.mockResolvedValue([
      { eventId: "event", messageId: "message" },
      { eventId: "event", messageId: "another" },
    ]);
    expect(await projectToploEstimate(db, projection())).toBe("review");
    expect(compareAndUpdate).not.toHaveBeenCalled();
  });
});
