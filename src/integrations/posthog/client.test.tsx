import { afterEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn(), register: vi.fn() }));
vi.mock("posthog-js", () => ({ default: sdk }));

afterEach(() => {
  vi.unstubAllEnvs();
});

it("delivers early events once with their original identity and keeps cookieless tracking", async () => {
  vi.stubEnv("PROD", true);
  vi.stubEnv("VITE_POSTHOG_KEY", "test");
  const { captureEvent, loadPostHog, setAnalyticsUser } = await import("./client");
  captureEvent("portfolio_viewed", { path: "/" });
  expect(sdk.capture).not.toHaveBeenCalled();
  setAnalyticsUser("viewer");
  await Promise.all([loadPostHog(), loadPostHog()]);
  expect(sdk.init).toHaveBeenCalledOnce();
  expect(sdk.init).toHaveBeenCalledWith(
    "test",
    expect.objectContaining({ cookieless_mode: "always", autocapture: false, capture_pageview: true }),
  );
  expect(sdk.capture).toHaveBeenCalledExactlyOnceWith("portfolio_viewed", {
    path: "/",
  });
  captureEvent("user_logged_in", {});
  expect(sdk.capture).toHaveBeenLastCalledWith("user_logged_in", { authenticated: true, user_id: "viewer" });
  setAnalyticsUser(undefined);
  captureEvent("portfolio_viewed", {});
  expect(sdk.capture).toHaveBeenLastCalledWith("portfolio_viewed", { authenticated: false });
});
