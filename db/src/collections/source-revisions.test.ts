import { describe, expect, it, vi } from "vitest";
import type { DbClient } from "../types";
import {
  SOURCE_REVISIONS_COLLECTION,
  SOURCE_REVISION_STATES_COLLECTION,
  SourceRevisionsRepository,
  type SourceRevisionObservation,
} from "./source-revisions";

const first: SourceRevisionObservation = {
  sourceType: "toplo-bg",
  locality: "bg.sofia",
  identifier: "https://toplo.bg/incidents/incident-one",
  fingerprint: "original-content",
  observedAt: "2026-11-11T15:11:23.000Z",
  evidence: { estimatedEnd: "2026-11-12T08:00:00Z", accidentId: "first-id" },
};

const second: SourceRevisionObservation = {
  ...first,
  fingerprint: "revised-content",
  observedAt: "2026-11-11T15:55:42.000Z",
  evidence: { estimatedEnd: "2026-11-13T08:00:00Z", accidentId: "second-id" },
};

function createRepository(duplicateCode: string | number = 6) {
  const collections = new Map<string, Map<string, Record<string, unknown>>>([
    [SOURCE_REVISIONS_COLLECTION, new Map()],
    [SOURCE_REVISION_STATES_COLLECTION, new Map()],
  ]);
  let stateWriteError: Error | undefined;
  const db: DbClient = {
    findOne: async (collection, id) => {
      return collections.get(collection)?.get(id) ?? null;
    },
    findMany: async (collection, options) => {
      const entries = Array.from(collections.get(collection)?.values() ?? []);
      return entries.filter((record) => {
        return options?.where?.every((filter) => {
          return filter.op === "==" && record[filter.field] === filter.value;
        });
      });
    },
    createOne: async (collection, data, id) => {
      if (stateWriteError && collection === SOURCE_REVISION_STATES_COLLECTION) {
        const error = stateWriteError;
        stateWriteError = undefined;
        throw error;
      }
      const records = collections.get(collection)!;
      if (records.has(id)) {
        throw Object.assign(new Error("Document already exists"), { code: duplicateCode });
      }
      records.set(id, { ...data, _id: id });
      return id;
    },
    compareAndUpdate: async (collection, id, tokenField, expectedToken, data) => {
      const records = collections.get(collection)!;
      const current = records.get(id);
      if (!current || current[tokenField] !== expectedToken) {
        return false;
      }
      records.set(id, { ...current, ...data });
      return true;
    },
    insertOne: vi.fn(),
    updateOne: vi.fn(),
    deleteOne: vi.fn(),
    deleteMany: vi.fn(),
    batchWrite: vi.fn(),
    count: vi.fn(),
    close: vi.fn(),
  };
  return {
    db,
    repository: new SourceRevisionsRepository(db),
    revisions: collections.get(SOURCE_REVISIONS_COLLECTION)!,
    failNextStateCreate(error: Error) {
      stateWriteError = error;
    },
  };
}

