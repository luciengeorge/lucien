import { sentryGlobalFunctionMiddleware, sentryGlobalRequestMiddleware } from "@sentry/tanstackstart-react";
import { createIsomorphicFn, createStart } from "@tanstack/react-start";

// Both middlewares are server-only. Even importing the browser stubs here
// pulls Sentry into the entry chunk, bypassing the lazy browser error reporter.
const middleware = createIsomorphicFn()
  .server(() => ({
    requestMiddleware: [sentryGlobalRequestMiddleware],
    functionMiddleware: [sentryGlobalFunctionMiddleware],
  }))
  .client(() => ({}));

export const startInstance = createStart(() => middleware());
