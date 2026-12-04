import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { InternalMessage } from "@/lib/types";
import MessageDetailView from "./MessageDetailView";

vi.mock("@/lib/analytics", () => ({
  trackEvent: vi.fn(),
}));

vi.mock("@/lib/message-classification", () => ({
  classifyMessage: () => "active",
}));

vi.mock("@/lib/hooks/useDragPanel", () => ({
  useDragPanel: () => ({
    isDragging: false,
    dragOffset: 0,
    handlers: {
      onTouchStart: vi.fn(),
      onTouchMove: vi.fn(),
      onTouchEnd: vi.fn(),
      onMouseDown: vi.fn(),
    },
  }),
}));

vi.mock("@/lib/hooks/useMessageAnimation", () => ({
  useMessageAnimation: () => true,
}));

vi.mock("@/lib/hooks/useEscapeKey", () => ({
  useEscapeKey: vi.fn(),
}));

vi.mock("@/components/CategoryChips", () => ({
  default: () => <div data-testid="category-chips" />,
}));

vi.mock("./Header", () => ({
  default: () => <div data-testid="message-detail-header" />,
}));

vi.mock("./Source", () => ({
  default: () => <div data-testid="message-detail-source" />,
}));

vi.mock("./LinkedMessagesAccordion", () => ({
  default: ({
    eventId,
    currentMessageId,
  }: {
    eventId: string;
    currentMessageId: string;
  }) => (
    <div
      data-testid="linked-messages-accordion"
      data-event-id={eventId}
      data-current-message-id={currentMessageId}
    />
  ),
}));

vi.mock("./Locations", () => ({
  hasAnyLocations: (groups: {
    pins?: unknown[] | null;
    streets?: unknown[] | null;
    busStops?: unknown[] | null;
    cadastralProperties?: unknown[] | null;
  }) =>
    (groups.pins?.length ?? 0) +
      (groups.streets?.length ?? 0) +
      (groups.busStops?.length ?? 0) +
      (groups.cadastralProperties?.length ?? 0) >
    0,
  getLocationItemCount: (groups: {
    pins?: unknown[] | null;
    streets?: unknown[] | null;
    busStops?: unknown[] | null;
    cadastralProperties?: unknown[] | null;
  }) =>
    (groups.pins?.length ?? 0) +
    (groups.streets?.length ?? 0) +
    (groups.busStops?.length ?? 0) +
    (groups.cadastralProperties?.length ?? 0),
  default: () => <div data-testid="message-detail-locations" />,
}));

const baseMessage: InternalMessage = {
  aiProcessed: true,
  id: "m1",
  text: "Тестово съобщение",
  plainText: "Тестово съобщение",
  createdAt: "2026-04-07T00:00:00.000Z",
  locality: "София",
  source: "sofiatraffic",
  responsibleEntity: "Столична община",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    media: "(max-width: 639px)",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MessageDetailView estimate history", () => {
  it("loads the revision table for the selected Toplo message", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      history: {
        entries: [
          { observedAt: "2026-09-29T11:00:00.000Z", estimatedEnd: "2026-09-30T16:00:00.000Z" },
          { observedAt: "2026-09-29T10:00:00.000Z", estimatedEnd: "2026-09-30T14:00:00.000Z" },
        ],
        hasMore: false,
      },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <MessageDetailView
          message={{ ...baseMessage, id: "aB3xYz12", source: "toplo-bg" }}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const table = await screen.findByRole("table", { name: "История на прогнозата" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledWith("/api/messages/revisions?id=aB3xYz12", expect.anything());
  });
});

describe("MessageDetailView AI notice", () => {
  it("shows source-aware notice when sourceUrl is valid https", () => {
    render(
      <MessageDetailView
        message={{ ...baseMessage, sourceUrl: "https://example.com/msg" }}
        onClose={vi.fn()}
      />,
    );

    const sourceLink = screen.getByRole("link", {
      name: /оригиналния източник/i,
    });
    expect(sourceLink).toHaveAttribute("href", "https://example.com/msg");
    expect(
      within(sourceLink).getByTestId("external-link-icon"),
    ).toBeInTheDocument();
  });

  it("shows source-neutral notice when sourceUrl is missing", () => {
    render(<MessageDetailView message={baseMessage} onClose={vi.fn()} />);

    expect(
      screen.getByText(
        "Съдържанието е обработено от AI и може да съдържа неточности.",
      ),
    ).toBeInTheDocument();

    expect(
      screen.queryByText(/За пълен контекст виж оригиналния източник\./),
    ).not.toBeInTheDocument();
  });

  it("shows source-neutral notice when sourceUrl is not https", () => {
    render(
      <MessageDetailView
        message={{ ...baseMessage, sourceUrl: "http://example.com/msg" }}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        "Съдържанието е обработено от AI и може да съдържа неточности.",
      ),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole("link", { name: /оригиналния източник/i }),
    ).not.toBeInTheDocument();
  });

  it("renders notice below responsible entity", () => {
    render(
      <MessageDetailView
        message={{ ...baseMessage, sourceUrl: "https://example.com/msg" }}
        onClose={vi.fn()}
      />,
    );

    const responsibleEntity = screen.getByText("Столична община");
    const notice = screen.getByText(
      /Съдържанието е обработено от AI и може да съдържа неточности\./,
    );

    expect(
      responsibleEntity.compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders notice for message with markdownText", () => {
    render(
      <MessageDetailView
        message={{
          ...baseMessage,
          markdownText: "**Тестово** съобщение",
          sourceUrl: "https://example.com/msg",
        }}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        /Съдържанието е обработено от AI и може да съдържа неточности\./,
      ),
    ).toBeInTheDocument();

    expect(
      screen.getByRole("link", { name: /оригиналния източник/i }),
    ).toBeInTheDocument();
  });
});

