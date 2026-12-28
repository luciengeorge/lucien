import type { Toast } from "#/lib/toast";
import type { QueryClient } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";

import { GlobalLoading } from "#/components/global-loading";
import { NotFound } from "#/components/not-found";
import { SiteNav } from "#/components/site-nav";
import { Toaster } from "#/components/ui/sonner";
import { useToast } from "#/hooks/use-toast";
import PostHogInit from "#/integrations/posthog/provider";
import TanStackQueryDevtools from "#/integrations/tanstack-query/devtools";
import TanStackQueryProvider from "#/integrations/tanstack-query/root-provider";
import { HOME_META } from "#/lib/content/page-meta";
import { getToast } from "#/lib/functions/get-toast";
import { OG_IMAGE_URL, SITE_URL } from "#/lib/site-config";
import { structuredData } from "#/lib/structured-data";
import { cn } from "#/lib/utils";
import "#/styles.css";
import geistLatin from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import { TanStackDevtools } from "@tanstack/react-devtools";
import { HeadContent, Outlet, Scripts, createRootRouteWithContext, useRouterState } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/react";
import { lazy, Suspense, useEffect, useState } from "react";

const WebMcpTools = lazy<ComponentType>(() =>
  import("#/components/webmcp-tools").then(
    ({ WebMcpTools }) => ({ default: WebMcpTools }),
    // An unavailable optional tool bundle must never replace the route.
    () => ({ default: () => null }),
  ),
);

interface MyRouterContext {
  queryClient: QueryClient;
}

const { title: TITLE, description: DESCRIPTION } = HOME_META;
const TWITTER_HANDLE = "@luciengeorge16";

export const Route = createRootRouteWithContext<MyRouterContext>()({
  component: RootComponent,
  notFoundComponent: NotFound,
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: TITLE,
      },
      {
        name: "description",
        content: DESCRIPTION,
      },
      {
        name: "robots",
        content: "index, follow",
      },
      {
        name: "author",
        content: "Lucien George",
      },
      {
        name: "theme-color",
        content: "#131a2b",
      },
      {
        property: "og:title",
        content: TITLE,
      },
      {
        property: "og:description",
        content: DESCRIPTION,
      },
      {
        property: "og:type",
        content: "website",
      },
      {
        property: "og:url",
        content: SITE_URL,
      },
      {
        property: "og:image",
        content: OG_IMAGE_URL,
      },
      {
        property: "og:image:width",
        content: "1200",
      },
      {
        property: "og:image:height",
        content: "630",
      },
      {
        property: "og:image:type",
        content: "image/png",
      },
      {
        property: "og:image:alt",
        content: "Lucien George, Senior Product Engineer at Fyxer",
      },
      {
        property: "og:site_name",
        content: "Lucien George",
      },
      {
        property: "og:locale",
        content: "en_GB",
      },
      {
        name: "twitter:card",
        content: "summary_large_image",
      },
      {
        name: "twitter:site",
        content: TWITTER_HANDLE,
      },
      {
        name: "twitter:creator",
        content: TWITTER_HANDLE,
      },
      {
        name: "twitter:title",
        content: TITLE,
      },
      {
        name: "twitter:description",
        content: DESCRIPTION,
      },
      {
        name: "twitter:image",
        content: OG_IMAGE_URL,
      },
      {
        name: "twitter:image:alt",
        content: "Lucien George, Senior Product Engineer at Fyxer",
      },
    ],
    links: [
      { rel: "preload", as: "font", type: "font/woff2", href: geistLatin, crossOrigin: "anonymous" },
      {
        rel: "icon",
        type: "image/png",
        href: "/favicon.png",
      },
      {
        rel: "apple-touch-icon",
        href: "/favicon.png",
      },
      {
        rel: "manifest",
        href: "/manifest.json",
      },
    ],
  }),
  shellComponent: RootDocument,
});

function RootComponent() {
  // Read the one-shot server toast client-side (after hydration) instead of in
  // beforeLoad, so SSR documents carry no Set-Cookie and stay edge-cacheable.
  const [webMcp, setWebMcp] = useState(false);
  const [serverToast, setServerToast] = useState<Toast | null>(null);

  useEffect(() => {
    setWebMcp("modelContext" in document);
    let active = true;
    void getToast()
      .then((toast) => {
        if (active) setServerToast(toast);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useToast(serverToast);

  return (
    <>
      {webMcp ? (
        <Suspense fallback={null}>
          <WebMcpTools />
        </Suspense>
      ) : null}
      <Outlet />
    </>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  // Below `lg` the homepage's identity row shares the fixed nav's row (its h1 stands in for the
  // monogram), so the chat does not give up a whole row to the nav there.
  const isHome = useRouterState({ select: (state) => state.location.pathname === "/" });
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        <script type="application/ld+json">{JSON.stringify(structuredData)}</script>
      </head>
      <body className="font-sans wrap-anywhere antialiased">
        <GlobalLoading />
        <Analytics />
        <SpeedInsights />
        <TanStackQueryProvider>
          <PostHogInit />
          <Toaster closeButton richColors />
          <SiteNav />
          <main
            className={cn(
              "isolate flex h-dvh min-h-0 w-full flex-col overflow-hidden pb-2 sm:pb-6",
              isHome ? "pt-3 lg:pt-16" : "pt-14 sm:pt-16",
            )}
          >
            {children}
          </main>
          <TanStackDevtools
            config={{
              position: "bottom-right",
            }}
            plugins={[
              {
                name: "Tanstack Router",
                render: <TanStackRouterDevtoolsPanel />,
              },
              TanStackQueryDevtools,
            ]}
          />
        </TanStackQueryProvider>
        <Scripts />
      </body>
    </html>
  );
}
