import { useState, type ComponentProps } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import FilterBox from "./FilterBox";

const filterProps: Omit<ComponentProps<typeof FilterBox>, "isOpen"> = {
  selectedCategories: new Set(),
  selectedSources: new Set(),
  categoryCounts: [],
  sourceCounts: [],
  hasActiveFilters: false,
  hasActiveCategoryFilters: false,
  hasActiveSourceFilters: false,
  isInitialLoad: false,
  isLoadingCounts: false,
  showArchived: false,
  onTogglePanel: vi.fn(),
  onToggleCategory: vi.fn(),
  onToggleSource: vi.fn(),
  onToggleShowArchived: vi.fn(),
  onClearAllFilters: vi.fn(),
};

function FilterBoxWithState() {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <FilterBox
      {...filterProps}
      isOpen={isOpen}
      onTogglePanel={() => {
        setIsOpen((wasOpen) => !wasOpen);
      }}
    />
  );
}

async function openFilterBox() {
  const user = userEvent.setup();
  render(<FilterBoxWithState />);

  const trigger = screen.getByRole("button", { name: "Отвори филтрите" });
  trigger.focus();
  await user.keyboard("{Enter}");

  return { user, trigger };
}

it("announces category and source counts once, only while the panel is open", async () => {
  const { rerender } = render(
    <FilterBox {...filterProps} isOpen={false} isLoadingCounts />,
  );
  expect(screen.queryByRole("status")).not.toBeInTheDocument();

  rerender(<FilterBox {...filterProps} isOpen isLoadingCounts />);
  const status = screen.getByRole("status");
  await waitFor(() => {
    expect(status).toHaveTextContent("Броят съобщения по категории и източници се обновява.");
  });

  rerender(<FilterBox {...filterProps} isOpen isLoadingCounts={false} />);
  await waitFor(() => {
    expect(status).toHaveTextContent("Обновяването на филтрите приключи.");
  });
});

describe("FilterBox focus", () => {
  it("preserves existing focus when mounted closed", () => {
    render(<button type="button">Към картата</button>);
    const mapButton = screen.getByRole("button", { name: "Към картата" });
    mapButton.focus();

    render(<FilterBox {...filterProps} isOpen={false} />);

    expect(mapButton).toHaveFocus();
  });

  it("returns focus to the trigger when Escape closes the panel", async () => {
    const { user, trigger } = await openFilterBox();
    const archivedFilter = screen.getByRole("checkbox", {
      name: "Покажи минали",
    });
    expect(archivedFilter.closest("[inert]")).toBeNull();
    archivedFilter.focus();
    expect(archivedFilter).toHaveFocus();

    await user.keyboard("{Escape}");

    expect(trigger).toHaveAccessibleName("Отвори филтрите");
    expect(trigger).toHaveFocus();
    expect(trigger.closest("[inert]")).toBeNull();
    expect(archivedFilter.closest("[inert]")).toBeInTheDocument();
  });

  it("returns focus to the trigger when the mobile footer closes the panel", async () => {
    const { user, trigger } = await openFilterBox();

    await user.click(screen.getByRole("button", { name: "Покажи всички" }));

    expect(trigger).toHaveAccessibleName("Отвори филтрите");
    expect(trigger).toHaveFocus();
  });

  it("returns focus to the trigger when the mobile backdrop closes the panel", async () => {
    const { user, trigger } = await openFilterBox();
    const [backdrop] = screen
      .getAllByRole("button", { name: "Затвори филтрите" })
      .filter((button) => button !== trigger);

    await user.click(backdrop);

    expect(trigger).toHaveAccessibleName("Отвори филтрите");
    expect(trigger).toHaveFocus();
  });

  it("returns focus to the trigger when the parent closes a focused panel", () => {
    const { rerender } = render(<FilterBox {...filterProps} isOpen />);
    const archivedFilter = screen.getByRole("checkbox", {
      name: "Покажи минали",
    });
    archivedFilter.focus();
    expect(archivedFilter).toHaveFocus();

    rerender(<FilterBox {...filterProps} isOpen={false} />);

    expect(
      screen.getByRole("button", { name: "Отвори филтрите" }),
    ).toHaveFocus();
  });

  it("preserves focus outside the panel when the parent closes it", () => {
    render(<button type="button">Зони</button>);
    const zonesButton = screen.getByRole("button", { name: "Зони" });
    const { rerender } = render(<FilterBox {...filterProps} isOpen />);
    zonesButton.focus();

    rerender(<FilterBox {...filterProps} isOpen={false} />);

    expect(zonesButton).toHaveFocus();
  });
});
