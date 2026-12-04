import type { OboDb, SourceRevision, SourceRevisionState } from "@oboapp/db";
import type { SourceContent } from "@oboapp/source-sdk";
import { SourceIncidentSchema, type SourceIncident } from "@oboapp/shared";
import { metadata } from "@oboapp/source-toplo-bg/metadata";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { classifyToploRevision, fingerprintToploIncident } from "./revision-policy";
import { projectToploEstimate, type ToploRecordedNotice } from "./revision-projection";

const noticeSchema = z.object({
  observedAt: z.iso.datetime(),
  estimatedEnd: z.iso.datetime(),
  title: z.string().min(1),
  message: z.string().min(1),
  markdownText: z.string().min(1),
});

function readNotice(value: unknown): ToploRecordedNotice | undefined {
  const parsed = noticeSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

async function captureNotice(
  fetchContent: (identifier: string) => Promise<SourceContent | null>,
  identifier: string,
  observedAt: string,
  estimatedEnd: string | null,
): Promise<ToploRecordedNotice | undefined> {
  if (!estimatedEnd) {
    return undefined;
  }
  try {
    const observedEstimate = new Date(estimatedEnd).toISOString();
    const content = await fetchContent(identifier);
    if (content?.timespanEnd === observedEstimate) {
      return readNotice({ ...content, observedAt, estimatedEnd: observedEstimate });
    }
  } catch (error) {
    logger.warn("Could not capture rendered Toplo notice", { identifier, observedAt, error });
  }
  return undefined;
}

export async function captureToploRevisions(
  db: OboDb,
  locality: string,
  observedAt: string,
  incidents: readonly SourceIncident[],
  fetchContent: (identifier: string) => Promise<SourceContent | null>,
): Promise<void> {
  for (const incident of incidents) {
    const identifier = `https://toplo.bg/incidents/${incident.id}`;
    try {
      const notice = await captureNotice(fetchContent, identifier, observedAt, incident.estimatedEnd);
      await db.sourceRevisions.acceptObservation({
        sourceType: metadata.id,
        locality,
        identifier,
        observedAt,
        fingerprint: fingerprintToploIncident(incident),
        evidence: notice ? { ...incident, notice } : incident,
      });
    } catch (error) {
      logger.warn("Toplo revision capture failed", { identifier, observedAt, error });
    }
  }
}

async function loadPendingEvidence(db: OboDb, state: SourceRevisionState): Promise<SourceRevision[]> {
  const revisions: SourceRevision[] = [];
  let revisionId: string | null = state.revisionId;
  while (revisionId) {
    const revision = await db.sourceRevisions.findRevision(revisionId);
    if (!revision) {
      throw new Error(`Missing accepted source revision ${revisionId}`);
    }
    revisions.push(revision);
    if (revisionId === state.projectedRevisionId) {
      break;
    }
    revisionId = revision.previousRevisionId;
  }
  return revisions.reverse();
}

function estimateHistory(incidents: readonly SourceIncident[]) {
  const previousEstimates: string[] = [];
  let latestSupported: { index: number; reportedStart: string; estimatedEnd: string } | undefined;
  let reviewReason: string | undefined;
  for (let index = 1; index < incidents.length; index += 1) {
    const decision = classifyToploRevision(incidents[index - 1], incidents[index]);
    if (decision.kind === "review") {
      reviewReason = decision.reason;
      break;
    }
    if (decision.kind !== "estimate-only") {
      continue;
    }
    previousEstimates.push(latestSupported?.estimatedEnd ?? decision.previousEstimatedEnd);
    latestSupported = {
      index,
      reportedStart: decision.reportedStart,
      estimatedEnd: decision.estimatedEnd,
    };
  }
  return { previousEstimates, latestSupported, reviewReason };
}

async function recordReview(
  db: OboDb,
  state: SourceRevisionState,
  reason: string,
  projectedRevisionId?: string,
): Promise<void> {
  if (await db.sourceRevisions.markProcessed(state, state.revisionId, "review", projectedRevisionId)) {
    logger.info("Toplo source revision requires review", {
      identifier: state.identifier,
      revisionId: state.revisionId,
      reason,
    });
  }
}

async function reconcileRevision(db: OboDb, state: SourceRevisionState): Promise<void> {
  if (state.lastOutcome === "review") {
    await recordReview(db, state, "an earlier change on this provider item requires review");
    return;
  }

  const revisions = await loadPendingEvidence(db, state);
  if (revisions.length === 1) {
    await db.sourceRevisions.markProcessed(state, state.revisionId, "baseline");
    return;
  }

  const incidents = revisions.map((revision) => {
    return SourceIncidentSchema.parse(revision.evidence);
  });
  const { previousEstimates, latestSupported, reviewReason } = estimateHistory(incidents);
  if (!latestSupported) {
    await recordReview(db, state, reviewReason ?? "no supported estimate transition");
    return;
  }
  const current = await db.sourceRevisions.findState(state);
  if (current?.revisionId !== state.revisionId) {
    return;
  }
  // Finish supported changes that may already be partly projected before
  // recording a newer unsupported change for review.
  const latest = incidents[latestSupported.index];
  const projected = revisions[latestSupported.index];
  const notices = revisions.slice(0, latestSupported.index + 1).flatMap((revision) => {
    const notice = readNotice(revision.evidence.notice);
    return notice?.observedAt === revision.observedAt ? [notice] : [];
  });
  const outcome = await projectToploEstimate(db, {
    locality: state.locality,
    identifier: state.identifier,
    observedAt: projected.observedAt,
    reportedStart: latestSupported.reportedStart,
    previousEstimatedEnd: previousEstimates[0],
    estimatedEnd: latestSupported.estimatedEnd,
    name: latest.name,
    addresses: latest.addresses,
    intermediateEstimatedEnds: previousEstimates.slice(1),
    notices,
  });
  if (outcome === "retry") {
    return;
  }
  if (outcome === "review") {
    await recordReview(db, state, "could not verify the linked message and event against the estimate history");
  } else if (reviewReason) {
    await recordReview(db, state, reviewReason, outcome === "applied" ? projected.id : undefined);
  } else {
    await db.sourceRevisions.markProcessed(state, state.revisionId, outcome);
  }
}

export async function reconcileToploRevisions(db: OboDb, locality: string): Promise<void> {
  try {
    const pending = await db.sourceRevisions.findPending(metadata.id, locality);
    for (const state of pending) {
      try {
        await reconcileRevision(db, state);
      } catch (error) {
        logger.warn("Toplo revision reconciliation will retry", { identifier: state.identifier, error });
      }
    }
  } catch (error) {
    logger.warn("Could not load pending Toplo source revisions", { locality, error });
  }
}
