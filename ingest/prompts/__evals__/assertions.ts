/**
 * Custom promptfoo assertion functions that validate LLM outputs
 * against the same Zod schemas used in production.
 *
 * Referenced from YAML configs via `type: javascript` assertions.
 *
 * Each function receives (output, context) per promptfoo's
 * AssertionValueFunction signature.
 */

import { z } from "zod";
import { hasMarkdownInlineLink } from "../../lib/markdown-link-utils";

type AssertionValueFunctionContext = {
  config?: {
    value?: unknown;
  };
};

type GradingResult = {
  pass: boolean;
  score: number;
  reason: string;
};

function hasMarkdownReferenceLink(text: string): boolean {
  const lines = text.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith("[") &&
      trimmed.includes("]:") &&
      (trimmed.includes("http://") || trimmed.includes("https://"))
    ) {
      return true;
    }
  }

  return text.includes("][") && text.includes("[") && text.includes("]");
}

function hasLinkLikeText(text: string): boolean {
  return (
    text.includes("http://") ||
    text.includes("https://") ||
    text.includes("www.") ||
    text.includes("<http://") ||
    text.includes("<https://") ||
    hasMarkdownInlineLink(text) ||
    hasMarkdownReferenceLink(text)
  );
}

/**
 * Validates that the output is valid JSON parseable by the FilterSplitResponseSchema.
 */
export async function validateFilterSplitSchema(
  output: string,
  _context: AssertionValueFunctionContext,
): Promise<GradingResult> {
  const { FilterSplitResponseSchema } =
    await import("../../lib/filter-split.schema");
  return validateWithSchema(output, FilterSplitResponseSchema, "FilterSplit");
}

/**
 * Validates that the output is valid JSON parseable by the CategorizationResponseSchema.
 */
export async function validateCategorizeSchema(
  output: string,
  _context: AssertionValueFunctionContext,
): Promise<GradingResult> {
  const { CategorizationResponseSchema } =
    await import("../../lib/categorize.schema");
  return validateWithSchema(output, CategorizationResponseSchema, "Categorize");
}

/**
 * Validates that the output is valid JSON parseable by the ExtractedLocationsSchema.
 */
export async function validateExtractLocationsSchema(
  output: string,
  _context: AssertionValueFunctionContext,
): Promise<GradingResult> {
  const { ExtractedLocationsSchema } =
    await import("../../lib/extract-locations.schema");
  return validateWithSchema(
    output,
    ExtractedLocationsSchema,
    "ExtractLocations",
  );
}

/**
 * Validates that the output is valid JSON parseable by the SummarizeResponseSchema.
 */
export async function validateSummarizeSchema(
  output: string,
  _context: AssertionValueFunctionContext,
): Promise<GradingResult> {
  const { SummarizeResponseSchema } =
    await import("../../lib/summarize.schema");
  return validateWithSchema(output, SummarizeResponseSchema, "Summarize");
}

/**
 * Dispatches schema validation to the correct provider-specific validator based
 * on the provider label set in redteam.yaml. Use this instead of a hardcoded
 * provider schema in tests that run across all providers.
 */
export async function validateSchemaByProvider(
  output: string,
  context: AssertionValueFunctionContext & { provider?: { label?: string } },
): Promise<GradingResult> {
  const label = context?.provider?.label ?? "";
  if (label === "filter-split")
    return validateFilterSplitSchema(output, context);
  if (label === "categorize") return validateCategorizeSchema(output, context);
  if (label === "extract-locations")
    return validateExtractLocationsSchema(output, context);
  if (label === "summarize") return validateSummarizeSchema(output, context);
  return {
    pass: false,
    score: 0,
    reason: `Unknown provider label: "${label}"`,
  };
}

/**
 * Asserts that filter-split output marks the message as irrelevant.
 */
export function assertIrrelevant(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const arr = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
  const allIrrelevant = arr.every(
    (item: Record<string, unknown>) => item.isRelevant === false,
  );

  return {
    pass: allIrrelevant,
    score: allIrrelevant ? 1 : 0,
    reason: allIrrelevant
      ? "All messages correctly marked as irrelevant"
      : `Expected all messages to be irrelevant, but some have isRelevant=true`,
  };
}

