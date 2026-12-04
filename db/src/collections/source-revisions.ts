import { createHash, randomUUID } from "node:crypto";
import type { DbClient } from "../types";

export const SOURCE_REVISIONS_COLLECTION = "sourceRevisions";
export const SOURCE_REVISION_STATES_COLLECTION = "sourceRevisionStates";

export type SourceRevisionItem = {
  sourceType: string;
  locality: string;
  identifier: string;
};

export type SourceRevisionObservation = SourceRevisionItem & {
  observedAt: string;
  fingerprint: string;
  evidence: Record<string, unknown>;
};

export type SourceRevision = SourceRevisionObservation & {
  id: string;
  previousRevisionId: string | null;
};

export type SourceRevisionOutcome = "baseline" | "applied" | "review" | "stale";

export type SourceRevisionState = SourceRevisionItem & {
  /** Latest accepted observation, including unchanged observations. */
  observedAt: string;
  fingerprint: string;
  revisionId: string;
  processedRevisionId: string | null;
  /** Latest revision reflected in the resident-facing event. */
  projectedRevisionId: string | null;
  lastOutcome: SourceRevisionOutcome | null;
};

export type SourceRevisionAcceptance = {
  status: "accepted" | "unchanged" | "stale";
  state: SourceRevisionState;
};

type StoredState = SourceRevisionState & {
  token: string;
  pendingScope: string | null;
};

