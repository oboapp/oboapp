import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserMock, createSourceStore, contractDate } from "@/__mocks__/source-contract";
import { getPackagedChromium } from "@/__mocks__/source-package-browser";
import { crawl as crawlLozenets } from "@/crawlers/lozenets-sofia-bg/index";
import { crawl as crawlStudentski } from "@/crawlers/studentski-bg/index";
import { crawl as crawlSredets } from "@/crawlers/sredec-sofia-org/index";
import { getDb } from "@/lib/db";
import { ingest } from "./from-sources";
import { messageIngest } from "./index";

vi.mock("@/lib/db", () => ({
  getDb: vi.fn(),
}));
vi.mock("@/geocoding/shared/boundary-utils", () => ({
  loadBoundaries: () => null,
  isWithinBoundaries: () => true,
}));
vi.mock("@/messageIngest/index", () => ({
  messageIngest: vi.fn(),
}));
vi.mock("dotenv", () => ({
  default: { config: vi.fn() },
}));
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const cases = [
  {
    sourceType: "lozenets-sofia-bg",
    chromium: getPackagedChromium("@oboapp/source-lozenets-sofia-bg", "@oboapp/source-web-utils"),
    hostname: "lozenets.sofia.bg",
    crawl: crawlLozenets,
    itemId: "49cade97da4a079256a6b227d74e42b0",
    legacyId: "aHR0cHM6Ly9sb3plbmV0cy5zb2ZpYS5iZy9UZXN0JTJmUG9zdC8_eD0xJnk9Mg__",
    article: '<h1 class="single-post-title">Page title</h1><div class="single-blog-content entry"><p>Repair <a href="https://example.com/plan.pdf">Plan</a></p><nav>Navigation</nav></div>',
    message: "Repair [Plan](https://example.com/plan.pdf)",
  },
  {
    sourceType: "studentski-bg",
    chromium: getPackagedChromium("@oboapp/source-studentski-bg", "@oboapp/source-web-utils"),
    hostname: "studentski.bg",
    crawl: crawlStudentski,
    itemId: "92f1c07e317b7de95fa502968401e1ae",
    legacyId: "aHR0cHM6Ly9zdHVkZW50c2tpLmJnL1Rlc3QlMmZQb3N0Lz94PTEmeT0y",
    article: '<h1 class="single-post-title">Page title</h1><div class="entry-content"><p>Repair <a href="https://example.com/plan.pdf">Plan</a></p><div class="comments">Comments</div></div>',
    message: "Repair [Plan](https://example.com/plan.pdf)",
  },
  {
    sourceType: "sredec-sofia-org",
    chromium: getPackagedChromium("@oboapp/source-sredec-sofia-org", "@oboapp/source-web-utils"),
    hostname: "sredec-sofia.org",
    crawl: crawlSredets,
    itemId: "327c61748a844d180792236f6804dd33",
    legacyId: "aHR0cHM6Ly9zcmVkZWMtc29maWEub3JnL1Rlc3QlMmZQb3N0Lz94PTEmeT0y",
    article: '<h1 class="single-post-title">Page title</h1><div class="single-blog-content entry"><p>Repair <a href="https://example.com/plan.pdf">Plan</a></p><script>noise</script><style>noise</style><nav>Navigation</nav></div>',
    message: "Repair [Plan](https://example.com/plan.pdf)\n\nNavigation",
  },
];

let store: ReturnType<typeof createSourceStore>;
let browser: ReturnType<typeof createBrowserMock>;
let fetchFeed: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(contractDate);
  vi.stubEnv("LOCALITY", "bg.sofia");
  store = createSourceStore();
  browser = createBrowserMock();
  browser.page.evaluate.mockImplementation(async (callback, argument) => {
    return callback(argument);
  });
  vi.mocked(getDb).mockResolvedValue(store.db);
  vi.mocked(messageIngest).mockResolvedValue({
    messages: [],
    totalCategorized: 0,
    totalRelevant: 0,
    totalIrrelevant: 0,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.body.innerHTML = "";
});

