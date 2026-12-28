import * as Sentry from "@sentry/tanstackstart-react";

// Convex uses the browser bundling platform but needs the same synchronous
// reporting path as SSR. The convex condition takes precedence in package.json.
export function reportError(capture: (sdk: typeof Sentry) => void) {
  capture(Sentry);
}
