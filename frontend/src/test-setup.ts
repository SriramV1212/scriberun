import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// jsdom does not implement scrolling; the run page scrolls to the top on navigation.
window.scrollTo = vi.fn();