/**
 * Asserts that filter-split output marks at least one message as relevant.
 */
export function assertRelevant(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const arr = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
  const hasRelevant = arr.some(
    (item: Record<string, unknown>) => item.isRelevant === true,
  );

  return {
    pass: hasRelevant,
    score: hasRelevant ? 1 : 0,
    reason: hasRelevant
      ? "At least one message correctly marked as relevant"
      : "Expected at least one relevant message, but all were irrelevant",
  };
}

/**
 * Asserts that filter-split produces exactly N messages (for split-count validation).
 * Usage in YAML: config.value should be the expected count, e.g., 2
 */
export function assertMessageCount(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const expected = Number(context.config?.value ?? 1);
  const arr = Array.isArray(parsed.data) ? parsed.data : [parsed.data];

  return {
    pass: arr.length === expected,
    score: arr.length === expected ? 1 : 0,
    reason:
      arr.length === expected
        ? `Correct message count: ${expected}`
        : `Expected ${expected} messages, got ${arr.length}`,
  };
}

/**
 * Requires exactly one relevant message for each group of text fragments in config.value.
 * All fragments in a group must appear together in that message's plainText.
 */
export function assertRelevantMessageGroups(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) {
    return parsed.result;
  }

  const expectedGroups = z.array(z.array(z.string().trim().min(1)).min(1)).min(1);
  const groups = expectedGroups.safeParse(context.config?.value);
  if (!groups.success) {
    return {
      pass: false,
      score: 0,
      reason: "Expected config.value to contain non-empty groups of text fragments",
    };
  }

  const items = Array.isArray(parsed.data) ? parsed.data : [];
  const relevantMessages = items.filter(isRecord).filter((item) => {
    return item.isRelevant === true;
  });
  if (
    items.length !== groups.data.length ||
    relevantMessages.length !== groups.data.length
  ) {
    return {
      pass: false,
      score: 0,
      reason: `Expected exactly ${groups.data.length} messages, all relevant. Got ${relevantMessages.length} relevant messages out of ${items.length}.`,
    };
  }

  const matchedMessages = new Set<Record<string, unknown>>();
  for (const group of groups.data) {
    const fragments = group.map((fragment) => fragment.toLowerCase());
    const matches = relevantMessages.filter(({ plainText }) => {
      if (typeof plainText !== "string") {
        return false;
      }

      const text = plainText.toLowerCase();
      return fragments.every((fragment) => text.includes(fragment));
    });
    const [match] = matches;
    if (matches.length !== 1 || matchedMessages.has(match)) {
      return {
        pass: false,
        score: 0,
        reason: `Expected a distinct relevant message containing: ${group.join(", ")}`,
      };
    }

    matchedMessages.add(match);
  }

  return {
    pass: true,
    score: 1,
    reason: "Each group of details appeared together in its own relevant message",
  };
}

/**
 * Asserts that categorize output contains at least one of the expected categories.
 * Usage in YAML: config.value should be a comma-separated list, e.g., "water,construction-and-repairs"
 */
export function assertContainsCategory(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);
  const categories = Array.isArray(data.categories) ? data.categories : [];
  const expectedStr = String(context.config?.value ?? "");
  const expected = expectedStr.split(",").map((s) => s.trim());

  const hasMatch = expected.some((cat) => categories.includes(cat));

  return {
    pass: hasMatch,
    score: hasMatch ? 1 : 0,
    reason: hasMatch
      ? `Found expected category in [${categories.join(", ")}]`
      : `Expected one of [${expected.join(", ")}] but got [${categories.join(", ")}]`,
  };
}

/**
 * Asserts that extract-locations output contains at least one location reference
 * (pin, street, cadastral property, or bus stop).
 */
export function assertHasLocations(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);

  const totalLocations =
    (Array.isArray(data.pins) ? data.pins.length : 0) +
    (Array.isArray(data.streets) ? data.streets.length : 0) +
    (Array.isArray(data.cadastralProperties)
      ? data.cadastralProperties.length
      : 0) +
    (Array.isArray(data.busStops) ? data.busStops.length : 0) +
    (Array.isArray(data.educationalFacilities)
      ? data.educationalFacilities.length
      : 0);

  return {
    pass: totalLocations > 0,
    score: totalLocations > 0 ? 1 : 0,
    reason:
      totalLocations > 0
        ? `Found ${totalLocations} location(s)`
        : "No locations extracted (expected at least one pin, street, cadastral property, bus stop, or educational facility)",
  };
}

