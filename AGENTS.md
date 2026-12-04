# Agent Development Guidelines

Critical patterns and non-obvious rules for AI agents working on `oboapp`. For detailed domain docs, see the referenced READMEs.

## 0. Editing Agent Primitives (Skills, Instructions, Prompts)

**NEVER edit AI primitive files directly in `.github/skills/`, `.github/instructions/`, `.github/prompts/`, `.github/agents/`, or `.claude/`.** Those are generated outputs [managed by APM](./docs/setup/apm-agent-resources.md). `.github/workflows/` is edited directly as normal.

The canonical source is `agent-context/.apm/` (skills, instructions, prompts, agents). After editing there, run:

```bash
pnpm apm:install
```

Then commit **both** the `agent-context/` source change and the regenerated `.github/` / `.claude/` files together.

`CLAUDE.md` is also a "special" file — it simply re-exports `AGENTS.md` via `@AGENTS.md` and must not be edited directly.

---

## 1. Pre-PR Quality Checks

Before submitting any PR, **all** of these must pass:

```bash
pnpm build              # in shared/ (other packages depend on it)
pnpm lint               # in both ingest/ and web/
pnpm tsc --noEmit       # in both ingest/ and web/
pnpm test:run           # all tests must pass
```

### Visual evidence

When a PR changes user-visible presentation, include visual evidence in its
description. Use screenshots for static changes or a short recording when
interaction or motion matters. Capture the change with representative data and
label relevant viewports and states.

---

## 2. Technical Standards

### Clean as You Code

In every session, review files you modify for existing issues and correct those
you encounter, including stale documentation, misleading comments, dead code,
and maintainability problems. Validate behavioral changes with appropriate tests.
Keep cleanup reviewable; explicitly report issues requiring broader changes
rather than silently ignoring them. Review available lint and Sonar findings for
changed files, and state when Sonar results could not be accessed. A successful
Sonar scan alone does not establish that its quality gate passed.

### Commit Discipline

Commit each independently deliverable change separately to maintain a clean,
linear Git history. Separate refactoring, bug fixes, test coverage, documentation
cleanup, and instruction changes into focused commits when each can stand on
its own. Each commit must leave the repository coherent and pass applicable
checks. Write regression tests before fixing bugs when useful, but stage the
final changes so the committed history stays passing. Avoid bundling unrelated
changes or leaving fixup commits in the final history.

For example, use separate commits for "refactor function for complexity",
"fix bug #123", and "cover function with tests" rather than one combined commit.

### Firebase Admin & Environment Variables

**CRITICAL:** `dotenv` must load _before_ Firebase Admin initializes. Always use **dynamic imports** for `@/lib/firebase-admin` inside your main function:

```typescript
import dotenv from "dotenv";
import { resolve } from "node:path";

dotenv.config({ path: resolve(process.cwd(), ".env.local") });

async function main() {
  const { adminDb } = await import("@/lib/firebase-admin"); // Dynamic import
}
```

### Database Access

**All database operations MUST go through `@oboapp/db`** — never use `adminDb.collection()` directly. Use `getDb()` from `@/lib/db` (lazy singleton available in both `ingest/` and `web/`).

### GeoJSON

- **Coordinates:** Always **[longitude, latitude]** order.
- **Types:** Use `GeoJSONFeatureCollection` from `@/lib/types` (not the `geojson` npm package).
- **Validation:** Use `validateAndFixGeoJSON` from `ingest/crawlers/shared/geojson-validation.ts`.

### TypeScript

- **Strict mode** — no implicit `any`.
- **Exports:** Prefer **named exports** in libraries and shared modules. Use **default exports** where required by frameworks (e.g., Next.js pages/layouts/components in `web/app/**`) or to match existing framework entrypoints.
- **Imports / barrel files:** Avoid "barrel" re-export files in application code; import from the concrete module path instead (e.g., `import { Button } from "@/components/Button"`, not `from "@/components"`).

### ESLint

**NEVER use `eslint-disable` comments.** Fix the underlying issue. If a rule is wrong project-wide, configure it in `eslint.config.mjs`. Exception: generated code or vendor files you cannot modify.

### Tailwind Theme

**Never hardcode color classes** (`bg-blue-*`, `text-gray-*`). Use theme tokens from `web/lib/colors.ts` and `web/lib/theme.ts`. See the `tailwind-theme` skill for the full color system and button API.

### Adding Dependencies

Always use `pnpm add` (or `pnpm add -D`), never edit `package.json` directly.

---

## 3. Domain Guidelines

### Message Ingestion Pipeline

The pipeline processes public infrastructure disruption messages. Crawlers with precomputed GeoJSON skip AI processing entirely. Others go through three LLM stages: **Filter & Split → Categorize → Extract Locations**, then geocoding and event matching.

