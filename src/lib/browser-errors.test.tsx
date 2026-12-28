import { afterEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));
vi.mock("@sentry/tanstackstart-react", () => sdk);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("hands early failures to one SDK instance and removes the temporary handlers", async () => {
  vi.stubEnv("PROD", true);
  vi.stubEnv("VITE_SENTRY_DSN", "test");
  const idle = vi.fn();
  const target = new EventTarget();
  vi.stubGlobal("window", Object.assign(target, { requestIdleCallback: idle }));
  const { watchBrowserErrors } = await import("./browser-errors");
  watchBrowserErrors();
  watchBrowserErrors();
  expect(idle).toHaveBeenCalledOnce();
  expect(sdk.init).not.toHaveBeenCalled();
  const error = new Error("early");
  window.dispatchEvent(new ErrorEvent("error", { error }));
  await vi.waitFor(() => expect(sdk.captureException).toHaveBeenCalledWith(error));
  idle.mock.calls[0]![0]();
  window.dispatchEvent(new ErrorEvent("error", { error }));
  await Promise.resolve();
  expect(sdk.init).toHaveBeenCalledOnce();
  expect(sdk.captureException).toHaveBeenCalledOnce();
});
