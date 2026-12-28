import { authClient } from "#/lib/auth-client";
import { createLogger } from "#/lib/logger";
import { useEffect, useRef } from "react";

import { getPostHog, setAnalyticsUser } from "./client";

const logger = createLogger("posthog.provider");

// One session subscriber for the whole site. Auth screens still load their own client.
export default function AnalyticsIdentity() {
  const { data: session, isPending } = authClient.useSession();
  const previousUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (isPending) return;
    setAnalyticsUser(session?.user?.id);
    const client = getPostHog();
    if (!client) return;

    if (!session?.user) {
      if (previousUserIdRef.current) {
        client.reset();
        logger.info("posthog reset", { previousUserId: previousUserIdRef.current });
        previousUserIdRef.current = null;
      }
      return;
    }

    previousUserIdRef.current = session.user.id;
    client.identify(session.user.id, {
      email: session.user.email,
      name: session.user.name,
    });
    logger.info("posthog identify", { userId: session.user.id });
  }, [isPending, session?.user]);

  return null;
}
