import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
  // Editors keep unsaved drafts in localStorage (lib/drafts.ts); no test sees another's.
  window.localStorage.clear();
});
