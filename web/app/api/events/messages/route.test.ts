import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { findByEventId, findByIds } = vi.hoisted(() => ({
  findByEventId: vi.fn(),
  findByIds: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: vi.fn().mockResolvedValue({
    eventMessages: { findByEventId },
    messages: { findByIds },
  }),
}));

const eventId = "event-1";
const createdAt = "2026-07-08T09:00:00.000Z";

function request() {
  return new Request(`http://localhost/api/events/messages?eventId=${eventId}`);
}

describe("GET /api/events/messages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("bulk fetches linked messages and returns them in link order", async () => {
    const links = ["b", "deleted", "a", "b", "", 42].map(
      (messageId, index) => ({
        _id: `link-${index}`,
        eventId,
        messageId,
        createdAt,
      }),
    );
    findByEventId.mockResolvedValue(links);
    findByIds.mockResolvedValue([
      { _id: "a", text: "Message A", createdAt },
      { _id: "b", text: "Message B", createdAt },
    ]);

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(findByEventId).toHaveBeenCalledExactlyOnceWith(eventId);
    expect(findByIds).toHaveBeenCalledExactlyOnceWith(["b", "deleted", "a", "b"]);
    expect(await response.json()).toMatchObject({
      messages: [
        { id: "b", text: "Message B" },
        { id: "a", text: "Message A" },
        { id: "b", text: "Message B" },
      ],
      eventMessages: links.map(({ _id, eventId, messageId, createdAt }) => ({
        id: _id,
        eventId,
        messageId: typeof messageId === "string" ? messageId : "",
        createdAt,
      })),
    });
  });

  it("skips the message lookup when the event has no links", async () => {
    findByEventId.mockResolvedValue([]);

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ messages: [], eventMessages: [] });
    expect(findByIds).not.toHaveBeenCalled();
  });
});
