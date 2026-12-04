import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";

// Mock data store — tests set this before each test
let mockMessagesData: Record<string, unknown>[] = [];
let lastFindManyOptions: unknown = null;
const geocodingFailure = { type: "warning", text: "Failed to geocode all locations: Central Square" };
const emptyLocationsWarning = {
  type: "warning",
  text: "⚠️  No geocodable locations found in extracted data",
};

// Mock the db module (replaces the old firebase-admin mock)
vi.mock("@/lib/db", () => ({
  getDb: vi.fn().mockImplementation(async () => ({
    messages: {
      findMany: vi.fn().mockImplementation(async (options?: any) => {
        lastFindManyOptions = options ?? null;
        let filtered = [...mockMessagesData];

        if (options?.where) {
          for (const clause of options.where) {
            filtered = filtered.filter((doc) => {
              const fieldValue = doc[clause.field];

              switch (clause.op) {
                case ">":
                  if (fieldValue == null) return false;
                  return fieldValue > clause.value;
                case "<":
                  if (fieldValue == null) return false;
                  return fieldValue < clause.value;
                case ">=":
                  if (fieldValue == null) return false;
                  return fieldValue >= clause.value;
                case "<=":
                  if (fieldValue == null) return false;
                  return fieldValue <= clause.value;
                case "==":
                  return fieldValue === clause.value;
                default:
                  return true;
              }
            });
          }
        }

        if (options?.limit) {
          filtered = filtered.slice(0, options.limit);
        }

        return filtered;
      }),
    },
  })),
}));

