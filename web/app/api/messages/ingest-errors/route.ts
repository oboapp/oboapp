import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import type { WhereClause } from "@oboapp/db";
import { toRequiredISOString } from "@/lib/date-serialization";
import { getIngestErrors } from "@/lib/typed-arrays";
import { recordToInternalMessage } from "../record-to-internal-message";
import { paginateCandidateDocs } from "../pagination-utils";

const PAGE_SIZE = 12;
const FETCH_LIMIT = 500;
const LEGACY_NO_LOCATIONS_WARNING =
  "⚠️  No geocodable locations found in extracted data";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const cursorFinalizedAt = searchParams.get("cursorFinalizedAt");
    const cursorId = searchParams.get("cursorId");

    if ((cursorFinalizedAt && !cursorId) || (!cursorFinalizedAt && cursorId)) {
      return NextResponse.json(
        {
          error:
            "Both cursorFinalizedAt and cursorId must be provided together",
        },
        { status: 400 },
      );
    }

    const db = await getDb();
    let currentCursorDate: Date | null = null;
    let currentCursorId: string | null = null;

    if (cursorFinalizedAt) {
      const parsedDate = new Date(cursorFinalizedAt);
      if (Number.isNaN(parsedDate.getTime())) {
        return NextResponse.json(
          { error: "Invalid cursorFinalizedAt parameter" },
          { status: 400 },
        );
      }
      currentCursorDate = parsedDate;
      currentCursorId = cursorId;
    }

    const isGeoJsonMissing = (value: unknown): boolean => {
      if (value === null || value === undefined) {
        return true;
      }
      if (typeof value === "string") {
        return value.trim().length === 0;
      }
      // Check for empty FeatureCollection (object with no features)
      if (typeof value === "object") {
        const features = "features" in value ? value.features : undefined;
        return !Array.isArray(features) || features.length === 0;
      }
      return false;
    };

    const whereClause: WhereClause[] = [
      { field: "finalizedAt", op: ">", value: new Date(0) },
    ];

    if (currentCursorDate) {
      whereClause.push({
        field: "finalizedAt",
        op: "<=",
        value: currentCursorDate,
      });
    }

    const fetchedDocs = await db.messages.findMany({
      where: whereClause,
      orderBy: [{ field: "finalizedAt", direction: "desc" }],
      limit: FETCH_LIMIT,
    });

    const cursor = currentCursorDate
      ? { date: currentCursorDate, id: currentCursorId! }
      : null;

    const { pageDocs, boundaryDoc, hasMore } = paginateCandidateDocs(
      fetchedDocs,
      cursor,
      (doc) => {
        if (!isGeoJsonMissing(doc.geoJson)) {
          return false;
        }

        const errors = getIngestErrors(doc.ingestErrors) ?? [];
        return errors.some(
          (error) =>
            doc.cityWide !== true ||
            error.type !== "warning" ||
            error.text !== LEGACY_NO_LOCATIONS_WARNING,
        );
      },
      PAGE_SIZE,
      FETCH_LIMIT,
    );

    const messages = pageDocs.map(recordToInternalMessage);
    const nextCursor =
      boundaryDoc &&
      hasMore &&
      typeof boundaryDoc._id === "string" &&
      boundaryDoc._id.length > 0
        ? {
            finalizedAt: toRequiredISOString(
              boundaryDoc.finalizedAt,
              "finalizedAt",
            ),
            id: boundaryDoc._id,
          }
        : undefined;

    return NextResponse.json({ messages, nextCursor });
  } catch (error) {
    console.error("Error fetching ingest error messages:", error);
    return NextResponse.json(
      { error: "Failed to fetch ingest error messages" },
      { status: 500 },
    );
  }
}