describe("MessageDetailView summary notice", () => {
  it("shows inline summary notice (not blue box) when summary is present", () => {
    render(
      <MessageDetailView
        message={{
          ...baseMessage,
          summary: "Кратко резюме.",
          sourceUrl: "https://example.com/msg",
        }}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Съдържанието е съкратено от AI\./),
    ).toBeInTheDocument();

    // Blue box must not appear
    expect(
      screen.queryByText(
        /Съдържанието е обработено от AI и може да съдържа неточности\./,
      ),
    ).not.toBeInTheDocument();
  });

  it("inline summary notice links to sourceUrl when valid", () => {
    render(
      <MessageDetailView
        message={{
          ...baseMessage,
          summary: "Кратко резюме.",
          sourceUrl: "https://example.com/msg",
        }}
        onClose={vi.fn()}
      />,
    );

    const link = screen.getByRole("link", { name: /оригиналния източник/i });
    expect(link).toHaveAttribute("href", "https://example.com/msg");
  });

  it("inline summary notice has no link when sourceUrl is missing", () => {
    render(
      <MessageDetailView
        message={{ ...baseMessage, summary: "Кратко резюме." }}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Съдържанието е съкратено от AI\./),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole("link", { name: /оригиналния източник/i }),
    ).not.toBeInTheDocument();
  });

  it("inline summary notice appears before responsible entity", () => {
    render(
      <MessageDetailView
        message={{
          ...baseMessage,
          summary: "Кратко резюме.",
          sourceUrl: "https://example.com/msg",
        }}
        onClose={vi.fn()}
      />,
    );

    const notice = screen.getByText(/Съдържанието е съкратено от AI\./);
    const responsibleEntity = screen.getByText("Столична община");

    expect(
      notice.compareDocumentPosition(responsibleEntity) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("MessageDetailView locations accordion", () => {
  it("centers the map on the feature and respects the current motion preference", async () => {
    const user = userEvent.setup();
    const onAddressClick = vi.fn();
    const scrollTo = vi.fn();
    vi.stubGlobal("scrollTo", scrollTo);
    const matchMedia = globalThis.matchMedia;
    let reduceMotion = false;
    vi.stubGlobal("matchMedia", (query: string) => ({
      ...matchMedia(query),
      matches: query === "(prefers-reduced-motion: reduce)" && reduceMotion,
    }));

    render(
      <MessageDetailView
        message={{
          ...baseMessage,
          geoJson: {
            type: "FeatureCollection",
            features: [{
              type: "Feature",
              geometry: { type: "Point", coordinates: [23.32, 42.69] },
              properties: {},
            }],
          },
        }}
        onClose={vi.fn()}
        onAddressClick={onAddressClick}
      />,
    );

    const button = screen.getByRole("button", { name: "1 обект на картата" });
    await user.click(button);
    expect(onAddressClick).toHaveBeenCalledWith(42.69, 23.32);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "smooth" });

    reduceMotion = true;
    await user.click(button);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "instant" });
  });

  it("keeps location sections collapsed by default", () => {
    render(
      <MessageDetailView
        message={{
          ...baseMessage,
          pins: [{ address: "ул. Шипка", timespans: [] }],
          geoJson: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: [23.32, 42.69] },
                properties: {},
              },
            ],
          },
        }}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Покажи локация (1)" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("message-detail-locations")).not.toBeVisible();
  });

  it("toggles location sections when locations accordion is clicked", async () => {
    const user = userEvent.setup();
    render(
      <MessageDetailView
        message={{
          ...baseMessage,
          pins: [{ address: "ул. Шипка", timespans: [] }],
          geoJson: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: [23.32, 42.69] },
                properties: {},
              },
            ],
          },
        }}
        onClose={vi.fn()}
      />,
    );

    const toggleButton = screen.getByRole("button", {
      name: "Покажи локация (1)",
    });
    await user.click(toggleButton);

    expect(screen.getByTestId("message-detail-locations")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Скрий локация (1)" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Скрий локация (1)" }));
    expect(screen.getByTestId("message-detail-locations")).not.toBeVisible();
  });

  it("does not render locations accordion when there are no locations", () => {
    render(
      <MessageDetailView
        message={{
          ...baseMessage,
          geoJson: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: [23.32, 42.69] },
                properties: {},
              },
            ],
          },
        }}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByText(/локации/i)).not.toBeInTheDocument();
  });
});

describe("MessageDetailView linked messages accordion", () => {
  it("does not render when message has no eventId", () => {
    render(<MessageDetailView message={baseMessage} onClose={vi.fn()} />);

    expect(
      screen.queryByTestId("linked-messages-accordion"),
    ).not.toBeInTheDocument();
  });

  it("does not render when message has no id", () => {
    const { id: _id, ...messageWithoutId } = baseMessage;
    render(
      <MessageDetailView
        message={{ ...messageWithoutId, eventId: "evt1" }}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.queryByTestId("linked-messages-accordion"),
    ).not.toBeInTheDocument();
  });

  it("renders accordion with correct props when message has eventId and id", () => {
    render(
      <MessageDetailView
        message={{ ...baseMessage, eventId: "evt1" }}
        onClose={vi.fn()}
      />,
    );

    const accordion = screen.getByTestId("linked-messages-accordion");
    expect(accordion).toBeInTheDocument();
    expect(accordion).toHaveAttribute("data-event-id", "evt1");
    expect(accordion).toHaveAttribute("data-current-message-id", "m1");
  });
});
