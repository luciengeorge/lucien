import { createLogger } from "#/lib/logger";
import { whenIdle } from "#/lib/when-idle";
import { useEffect, useState, type ComponentType } from "react";

import { analyticsEnabled, loadPostHog } from "./client";

const logger = createLogger("posthog.provider");

export default function PostHogInit() {
  const [Identity, setIdentity] = useState<ComponentType | null>(null);

  useEffect(() => {
    if (!analyticsEnabled) return;
    let active = true;
    let started = false;
    function start() {
      if (started) return;
      started = true;
      void loadPostHog()
        .then(async (client) => {
          if (!client || !active) return;
          const identity = await import("./identity");
          if (active) setIdentity(() => identity.default);
        })
        .catch((error) => logger.error("posthog load failed", { error }));
    }
    const cancel = whenIdle(start);
    // Don't wait for idle if the visitor is already interacting or leaving.
    const events = ["pointerdown", "keydown", "visibilitychange"];
    for (const event of events) document.addEventListener(event, start, { once: true, capture: true });
    return () => {
      active = false;
      cancel();
      for (const event of events) document.removeEventListener(event, start, true);
    };
  }, []);

  return Identity ? <Identity /> : null;
}