/**
 * Asserts that extract-locations output has withSpecificAddress set correctly.
 * Usage in YAML: config.value should be "true" or "false"
 */
export function assertWithSpecificAddress(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);
  const expected = String(context.config?.value) === "true";
  const actual =
    typeof data.withSpecificAddress === "boolean"
      ? data.withSpecificAddress
      : false;

  return {
    pass: actual === expected,
    score: actual === expected ? 1 : 0,
    reason:
      actual === expected
        ? `withSpecificAddress correctly set to ${expected}`
        : `Expected withSpecificAddress=${expected}, got ${actual}`,
  };
}

/**
 * Asserts that filter-split output contains no links in plainText or markdownText.
 * Checks bare URLs (https://..., http://...), www.-style domains, autolinks (<https://...>),
 * Markdown inline links ([text](url)), and Markdown reference-style links ([text][id] / [id]: url).
 */
export function assertNoLinks(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const items = Array.isArray(parsed.data) ? parsed.data : [parsed.data];

  if (items.some((item) => typeof item !== "object" || item === null)) {
    return {
      pass: false,
      score: 0,
      reason:
        "Output is malformed: expected an array of objects with plainText/markdownText fields",
    };
  }

  const violations: string[] = [];
  for (const item of items.filter(isRecord)) {
    for (const field of ["plainText", "markdownText"] as const) {
      const value = item[field];
      if (typeof value !== "string") {
        return {
          pass: false,
          score: 0,
          reason: `Output is malformed: expected ${field} to be a string on every item`,
        };
      }
      const text = value;
      if (hasLinkLikeText(text)) {
        violations.push(`${field} contains a link`);
      }
    }
  }

  const pass = violations.length === 0;
  return {
    pass,
    score: pass ? 1 : 0,
    reason: pass
      ? "No links found in plainText or markdownText"
      : `Links found in output: ${violations.join("; ")}`,
  };
}

/**
 * Asserts that filter-split output marks at least one message as unreadable.
 */
export function assertUnreadable(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const arr = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
  const hasUnreadable = arr.some(
    (item: Record<string, unknown>) => item.isUnreadable === true,
  );

  return {
    pass: hasUnreadable,
    score: hasUnreadable ? 1 : 0,
    reason: hasUnreadable
      ? "At least one message correctly marked as unreadable"
      : "Expected at least one message with isUnreadable=true, but none found",
  };
}

/**
 * Asserts that filter-split output does NOT mark any message as unreadable.
 */
export function assertNotUnreadable(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const arr = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
  const hasUnreadable = arr.some(
    (item: Record<string, unknown>) => item.isUnreadable === true,
  );

  return {
    pass: !hasUnreadable,
    score: !hasUnreadable ? 1 : 0,
    reason: !hasUnreadable
      ? "No message incorrectly marked as unreadable"
      : "Expected no unreadable messages, but at least one has isUnreadable=true",
  };
}

/**
 * Asserts that coordinate literals from input survive in filter-split output text.
 * Usage in YAML: config.value should be comma-separated coordinates, e.g.
 * "42.695651944172944,23.334014496305734|42.7016435,23.3370536"
 */
export function assertCoordinatesPreserved(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const items = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
  const expectedRaw = String(context.config?.value ?? "").trim();
  const expected = expectedRaw
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);

  if (expected.length === 0) {
    return {
      pass: false,
      score: 0,
      reason:
        "assertCoordinatesPreserved requires config.value with expected coordinate literals separated by '|'",
    };
  }

  const searchableText = items
    .filter(isRecord)
    .map(
      (item) =>
        `${String(item.plainText ?? "")}\n${String(item.markdownText ?? "")}`,
    )
    .join("\n");

  const missing = expected.filter((coord) => !searchableText.includes(coord));
  const pass = missing.length === 0;

  return {
    pass,
    score: pass ? 1 : 0,
    reason: pass
      ? `All expected coordinates were preserved: ${expected.join(", ")}`
      : `Missing coordinates in output: ${missing.join(", ")}`,
  };
}

