import { whenIdle } from "./when-idle";

type SDK = typeof import("@sentry/tanstackstart-react");
let loading: Promise<SDK> | undefined;
let listening = false;
const dsn = import.meta.env.VITE_SENTRY_DSN;

function load() {
  return (loading ??= import("@sentry/tanstackstart-react")
    .then((sdk) => {
      sdk.init({ dsn, environment: import.meta.env.MODE, sendDefaultPii: true });
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      return sdk;
    })
    .catch((error) => {
      loading = undefined;
      throw error;
    }));
}

export function reportBrowserError(capture: (sdk: SDK) => void) {
  if (import.meta.env.PROD && dsn)
    void load()
      .then(capture)
      .catch(() => {});
}

function onError(event: ErrorEvent) {
  const error = event.error ?? new Error(event.message);
  reportBrowserError((sdk) => sdk.captureException(error));
}

function onRejection(event: PromiseRejectionEvent) {
  const reason = event.reason;
  reportBrowserError((sdk) => sdk.captureException(reason));
}

export function watchBrowserErrors() {
  if (listening || !import.meta.env.PROD || !dsn) return;
  listening = true;
  // Install lightweight handlers immediately. An early error starts the import
  // immediately and is handed off once the SDK's own handlers take over.
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  whenIdle(() => void load().catch(() => {}));
}