describe("SourceRevisionsRepository", () => {
  it("retains A to B to A as three linked immutable revisions", async () => {
    const { repository, revisions } = createRepository();
    const initial = await repository.acceptObservation(first);
    const revised = await repository.acceptObservation(second);
    const reverted = await repository.acceptObservation({
      ...first,
      observedAt: "2026-11-11T16:30:00Z",
    });

    expect(initial.status).toBe("accepted");
    expect(revised.status).toBe("accepted");
    expect(reverted.status).toBe("accepted");
    expect(revisions.size).toBe(3);
    expect(await repository.findRevision(initial.state.revisionId)).toEqual({
      ...first,
      id: initial.state.revisionId,
      previousRevisionId: null,
    });
    expect(await repository.findRevision(revised.state.revisionId)).toMatchObject({
      evidence: second.evidence,
      previousRevisionId: initial.state.revisionId,
    });
    expect(await repository.findRevision(reverted.state.revisionId)).toMatchObject({
      evidence: first.evidence,
      previousRevisionId: revised.state.revisionId,
    });
  });

  it("advances the watermark on unchanged content and rejects delayed changes", async () => {
    const { repository, revisions } = createRepository();
    const initial = await repository.acceptObservation(first);
    const observedAt = "2026-11-11T16:30:00.000Z";
    const unchanged = await repository.acceptObservation({
      ...first,
      observedAt,
      evidence: { ...first.evidence, accidentId: "different-id" },
    });

    expect(unchanged).toEqual({
      status: "unchanged",
      state: { ...initial.state, observedAt },
    });
    await expect(repository.acceptObservation(second)).resolves.toEqual({
      status: "stale",
      state: unchanged.state,
    });
    expect(revisions.size).toBe(1);
  });

  it("retries interrupted publication using the same evidence record", async () => {
    const { repository, revisions, failNextStateCreate } = createRepository();
    failNextStateCreate(new Error("state write unavailable"));
    await expect(repository.acceptObservation(first)).rejects.toThrow("state write unavailable");
    await expect(repository.findState(first)).resolves.toBeNull();
    expect(revisions.size).toBe(1);

    const result = await repository.acceptObservation(first);

    expect(result.status).toBe("accepted");
    expect(revisions.size).toBe(1);
    expect(revisions.has(result.state.revisionId)).toBe(true);
    await expect(repository.findState(first)).resolves.toEqual(result.state);
  });

  it.each([6, 11000, "already-exists"])(
    "converges on one published revision for duplicate code %s under concurrent retries",
    async (duplicateCode) => {
      const { repository, revisions } = createRepository(duplicateCode);
      const results = await Promise.all([
        repository.acceptObservation(first),
        repository.acceptObservation(first),
      ]);

      expect(results.map(({ status }) => {
        return status;
      }).sort()).toEqual(["accepted", "unchanged"]);
      expect(results[0].state).toEqual(results[1].state);
      expect(revisions.size).toBe(1);
    },
  );

  it("keeps a slow worker from publishing over a newer revision", async () => {
    const { db, repository } = createRepository();
    const initial = await repository.acceptObservation(first);
    const compareAndUpdate = db.compareAndUpdate!;
    let releaseSlowWorker!: () => void;
    const slowWorkerWait = new Promise<void>((resolve) => {
      releaseSlowWorker = resolve;
    });
    let notifyStarted!: () => void;
    const slowWorkerStarted = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    db.compareAndUpdate = async (collection, id, tokenField, expectedToken, data) => {
      if (data.observedAt === second.observedAt) {
        notifyStarted();
        await slowWorkerWait;
      }
      return compareAndUpdate(collection, id, tokenField, expectedToken, data);
    };

    const slowWorker = repository.acceptObservation(second);
    await slowWorkerStarted;
    const newer = await repository.acceptObservation({
      ...second,
      observedAt: "2026-11-11T16:30:00Z",
      fingerprint: "newest-content",
    });
    releaseSlowWorker();

    await expect(slowWorker).resolves.toEqual({ status: "stale", state: newer.state });
    await expect(repository.findRevision(newer.state.revisionId)).resolves.toMatchObject({
      previousRevisionId: initial.state.revisionId,
    });
  });

  it("only checkpoints the current revision and retries pending items by source and locality", async () => {
    const { repository } = createRepository();
    const initial = await repository.acceptObservation(first);
    const other = await repository.acceptObservation({ ...first, locality: "bg.plovdiv" });
    await expect(repository.markProcessed(first, initial.state.revisionId, "baseline"))
      .resolves.toBe(true);
    await expect(repository.markProcessed(first, initial.state.revisionId, "baseline"))
      .resolves.toBe(true);
    await expect(repository.markProcessed(first, initial.state.revisionId, "review"))
      .resolves.toBe(false);

    const revised = await repository.acceptObservation(second);
    await expect(repository.markProcessed(first, initial.state.revisionId, "applied"))
      .resolves.toBe(false);
    await expect(repository.findPending(first.sourceType, first.locality))
      .resolves.toEqual([revised.state]);
    await expect(repository.findPending(first.sourceType, other.state.locality))
      .resolves.toEqual([other.state]);

    await expect(repository.markProcessed(first, revised.state.revisionId, "review"))
      .resolves.toBe(true);
    await expect(repository.findState(first)).resolves.toMatchObject({
      processedRevisionId: revised.state.revisionId,
      projectedRevisionId: initial.state.revisionId,
      lastOutcome: "review",
    });
    await expect(repository.findPending(first.sourceType, first.locality))
      .resolves.toEqual([]);
  });

  it("requires atomic conditional writes", async () => {
    const { db, repository, revisions } = createRepository();
    delete db.compareAndUpdate;

    await expect(repository.acceptObservation(first)).rejects.toThrow("atomic conditional updates");
    expect(revisions.size).toBe(0);
  });

  it("checkpoints the projected predecessor when a later revision needs review", async () => {
    const { repository } = createRepository();
    const initial = await repository.acceptObservation(first);
    const revised = await repository.acceptObservation(second);

    await expect(repository.markProcessed(first, revised.state.revisionId, "review", initial.state.revisionId))
      .resolves.toBe(true);
    await expect(repository.findState(first)).resolves.toMatchObject({
      processedRevisionId: revised.state.revisionId,
      projectedRevisionId: initial.state.revisionId,
      lastOutcome: "review",
    });
  });
});
