import "@testing-library/jest-dom/vitest";

// jsdom has no matchMedia; tests that need a match stub their own.
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia;
