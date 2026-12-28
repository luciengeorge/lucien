import { afterEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn(), register: vi.fn() }));
vi.mock("posthog-js", () => ({ default: sdk }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("delivers early events once with their original time and identity and keeps cookieless tracking", async () => {
  vi.stubEnv("PROD", true);
  vi.stubEnv("VITE_POSTHOG_KEY", "test");
  const { captureEvent, loadPostHog, setAnalyticsUser } = await import("./client");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1000);
  captureEvent("portfolio_viewed", { path: "/" });
  vi.setSystemTime(1350);
  captureEvent("resume_requested", { source: "composer_chip" });
  vi.setSystemTime(2000);
  expect(sdk.capture).not.toHaveBeenCalled();
  setAnalyticsUser("viewer");
  await Promise.all([loadPostHog(), loadPostHog()]);
  expect(sdk.init).toHaveBeenCalledOnce();
  expect(sdk.init).toHaveBeenCalledWith(
    "test",
    expect.objectContaining({ cookieless_mode: "always", autocapture: false, capture_pageview: true }),
  );
  expect(sdk.capture.mock.calls).toEqual([
    ["portfolio_viewed", { path: "/" }, { timestamp: new Date(1000) }],
    ["resume_requested", { source: "composer_chip" }, { timestamp: new Date(1350) }],
  ]);
  captureEvent("user_logged_in", {});
  expect(sdk.capture).toHaveBeenLastCalledWith("user_logged_in", { authenticated: true, user_id: "viewer" });
  setAnalyticsUser(undefined);
  captureEvent("portfolio_viewed", {});
  expect(sdk.capture).toHaveBeenLastCalledWith("portfolio_viewed", { authenticated: false });
});
