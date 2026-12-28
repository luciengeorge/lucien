// Expose only the browser reporter's entry points so the dynamic import
// doesn't retain every optional integration exported by the SDK.
export { captureException, captureMessage, init } from "@sentry/tanstackstart-react";