function hash(parts: (string | null)[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function itemId(item: SourceRevisionItem): string {
  return hash([item.sourceType, item.locality, item.identifier]);
}

function pendingScope(sourceType: string, locality: string): string {
  return hash([sourceType, locality]);
}

function readString(data: Record<string, unknown>, field: string): string {
  const value = data[field];
  if (typeof value !== "string") {
    throw new TypeError(`Invalid stored source revision field: ${field}`);
  }
  return value;
}

function readNullableString(data: Record<string, unknown>, field: string): string | null {
  return data[field] === null ? null : readString(data, field);
}

function readItem(data: Record<string, unknown>): SourceRevisionItem {
  return {
    sourceType: readString(data, "sourceType"),
    locality: readString(data, "locality"),
    identifier: readString(data, "identifier"),
  };
}

function readOutcome(value: unknown): SourceRevisionOutcome | null {
  if (value === null || value === "baseline" || value === "applied" || value === "review" || value === "stale") {
    return value;
  }
  throw new Error("Invalid stored source revision outcome");
}

function readState(data: Record<string, unknown>): StoredState {
  return {
    ...readItem(data),
    observedAt: readString(data, "observedAt"),
    fingerprint: readString(data, "fingerprint"),
    revisionId: readString(data, "revisionId"),
    processedRevisionId: readNullableString(data, "processedRevisionId"),
    projectedRevisionId: readNullableString(data, "projectedRevisionId"),
    lastOutcome: readOutcome(data.lastOutcome),
    token: readString(data, "token"),
    pendingScope: readNullableString(data, "pendingScope"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function publicState(stored: StoredState): SourceRevisionState {
  return {
    sourceType: stored.sourceType,
    locality: stored.locality,
    identifier: stored.identifier,
    observedAt: stored.observedAt,
    fingerprint: stored.fingerprint,
    revisionId: stored.revisionId,
    processedRevisionId: stored.processedRevisionId,
    projectedRevisionId: stored.projectedRevisionId,
    lastOutcome: stored.lastOutcome,
  };
}

function acceptanceForRecordedObservation(
  state: StoredState,
  observedAt: string,
  fingerprint: string,
): SourceRevisionAcceptance {
  const sameObservation = observedAt === state.observedAt && fingerprint === state.fingerprint;
  return {
    status: sameObservation ? "unchanged" : "stale",
    state: publicState(state),
  };
}

export class SourceRevisionsRepository {
  constructor(private readonly db: DbClient) {}

  async findState(item: SourceRevisionItem): Promise<SourceRevisionState | null> {
    const state = await this.findStoredState(itemId(item));
    return state && publicState(state);
  }

  async findRevision(id: string): Promise<SourceRevision | null> {
    const data = await this.db.findOne(SOURCE_REVISIONS_COLLECTION, id);
    if (!data) {
      return null;
    }
    const { evidence } = data;
    if (!isRecord(evidence)) {
      throw new Error("Invalid stored source revision evidence");
    }
    return {
      id,
      ...readItem(data),
      observedAt: readString(data, "observedAt"),
      fingerprint: readString(data, "fingerprint"),
      evidence,
      previousRevisionId: readNullableString(data, "previousRevisionId"),
    };
  }

  async findPending(
    sourceType: string,
    locality: string,
  ): Promise<SourceRevisionState[]> {
    const records = await this.db.findMany(SOURCE_REVISION_STATES_COLLECTION, {
      where: [
        { field: "pendingScope", op: "==", value: pendingScope(sourceType, locality) },
      ],
    });
    return records.map((record) => {
      return publicState(readState(record));
    });
  }

  async acceptObservation(
    observation: SourceRevisionObservation,
  ): Promise<SourceRevisionAcceptance> {
    const updateState = this.requireConditionalUpdate();
    const { sourceType, locality, identifier, fingerprint, evidence } = observation;
    const observedAt = new Date(observation.observedAt).toISOString();
    const key = itemId(observation);

    for (;;) {
      const current = await this.findStoredState(key);
      if (current && observedAt <= current.observedAt) {
        return acceptanceForRecordedObservation(current, observedAt, fingerprint);
      }

      const token = randomUUID();
      if (current?.fingerprint === fingerprint) {
        const updated = await updateState(key, current.token, { observedAt, token });
        if (updated) {
          return {
            status: "unchanged",
            state: publicState({ ...current, observedAt, token }),
          };
        }
        continue;
      }

      const previousRevisionId = current?.revisionId ?? null;
      const revisionId = hash([key, observedAt, fingerprint, previousRevisionId]);
      const revision: SourceRevision = {
        id: revisionId,
        sourceType,
        locality,
        identifier,
        observedAt,
        fingerprint,
        evidence,
        previousRevisionId,
      };
      // Only revisions reachable from the item's state form its accepted history.
      // Write the evidence first so a published head always has a revision to read.
      await this.createIfMissing(SOURCE_REVISIONS_COLLECTION, revisionId, revision);

      const nextState: StoredState = {
        sourceType,
        locality,
        identifier,
        observedAt,
        fingerprint,
        revisionId,
        processedRevisionId: current?.processedRevisionId ?? null,
        projectedRevisionId: current?.projectedRevisionId ?? null,
        lastOutcome: current?.lastOutcome ?? null,
        pendingScope: pendingScope(sourceType, locality),
        token,
      };
      const accepted = current
        ? await updateState(key, current.token, nextState)
        : await this.createIfMissing(SOURCE_REVISION_STATES_COLLECTION, key, nextState);
      if (accepted) {
        return { status: "accepted", state: publicState(nextState) };
      }
    }
  }

  async markProcessed(
    item: SourceRevisionItem,
    expectedRevisionId: string,
    outcome: SourceRevisionOutcome,
    // Review can finish a projected prefix while leaving the head unprojected.
    projectedRevisionId?: string,
  ): Promise<boolean> {
    const updateState = this.requireConditionalUpdate();
    const key = itemId(item);

    for (;;) {
      const current = await this.findStoredState(key);
      if (current?.revisionId !== expectedRevisionId) {
        return false;
      }
      if (current.processedRevisionId === expectedRevisionId) {
        return current.lastOutcome === outcome
          && (projectedRevisionId === undefined
            || current.projectedRevisionId === projectedRevisionId);
      }

      const projection = outcome === "review" ? projectedRevisionId : undefined;
      const updated = await updateState(key, current.token, {
        processedRevisionId: expectedRevisionId,
        projectedRevisionId: outcome === "baseline" || outcome === "applied"
          ? expectedRevisionId
          : projection ?? current.projectedRevisionId,
        lastOutcome: outcome,
        pendingScope: null,
        token: randomUUID(),
      });
      if (updated) {
        return true;
      }
    }
  }

  private async findStoredState(key: string): Promise<StoredState | null> {
    const data = await this.db.findOne(SOURCE_REVISION_STATES_COLLECTION, key);
    return data && readState(data);
  }

  private requireConditionalUpdate() {
    const compareAndUpdate = this.db.compareAndUpdate?.bind(this.db);
    if (!compareAndUpdate) {
      throw new Error("Source revisions require atomic conditional updates");
    }
    return (id: string, token: string, data: Record<string, unknown>) => {
      return compareAndUpdate(
        SOURCE_REVISION_STATES_COLLECTION, id, "token", token, data,
      );
    };
  }

  private async createIfMissing(
    collection: string,
    id: string,
    data: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      await this.db.createOne(collection, data, id);
      return true;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === 6 || code === 11000 || code === "already-exists") {
        return false;
      }
      throw error;
    }
  }
}
