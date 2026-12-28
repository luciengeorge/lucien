import type { PostHog } from "posthog-js";

import { publicVitals } from "./public-vitals";

// Lazy posthog-js singleton. Keeps the ~247KB posthog bundle out of the main
// entry chunk: it is dynamically imported after hydration via loadPostHog().
let instance: PostHog | null = null;
let initPromise: Promise<PostHog | null> | null = null;

const posthogKey = import.meta.env.VITE_POSTHOG_KEY;
const posthogHost = import.meta.env.VITE_POSTHOG_HOST;
export const analyticsEnabled = Boolean(import.meta.env.PROD && posthogKey);
let identity: { authenticated: boolean; user_id?: string } | undefined;
const pending: Array<{ event: string; properties: Record<string, unknown>; timestamp: Date }> = [];

export function setAnalyticsUser(id: string | undefined) {
  identity = id ? { authenticated: true, user_id: id } : { authenticated: false };
}

// Keep early events in memory only, with the path, time and identity at capture.
export function captureEvent(event: string, properties: Record<string, unknown>) {
  if (!analyticsEnabled || typeof window === "undefined") return;
  // Unknown while the first session request is pending. Only a resolved guest is anonymous.
  const entry = { ...properties, ...identity };
  if (instance) instance.capture(event, entry);
  else if (pending.length < 50) pending.push({ event, properties: entry, timestamp: new Date() });
}

export function getPostHog(): PostHog | null {
  return instance;
}

export function loadPostHog(): Promise<PostHog | null> {
  if (typeof window === "undefined" || !analyticsEnabled || !posthogKey) {
    return Promise.resolve(null);
  }

  if (initPromise) {
    return initPromise;
  }

  initPromise = import("posthog-js").then(({ default: posthog }) => {
    /*
     * Cookieless: PostHog stores nothing in cookies, localStorage or
     * sessionStorage, and counts visitors with a server-side privacy-preserving
     * hash instead. That is what lets the site run with no consent banner and
     * no non-essential cookies at all, which is worth more than the
     * cross-session identity we lose (autocapture was already off, so the only
     * events are the ones the code names).
     */
    posthog.init(posthogKey, {
      api_host: posthogHost || "https://eu.i.posthog.com",
      autocapture: false,
      capture_performance: { web_vitals: true },
      before_send: (event) => {
        if (event?.event !== "$web_vitals") return event;
        const properties = publicVitals(event.properties);
        return properties ? { ...event, properties, $set: undefined, $set_once: undefined } : null;
      },
      capture_pageleave: true,
      capture_pageview: true,
      cookieless_mode: "always",
      defaults: "2026-01-30",
      person_profiles: "identified_only",
    });

    posthog.register({ app: "lucien", source: "web" });
    instance = posthog;
    for (const item of pending.splice(0)) posthog.capture(item.event, item.properties, { timestamp: item.timestamp });
    return posthog;
  });

  return initPromise;
}
