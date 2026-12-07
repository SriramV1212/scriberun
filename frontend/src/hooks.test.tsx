import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useModal } from "./hooks";

function Panel({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref, onClose);
  return (
    <div ref={ref} tabIndex={-1} role="dialog" aria-label="panel">
      <button>First</button>
      <button>Second</button>
    </div>
  );
}

describe("useModal", () => {
  // jsdom lays nothing out and reports no offsetParent, which the trap uses to skip hidden items.
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "offsetParent");
  });

  it("keeps focus where the reader put it when the page re-renders with a new onClose", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Panel onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Second" })).toHaveFocus();
    // A live page re-renders on every poll and hands over a new function each time.
    rerender(<Panel onClose={() => {}} />);
    rerender(<Panel onClose={() => {}} />);
    expect(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });

  it("closes with Escape through the latest onClose and returns focus afterwards", async () => {
    const user = userEvent.setup();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender, unmount } = render(<Panel onClose={first} />);
    rerender(<Panel onClose={latest} />);
    await user.keyboard("{Escape}");
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("keeps Tab inside the panel", async () => {
    const user = userEvent.setup();
    render(<Panel onClose={() => {}} />);
    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });
});
