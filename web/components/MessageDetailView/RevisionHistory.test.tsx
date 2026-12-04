import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import RevisionHistory from "./RevisionHistory";

const entries = [
  { observedAt: "2026-12-03T22:30:00Z", estimatedEnd: "2026-12-04T16:00:00Z" },
  { observedAt: "2026-12-03T20:30:00Z", estimatedEnd: "2026-12-04T18:00:00Z" },
  { observedAt: "2026-12-03T18:30:00Z", estimatedEnd: "2026-12-04T16:00:00Z" },
];

describe("RevisionHistory", () => {
  it("displays every observation newest first in Sofia local time", () => {
    render(<RevisionHistory history={{ entries, hasMore: false }} />);

    const table = screen.getByRole("table", { name: "История на прогнозата" });
    expect(within(table).getByRole("columnheader", { name: "Записано на" })).toBeVisible();
    expect(within(table).getByRole("columnheader", { name: "Очаквано възстановяване" })).toBeVisible();

    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    const currentCells = within(rows[0]).getAllByRole("cell");
    expect(currentCells[0]).toHaveTextContent(/04\.12\.2026.*00:30/);
    expect(currentCells[1]).toHaveTextContent("18:00");
    expect(currentCells[1].querySelector("time")).toHaveAttribute("datetime", entries[0].estimatedEnd);
    expect(within(rows[1]).getAllByRole("cell")[1]).toHaveTextContent("20:00");
    expect(within(rows[2]).getAllByRole("cell")[1]).toHaveTextContent("18:00");
    expect(screen.queryByText(/Показани са последните/)).not.toBeInTheDocument();
  });

  it("omits the table when no estimate change is available", () => {
    const { rerender } = render(<RevisionHistory history={null} />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    rerender(<RevisionHistory history={{ entries: entries.slice(0, 1), hasMore: false }} />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("explains when it displays only the most recent entries", () => {
    render(<RevisionHistory history={{ entries, hasMore: true }} />);

    expect(screen.getByText("Показани са последните 3 записа.")).toBeVisible();
  });
});
