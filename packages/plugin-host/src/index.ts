// 包入口：PluginHost + 契约 v1 全部类型与工具
export {
  createPluginHost,
  createUiModuleCache,
  FS_READ_MAX_BYTES,
  PLUGIN_EVENT_MAX_BYTES,
  realpathIfExists,
  realpathNearestExisting,
  resolveWithinRoot,
  uiModuleVersion,
  UI_MODULE_CACHE_MAX_ENTRIES,
  UI_MODULE_EXTENSIONS,
  UI_MODULE_MAX_BYTES,
} from "./host";
export type {
  CreatePluginHostOptions,
  PluginHost,
  PluginHostConfigApi,
  PluginHostEvent,
  PluginHostRegistry,
  PluginListView,
  PluginStatus,
  UiModuleCache,
  UiModuleCacheEntry,
} from "./host";

export {
  describeValue,
  derivePluginId,
  FIELD_TYPES,
  isRecord,
  PLUGIN_PERMISSIONS,
  PLUGIN_RUNTIMES,
  PLUGIN_SLOTS,
  resolveManifest,
  SUPPORTED_CONTRACT,
  validateManifest,
} from "./manifest";
export type {
  FieldType,
  Permission,
  PluginField,
  PluginRuntime,
  PluginSettingsSpec,
  PluginSlot,
  ResolvedManifest,
  ResolveManifestResult,
} from "./manifest";

export {
  assertSafePluginId,
  isErrnoException,
  isPathInside,
  pluginConfigDir,
  pluginDataDir,
  pluginInstallDir,
  pluginLogPath,
  pluginRegistryPath,
  pluginRuntimeDir,
  pluginsInstallDir,
  resolveConfigRoot,
} from "./paths";
export type { PlatformKind, ResolveConfigRootOptions } from "./paths";

export { CONFIG_FILE_MAX_BYTES, CONFIG_SCHEMA_VERSION, createConfigStore, writeJsonAtomic } from "./config-store";
export type { ConfigStoreOptions, PluginConfigStore } from "./config-store";

export {
  createPluginRegistry,
  REGISTRY_CONTRACT,
  REGISTRY_FILE_MAX_BYTES,
  REGISTRY_SCHEMA_VERSION,
} from "./registry";
export type { PluginRecord, PluginRegistry, PluginRegistryOptions } from "./registry";

export {
  buildCommandInvocation,
  installPlugin,
  parsePluginSource,
  runCommandDefault,
  readPluginPackageJson,
  removePluginInstall,
  resolveInstallRoot,
  uninstallPlugin,
} from "./installer";
export type {
  CommandInvocation,
  CommandRunner,
  InstalledPlugin,
  InstallerOptions,
  PluginSource,
  PluginSourceKind,
} from "./installer";

export {
  adaptGatewayProcess,
  createFallbackSpawn,
  createInProcessGateway,
  createIsolatedGateway,
  decodeGatewayMessage,
  encodeGatewayMessage,
  filterByPermissions,
  GATEWAY_PROTOCOL_VERSION,
  GATEWAY_READY_TIMEOUT_MS,
  GATEWAY_REQUEST_TIMEOUT_MS,
  GATEWAY_SHUTDOWN_TIMEOUT_MS,
  loadPluginModule,
  renderWorkerSource,
  resolveIsolatedSpawn,
  resolveRuntimeMode,
  selectTransport,
} from "./gateway";
export type {
  AdaptGatewayProcessOptions,
  GatewayCommonOptions,
  GatewayControlMessage,
  GatewayControlType,
  GatewayHostHandlers,
  GatewayMessage,
  GatewayMode,
  GatewayProcess,
  GatewayRequest,
  GatewayResponse,
  GatewayWorkerBoot,
  InProcessGatewayOptions,
  IsolatedGatewayOptions,
  IsolatedSpawn,
  NativeBridge,
  PluginConfigApi,
  PluginEventsApi,
  PluginHostAPI,
  PluginNativeApi,
  PluginPiwebApi,
  PluginSpawnApi,
  PluginSpawnedProcess,
  PluginGateway,
  SpawnNodeExecutor,
  SpawnNodeOptions,
  SpawnedProcessLike,
  WorkerTransport,
  WorkerTransportKind,
} from "./gateway";

export { createPluginLogger, DEFAULT_LOG_MAX_BYTES, describeError, LOG_LEVELS, redactSecrets } from "./logger";
export type { LogLevel, PluginLogger, PluginLoggerOptions } from "./logger";

export {
  PLUGIN_UI_EXTENSIONS,
  PLUGIN_UI_INVOKE_CHANNEL_PREFIX,
  PLUGIN_UI_MAX_MODULE_BYTES,
  PLUGIN_UI_THEME_VARIABLES,
} from "./ui";
export type { PluginUiApi, PluginUiHandle, PluginUiMount } from "./ui";
