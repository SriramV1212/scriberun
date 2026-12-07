import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// jsdom does not implement scrolling; the run page scrolls to the top on navigation.
// (A test that runs in Node, like the browser test, has no window.)
if (typeof window !== "undefined") window.scrollTo = vi.fn();
