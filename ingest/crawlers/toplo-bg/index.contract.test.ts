// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceRevisionsRepository, type DbClient } from "@oboapp/db";
import { createSourceStore, contractDate } from "@/__mocks__/source-contract";
import { toploHtml, pointGeometry } from "@/__mocks__/source-contract-fixtures";
import { getDb } from "@/lib/db";
import { logger } from "@/lib/logger";
import { crawl } from "./index";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const identifier = "https://toplo.bg/incidents/item-1";
const documentId = "cbf67133fb60fcb862ec54ff677afd05";
const sourceItem = { identifier, sourceType: "toplo-bg", locality: "bg.sofia" };
let store: ReturnType<typeof createSourceStore>;
let fetchListing: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(contractDate);
  vi.stubEnv("LOCALITY", "bg.sofia");
  vi.stubEnv("TOPLO_SOURCE_REVISIONS", "false");
  store = createSourceStore();
  vi.mocked(getDb).mockResolvedValue(store.db);
  fetchListing = vi.fn<typeof globalThis.fetch>(async () => {
    return new Response(toploHtml());
  });
  vi.stubGlobal("fetch", fetchListing);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function enableRevisions() {
  vi.stubEnv("TOPLO_SOURCE_REVISIONS", "true");
  const collections = new Map<string, Map<string, Record<string, unknown>>>();
  const message = { _id: "message", sourceDocumentId: documentId, eventId: "event" };
  const event = { _id: "event", messageCount: 1, sources: ["toplo-bg"] };
  const link = { messageId: message._id, eventId: event._id };
  let eventWriteConflict = false;
  function collection(name: string) {
    let records = collections.get(name);
    if (!records) {
      records = new Map();
      collections.set(name, records);
    }
    return records;
  }
  const client = {
    async createOne(name, data, id) {
      if (name === "sources") {
        return store.client.createOne(name, data, id);
      }
      collection(name).set(id, { ...data });
      return id;
    },
    async findOne(name, id) {
      return collection(name).get(id) ?? null;
    },
    async findMany(name, options) {
      return [...collection(name).values()].filter((row) => {
        return options?.where?.every(({ field, value }) => row[field] === value) ?? true;
      });
    },
    async compareAndUpdate(name, id, field, expected, data) {
      if (name === "events" && eventWriteConflict) {
        eventWriteConflict = false;
        return false;
      }
      const row = collection(name).get(id);
      if (!row || (row[field] ?? null) !== expected) {
        return false;
      }
      collection(name).set(id, { ...row, ...data });
      return true;
    },
  } satisfies Pick<DbClient, "createOne" | "findOne" | "findMany" | "compareAndUpdate">;
  const sourceRevisions = new SourceRevisionsRepository(client as DbClient);
  Object.assign(store.db, {
    client,
    sourceRevisions,
    messages: {
      async findBySourceDocumentIds(ids: string[]) {
        const row = collection("messages").get(message._id);
        return row && ids.includes(message.sourceDocumentId) ? [row] : [];
      },
    },
    events: {
      async findById(id: string) {
        return collection("events").get(id) ?? null;
      },
    },
    eventMessages: {
      async findByMessageId(id: string) {
        return id === link.messageId ? [link] : [];
      },
      async findByEventId(id: string) {
        return id === link.eventId ? [link] : [];
      },
    },
  });

  return {
    collection,
    sourceRevisions,
    conflictOnNextEventWrite() {
      eventWriteConflict = true;
    },
    attachIngestedMessage(source: Record<string, unknown>) {
      const { locality, message: text, markdownText, timespanStart, timespanEnd } = source;
      collection("messages").set(message._id, {
        ...message, locality, markdownText, timespanStart, timespanEnd,
        text, source: "toplo-bg", notificationsSent: true,
      });
      collection("events").set(event._id, {
        ...event, locality, markdownText, timespanStart, timespanEnd, updatedAt: contractDate.toISOString(),
      });
    },
  };
}

