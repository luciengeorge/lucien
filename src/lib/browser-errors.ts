import { whenIdle } from "./when-idle";

type SDK = typeof import("@sentry/tanstackstart-react");
let loading: Promise<SDK> | undefined;
type BrowserConfig = { dsn: string; environment: string };
let config: BrowserConfig | undefined;

function load(options: BrowserConfig) {
  return (loading ??= import("@sentry/tanstackstart-react")
    .then((sdk) => {
      sdk.init({ ...options, sendDefaultPii: true });
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      return sdk;
    })
    .catch((error) => {
      loading = undefined;
      throw error;
    }));
}

export function reportError(capture: (sdk: SDK) => void) {
  if (config)
    void load(config)
      .then(capture)
      .catch(() => {});
}

function onError(event: ErrorEvent) {
  const error = event.error ?? new Error(event.message);
  reportError((sdk) => sdk.captureException(error));
}

function onRejection(event: PromiseRejectionEvent) {
  const reason = event.reason;
  reportError((sdk) => sdk.captureException(reason));
}

export function watchBrowserErrors(options: BrowserConfig) {
  if (config) return;
  config = options;
  // Install lightweight handlers immediately. An early error starts the import
  // immediately and is handed off once the SDK's own handlers take over.
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  whenIdle(() => void load(options).catch(() => {}));
}
