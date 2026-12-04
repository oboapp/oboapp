# Toplo listing snapshots

The Toplo adapter records every verified complete listing in `sourceSnapshots`.
Snapshots contain the source ID, locality, observation time, count and complete
incident details. The count includes accidents, repairs and pressure zones with
no heating or intermittent heating, before geometry filtering or message
deduplication.

The source package calls its optional `onListing` observer with the HTML from its
single provider request. The adapter checks the expected page structure and
matches embedded incident identities with the visible listing before saving.
A complete empty listing records zero. HTTP failures, malformed metadata and
incomplete listings leave earlier observations unchanged.

The observation time is recorded after reading the response body and stored in
UTC. Snapshot collection uses no calendar-day grouping or scheduler timezone.
Each successful listing creates an observation even when all its messages have
already been saved. The existing create-only source records keep their original
values. Snapshot validation and storage happen before message persistence;
later geometry or message-processing failures preserve a verified observation.

Dry runs validate the listing without initializing database access or writing
snapshots or messages. The existing source ID, literal incident identifiers,
locality, request timeout and scheduling remain compatible.

## Package prerequisite

The adapter uses the published
[`@oboapp/source-toplo-bg@0.2.1`](https://www.npmjs.com/package/@oboapp/source-toplo-bg/v/0.2.1).
Its [release](https://github.com/oboapp/sources/releases/tag/source-toplo-bg-v0.2.1)
includes the inspected npm archive and checksum. The package supplies the
listing observer and formats the title, plain text, and Markdown for each notice.

## Estimate revision pilot

Set `TOPLO_SOURCE_REVISIONS=true` on a Toplo crawl job to enable the pilot with
a single Firestore or MongoDB adapter. The pilot is off by default. Revision
capture reuses the verified listing from the scheduled request. The first
pilot observation establishes a baseline. Each material change adds evidence
to `sourceRevisions` and advances the item's state in `sourceRevisionStates`.
Toplo's `ContentItemId` identifies the item. Rotation of `AccidentId` alone is
ignored. Ordering uses the original listing capture time in UTC.

When a changed estimate belongs to a verified existing occurrence, the pilot
updates the original message and its one-message event. Both date and rendered
estimate are refreshed, including when a deadline moves earlier. The adapter
records the notice rendered by the installed package from that verified listing,
and checks it against the saved message before applying the revision. Existing
estimates saved in the older Toplo format can also be matched. The history table
shows capture times in Sofia time and preserves Toplo's displayed estimate clock.
The original source documents still provide the first saved estimate. A revision
can be applied after normal notification processing has marked the message complete.
The pilot does not enqueue a revision notification.

Changes in start, place, type, status or missing dates can require review. The
item's state and the crawl log identify these cases. Multi-message events and
cases where the first pilot observation cannot be reconciled with the stored
message also require review. If the package cannot render a changed estimate,
the pilot keeps the listing evidence and holds the change for review. Use
complete snapshots to inspect the earlier observations. Listing absence and
expired estimates do not establish service
restoration. The pilot does not replay previously stored captures into live
events.

## Reading the latest count

`GET /v1/sources/toplo-bg/snapshot` returns the latest successful count and
observation time through the normal API key authentication and rate limiting.
It returns 404 when the source is not selected for the instance, the locality
does not match, or no successful observation exists. A stored zero is returned
as a successful response. Consumers should retain the observation time when
displaying older data.

Toplo remains an optional source. Keep the instance's `shared/src/sources.ts`
selection and deployment jobs aligned. The upstream demo selection is preserved.
Deploy the `sourceSnapshots` index before enabling snapshot reads. The index is
defined for both database adapters through `@oboapp/db`; the Firestore deployment
definition is also in `ingest/firestore.indexes.json`.

See the [public API contract](../../../docs/features/public-api.md) for response
fields and errors. Daily counts, incident history and observed transitions are
separate follow-up changes.