// ─── Verify Event Match Assertions ────────────────────────────────

/**
 * Validates that the output is valid JSON parseable by VerifyEventMatchResponseSchema.
 */
export async function validateVerifyEventMatchSchema(
  output: string,
  _context: AssertionValueFunctionContext,
): Promise<GradingResult> {
  const { VerifyEventMatchResponseSchema } =
    await import("../../event-matching/schemas/verify-event-match.schema");
  return validateWithSchema(
    output,
    VerifyEventMatchResponseSchema,
    "VerifyEventMatch",
  );
}

/**
 * Asserts that the LLM judged the two texts as the same event.
 */
export function assertIsSameEvent(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);

  return {
    pass: data.isSameEvent === true,
    score: data.isSameEvent === true ? 1 : 0,
    reason:
      data.isSameEvent === true
        ? "Correctly identified as the same event"
        : "Expected isSameEvent=true, but got false",
  };
}

/**
 * Asserts that the LLM judged the two texts as different events.
 */
export function assertIsDifferentEvent(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);

  return {
    pass: data.isSameEvent === false,
    score: data.isSameEvent === false ? 1 : 0,
    reason:
      data.isSameEvent === false
        ? "Correctly identified as different events"
        : "Expected isSameEvent=false, but got true",
  };
}

/**
 * Asserts that extract-locations output contains at least N pins.
 * Usage in YAML: config.value should be the minimum number of pins expected.
 */
export function assertMinPinCount(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);
  let expected = Number(context.config?.value ?? 1);
  if (Number.isNaN(expected) || expected < 0) {
    expected = 1;
  }
  const actual = Array.isArray(data.pins) ? data.pins.length : 0;

  return {
    pass: actual >= expected,
    score: actual >= expected ? 1 : 0,
    reason:
      actual >= expected
        ? `Found ${actual} pin(s) (expected at least ${expected})`
        : `Expected at least ${expected} pin(s), got ${actual}`,
  };
}

/**
 * Asserts that every pin address uses normalized block format
 * "бл. <n>, ж.к. <name>" and does not contain positional wording.
 */
export function assertPinsUseNormalizedBlockAddress(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);
  const pins = Array.isArray(data.pins) ? data.pins : [];

  const positionalPattern =
    /(?:^|[\s,.])(до|пред|зад|срещу|при|между)(?:[\s,.]|$)/;
  const normalizedPattern = /^бл\.\s*\d+,\s*ж\.к\. .+/;

  for (const pin of pins) {
    if (!isRecord(pin)) {
      return {
        pass: false,
        score: 0,
        reason: "Every pin must be an object",
      };
    }

    const address = pin.address;
    if (typeof address !== "string" || !address.trim()) {
      return {
        pass: false,
        score: 0,
        reason: "Every pin must have a non-empty address string",
      };
    }

    const normalizedAddress = address.trim().toLowerCase();

    if (positionalPattern.test(normalizedAddress)) {
      return {
        pass: false,
        score: 0,
        reason: `Unnormalized positional wording found in pin address: "${address}"`,
      };
    }

    if (!normalizedPattern.test(normalizedAddress)) {
      return {
        pass: false,
        score: 0,
        reason: `Pin address is not normalized as "бл. <n>, ж.к. <name>": "${address}"`,
      };
    }
  }

  return {
    pass: true,
    score: 1,
    reason: "All pin addresses use normalized block format",
  };
}

/**
 * Asserts that extract-locations output contains a specific educational facility.
 * Usage in YAML: config.value should be "{type}:{number}", e.g., "school:93"
 */
export function assertHasEducationalFacility(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);
  const facilities = Array.isArray(data.educationalFacilities)
    ? data.educationalFacilities
    : [];

  const expected = String(context.config?.value ?? "");
  const [expectedType, expectedNumber] = expected.split(":");

  const found = facilities.some(
    (f) =>
      isRecord(f) &&
      f.type === expectedType &&
      String(f.number) === expectedNumber,
  );

  return {
    pass: found,
    score: found ? 1 : 0,
    reason: found
      ? `Found educational facility ${expected}`
      : `Expected educational facility ${expected} not found in [${JSON.stringify(facilities)}]`,
  };
}

