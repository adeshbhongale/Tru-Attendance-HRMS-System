const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

// Fix NativeWind v4 / react-native-css-interop emitting legacy `{ eventsQueue }`
// Haste change events to Metro 0.83+ (which expects `{ changes: { addedFiles, modifiedFiles, removedFiles }, rootDir }`).
try {
  const depGraphPath = path.resolve(__dirname, "node_modules/metro/src/node-haste/DependencyGraph.js");
  const depGraphMod = require(depGraphPath);
  const DependencyGraph = depGraphMod?.default || depGraphMod;
  const origOnHasteChange = DependencyGraph?.prototype?._onHasteChange;
  if (typeof origOnHasteChange === "function" && !origOnHasteChange.__nwPatched) {
    const patched = function patchedOnHasteChange(event) {
      if (event && !event.changes) {
        const queue = Array.isArray(event.eventsQueue) ? event.eventsQueue : [];
        const rootDir = event.rootDir || this._config?.projectRoot || __dirname;
        const modifiedFiles = queue
          .filter((e) => e && e.filePath)
          .map((e) => [path.relative(rootDir, e.filePath), e.metadata || []]);
        return origOnHasteChange.call(this, {
          ...event,
          rootDir,
          changes: { addedFiles: [], modifiedFiles, removedFiles: [] },
        });
      }
      return origOnHasteChange.call(this, event);
    };
    patched.__nwPatched = true;
    DependencyGraph.prototype._onHasteChange = patched;
  }
} catch (_) {}

const config = getDefaultConfig(__dirname);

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