describe("GET /api/messages/ingest-errors - Array Field Validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMessagesData = [];
    lastFindManyOptions = null;
  });

  it("should validate pins field as array and fallback to undefined for non-arrays", async () => {
    const now = new Date();

    mockMessagesData = [
      {
        _id: "msg-1",
        text: "Test message 1",
        plainText: "Test message 1",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        pins: [{ address: "ул. Витоша 1", timespans: [{ start: "2026-01-01", end: null }] }], // Valid Pin
      },
      {
        _id: "msg-2",
        text: "Test message 2",
        plainText: "Test message 2",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        pins: "not-an-array", // Invalid: string
      },
      {
        _id: "msg-3",
        text: "Test message 3",
        plainText: "Test message 3",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        pins: null, // Invalid: null
      },
    ];

    const mockRequest = new Request(
      "http://localhost/api/messages/ingest-errors",
    );
    const response = await GET(mockRequest);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(3);

    const msg1 = data.messages.find(
      (message: { id: string }) => message.id === "msg-1",
    );
    const msg2 = data.messages.find(
      (message: { id: string }) => message.id === "msg-2",
    );
    const msg3 = data.messages.find(
      (message: { id: string }) => message.id === "msg-3",
    );

    // msg-1: Valid array should be preserved
    expect(msg1?.pins).toEqual([{ address: "ул. Витоша 1", timespans: [{ start: "2026-01-01", end: null }] }]);

    // msg-2: String should become undefined
    expect(msg2?.pins).toBeUndefined();

    // msg-3: Null should become undefined
    expect(msg3?.pins).toBeUndefined();
  });

  it("should validate streets field as array and fallback to undefined for non-arrays", async () => {
    const now = new Date();

    mockMessagesData = [
      {
        _id: "msg-1",
        text: "Test message 1",
        plainText: "Test message 1",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        streets: [{ street: "ул. Витоша", from: "бул. Патриарх Евтимий", to: "пл. Св. Неделя", timespans: [{ start: "2026-01-01", end: null }] }], // Valid StreetSection
      },
      {
        _id: "msg-2",
        text: "Test message 2",
        plainText: "Test message 2",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        streets: { name: "Invalid Object" }, // Invalid: object
      },
    ];

    const mockRequest = new Request(
      "http://localhost/api/messages/ingest-errors",
    );
    const response = await GET(mockRequest);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(2);

    const msg1 = data.messages.find(
      (message: { id: string }) => message.id === "msg-1",
    );
    const msg2 = data.messages.find(
      (message: { id: string }) => message.id === "msg-2",
    );

    // msg-1: Valid array should be preserved
    expect(msg1?.streets).toEqual([{ street: "ул. Витоша", from: "бул. Патриарх Евтимий", to: "пл. Св. Неделя", timespans: [{ start: "2026-01-01", end: null }] }]);

    // msg-2: Object should become undefined
    expect(msg2?.streets).toBeUndefined();
  });

  it("should validate cadastralProperties field as array and fallback to undefined for non-arrays", async () => {
    const now = new Date();

    mockMessagesData = [
      {
        _id: "msg-1",
        text: "Test message 1",
        plainText: "Test message 1",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        cadastralProperties: [{ identifier: "УПИ-123", timespans: [{ start: "2026-01-01", end: "2026-01-02" }] }], // Valid CadastralProperty
      },
      {
        _id: "msg-2",
        text: "Test message 2",
        plainText: "Test message 2",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        cadastralProperties: 123, // Invalid: number
      },
    ];

    const mockRequest = new Request(
      "http://localhost/api/messages/ingest-errors",
    );
    const response = await GET(mockRequest);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(2);

    const msg1 = data.messages.find(
      (message: { id: string }) => message.id === "msg-1",
    );
    const msg2 = data.messages.find(
      (message: { id: string }) => message.id === "msg-2",
    );

    // msg-1: Valid array should be preserved
    expect(msg1?.cadastralProperties).toEqual([{ identifier: "УПИ-123", timespans: [{ start: "2026-01-01", end: "2026-01-02" }] }]);

    // msg-2: Number should become undefined
    expect(msg2?.cadastralProperties).toBeUndefined();
  });

  it("should validate busStops field as array and fallback to undefined for non-arrays", async () => {
    const now = new Date();

    mockMessagesData = [
      {
        _id: "msg-1",
        text: "Test message 1",
        plainText: "Test message 1",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        busStops: ["Спирка 1"], // Valid string array
      },
      {
        _id: "msg-2",
        text: "Test message 2",
        plainText: "Test message 2",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        busStops: undefined, // Invalid: undefined
      },
    ];

    const mockRequest = new Request(
      "http://localhost/api/messages/ingest-errors",
    );
    const response = await GET(mockRequest);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(2);

    const msg1 = data.messages.find(
      (message: { id: string }) => message.id === "msg-1",
    );
    const msg2 = data.messages.find(
      (message: { id: string }) => message.id === "msg-2",
    );

    // msg-1: Valid array should be preserved
    expect(msg1?.busStops).toEqual(["Спирка 1"]);

    // msg-2: Undefined should remain undefined
    expect(msg2?.busStops).toBeUndefined();
  });

  it("should handle messages with missing geoJson and no location fields", async () => {
    const now = new Date();

    mockMessagesData = [
      {
        _id: "msg-1",
        text: "Test message without geoJson",
        plainText: "Test message without geoJson",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        // No geoJson, no location fields
      },
    ];

    const mockRequest = new Request(
      "http://localhost/api/messages/ingest-errors",
    );
    const response = await GET(mockRequest);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(1);

    // All location fields should be undefined
    expect(data.messages[0].pins).toBeUndefined();
    expect(data.messages[0].streets).toBeUndefined();
    expect(data.messages[0].cadastralProperties).toBeUndefined();
    expect(data.messages[0].busStops).toBeUndefined();
  });

  it("should preserve all location fields when they are valid arrays", async () => {
    const now = new Date();

    mockMessagesData = [
      {
        _id: "msg-1",
        text: "Test message with all location fields",
        plainText: "Test message with all location fields",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        sourceUrl: "https://example.com",
        categories: [],
        ingestErrors: [geocodingFailure],
        pins: [{ address: "ул. Витоша 1", timespans: [{ start: "2026-01-01", end: null }] }],
        streets: [{ street: "ул. Витоша", from: "бул. Патриарх Евтимий", to: "пл. Св. Неделя", timespans: [{ start: "2026-01-01", end: null }] }],
        cadastralProperties: [{ identifier: "УПИ-123", timespans: [{ start: "2026-01-01", end: "2026-01-02" }] }],
        busStops: ["Спирка 1"],
      },
    ];

    const mockRequest = new Request(
      "http://localhost/api/messages/ingest-errors",
    );
    const response = await GET(mockRequest);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(1);

    // All location fields should be preserved
    expect(data.messages[0].pins).toEqual([
      { address: "ул. Витоша 1", timespans: [{ start: "2026-01-01", end: null }] },
    ]);
    expect(data.messages[0].streets).toEqual([{ street: "ул. Витоша", from: "бул. Патриарх Евтимий", to: "пл. Св. Неделя", timespans: [{ start: "2026-01-01", end: null }] }]);
    expect(data.messages[0].cadastralProperties).toEqual([
      { identifier: "УПИ-123", timespans: [{ start: "2026-01-01", end: "2026-01-02" }] },
    ]);
    expect(data.messages[0].busStops).toEqual(["Спирка 1"]);
  });

  it("should return 400 when cursorFinalizedAt is provided without cursorId", async () => {
    const boundaryDate = new Date("2026-01-10T10:00:00.000Z");
    const olderDate = new Date("2026-01-09T10:00:00.000Z");

    mockMessagesData = [
      {
        _id: "msg-1",
        text: "Boundary A",
        plainText: "Boundary A",
        finalizedAt: boundaryDate,
        createdAt: boundaryDate,
        source: "test-source",
        categories: [],
      },
      {
        _id: "msg-2",
        text: "Boundary B",
        plainText: "Boundary B",
        finalizedAt: boundaryDate,
        createdAt: boundaryDate,
        source: "test-source",
        categories: [],
      },
      {
        _id: "msg-3",
        text: "Older",
        plainText: "Older",
        finalizedAt: olderDate,
        createdAt: olderDate,
        source: "test-source",
        categories: [],
      },
    ];

    const request = new Request(
      "http://localhost/api/messages/ingest-errors?cursorFinalizedAt=2026-01-10T10:00:00.000Z",
    );

    const response = await GET(request);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain(
      "Both cursorFinalizedAt and cursorId must be provided together",
    );
  });

  it("should return 400 when cursorId is provided without cursorFinalizedAt", async () => {
    const request = new Request(
      "http://localhost/api/messages/ingest-errors?cursorId=msg-b",
    );

    const response = await GET(request);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain(
      "Both cursorFinalizedAt and cursorId must be provided together",
    );
  });

  it("should use cursorId as tie-breaker for same finalizedAt", async () => {
    const boundaryDate = new Date("2026-01-10T10:00:00.000Z");
    const olderDate = new Date("2026-01-09T10:00:00.000Z");

    mockMessagesData = [
      {
        _id: "msg-c",
        text: "Boundary C",
        plainText: "Boundary C",
        finalizedAt: boundaryDate,
        createdAt: boundaryDate,
        source: "test-source",
        categories: [],
      },
      {
        _id: "msg-b",
        text: "Boundary B",
        plainText: "Boundary B",
        finalizedAt: boundaryDate,
        createdAt: boundaryDate,
        source: "test-source",
        categories: [],
      },
      {
        _id: "msg-a",
        text: "Boundary A",
        plainText: "Boundary A",
        finalizedAt: boundaryDate,
        createdAt: boundaryDate,
        source: "test-source",
        categories: [],
        ingestErrors: [geocodingFailure],
      },
      {
        _id: "msg-older",
        text: "Older",
        plainText: "Older",
        finalizedAt: olderDate,
        createdAt: olderDate,
        source: "test-source",
        categories: [],
        ingestErrors: [geocodingFailure],
      },
    ];

    const request = new Request(
      "http://localhost/api/messages/ingest-errors?cursorFinalizedAt=2026-01-10T10:00:00.000Z&cursorId=msg-b",
    );

    const response = await GET(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages.map((m: { id: string }) => m.id)).toEqual([
      "msg-a",
      "msg-older",
    ]);
  });

  it("should paginate correctly when many docs share the same finalizedAt", async () => {
    const boundaryDate = new Date("2026-01-10T10:00:00.000Z");

    mockMessagesData = Array.from({ length: 60 }, (_, index) => ({
      _id: `msg-${String(index).padStart(3, "0")}`,
      text: `Boundary ${index}`,
      plainText: `Boundary ${index}`,
      finalizedAt: boundaryDate,
      createdAt: boundaryDate,
      source: "test-source",
      categories: [],
      ingestErrors: [geocodingFailure],
    }));

    const request = new Request(
      "http://localhost/api/messages/ingest-errors?cursorFinalizedAt=2026-01-10T10:00:00.000Z&cursorId=msg-040",
    );

    const response = await GET(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(12);
    expect(data.messages[0].id).toBe("msg-039");
    expect(data.messages[11].id).toBe("msg-028");
    expect(data.nextCursor).toEqual({
      finalizedAt: "2026-01-10T10:00:00.000Z",
      id: "msg-028",
    });
  });

  it("should skip records with invalid finalizedAt values", async () => {
    const validDate = new Date("2026-01-10T10:00:00.000Z");

    mockMessagesData = [
      {
        _id: "msg-invalid",
        text: "Invalid",
        plainText: "Invalid",
        finalizedAt: "not-a-date",
        createdAt: validDate,
        source: "test-source",
        categories: [],
        ingestErrors: [geocodingFailure],
      },
      {
        _id: "msg-valid",
        text: "Valid",
        plainText: "Valid",
        finalizedAt: validDate,
        createdAt: validDate,
        source: "test-source",
        categories: [],
        ingestErrors: [geocodingFailure],
      },
    ];

    const request = new Request("http://localhost/api/messages/ingest-errors");

    const response = await GET(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].id).toBe("msg-valid");
  });

  it("should apply a DB-side read limit", async () => {
    const now = new Date();

    mockMessagesData = [
      {
        _id: "msg-1",
        text: "Test message 1",
        plainText: "Test message 1",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        categories: [],
      },
    ];

    const request = new Request("http://localhost/api/messages/ingest-errors");

    const response = await GET(request);

    expect(response.status).toBe(200);
    expect(lastFindManyOptions).toMatchObject({
      limit: 500,
      orderBy: [{ field: "finalizedAt", direction: "desc" }],
    });
  });

  it("should treat empty FeatureCollection as missing geoJson", async () => {
    const now = new Date("2026-01-10T10:00:00.000Z");

    mockMessagesData = [
      {
        _id: "msg-empty-geojson",
        text: "Empty geojson",
        plainText: "Empty geojson",
        finalizedAt: now,
        createdAt: now,
        source: "test-source",
        categories: [],
        ingestErrors: [geocodingFailure],
        geoJson: { type: "FeatureCollection", features: [] },
      },
    ];

    const request = new Request("http://localhost/api/messages/ingest-errors");
    const response = await GET(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].id).toBe("msg-empty-geojson");
  });

  it("should return nextCursor when fetch limit is reached even with sparse candidates", async () => {
    const start = new Date("2026-01-10T10:00:00.000Z").getTime();

    mockMessagesData = Array.from({ length: 510 }, (_, index) => {
      const finalizedAt = new Date(start - index * 60_000);
      const base = {
        _id: `msg-${String(index).padStart(3, "0")}`,
        text: `Message ${index}`,
        plainText: `Message ${index}`,
        finalizedAt,
        createdAt: finalizedAt,
        source: "test-source",
        categories: [],
      };

      if (index === 502) {
        return { ...base, ingestErrors: [geocodingFailure] };
      }

      return base;
    });

    const request = new Request("http://localhost/api/messages/ingest-errors");
    const response = await GET(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toEqual([]);
    expect(data.nextCursor).toMatchObject({ id: "msg-499" });

    const nextPage = new URL(request.url);
    nextPage.searchParams.set("cursorId", data.nextCursor.id);
    nextPage.searchParams.set("cursorFinalizedAt", data.nextCursor.finalizedAt);
    const nextResponse = await GET(new Request(nextPage));
    const nextData = await nextResponse.json();

    expect(nextResponse.status).toBe(200);
    expect(nextData.messages).toMatchObject([{ id: "msg-502" }]);
    expect(nextData.nextCursor).toBeUndefined();
  });

  it.each([
    { label: "an object", id: { value: "msg-11" } },
    { label: "an empty string", id: "" },
  ])("omits the next cursor when its ID is $label", async ({ id }) => {
    const start = Date.parse("2026-01-10T10:00:00.000Z");
    mockMessagesData = Array.from({ length: 13 }, (_, index) => {
      const finalizedAt = new Date(start - index * 60_000);
      return {
        _id: index === 11 ? id : `msg-${index}`,
        createdAt: finalizedAt,
        finalizedAt,
        ingestErrors: [geocodingFailure],
      };
    });

    const response = await GET(
      new Request("http://localhost/api/messages/ingest-errors"),
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toHaveLength(12);
    expect(data.nextCursor).toBeUndefined();
  });

  it("reports recorded failures while excluding expected no-geometry rows", async () => {
    const now = new Date("2026-01-10T10:00:00.000Z");
    const message = { text: "Test notice", createdAt: now, finalizedAt: now };
    mockMessagesData = [
      { ...message, _id: "weather-alert", cityWide: true },
      { ...message, _id: "unreadable", isUnreadable: true, ingestErrors: [] },
      { ...message, _id: "no-recorded-error" },
      { ...message, _id: "invalid-errors", ingestErrors: [{}] },
      { ...message, _id: "legacy-citywide", cityWide: true, ingestErrors: [emptyLocationsWarning] },
      {
        ...message,
        _id: "citywide-failure",
        cityWide: true,
        ingestErrors: [emptyLocationsWarning, geocodingFailure],
      },
      { ...message, _id: "missing-locations", ingestErrors: [emptyLocationsWarning] },
      {
        ...message,
        _id: "mapped",
        ingestErrors: [geocodingFailure],
        geoJson: {
          type: "FeatureCollection",
          features: [{ type: "Feature", geometry: { type: "Point", coordinates: [23.3, 42.7] }, properties: {} }],
        },
      },
    ];

    const request = new Request("http://localhost/api/messages/ingest-errors");
    const response = await GET(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.messages).toMatchObject([
      { id: "missing-locations", ingestErrors: [emptyLocationsWarning] },
      { id: "citywide-failure", ingestErrors: [emptyLocationsWarning, geocodingFailure] },
    ]);
  });
});
