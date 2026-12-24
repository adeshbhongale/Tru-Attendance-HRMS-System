const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

// Fix NativeWind v4 / react-native-css-interop emitting legacy `{ eventsQueue }`
// Haste change events to Metro 0.83+ (which expects `{ changes: { addedFiles, modifiedFiles, removedFiles }, rootDir }`).
// Patch BOTH FileMap.prototype.emit (for @expo/cli listeners like waitForMetroToObserveTypeScriptFile / observeFileChanges)
// AND DependencyGraph.prototype._onHasteChange.
const normalizeLegacyHasteEvent = (event, fallbackRootDir) => {
  if (!event || event.changes) return event;
  const queue = Array.isArray(event.eventsQueue) ? event.eventsQueue : [];
  const rootDir = event.rootDir || fallbackRootDir || __dirname;
  const modifiedFiles = queue
    .filter((e) => e && e.filePath)
    .map((e) => [path.relative(rootDir, e.filePath), e.metadata || []]);
  return {
    ...event,
    rootDir,
    changes: { addedFiles: [], modifiedFiles, removedFiles: [] },
  };
};

// Patch FileMap.prototype.emit across ALL metro-file-map copies (Expo SDK 57 uses @expo/metro-file-map)
for (const fileMapPkg of [
  "metro-file-map",
  "@expo/metro-file-map",
  "@expo/metro/metro-file-map",
]) {
  try {
    const fileMapMod = require(path.resolve(__dirname, "node_modules", fileMapPkg));
    const FileMap = fileMapMod?.default || fileMapMod?.FileMap || fileMapMod;
    const origEmit = FileMap?.prototype?.emit;
    if (typeof origEmit === "function" && !origEmit.__nwPatched) {
      const patchedEmit = function patchedFileMapEmit(eventName, event, ...rest) {
        if (eventName === "change" && event && !event.changes) {
          const rootDir = this._options?.rootDir || __dirname;
          return origEmit.call(this, eventName, normalizeLegacyHasteEvent(event, rootDir), ...rest);
        }
        return origEmit.call(this, eventName, event, ...rest);
      };
      patchedEmit.__nwPatched = true;
      FileMap.prototype.emit = patchedEmit;
    }
  } catch (_) {}
}

for (const depGraphRel of [
  "node_modules/metro/src/node-haste/DependencyGraph.js",
  "node_modules/@expo/metro/metro/node-haste/DependencyGraph.js",
]) {
  try {
    const depGraphPath = path.resolve(__dirname, depGraphRel);
    const depGraphMod = require(depGraphPath);
    const DependencyGraph = depGraphMod?.default || depGraphMod;
    const origOnHasteChange = DependencyGraph?.prototype?._onHasteChange;
    if (typeof origOnHasteChange === "function" && !origOnHasteChange.__nwPatched) {
      const patched = function patchedOnHasteChange(event) {
        if (event && !event.changes) {
          const rootDir = event.rootDir || this._config?.projectRoot || __dirname;
          return origOnHasteChange.call(this, normalizeLegacyHasteEvent(event, rootDir));
        }
        return origOnHasteChange.call(this, event);
      };
      patched.__nwPatched = true;
      DependencyGraph.prototype._onHasteChange = patched;
    }
  } catch (_) {}
}

const config = getDefaultConfig(__dirname);

// Prevent Windows EMFILE ("too many open files") crashes in Metro's BinaryFileStore during HMR
if (Array.isArray(config.cacheStores)) {
  const MAX_CONCURRENT_CACHE_IO = 32;
  let activeCacheOps = 0;
  const cacheQueue = [];

  const withCacheSlot = (fn) =>
    new Promise((resolve, reject) => {
      const run = () => {
        activeCacheOps += 1;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            activeCacheOps -= 1;
            const next = cacheQueue.shift();
            if (next) next();
          });
      };
      if (activeCacheOps < MAX_CONCURRENT_CACHE_IO) run();
      else cacheQueue.push(run);
    });

  const retryEmfile = async (fn, fallbackOnFail = false) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await withCacheSlot(fn);
      } catch (err) {
        if (err && (err.code === "EMFILE" || err.code === "ENFILE" || err.code === "EBUSY")) {
          await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    return fallbackOnFail ? null : undefined;
  };

  for (const store of config.cacheStores) {
    if (store && typeof store.get === "function" && !store.__emfileSafe) {
      const origGet = store.get.bind(store);
      const origSet = typeof store.set === "function" ? store.set.bind(store) : null;
      store.get = (key) => retryEmfile(() => origGet(key), true);
      if (origSet) {
        store.set = (key, value) => retryEmfile(() => origSet(key, value), true);
      }
      store.__emfileSafe = true;
    }
  }
}

if (process.platform === "win32") {
  config.maxWorkers = Math.min(config.maxWorkers || 2, 2);
}

// Add wasm asset support for expo-sqlite web worker resolution
config.resolver.assetExts.push("wasm");

const originalResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "expo/virtual/env") {
    return {
      filePath: path.resolve(__dirname, "node_modules/expo/virtual/env.js"),
      type: "sourceFile",
    };
  }
  if (originalResolveRequest) {
    return originalResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = withNativeWind(config, { input: "./global.css" });