function showEstimate(end: string, accidentId = "item-1", addresses = "ул. Тест") {
  fetchListing.mockImplementation(async () => {
    return new Response(toploHtml([{ id: "item-1", type: 0, name: "Оборище" }])
      .replaceAll('data-accidentId="item-1"', `data-accidentId="${accidentId}"`)
      .replace('"AccidentId":"item-1"', `"AccidentId":"${accidentId}"`)
      .replace('"Addresses":"ул. Тест"', `"Addresses":${JSON.stringify(addresses)}`)
      .replace('"UntilDate":null', `"UntilDate":"${end}"`));
  });
}

describe("Toplo packaged crawl contract", () => {
  it("reconciles earlier and later estimates on the existing message and event", async () => {
    const revisions = enableRevisions();
    const initial = "2026-10-04T18:00:00.000Z";
    const later = "2026-11-15T20:00:00.000Z";
    showEstimate(initial);
    await crawl();
    const original = store.records.get(documentId)!;
    expect(original.title).toBe("Авария в Оборище");
    revisions.attachIngestedMessage(original);
    const baseline = await revisions.sourceRevisions.findState(sourceItem);
    expect(baseline?.lastOutcome).toBe("baseline");

    vi.setSystemTime(new Date("2026-10-04T09:45:00.000Z"));
    showEstimate(later, "rotation-1");
    await crawl();
    expect(revisions.collection("messages").get("message")).toMatchObject({
      timespanEnd: new Date(later), notificationsSent: true, eventId: "event",
      text: expect.stringContaining("Авария в Оборище. Очаквано възстановяване на 15 ноември 2026 г., 20:00."),
      markdownText: expect.stringContaining("**Очаквано възстановяване:** 15 ноември 2026 г., 20:00"),
    });
    expect(revisions.collection("events").get("event")).toMatchObject({ timespanEnd: later });

    vi.setSystemTime(new Date("2026-10-04T10:15:00.000Z"));
    showEstimate(initial, "rotation-2");
    await crawl();
    const corrected = await revisions.sourceRevisions.findState(sourceItem);
    expect(corrected?.lastOutcome).toBe("applied");
    expect(corrected?.revisionId).not.toBe(baseline?.revisionId);
    expect(revisions.collection("messages").get("message")).toMatchObject({
      timespanEnd: new Date(initial), markdownText: original.markdownText, notificationsSent: true,
    });
    expect(revisions.collection("events").get("event")).toMatchObject({
      timespanEnd: initial, markdownText: original.markdownText,
    });

    vi.setSystemTime(new Date("2026-10-04T10:45:00.000Z"));
    showEstimate(initial, "rotation-only");
    await crawl();
    expect((await revisions.sourceRevisions.findState(sourceItem))?.revisionId).toBe(corrected?.revisionId);
    expect(revisions.collection("sourceRevisions").size).toBe(3);
    expect(revisions.collection("messages").size).toBe(1);
    expect(revisions.collection("events").size).toBe(1);
    expect(store.records.get(documentId)).toBe(original);
    expect(store.client.createOne).toHaveBeenCalledOnce();
    expect(fetchListing).toHaveBeenCalledTimes(4);
  });

  it("updates a verified legacy notice with the published package wording", async () => {
    const revisions = enableRevisions();
    const initial = "2026-10-04T18:00:00.000Z";
    const updated = "2026-10-04T20:00:00.000Z";
    showEstimate(initial);
    await crawl();
    const legacyText = "Оборище\n\n4 октомври 2026 г. в 08:00\nул. Тест\n\nОчаквано възстановяване на 4 октомври 2026 г. в 18:00";
    const legacy = {
      ...store.records.get(documentId),
      title: "Оборище",
      message: legacyText,
      markdownText: legacyText,
    };
    store.records.set(documentId, legacy);
    revisions.attachIngestedMessage(legacy);

    vi.setSystemTime(new Date("2026-10-04T09:45:00.000Z"));
    showEstimate(updated);
    await crawl();

    expect(store.records.get(documentId)).toBe(legacy);
    expect(revisions.collection("messages").get("message")).toMatchObject({
      timespanEnd: new Date(updated),
      text: expect.stringContaining("Авария в Оборище. Очаквано възстановяване на 4 октомври 2026 г., 20:00."),
      markdownText: expect.stringContaining("**Очаквано възстановяване:** 4 октомври 2026 г., 20:00"),
    });
    expect(revisions.collection("events").get("event")).toMatchObject({ timespanEnd: updated });
  });

  it("repairs a partial projection before recording an ambiguous scope change", async () => {
    const revisions = enableRevisions();
    const initial = "2026-10-04T18:00:00.000Z";
    const later = "2026-11-15T20:00:00.000Z";
    showEstimate(initial);
    await crawl();
    revisions.attachIngestedMessage(store.records.get(documentId)!);

    vi.setSystemTime(new Date("2026-10-04T09:45:00.000Z"));
    showEstimate(later);
    revisions.conflictOnNextEventWrite();
    await crawl();
    const interrupted = await revisions.sourceRevisions.findState(sourceItem);
    expect(interrupted?.processedRevisionId).not.toBe(interrupted?.revisionId);
    expect(revisions.collection("events").get("event")?.timespanEnd).toEqual(new Date(initial));

    vi.setSystemTime(new Date("2026-10-04T10:15:00.000Z"));
    showEstimate("2026-12-01T10:00:00.000Z", "new-scope", "ул. Друга");
    await crawl();
    const reviewed = await revisions.sourceRevisions.findState(sourceItem);
    expect(reviewed).toMatchObject({ lastOutcome: "review", projectedRevisionId: interrupted?.revisionId });
    expect(revisions.collection("messages").get("message")?.timespanEnd).toEqual(new Date(later));
    expect(revisions.collection("events").get("event")?.timespanEnd).toBe(later);
  });

  it("reconciles a newer estimate after an intermediate estimate reaches only the message", async () => {
    const revisions = enableRevisions();
    const initial = "2026-10-04T18:00:00.000Z";
    const intermediate = "2026-11-15T20:00:00.000Z";
    const latest = "2026-10-04T20:00:00.000Z";
    showEstimate(initial);
    await crawl();
    revisions.attachIngestedMessage(store.records.get(documentId)!);

    vi.setSystemTime(new Date("2026-10-04T09:45:00.000Z"));
    showEstimate(intermediate);
    revisions.conflictOnNextEventWrite();
    await crawl();
    expect(revisions.collection("messages").get("message")?.timespanEnd).toEqual(new Date(intermediate));
    expect(revisions.collection("events").get("event")?.timespanEnd).toEqual(new Date(initial));

    vi.setSystemTime(new Date("2026-10-04T10:15:00.000Z"));
    showEstimate(latest);
    await crawl();
    expect((await revisions.sourceRevisions.findState(sourceItem))?.lastOutcome).toBe("applied");
    expect(revisions.collection("messages").get("message")?.timespanEnd).toEqual(new Date(latest));
    expect(revisions.collection("events").get("event")?.timespanEnd).toBe(latest);
  });

  it("saves incidents and pressure zones from the same listing", async () => {
    const listing = [
      { id: "accident", type: 0, name: "Авария", title: "Авария" },
      { id: "repair", type: 1, name: "Ремонт", title: "Ремонт" },
      {
        id: "disrupted",
        type: 2,
        name: "Част от Младост 1",
        title: "Прекъсване в Част от Младост 1",
      },
      {
        id: "no-heat",
        type: 3,
        name: "Част от Младост 2",
        title: "Прекъсване в Част от Младост 2",
      },
    ];
    fetchListing.mockResolvedValue(new Response(toploHtml(listing)));

    await crawl();

    expect(store.snapshots).toMatchObject([{
      count: 4,
      incidents: [
        { id: "accident", type: "accident" },
        { id: "repair", type: "repair" },
        { id: "disrupted", type: "disrupted-heat-supply-zone", estimatedEnd: null },
        { id: "no-heat", type: "no-heat-supply-zone", estimatedEnd: null },
      ],
    }]);
    expect(store.records.size).toBe(4);
    for (const { id, title } of listing) {
      expect(store.client.createOne).toHaveBeenCalledWith(
        "sources",
        expect.objectContaining({
          url: `https://toplo.bg/incidents/${id}`,
          title,
          categories: ["heating"],
          processed: false,
        }),
        expect.any(String),
      );
    }
  });

  it("preserves the last snapshot when a listing includes an unrecognized type", async () => {
    await crawl();
    const html = toploHtml([
      { id: "new-incident", type: 0, name: "Авария" },
      { id: "unknown", type: 4, name: "Непознат тип" },
    ]);
    fetchListing.mockResolvedValue(new Response(html));

    await expect(crawl()).rejects.toThrow("unknown incident type");

    expect(store.snapshots).toHaveLength(1);
    expect(store.snapshots[0].incidents).toMatchObject([{ id: "item-1" }]);
    expect(store.client.createOne).toHaveBeenCalledOnce();
    expect(store.records.has(documentId)).toBe(true);
  });

  it("refreshes incident estimates on every crawl while retaining the first source record", async () => {
    await crawl();
    const historical = store.records.get(documentId);
    vi.setSystemTime(new Date(contractDate.getTime() + 30 * 60 * 1000));
    fetchListing.mockResolvedValue(new Response(toploHtml().replace(
      '"UntilDate":null',
      '"UntilDate":"2026-11-15T20:00:00Z"',
    )));

    await crawl();

    expect(store.records.get(documentId)).toBe(historical);
    expect(store.client.createOne).toHaveBeenCalledOnce();
    expect(store.snapshots[0].incidents?.[0].estimatedEnd).toBeNull();
    expect(store.snapshots[1].incidents?.[0]).toMatchObject({
      id: "item-1",
      type: "repair",
      estimatedEnd: "2026-11-15T20:00:00Z",
    });
    expect(store.snapshots[1].observedAt).not.toBe(store.snapshots[0].observedAt);
  });
  it("persists the historical raw fields once and fetches only the listing", async () => {
    await crawl();
    await crawl();

    expect(store.client.createOne).toHaveBeenCalledOnce();
    expect(store.sources.setOne).not.toHaveBeenCalled();
    expect(store.records.get(documentId)).toMatchObject({
      url: identifier,
      deepLinkUrl: "",
      sourceType: "toplo-bg",
      locality: "bg.sofia",
      title: "Ремонт",
      message: expect.stringContaining("ул. Тест"),
      markdownText: expect.stringContaining("Ремонт"),
      geoJson: JSON.stringify(pointGeometry),
      categories: ["heating"],
      isRelevant: true,
      processed: false,
      crawledAt: contractDate,
      datePublished: "2026-10-04T08:00:00.000Z",
      timespanStart: new Date("2026-10-04T08:00:00.000Z"),
      timespanEnd: new Date("2026-10-04T08:00:00.000Z"),
    });
    expect(fetchListing).toHaveBeenCalledTimes(2);
    expect(store.snapshots).toMatchObject([
      {
        sourceType: "toplo-bg",
        locality: "bg.sofia",
        count: 1,
        observedAt: contractDate.toISOString(),
      },
      {
        sourceType: "toplo-bg",
        locality: "bg.sofia",
        count: 1,
        observedAt: contractDate.toISOString(),
      },
    ]);
    for (const [url, options] of fetchListing.mock.calls) {
      expect(url).toBe("https://toplo.bg/accidents-and-maintenance");
      expect(options?.signal?.aborted).toBe(true);
    }
  });

  it("dry run counts discovered incidents without initializing or querying persistence", async () => {
    fetchListing.mockImplementation(async () => {
      return new Response(toploHtml(["item-1", "item-2"]));
    });
    store.records.set(documentId, { url: identifier, processed: true });

    await crawl(true);

    expect(getDb).not.toHaveBeenCalled();
    expect(store.sources.findById).not.toHaveBeenCalled();
    expect(store.client.createOne).not.toHaveBeenCalled();
    expect(store.sourceSnapshots.save).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith("Crawl complete", expect.objectContaining({
      sourceType: "toplo-bg",
      saved: 2,
      skipped: 0,
      failed: 0,
    }));
    expect(fetchListing.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("continues after a write failure and retries only the missing incident next scan", async () => {
    fetchListing.mockImplementation(async () => {
      return new Response(toploHtml(["item-1", "item-2"]));
    });
    store.client.createOne.mockRejectedValueOnce(new Error("Storage unavailable"));

    await crawl();
    expect([...store.records.values()]).toEqual([
      expect.objectContaining({ url: "https://toplo.bg/incidents/item-2" }),
    ]);
    await crawl();

    expect(store.records.size).toBe(2);
    expect(store.client.createOne).toHaveBeenCalledTimes(3);
    expect(logger.info).toHaveBeenLastCalledWith("Crawl complete", expect.objectContaining({
      saved: 1,
      skipped: 1,
      failed: 0,
    }));
  });

  it("continues after a lookup failure without fetching or overwriting its historical record", async () => {
    fetchListing.mockImplementation(async () => {
      return new Response(toploHtml(["item-1", "item-2"]));
    });
    const historical = { url: identifier, title: "Historical content", processed: true };
    store.records.set(documentId, historical);
    store.sources.findById.mockRejectedValueOnce(new Error("Lookup unavailable"));

    await crawl();

    expect(store.records.get(documentId)).toBe(historical);
    expect(store.client.createOne).toHaveBeenCalledOnce();
    expect(store.client.createOne).toHaveBeenCalledWith(
      "sources",
      expect.objectContaining({ url: "https://toplo.bg/incidents/item-2" }),
      "88df5870f23267ba483802452310c670",
    );
    expect(logger.info).toHaveBeenLastCalledWith("Crawl complete", expect.objectContaining({
      saved: 1,
      skipped: 0,
      failed: 1,
    }));
  });

  it("rejects an unrecognized listing and closes its source", async () => {
    fetchListing.mockResolvedValue(new Response("<html></html>"));

    await expect(crawl()).rejects.toThrow("complete incident listing");

    expect(store.client.createOne).not.toHaveBeenCalled();
    expect(store.sourceSnapshots.save).not.toHaveBeenCalled();
    expect(fetchListing.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("rejects a completely failed scan and closes its source", async () => {
    store.client.createOne.mockRejectedValue(new Error("Storage unavailable"));

    await expect(crawl()).rejects.toThrow("All incidents failed to process");

    expect(store.records.size).toBe(0);
    expect(fetchListing.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("propagates an HTTP failure and closes its source", async () => {
    fetchListing.mockResolvedValue(new Response("Unavailable", { status: 503 }));

    await expect(crawl()).rejects.toThrow("HTTP 503");

    expect(store.client.createOne).not.toHaveBeenCalled();
    expect(fetchListing.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("preserves an invalid publication date while falling back timespans to crawl time", async () => {
    fetchListing.mockResolvedValue(new Response(toploHtml(["item-1"], "invalid")));

    await crawl();

    expect(store.records.get(documentId)).toMatchObject({
      datePublished: "invalid",
      timespanStart: contractDate,
      timespanEnd: contractDate,
    });
  });

  it("uses the incident type when the provider omits the area", async () => {
    fetchListing.mockResolvedValue(new Response(toploHtml().replace('"Name":"Ремонт"', '"Name":""')));

    await crawl();

    expect(store.records.get(documentId)).toMatchObject({
      title: "Ремонт",
      message: expect.stringContaining("ул. Тест"),
      markdownText: expect.stringContaining("ул. Тест"),
    });
  });

  it("records a lower count when an incident disappears without changing source history", async () => {
    fetchListing.mockImplementationOnce(async () => {
      return new Response(toploHtml(["item-1", "item-2"]));
    });
    await crawl();
    const nextCrawl = new Date(contractDate.getTime() + 30 * 60 * 1000);
    vi.setSystemTime(nextCrawl);
    await crawl();

    expect(store.snapshots).toMatchObject([
      {
        sourceType: "toplo-bg",
        locality: "bg.sofia",
        count: 2,
        observedAt: contractDate.toISOString(),
      },
      {
        sourceType: "toplo-bg",
        locality: "bg.sofia",
        count: 1,
        observedAt: nextCrawl.toISOString(),
      },
    ]);
    expect(store.records.size).toBe(2);
    expect(fetchListing).toHaveBeenCalledTimes(2);
  });

  it("records a verified zero and closes the source without message writes", async () => {
    fetchListing.mockResolvedValue(new Response(toploHtml([])));

    await crawl();

    expect(store.snapshots).toMatchObject([
      {
        sourceType: "toplo-bg",
        locality: "bg.sofia",
        count: 0,
        observedAt: contractDate.toISOString(),
      },
    ]);
    expect(store.client.createOne).not.toHaveBeenCalled();
    expect(fetchListing).toHaveBeenCalledOnce();
    expect(store.snapshots[0].incidents).toEqual([]);
    expect(fetchListing.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("counts invalid map data before the package filters it", async () => {
    const html = toploHtml(["item-1", "item-2"]).replace(
      JSON.stringify(pointGeometry.features),
      "[invalid json",
    );
    fetchListing.mockResolvedValue(new Response(html));

    await crawl();

    expect(store.snapshots[0].count).toBe(2);
    expect(store.records.size).toBe(1);
    expect(store.records.has(documentId)).toBe(false);
    expect(fetchListing).toHaveBeenCalledOnce();
    expect(store.sourceSnapshots.save.mock.invocationCallOrder[0]).toBeLessThan(
      store.sources.findById.mock.invocationCallOrder[0],
    );
  });

  it("keeps a valid snapshot when every map incident is unusable", async () => {
    const revisions = enableRevisions();
    const html = toploHtml().replace(JSON.stringify(pointGeometry.features), "[invalid json");
    fetchListing.mockResolvedValue(new Response(html));

    await expect(crawl()).rejects.toThrow("No incidents found in HTML");

    expect(store.snapshots[0].count).toBe(1);
    expect(store.client.createOne).not.toHaveBeenCalled();
    expect(fetchListing.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    const state = await revisions.sourceRevisions.findState(sourceItem);
    expect(state).not.toBeNull();
    const revision = await revisions.sourceRevisions.findRevision(state!.revisionId);
    expect(revision?.evidence).toMatchObject({ id: "item-1" });
    expect(revision?.evidence).not.toHaveProperty("notice");
  });

  it("preserves the last observation when the visible list and metadata disagree", async () => {
    await crawl();
    fetchListing.mockResolvedValue(new Response(toploHtml().replace(
      'data-accidentId="item-1"',
      'data-accidentId="unexpected"',
    )));

    await expect(crawl()).rejects.toThrow("does not match");

    expect(store.snapshots).toHaveLength(1);
    expect(store.snapshots[0].observedAt).toBe(contractDate.toISOString());
  });

  it("closes the package and stops before item persistence when saving a snapshot fails", async () => {
    store.sourceSnapshots.save.mockRejectedValueOnce(new Error("Snapshot storage unavailable"));

    await expect(crawl()).rejects.toThrow("Snapshot storage unavailable");

    expect(store.client.createOne).not.toHaveBeenCalled();
    expect(store.sources.findById).not.toHaveBeenCalled();
    expect(fetchListing.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});
