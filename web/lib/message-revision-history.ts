import type { OboDb, SourceRevision, SourceRevisionItem } from "@oboapp/db";
import { SourceIncidentSchema, SourceSnapshotSchema } from "@oboapp/shared";

const TOPLO_SOURCE = "toplo-bg";
const TOPLO_IDENTIFIER_PREFIX = "https://toplo.bg/incidents/";
const HISTORY_LIMIT = 10;

type HistoryEntry = { observedAt: string; estimatedEnd: string };

export type MessageRevisionHistory = { entries: HistoryEntry[]; hasMore: boolean };

function parseTimestamp(value: unknown): string | null {
  const parsed = SourceSnapshotSchema.shape.observedAt.safeParse(value);
  return parsed.success ? new Date(parsed.data).toISOString() : null;
}

function readHistoryEntry(revision: SourceRevision, item: SourceRevisionItem): HistoryEntry | null {
  if (
    revision.sourceType !== item.sourceType ||
    revision.locality !== item.locality ||
    revision.identifier !== item.identifier
  ) {
    return null;
  }

  const incident = SourceIncidentSchema.safeParse(revision.evidence);
  if (
    !incident.success ||
    `${TOPLO_IDENTIFIER_PREFIX}${incident.data.id}` !== item.identifier
  ) {
    return null;
  }

  const observedAt = parseTimestamp(revision.observedAt);
  const estimatedEnd = parseTimestamp(incident.data.estimatedEnd);
  return observedAt && estimatedEnd ? { observedAt, estimatedEnd } : null;
}

async function readHistory(
  db: OboDb,
  item: SourceRevisionItem,
  projectedRevisionId: string,
  messageObservedAt: string,
): Promise<MessageRevisionHistory | null> {
  const entries: HistoryEntry[] = [];
  let revisionId: string | null = projectedRevisionId;
  while (revisionId && entries.length < HISTORY_LIMIT) {
    const revision = await db.sourceRevisions.findRevision(revisionId);
    const entry = revision && readHistoryEntry(revision, item);
    const previousEntry = entries.at(-1);
    if (!revision || !entry || (
      previousEntry ? entry.observedAt >= previousEntry.observedAt : entry.observedAt !== messageObservedAt
    )) {
      return null;
    }
    entries.push(entry);
    revisionId = revision.previousRevisionId;
  }

  return entries.length > 1 ? { entries, hasMore: revisionId !== null } : null;
}

export async function getMessageRevisionHistory(
  db: OboDb,
  message: Record<string, unknown>,
): Promise<MessageRevisionHistory | null> {
  const { source, locality, sourceDocumentId } = message;
  if (
    source !== TOPLO_SOURCE ||
    typeof locality !== "string" || !locality ||
    typeof sourceDocumentId !== "string" || !sourceDocumentId
  ) {
    return null;
  }

  const observedAt = parseTimestamp(message.toploRevisionObservedAt);
  if (!observedAt) {
    return null;
  }

  const sourceDocument = await db.sources.findById(sourceDocumentId);
  const identifier = sourceDocument?.url;
  if (
    sourceDocument?.sourceType !== source ||
    sourceDocument.locality !== locality ||
    typeof identifier !== "string" || !identifier.startsWith(TOPLO_IDENTIFIER_PREFIX)
  ) {
    return null;
  }

  const item = { sourceType: source, locality, identifier };
  const state = await db.sourceRevisions.findState(item);
  if (!state?.projectedRevisionId) {
    return null;
  }

  return readHistory(db, item, state.projectedRevisionId, observedAt);
}