See `ingest/README.md` for the full pipeline overview and `ingest/messageIngest/README.md` for stage details.

### Event Aggregation

**CRITICAL — Event schema mirrors Message schema.** `EventSchema` fields use the same names and types as `MessageSchema` (`plainText`, `markdownText`, `geoJson`, `categories`, `timespanStart/End`, `cityWide`, `locality`, `embedding`, etc.). Keep field names consistent when adding new event fields.

See `docs/features/event-aggregation.md` for matching logic and thresholds.

### Crawler Development

For the full implementation guide, see the `long-flow-crawler-generator` skill. Key traps:

- **Check for an exposed API first:** Before writing any Playwright scraper, check if the site publishes an RSS/ATOM feed or JSON API (try `/feed`, `/rss.xml`, `/atom.xml`, inspect `<link rel="alternate">` in `<head>`, and trace any AJAX calls in the page JS). A plain HTTP feed is far more reliable than headless Chromium.

- **Workflow Sync (CRITICAL):** When adding/removing crawlers, update ALL:
  1. Publish the provider implementation in `oboapp/sources`, pin its exact version in `ingest/`, and connect its factory in `ingest/crawlers/{source-name}/index.ts`.
  2. `ingest/terraform/source-jobs.<locality-id>.json`: add the job entry (set `"emergent": true` for 30-min sources). `var.crawlers` is a manual override.
  3. `shared/src/sources/{source-name}.ts` — create the source definition file
  4. `shared/src/sources.ts` — import the new definition and add it to the `SOURCES` array (this is the instance assembly; see Instance Configuration below)
  5. If emergent (30-min intervals): set `emergent: true` on the source definition — `EMERGENT_CRAWLERS` is derived automatically

  Run `pnpm --dir ingest exec tsx scripts/check-source-config.ts` after changing the selection. For packaged sources, keep exact dependency versions and `ingest/source-package-policy.json` aligned with the selected catalog.

- **Emergent Classification:** Emergent crawlers run every 30 minutes; all others run 3× daily. This affects workflow definitions and Cloud Scheduler.

### Instance Configuration

oboapp is designed to be forked and deployed for any city. The mechanism is `shared/src/sources.ts`:

- **`shared/src/sources/{id}.ts`** — Individual source definitions (one file per source). These live in the upstream repo and merge cleanly when new sources are added upstream — a new source is a new file, no conflict.
- **`shared/src/sources.ts`** — The instance assembly. This file imports whichever source definitions the instance wants and assembles them into the `SOURCES` array. `EMERGENT_CRAWLERS` is derived automatically from the `emergent` flag on each source definition.

**For a new city fork:**
1. Create a new repo forked from `oboapp/oboapp`
2. Replace `shared/src/sources.ts` with an assembly that includes the new city's sources
3. Add the new city's source definition files to `shared/src/sources/`
4. Configure localities and deployment via environment variables and Terraform (see `docs/setup/new-locality-instance.md`)

**On rebase from upstream:** `shared/src/sources/{id}.ts` files merge cleanly (each new upstream source is a new file). `shared/src/sources.ts` is the intentional conflict zone — the fork operator reviews it consciously to decide which upstream sources to include.

### Geocoding Configuration

Geocoding provider selection is configured in `shared/src/geocoding-sources.ts`, the instance assembly file (same pattern as `sources.ts`):

- **`shared/src/geocoding-sources.ts`** — The instance assembly. This file exports `GEOCODING_RESOLVERS` (which provider handles each supported location type) and `GEOCODING_SOURCES` (metadata shown on the web sources page). Forks replace this file with their city's configuration.

**When adding/changing geocoding providers:**
- Update `shared/src/geocoding-sources.ts` — both the `GEOCODING_RESOLVERS` (backend routing) and `GEOCODING_SOURCES` (web display metadata)
- Validation happens at ingest startup (Zod schema) — fail-fast if the config is invalid

**For a new city fork:**
1. Replace `shared/src/geocoding-sources.ts` with an assembly configured for your city
2. Choose the providers appropriate for your locality (see the schema in `ingest/lib/locality-data-sources.ts`)

### Geocoding Rate Limits

See `ingest/geocoding/README.md` for service routing details. **Rate limits are critical:**

| Service  | Delay  | Reason                                      |
| -------- | ------ | ------------------------------------------- |
| Google   | 200ms  | API pricing/quota                           |
| Overpass | 500ms  | Fair use (free OSM)                         |
| Cadastre | 2000ms | Session management + respect government API |

### Bulgarian Language

UI text is in Bulgarian using informal (ти) register. See `.github/instructions/bulgarian-language.instructions.md`.

### Public API

- Endpoints exposed under `/api/v1` with API key auth.
- `docs/features/public-api.md` is the single source of truth.
