import { createRouter as createTanStackRouter } from "@tanstack/react-router";

import { getContext } from "./integrations/tanstack-query/root-provider";
import { watchBrowserErrors } from "./lib/browser-errors";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  const router = createTanStackRouter({
    routeTree,

    context: getContext(),

    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
  });

  if (!router.isServer && import.meta.env.PROD && import.meta.env.VITE_SENTRY_DSN) {
    watchBrowserErrors({ dsn: import.meta.env.VITE_SENTRY_DSN, environment: import.meta.env.MODE });
  }

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
