export { installVsix } from "./vsix.ts";
export {
  localizeManifestLabel,
  readExtensionManifest,
  readManifestLabels,
  scanExtensionsDir,
  type ExtensionManifest,
} from "./manifest.ts";
export { serveWebviewResource } from "./webview-resources.ts";
export { serveUriCallback } from "./uri-callbacks.ts";
export { ExtHostRpcContract, ExtHostStateSyncContract, ExtHostStreamContract } from "./rpc.ts";
export {
  ExtensionHostService,
  type ExtensionHostHooks,
  type MainThreadCallHandler,
  type MainThreadCallRouter,
} from "./service.ts";
