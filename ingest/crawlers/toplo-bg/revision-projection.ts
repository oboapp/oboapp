import { EVENTS_COLLECTION, MESSAGES_COLLECTION, type OboDb } from "@oboapp/db";
import { encodeDocumentIdForLookup } from "@/crawlers/shared/firestore";

const SOURCE_TYPE = "toplo-bg";
const OBSERVATION_FIELD = "toploRevisionObservedAt";

export interface ToploEstimateProjection {
  locality: string;
  identifier: string;
  observedAt: string;
  reportedStart: string;
  previousEstimatedEnd: string;
  estimatedEnd: string;
  name: string;
  addresses: string;
  intermediateEstimatedEnds?: readonly string[];
  notices: readonly ToploRecordedNotice[];
}

export interface ToploRecordedNotice {
  observedAt: string;
  estimatedEnd: string;
  title: string;
  message: string;
  markdownText: string;
}

type ProjectionResult = "applied" | "review" | "retry" | "stale";
type DeferredProjection = Exclude<ProjectionResult, "applied">;
type NoticeContent = Pick<ToploRecordedNotice, "message" | "markdownText">;
type RenderEstimate = (end: string) => NoticeContent;
type SourceBaseline = {
  ids: string[];
  originalEnd: string;
  originalContent?: NoticeContent;
  renderLegacy?: RenderEstimate;
};
type ProjectionRecord = { id: string; record: Record<string, unknown> };
type VerifiedTarget = {
  token: string | null;
  observedAt: string | null;
  end: string;
  content: NoticeContent;
};
type ProjectionTarget = {
  collection: typeof EVENTS_COLLECTION | typeof MESSAGES_COLLECTION;
  id: string;
  tokenField: string;
  expectedToken: string | null;
  firstProjection: boolean;
  update: Record<string, unknown> | null;
};