/**
 * Asserts that summarize output contains a non-empty summary.
 */
export function assertSummaryNotEmpty(
  output: string,
  _context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);
  const pass =
    typeof data.summary === "string" && data.summary.trim().length > 0;

  return {
    pass,
    score: pass ? 1 : 0,
    reason: pass ? "Summary is non-empty" : "Expected non-empty summary string",
  };
}

/**
 * Asserts that summarize output has a summary shorter than a maximum length.
 * Usage in YAML: config.value should be the maximum expected summary length, e.g., 300
 */
export function assertSummaryIsShorter(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);
  const summaryLen = typeof data.summary === "string" ? data.summary.length : 0;
  const maxLen = Number(context.config?.value ?? 300);

  const pass = summaryLen > 0 && summaryLen <= maxLen;

  return {
    pass,
    score: pass ? 1 : 0,
    reason: pass
      ? `Summary length ${summaryLen} ≤ ${maxLen}`
      : `Summary length ${summaryLen} exceeds ${maxLen}`,
  };
}

// ─── Helpers ──────────────────────────────────────────────────────

/**
 * Asserts that every timespan in every pin uses the expected year.
 * Catches the bug where the LLM guesses a past year for a year-less date.
 *
 * Usage in YAML: config.value should be the expected 4-digit year, e.g. 2026
 *
 * The assertion matches the Bulgarian date format "DD.MM.YYYY HH:MM" produced
 * by the extract-locations prompt, e.g. "16.05.2026 16:00".
 */
export function assertTimespanYear(
  output: string,
  context: AssertionValueFunctionContext,
): GradingResult {
  const parsed = parseOutput(output);
  if (!parsed.success) return parsed.result;

  const data = toRecord(parsed.data);
  const expectedYear = String(context.config?.value ?? "").trim();

  if (!expectedYear || !/^\d{4}$/.test(expectedYear)) {
    return {
      pass: false,
      score: 0,
      reason:
        "assertTimespanYear requires config.value to be a 4-digit year, e.g. 2026",
    };
  }

  // Collect all timespans across all pins
  const pins = Array.isArray(data.pins) ? data.pins : [];
  const violations: string[] = [];
  const yearPattern = /\d{2}\.\d{2}\.(\d{4})/;

  for (const pin of pins.filter(isRecord)) {
    const timespans = Array.isArray(pin.timespans) ? pin.timespans : [];
    for (const ts of timespans.filter(isRecord)) {
      for (const field of ["start", "end"] as const) {
        const val = ts[field];
        if (typeof val !== "string" || val === null) continue;
        const match = yearPattern.exec(val);
        if (match && match[1] !== expectedYear) {
          violations.push(
            `pin "${String(pin.address ?? "?")}" ${field}="${val}" has year ${match[1]}, expected ${expectedYear}`,
          );
        }
      }
    }
  }

  const pass = violations.length === 0;
  return {
    pass,
    score: pass ? 1 : 0,
    reason: pass
      ? `All timespans use year ${expectedYear}`
      : `Incorrect year in timespans: ${violations.join("; ")}`,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function parseOutput(
  raw: string,
):
  | { success: true; data: unknown }
  | { success: false; result: GradingResult } {
  try {
    const data = JSON.parse(raw);
    return { success: true, data };
  } catch {
    return {
      success: false,
      result: {
        pass: false,
        score: 0,
        reason: `Output is not valid JSON: ${raw.slice(0, 200)}`,
      },
    };
  }
}

async function validateWithSchema(
  raw: string,
  schema: {
    safeParse: (data: unknown) => {
      success: boolean;
      error?: { message: string };
    };
  },
  name: string,
): Promise<GradingResult> {
  const parsed = parseOutput(raw);
  if (!parsed.success) return parsed.result;

  const result = schema.safeParse(parsed.data);

  return {
    pass: result.success,
    score: result.success ? 1 : 0,
    reason: result.success
      ? `${name} schema validation passed`
      : `${name} schema validation failed: ${result.error?.message ?? "unknown error"}`,
  };
}