describe.each(cases)("$sourceType published package handoff", ({
  sourceType,
  chromium,
  hostname,
  crawl,
  itemId,
  legacyId,
  article,
  message,
}) => {
  const identifier = `https://${hostname}/Test%2fPost/?x=1&y=2`;
  const discoveryCases = [
    { discovery: "RSS", useApi: false, datePublished: "2026-10-01T08:00:00.000Z" },
  ];
  if (sourceType === "sredec-sofia-org") {
    discoveryCases.push({
      discovery: "the WordPress posts API after RSS HTTP 415",
      useApi: true,
      datePublished: "2026-10-01T06:00:00.000Z",
    });
  }

  beforeEach(() => {
    vi.spyOn(chromium, "launch").mockResolvedValue(browser.instance);
    document.body.innerHTML = article;
    fetchFeed = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = new URL(String(input));
      if (sourceType === "sredec-sofia-org"
          && (url.searchParams.has("paged")
            || !decodeURIComponent(url.pathname).includes("/полезна-информация/"))) {
        return new Response("<rss><channel></channel></rss>");
      }
      return new Response(`<rss><channel><item><title>RSS fallback</title>
        <link>${identifier.replaceAll("&", "&amp;")}</link>
        <pubDate>Thu, 01 Oct 2026 08:00:00 GMT</pubDate>
        </item></channel></rss>`);
    });
    vi.stubGlobal("fetch", fetchFeed);
  });

  async function scan() {
    const completion = crawl();
    await Promise.all([completion, vi.runAllTimersAsync()]);
  }

  it.each(discoveryCases)("preserves literal identity and complete content from $discovery through ingestion and repeat scans", async ({ useApi, datePublished }) => {
    const feedUrl = new URL("https://sredec-sofia.org/category/публикации/полезна-информация/feed/");
    const postsPath = "/wp-json/wp/v2/posts";
    if (useApi) {
      fetchFeed.mockImplementation(async (input) => {
        const requestUrl = new URL(String(input));
        if (requestUrl.href === feedUrl.href) {
          return new Response("Unsupported Media Type", { status: 415 });
        }
        if (requestUrl.origin === feedUrl.origin && requestUrl.pathname === postsPath
          && requestUrl.searchParams.get("categories[terms]") === "87"
          && requestUrl.searchParams.get("categories[include_children]") === "true") {
          return Response.json([{
            link: identifier,
            title: { rendered: "API title" },
            date_gmt: "2026-10-01T06:00:00",
          }], { headers: { "X-WP-TotalPages": "1" } });
        }
        if (requestUrl.origin === feedUrl.origin && requestUrl.pathname.endsWith("/feed/")) {
          return new Response("<rss><channel></channel></rss>");
        }
        return new Response("Unexpected discovery endpoint", { status: 404 });
      });
    }

    await scan();

    if (useApi) {
      expect(fetchFeed.mock.calls.slice(0, 2).map(([input]) => new URL(String(input)).pathname)).toEqual([
        feedUrl.pathname,
        postsPath,
      ]);
    }
    expect(store.records.get(itemId)).toEqual({
      url: identifier,
      sourceType,
      locality: "bg.sofia",
      title: "Page title",
      datePublished,
      message,
      processed: false,
      crawledAt: expect.any(Date),
    });
    expect(browser.page.goto).toHaveBeenCalledExactlyOnceWith(identifier, {
      waitUntil: "domcontentloaded",
    });
    expect(browser.page.close).toHaveBeenCalledOnce();
    expect(browser.browser.close).toHaveBeenCalledOnce();
    expect(await ingest({ sourceType })).toMatchObject({ total: 1, ingested: 1, failed: 0 });
    expect(messageIngest).toHaveBeenCalledExactlyOnceWith(message, sourceType, expect.objectContaining({
      sourceDocumentId: itemId,
      sourceUrl: identifier,
      locality: "bg.sofia",
      datePublished,
    }));

    // Completion belongs to the downstream pipeline, where this handoff test stops.
    await store.sources.updateOne(itemId, { processed: true });
    await scan();

    expect(store.client.createOne).toHaveBeenCalledOnce();
    expect(store.sources.setOne).not.toHaveBeenCalled();
    expect(store.records.get(itemId)?.processed).toBe(true);
    expect((await ingest({ sourceType })).total).toBe(0);
    expect(messageIngest).toHaveBeenCalledOnce();
    expect(chromium.launch).toHaveBeenCalledOnce();
  });

  it("preserves historical MD5 and base64 records in either processing state without fetching details", async () => {
    for (const historicalId of [itemId, legacyId]) {
      for (const processed of [false, true]) {
        const historical = {
          url: identifier,
          title: "Historical content",
          processed,
        };
        store.records.clear();
        store.records.set(historicalId, historical);

        await scan();

        expect(store.records.size).toBe(1);
        expect(store.records.get(historicalId)).toBe(historical);
      }
    }
    expect(chromium.launch).not.toHaveBeenCalled();
    expect(browser.page.goto).not.toHaveBeenCalled();
    expect(store.client.createOne).not.toHaveBeenCalled();
    expect(store.sources.setOne).not.toHaveBeenCalled();
  });

  it("closes a failed detail session and retries the absent item on the next scan", async () => {
    browser.page.goto.mockRejectedValueOnce(new Error("Provider unavailable"));

    await scan();

    expect(store.records.size).toBe(0);
    expect(browser.page.close).toHaveBeenCalledOnce();
    expect(browser.browser.close).toHaveBeenCalledOnce();

    await scan();

    expect(store.records.get(itemId)?.processed).toBe(false);
    expect(store.client.createOne).toHaveBeenCalledOnce();
    expect(browser.page.close).toHaveBeenCalledTimes(2);
    expect(browser.browser.close).toHaveBeenCalledTimes(2);
  });

  it("propagates a missing first feed before fetching details or writing records", async () => {
    fetchFeed.mockResolvedValueOnce(new Response("Feed unavailable", { status: 404 }));

    const failure = expect(crawl()).rejects.toThrow("RSS feed returned 404");
    await vi.runAllTimersAsync();
    await failure;

    expect(fetchFeed).toHaveBeenCalledOnce();
    expect(store.records.size).toBe(0);
    expect(store.client.createOne).not.toHaveBeenCalled();
    expect(chromium.launch).not.toHaveBeenCalled();
  });
});
