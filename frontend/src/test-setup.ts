import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// jsdom does not implement scrolling; the run page scrolls to the top on navigation.
window.scrollTo = vi.fn();

// jsdom has no layout, so it lacks ResizeObserver, which React Flow needs to mount. Nothing is
// ever resized in tests, so an observer that never reports is enough.
if (typeof window.ResizeObserver === "undefined") {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