function normalizedDate(value: unknown): string | null {
  if (!(value instanceof Date) && (typeof value !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/.test(value))) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function normalizeText(text: string): string {
  return text.replaceAll("\r\n", "\n").trim();
}

function matchesText(value: unknown, expected: string): boolean {
  return typeof value === "string" && normalizeText(value) === normalizeText(expected);
}

function matchesOptionalNoticeText(value: unknown, content: NoticeContent): boolean {
  return value == null || value === "" ||
    matchesText(value, content.message) || matchesText(value, content.markdownText);
}

// Match the recorded provider wording and time zone before reproducing it.
function makeLegacyRenderer(input: ToploEstimateProjection, timeZone: string): RenderEstimate {
  const dates = new Intl.DateTimeFormat("bg-BG", {
    timeZone,
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const prefix = [
    input.name,
    "",
    dates.format(new Date(input.reportedStart)),
    input.addresses,
    "",
  ].join("\n");
  return (end) => {
    const text = `${prefix}\nОчаквано възстановяване на ${dates.format(new Date(end))}`;
    return { message: text, markdownText: text };
  };
}

function hasNoticeContent(notice: ToploRecordedNotice): boolean {
  return Boolean(notice.title.trim() && notice.message.trim() && notice.markdownText.trim());
}

function findRecordedNotice(input: ToploEstimateProjection, observedAt: string, estimatedEnd: string): ToploRecordedNotice | undefined {
  return input.notices.find((notice) => {
    return normalizedDate(notice.observedAt) === observedAt &&
      normalizedDate(notice.estimatedEnd) === estimatedEnd && hasNoticeContent(notice);
  });
}

function matchesTargetContent(record: Record<string, unknown>, content: NoticeContent, isMessage: boolean): boolean {
  if (!matchesText(record.markdownText, content.markdownText) || !matchesOptionalNoticeText(record.plainText, content)) {
    return false;
  }
  return !isMessage || (matchesText(record.text, content.message) && matchesOptionalNoticeText(record.summary, content));
}

function findTargetContent(
  record: Record<string, unknown>,
  input: ToploEstimateProjection,
  baseline: SourceBaseline,
  observedAt: string | null,
  end: string,
  isMessage: boolean,
): NoticeContent | undefined {
  const content = observedAt ? findRecordedNotice(input, observedAt, end) : baseline.originalContent;
  if (content && matchesTargetContent(record, content, isMessage)) {
    return content;
  }
  const legacy = observedAt ? baseline.renderLegacy?.(end) : undefined;
  if (legacy && matchesTargetContent(record, legacy, isMessage)) {
    return legacy;
  }
  return undefined;
}

function verifyTarget(
  record: Record<string, unknown>,
  input: ToploEstimateProjection,
  baseline: SourceBaseline,
  isMessage: boolean,
): VerifiedTarget | DeferredProjection {
  const storedObservation = record[OBSERVATION_FIELD];
  const token = typeof storedObservation === "string" ? storedObservation : null;
  const observedAt = normalizedDate(token);
  if (storedObservation !== undefined && !observedAt) {
    return "review";
  }
  if (observedAt && observedAt > input.observedAt) {
    return "stale";
  }

  const start = normalizedDate(record.timespanStart);
  const end = normalizedDate(record.timespanEnd);
  if (!start || !end) {
    return "retry";
  }
  if (start !== input.reportedStart) {
    return "review";
  }
  const approvedEnds = [input.previousEstimatedEnd, ...(input.intermediateEstimatedEnds ?? []), input.estimatedEnd];
  if (observedAt ? !approvedEnds.includes(end) : end !== baseline.originalEnd) {
    return "review";
  }

  const content = findTargetContent(record, input, baseline, observedAt, end, isMessage);
  if (!content) {
    return "review";
  }
  return { token, observedAt, end, content };
}

function makeTargetUpdate(
  record: Record<string, unknown>,
  input: ToploEstimateProjection,
  before: NoticeContent,
  after: NoticeContent,
  isMessage: boolean,
): Record<string, unknown> {
  const update: Record<string, unknown> = {
    [OBSERVATION_FIELD]: input.observedAt,
    timespanEnd: isMessage ? new Date(input.estimatedEnd) : input.estimatedEnd,
    markdownText: after.markdownText,
  };
  if (record.plainText) {
    update.plainText = matchesText(record.plainText, before.message) ? after.message : after.markdownText;
  }
  if (isMessage) {
    update.text = after.message;
    if (record.summary) {
      update.summary = matchesText(record.summary, before.markdownText) ? after.markdownText : after.message;
    }
  } else {
    update.updatedAt = new Date(Math.max(Date.now(), Date.parse(String(record.updatedAt)) + 1)).toISOString();
  }
  return update;
}

function planTarget(
  collection: ProjectionTarget["collection"],
  targetRecord: ProjectionRecord,
  input: ToploEstimateProjection,
  baseline: SourceBaseline,
  latestContent: NoticeContent | undefined,
): ProjectionTarget | DeferredProjection {
  const { id, record } = targetRecord;
  const isMessage = collection === MESSAGES_COLLECTION;
  const current = verifyTarget(record, input, baseline, isMessage);
  if (typeof current === "string") {
    return current;
  }
  if (!latestContent) {
    return "review";
  }
  const updatedAt = typeof record.updatedAt === "string" ? record.updatedAt : null;
  if (!isMessage && (typeof updatedAt !== "string" || !normalizedDate(updatedAt))) {
    return "review";
  }
  const target = {
    collection,
    id,
    tokenField: isMessage ? OBSERVATION_FIELD : "updatedAt",
    expectedToken: isMessage ? current.token : updatedAt,
    firstProjection: !current.observedAt,
  };
  if (current.observedAt === input.observedAt) {
    return current.end === input.estimatedEnd ? { ...target, update: null } : "review";
  }
  return { ...target, update: makeTargetUpdate(record, input, current.content, latestContent, isMessage) };
}

function verifiedLegacyRenderer(
  source: Record<string, unknown>,
  revision: ToploEstimateProjection,
  originalEnd: string,
): RenderEstimate | undefined {
  if (!matchesText(source.title, revision.name)) {
    return undefined;
  }
  return ["UTC", "Europe/Sofia"].map((timeZone) => makeLegacyRenderer(revision, timeZone)).find((renderer) => {
    const original = renderer(originalEnd);
    return matchesText(source.markdownText ?? source.message, original.markdownText) &&
      matchesOptionalNoticeText(source.message, original);
  });
}

function matchingOriginalNotice(
  source: Record<string, unknown>,
  revision: ToploEstimateProjection,
  originalEnd: string,
): ToploRecordedNotice | undefined {
  return revision.notices.find((notice) => {
    return normalizedDate(notice.estimatedEnd) === originalEnd &&
      hasNoticeContent(notice) && matchesText(source.title, notice.title) &&
      matchesText(source.message, notice.message) && matchesText(source.markdownText, notice.markdownText);
  });
}

async function findSourceBaseline(db: OboDb, revision: ToploEstimateProjection): Promise<SourceBaseline | DeferredProjection> {
  const ids = encodeDocumentIdForLookup(revision.identifier);
  const sourceRecords = (await Promise.all(ids.map((id) => db.sources.findById(id))))
    .filter((record) => record !== null);
  if (sourceRecords.length === 0) {
    return "retry";
  }
  const [source] = sourceRecords;
  if (sourceRecords.length !== 1 || source.url !== revision.identifier ||
    source.sourceType !== SOURCE_TYPE || source.locality !== revision.locality ||
    normalizedDate(source.timespanStart) !== revision.reportedStart) {
    return "review";
  }
  const originalEnd = normalizedDate(source.timespanEnd);
  const firstObserved = normalizedDate(source.crawledAt);
  if (!originalEnd || originalEnd <= revision.reportedStart || !firstObserved) {
    return "review";
  }
  if (firstObserved >= revision.observedAt) {
    return "stale";
  }
  const renderLegacy = verifiedLegacyRenderer(source, revision, originalEnd);
  const originalContent = matchingOriginalNotice(source, revision, originalEnd) ?? renderLegacy?.(originalEnd);
  return { ids, originalEnd, originalContent, renderLegacy };
}

async function findTargetMessage(db: OboDb, ids: string[], locality: string): Promise<ProjectionRecord | DeferredProjection> {
  const messages = await db.messages.findBySourceDocumentIds(ids);
  if (messages.length === 0) {
    return "retry";
  }
  const [message] = messages;
  const messageId = message._id;
  if (messages.length !== 1 || typeof messageId !== "string" ||
    typeof message.sourceDocumentId !== "string" || !ids.includes(message.sourceDocumentId) ||
    message.source !== SOURCE_TYPE || message.locality !== locality) {
    return "review";
  }
  if (message.notificationsSent === false) {
    return "retry";
  }
  if (message.notificationsSent !== true) {
    return "review";
  }
  return { id: messageId, record: message };
}

async function findTargetEvent(db: OboDb, message: ProjectionRecord, locality: string): Promise<ProjectionRecord | DeferredProjection> {
  const links = await db.eventMessages.findByMessageId(message.id);
  if (links.length === 0) {
    return "retry";
  }
  const [link] = links;
  const eventId = link.eventId;
  if (links.length !== 1 || typeof eventId !== "string" ||
    (message.record.eventId != null && message.record.eventId !== eventId)) {
    return "review";
  }
  const [event, eventLinks] = await Promise.all([
    db.events.findById(eventId),
    db.eventMessages.findByEventId(eventId),
  ]);
  if (!event || eventLinks.length === 0) {
    return "retry";
  }
  if (eventLinks.length !== 1 || eventLinks[0].messageId !== message.id ||
    event.messageCount !== 1 || !Array.isArray(event.sources) ||
    event.sources.length !== 1 || event.sources[0] !== SOURCE_TYPE || event.locality !== locality) {
    return "review";
  }
  return { id: eventId, record: event };
}

function normalizeProjection(input: ToploEstimateProjection): ToploEstimateProjection | null {
  const observedAt = normalizedDate(input.observedAt);
  const reportedStart = normalizedDate(input.reportedStart);
  const previousEstimatedEnd = normalizedDate(input.previousEstimatedEnd);
  const estimatedEnd = normalizedDate(input.estimatedEnd);
  if (!observedAt || !reportedStart || !previousEstimatedEnd || !estimatedEnd ||
    previousEstimatedEnd <= reportedStart || estimatedEnd <= reportedStart) {
    return null;
  }
  return { ...input, observedAt, reportedStart, previousEstimatedEnd, estimatedEnd };
}

function planProjection(
  message: ProjectionRecord,
  event: ProjectionRecord,
  revision: ToploEstimateProjection,
  baseline: SourceBaseline,
): ProjectionTarget[] | DeferredProjection {
  const latestContent = findRecordedNotice(revision, revision.observedAt, revision.estimatedEnd);
  const messagePlan = planTarget(MESSAGES_COLLECTION, message, revision, baseline, latestContent);
  const eventPlan = planTarget(EVENTS_COLLECTION, event, revision, baseline, latestContent);
  if (messagePlan === "stale" || eventPlan === "stale") {
    return "stale";
  }
  if (typeof messagePlan === "string" || typeof eventPlan === "string") {
    return messagePlan === "review" || eventPlan === "review" ? "review" : "retry";
  }
  if ((messagePlan.firstProjection || eventPlan.firstProjection) && baseline.originalEnd !== revision.previousEstimatedEnd) {
    return "review";
  }
  return [messagePlan, eventPlan];
}

/** Apply a verified same-occurrence estimate to an existing one-message event. */
export async function projectToploEstimate(db: OboDb, input: ToploEstimateProjection): Promise<ProjectionResult> {
  const compareAndUpdate = db.client.compareAndUpdate?.bind(db.client);
  if (!compareAndUpdate) {
    throw new Error("Toplo revision projection requires atomic conditional updates");
  }
  const revision = normalizeProjection(input);
  if (!revision) {
    return "review";
  }
  const baseline = await findSourceBaseline(db, revision);
  if (typeof baseline === "string") {
    return baseline;
  }
  const message = await findTargetMessage(db, baseline.ids, revision.locality);
  if (typeof message === "string") {
    return message;
  }
  const event = await findTargetEvent(db, message, revision.locality);
  if (typeof event === "string") {
    return event;
  }
  const plans = planProjection(message, event, revision, baseline);
  if (typeof plans === "string") {
    return plans;
  }
  for (const { collection, id, tokenField, expectedToken, update } of plans) {
    if (update && !await compareAndUpdate(collection, id, tokenField, expectedToken, update)) {
      return "retry";
    }
  }
  return "applied";
}
