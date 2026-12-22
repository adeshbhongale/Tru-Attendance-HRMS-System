import * as Location from "expo-location";
import { Alert, Linking } from "react-native";

const LOCATION_CACHE_TTL_MS = 60 * 1000;
const FRESH_LAST_KNOWN_MAX_AGE_MS = 60 * 1000;
const GPS_FIX_TIMEOUT_MS = 2200;
const GEOCODE_TIMEOUT_MS = 1500;

let cachedGeo = null;
let inflightGeoPromise = null;
let permissionGrantedCache = false;
const addressCacheByCoord = new Map();

const withTimeout = (promise, ms) =>
  new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, ms);
    Promise.resolve(promise)
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
  });

async function resolveFastAddress(latitude, longitude) {
  const key = `${Number(latitude).toFixed(4)},${Number(longitude).toFixed(4)}`;
  if (addressCacheByCoord.has(key)) return addressCacheByCoord.get(key);
  try {
    const res = await withTimeout(
      Location.reverseGeocodeAsync({ latitude, longitude }),
      GEOCODE_TIMEOUT_MS
    );
    const g = Array.isArray(res) ? res[0] : null;
    if (g) {
      const address = [g.name, g.street, g.district || g.subregion, g.city, g.region, g.postalCode]
        .filter((p, i, arr) => p && arr.indexOf(p) === i)
        .join(", ");
      if (address) {
        addressCacheByCoord.set(key, address);
        if (addressCacheByCoord.size > 40) {
          addressCacheByCoord.delete(addressCacheByCoord.keys().next().value);
        }
        return address;
      }
    }
  } catch {
    // address is optional; coordinates are the geo-tag
  }
  return "";
}

/**
 * Live-photo geo-tag for expense claim captures (all claim forms / claim types).
 * Uses 60s cache, fast last-known/Balanced GPS race, and bounded reverse-geocode timeout.
 * Returns { latitude, longitude, accuracy, address, capturedAt } or null when
 * location permission / GPS is unavailable (caller must then abort the capture).
 */
export async function getLivePhotoGeoTag() {
  const now = Date.now();
  if (cachedGeo && now - cachedGeo.ts < LOCATION_CACHE_TTL_MS) {
    return {
      latitude: cachedGeo.latitude,
      longitude: cachedGeo.longitude,
      accuracy: cachedGeo.accuracy,
      address: cachedGeo.address,
      capturedAt: new Date().toISOString(),
    };
  }

  if (inflightGeoPromise) {
    const shared = await inflightGeoPromise;
    if (shared) return { ...shared, capturedAt: new Date().toISOString() };
  }

  const run = async () => {
    try {
      if (!permissionGrantedCache) {
        const currentPerm = await Location.getForegroundPermissionsAsync().catch(() => null);
        let status = currentPerm?.status;
        if (status !== "granted") {
          const req = await Location.requestForegroundPermissionsAsync();
          status = req?.status;
        }
        if (status !== "granted") {
          Alert.alert(
            "Location Required",
            "Location permission is required to geo-tag the uploaded photo.",
            [
              { text: "Cancel", style: "cancel" },
              { text: "Open Settings", onPress: () => Linking.openSettings().catch(() => {}) },
            ]
          );
          return null;
        }
        permissionGrantedCache = true;
      }

      // Instant path: use fresh (<60s) last-known GPS fix if reasonably accurate
      let pos = await Location.getLastKnownPositionAsync({ maxAge: FRESH_LAST_KNOWN_MAX_AGE_MS }).catch(() => null);
      if (!pos?.coords || (pos.coords.accuracy && pos.coords.accuracy > 100)) {
        const [stalePos, livePos] = await Promise.all([
          pos?.coords ? Promise.resolve(pos) : Location.getLastKnownPositionAsync({ maxAge: 300000 }).catch(() => null),
          withTimeout(
            Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
            GPS_FIX_TIMEOUT_MS
          ),
        ]);
        pos = livePos?.coords ? livePos : stalePos?.coords ? stalePos : null;
      }

      if (!pos?.coords) {
        pos = await withTimeout(
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
          3000
        );
      }

      if (!pos?.coords) {
        Alert.alert("Location Unavailable", "Could not get your current location. Please turn on GPS and try again.");
        return null;
      }

      const { latitude, longitude, accuracy } = pos.coords;
      const address = await resolveFastAddress(latitude, longitude);
      const result = {
        latitude,
        longitude,
        accuracy: accuracy ?? null,
        address,
        capturedAt: new Date().toISOString(),
      };
      cachedGeo = { ...result, ts: Date.now() };
      return result;
    } catch {
      Alert.alert("Location Unavailable", "Could not get your current location. Please turn on GPS and try again.");
      return null;
    }
  };

  inflightGeoPromise = run().finally(() => {
    inflightGeoPromise = null;
  });

  return inflightGeoPromise;
}
