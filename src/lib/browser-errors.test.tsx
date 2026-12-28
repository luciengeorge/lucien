import { afterEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock("@sentry/tanstackstart-react", () => sdk);

afterEach(() => {
  vi.unstubAllGlobals();
});

it("hands early failures to one SDK instance and removes the temporary handlers", async () => {
  const options = { dsn: "test", environment: "preview" };
  const idle = vi.fn();
  const target = new EventTarget();
  vi.stubGlobal("window", Object.assign(target, { requestIdleCallback: idle }));
  const { watchBrowserErrors } = await import("./browser-errors");
  watchBrowserErrors(options);
  watchBrowserErrors(options);
  expect(idle).toHaveBeenCalledOnce();
  expect(sdk.init).not.toHaveBeenCalled();
  const error = new Error("early");
  window.dispatchEvent(new ErrorEvent("error", { error }));
  await vi.waitFor(() => expect(sdk.captureException).toHaveBeenCalledWith(error));
  idle.mock.calls[0]![0]();
  window.dispatchEvent(new ErrorEvent("error", { error }));
  await Promise.resolve();
  expect(sdk.init).toHaveBeenCalledExactlyOnceWith({ ...options, sendDefaultPii: true });
  expect(sdk.captureException).toHaveBeenCalledOnce();
});
