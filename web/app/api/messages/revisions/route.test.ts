import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { captureException, findById, getDb, getMessageRevisionHistory } = vi.hoisted(() => ({
  captureException: vi.fn(),
  findById: vi.fn(),
  getDb: vi.fn(),
  getMessageRevisionHistory: vi.fn(),
}));

vi.mock("@sentry/nextjs", () => ({ captureException }));
vi.mock("@/lib/db", () => ({ getDb }));
vi.mock("@/lib/message-revision-history", () => ({ getMessageRevisionHistory }));

describe("GET /api/messages/revisions", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getDb.mockResolvedValue({ messages: { findById } });
  });

  it("rejects an invalid ID before opening the database", async () => {
    const response = await GET(new Request("http://localhost/api/messages/revisions?id=invalid"));

    expect(response.status).toBe(400);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown message", async () => {
    findById.mockResolvedValue(null);
    const response = await GET(new Request("http://localhost/api/messages/revisions?id=aB3xYz12"));

    expect(response.status).toBe(404);
    expect(getMessageRevisionHistory).not.toHaveBeenCalled();
  });

  it("returns null history when a message has no projected revisions", async () => {
    findById.mockResolvedValue({ _id: "aB3xYz12", source: "sofia-bg" });
    getMessageRevisionHistory.mockResolvedValue(null);
    const response = await GET(new Request("http://localhost/api/messages/revisions?id=aB3xYz12"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ history: null });
  });

  it("returns only the history payload for a known message", async () => {
    const message = { _id: "aB3xYz12", sourceDocumentId: "internal-source-id" };
    const history = { entries: [{ observedAt: "2026-12-03T10:00:00Z", estimatedEnd: "2026-12-03T18:00:00Z" }], hasMore: false };
    findById.mockResolvedValue(message);
    getMessageRevisionHistory.mockResolvedValue(history);
    const response = await GET(new Request("http://localhost/api/messages/revisions?id=aB3xYz12"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ history });
    expect(findById).toHaveBeenCalledExactlyOnceWith("aB3xYz12");
    expect(getMessageRevisionHistory).toHaveBeenCalledWith({ messages: { findById } }, message);
  });

  it("reports an unexpected database error and returns 500", async () => {
    const error = new Error("Unavailable");
    findById.mockRejectedValue(error);
    const response = await GET(new Request("http://localhost/api/messages/revisions?id=aB3xYz12"));

    expect(response.status).toBe(500);
    expect(captureException).toHaveBeenCalledExactlyOnceWith(error);
  });
});
