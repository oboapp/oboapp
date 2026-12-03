#!/usr/bin/env node

import dotenv from "dotenv";
import { resolve } from "node:path";
import { DualWriteAdapter, type OboDb } from "@oboapp/db";
import type { CreateSource } from "@oboapp/source-sdk";
import type { SourceIncident } from "@oboapp/shared";
import { createSource } from "@oboapp/source-toplo-bg";
import { metadata } from "@oboapp/source-toplo-bg/metadata";
import { runSource } from "@/sources/run-source";
import { logger } from "@/lib/logger";
import { parseListingIncidents } from "./listing";
import { captureToploRevisions, reconcileToploRevisions } from "./revisions";

dotenv.config({ path: resolve(process.cwd(), ".env.local") });

interface VerifiedListing {
  locality: string;
  observedAt: string;
  incidents: SourceIncident[];
}

function observeSource(db: OboDb | null) {
  let listing: VerifiedListing | undefined;
  const create: CreateSource = (context) => {
    return createSource(context, {
      onListing: async ({ html, observedAt }) => {
        const incidents = parseListingIncidents(html);
        const count = incidents.length;

        if (db) {
          await db.sourceSnapshots.save({
            sourceType: metadata.id,
            locality: context.locality,
            count,
            observedAt,
            incidents,
          });
        }
        listing = { locality: context.locality, observedAt, incidents };

        return { count };
      },
    });
  };
  return { create, getListing: () => listing };
}

export async function crawl(dryRun = false): Promise<void> {
  const db = dryRun ? null : await (await import("@/lib/db")).getDb();
  const revisionsRequested = db !== null && process.env.TOPLO_SOURCE_REVISIONS === "true";
  const dualWriteEnabled = db?.client instanceof DualWriteAdapter;
  if (revisionsRequested && dualWriteEnabled) {
    logger.warn("Toplo source revisions require a single database adapter", { sourceType: metadata.id });
  }
  const revisionsEnabled = revisionsRequested && !dualWriteEnabled;
  const source = observeSource(db);
  const summary = await runSource(db, metadata, source.create, {
    dryRun,
    contentValidation: "legacy-toplo",
  });
  const listing = source.getListing();
  if (db && revisionsEnabled && listing) {
    await captureToploRevisions(db, listing.locality, listing.observedAt, listing.incidents);
    await reconcileToploRevisions(db, listing.locality);
  }
  logger.info("Crawl complete", {
    sourceType: metadata.id,
    total: summary.saved + summary.skipped + summary.failed,
    ...summary,
  });
  if (summary.failed > 0 && summary.saved === 0 && summary.skipped === 0) {
    throw new Error("All incidents failed to process");
  }
}

if (require.main === module) {
  crawl().catch((error) => {
    logger.error("Fatal error", {
      sourceType: metadata.id,
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  });
}
