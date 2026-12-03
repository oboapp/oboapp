import { createHash } from "node:crypto";
import type { SourceIncident } from "@oboapp/shared";

export type ToploRevisionReviewReason =
  | "different-content-item"
  | "occurrence-facts-changed"
  | "unverified-scope"
  | "unsupported-estimate";

export type ToploRevisionDecision =
  | { kind: "unchanged" }
  | { kind: "estimate-only"; reportedStart: string; previousEstimatedEnd: string; estimatedEnd: string }
  | { kind: "review"; reason: ToploRevisionReviewReason };

const earliestSupportedDate = "2025-01-01T00:00:00.000Z";

function normalizedDate(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function normalizedText(value: string): string {
  return value.normalize("NFC").replaceAll(/\s+/gu, " ").trim();
}

function occurrenceFacts(incident: SourceIncident) {
  return {
    name: normalizedText(incident.name),
    addresses: normalizedText(incident.addresses),
    type: incident.type,
    status: incident.status,
    reportedStart: normalizedDate(incident.reportedStart),
    createdAt: normalizedDate(incident.createdAt),
  };
}

/** Hash the provider facts within an item, excluding capture-local identifiers. */
export function fingerprintToploIncident(incident: SourceIncident): string {
  const facts = {
    ...occurrenceFacts(incident),
    estimatedEnd: normalizedDate(incident.estimatedEnd),
  };
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}

export function classifyToploRevision(previous: SourceIncident, current: SourceIncident): ToploRevisionDecision {
  if (previous.id !== current.id) {
    return { kind: "review", reason: "different-content-item" };
  }
  const priorFacts = occurrenceFacts(previous);
  const currentFacts = occurrenceFacts(current);
  if (JSON.stringify(priorFacts) !== JSON.stringify(currentFacts)) {
    return { kind: "review", reason: "occurrence-facts-changed" };
  }

  const previousEstimatedEnd = normalizedDate(previous.estimatedEnd);
  const estimatedEnd = normalizedDate(current.estimatedEnd);
  if (previousEstimatedEnd === estimatedEnd) {
    return { kind: "unchanged" };
  }
  if ((!currentFacts.name || currentFacts.name === normalizedText(current.id)) && !currentFacts.addresses) {
    return { kind: "review", reason: "unverified-scope" };
  }

  const { reportedStart } = currentFacts;
  // The package substitutes the start time when the provider estimate is unavailable.
  if (
    reportedStart === null || reportedStart < earliestSupportedDate ||
    previousEstimatedEnd === null || previousEstimatedEnd <= reportedStart ||
    estimatedEnd === null || estimatedEnd <= reportedStart
  ) {
    return { kind: "review", reason: "unsupported-estimate" };
  }
  return { kind: "estimate-only", reportedStart, previousEstimatedEnd, estimatedEnd };
}
