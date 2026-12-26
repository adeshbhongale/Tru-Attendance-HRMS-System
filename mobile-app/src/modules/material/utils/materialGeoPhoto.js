import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { Alert, Linking, Platform } from 'react-native';
import materialApi from '../api/materialApi';

const LOCATION_CACHE_TTL_MS = 60 * 1000; // 60s fast reuse across consecutive photos
const GPS_FIX_TIMEOUT_MS = 2200; // Never hang 15s waiting for cold High-accuracy GPS
const GEOCODE_TIMEOUT_MS = 1800; // Fast reverse-geocode timeout

let cachedGeo = null; // { latitude, longitude, accuracy, address, ts }
let inflightGeoPromise = null;
let permissionGrantedCache = false;
let geocoderUnavailable = false;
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

const coordCacheKey = (lat, lng) => `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`;

export const formatCoordsFallback = (latitude, longitude) => {
  if (typeof latitude === 'number' && typeof longitude === 'number') {
    return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
  }
  return '';
};

/**
 * Fast reverse-geocoder with coordinate cache and strict timeout.
 * Produces the exact same clean address string format as Expense geo-tag.
 */
export const resolveFastAddress = async (latitude, longitude) => {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
  const key = coordCacheKey(latitude, longitude);
  if (addressCacheByCoord.has(key)) {
    return addressCacheByCoord.get(key);
  }
  if (Platform.OS === 'web' || geocoderUnavailable) {
    return formatCoordsFallback(latitude, longitude);
  }

  try {
    const results = await withTimeout(
      Location.reverseGeocodeAsync({ latitude, longitude }),
      GEOCODE_TIMEOUT_MS
    );
    if (Array.isArray(results) && results.length > 0) {
      const g = results[0];
      const addr = [
        g.name,
        g.street,
        g.district || g.subregion,
        g.city,
        g.region,
        g.postalCode,
      ]
        .filter((p, i, arr) => p && arr.indexOf(p) === i)
        .join(', ');
      if (addr) {
        addressCacheByCoord.set(key, addr);
        if (addressCacheByCoord.size > 40) {
          const firstKey = addressCacheByCoord.keys().next().value;
          addressCacheByCoord.delete(firstKey);
        }
        return addr;
      }
    }
  } catch (err) {
    const msg = String(err?.message || '');
    if (/geocoder|not running|unavailable|service/i.test(msg)) {
      geocoderUnavailable = true;
    }
  }

  return formatCoordsFallback(latitude, longitude);
};

/**
 * Single fast geo-tag resolver shared across ALL Material Movement forms.
 * - Uses 60s in-memory cache (0ms for repeat photos)
 * - Races Balanced GPS (<= 2.2s) with instant LastKnownPosition
 * - Reverse-geocodes with 1.8s timeout + coordinate address cache
 * Returns { latitude, longitude, accuracy, address, capturedAt } or null.
 */
export const getFastMaterialGeoTag = async ({
  forceFresh = false,
  requirePermissionAlert = false,
  skipPermissionRequest = false,
} = {}) => {
  const now = Date.now();
  if (!forceFresh && cachedGeo && now - cachedGeo.ts < LOCATION_CACHE_TTL_MS) {
    return {
      latitude: cachedGeo.latitude,
      longitude: cachedGeo.longitude,
      accuracy: cachedGeo.accuracy,
      address: cachedGeo.address,
      capturedAt: new Date().toISOString(),
    };
  }

  if (inflightGeoPromise && !forceFresh) {
    const shared = await inflightGeoPromise;
    if (shared) {
      return { ...shared, capturedAt: new Date().toISOString() };
    }
  }

  const run = async () => {
    try {
      // Web browser geolocation
      if (Platform.OS === 'web') {
        const isSecure =
          typeof window !== 'undefined'
            ? window.isSecureContext ||
              window.location.hostname === 'localhost' ||
              window.location.hostname === '127.0.0.1'
            : false;
        if (isSecure && typeof navigator !== 'undefined' && navigator.geolocation) {
          const webPos = await withTimeout(
            new Promise((resolve) => {
              navigator.geolocation.getCurrentPosition(
                (pos) => resolve(pos),
                () => resolve(null),
                { enableHighAccuracy: false, timeout: GPS_FIX_TIMEOUT_MS, maximumAge: 60000 }
              );
            }),
            GPS_FIX_TIMEOUT_MS + 200
          );
          if (webPos?.coords) {
            const { latitude, longitude, accuracy } = webPos.coords;
            const address = formatCoordsFallback(latitude, longitude);
            cachedGeo = {
              latitude,
              longitude,
              accuracy: accuracy ?? null,
              address,
              ts: Date.now(),
            };
            return {
              latitude,
              longitude,
              accuracy: accuracy ?? null,
              address,
              capturedAt: new Date().toISOString(),
            };
          }
        }
        return null;
      }

      // Native (Android / iOS) permission check (cached once granted)
      if (!permissionGrantedCache) {
        const currentPerm = await Location.getForegroundPermissionsAsync().catch(() => null);
        let status = currentPerm?.status;
        if (status !== 'granted') {
          if (skipPermissionRequest) {
            return null;
          }
          const req = await Location.requestForegroundPermissionsAsync();
          status = req?.status;
        }
        if (status !== 'granted') {
          if (requirePermissionAlert) {
            Alert.alert(
              'Location Required',
              'Location permission is required to geo-tag the uploaded photo.',
              [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
              ]
            );
          }
          return null;
        }
        permissionGrantedCache = true;
      }

      // Fast path: return a fresh (<60s, <=100m) last-known GPS fix immediately instead of always waiting 2.2s
      let pos = await Location.getLastKnownPositionAsync({ maxAge: 60000 }).catch(() => null);
      if (!pos?.coords || (pos.coords.accuracy && pos.coords.accuracy > 100)) {
        const [lastPos, livePos] = await Promise.all([
          pos?.coords ? Promise.resolve(pos) : Location.getLastKnownPositionAsync({ maxAge: 180000 }).catch(() => null),
          withTimeout(
            Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
            GPS_FIX_TIMEOUT_MS
          ),
        ]);
        pos = livePos?.coords ? livePos : lastPos?.coords ? lastPos : null;
      }
      if (!pos?.coords) {
        if (requirePermissionAlert) {
          Alert.alert(
            'Location Unavailable',
            'Could not get your current location. Please turn on GPS and try again.'
          );
        }
        return null;
      }

      const { latitude, longitude, accuracy } = pos.coords;
      const address = await resolveFastAddress(latitude, longitude);
      const result = {
        latitude,
        longitude,
        accuracy: accuracy ?? null,
        address: address || formatCoordsFallback(latitude, longitude),
        capturedAt: new Date().toISOString(),
      };
      cachedGeo = { ...result, ts: Date.now() };
      return result;
    } catch (_) {
      return null;
    }
  };

  inflightGeoPromise = run().finally(() => {
    inflightGeoPromise = null;
  });

  return inflightGeoPromise;
};

/**
 * Fire-and-forget pre-warmer: call when opening any photo picker or camera
 * so GPS + reverse-geocoded address are already cached before the shutter finishes.
 */
export const warmMaterialLocation = () => {
  getFastMaterialGeoTag({ forceFresh: false, requirePermissionAlert: false }).catch(() => {});
};

/**
 * Read a local image URI as raw base64 (fallback when base64 wasn't returned directly).
 */
export const readUriAsBase64 = async (uri) => {
  try {
    const response = await fetch(uri);
    const blob = await response.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const dataUrl = String(reader.result || '');
        resolve(dataUrl.replace(/^data:[^;]+;base64,/i, ''));
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch (_) {
    return '';
  }
};

/**
 * Single unified uploader for ANY Material Movement image (live camera or photo attachment).
 * Always attaches geoTag so backend upload.controller.js stamps the Expense-style
 * geo-tag address overlay directly onto the Cloudinary photo.
 */
export const uploadGeoTaggedPhoto = async ({
  uri,
  base64,
  name,
  type = 'image/jpeg',
  geoTag = null,
  skipGeoFallback = false,
  onProgress,
} = {}) => {
  const hasValidGeoTag =
    geoTag &&
    geoTag.latitude !== null &&
    geoTag.latitude !== undefined &&
    geoTag.latitude !== '' &&
    geoTag.longitude !== null &&
    geoTag.longitude !== undefined &&
    geoTag.longitude !== '' &&
    Number.isFinite(Number(geoTag.latitude)) &&
    Number.isFinite(Number(geoTag.longitude));

  const resolvedGeo = hasValidGeoTag
    ? {
        latitude: Number(geoTag.latitude),
        longitude: Number(geoTag.longitude),
        accuracy: geoTag.accuracy ?? null,
        address: geoTag.address || (await resolveFastAddress(Number(geoTag.latitude), Number(geoTag.longitude))),
        capturedAt: geoTag.capturedAt || new Date().toISOString(),
      }
    : (skipGeoFallback ? null : await getFastMaterialGeoTag({ requirePermissionAlert: false }));

  const fileName = name || `Photo_${Date.now()}.jpg`;
  const mime = type || 'image/jpeg';

  let hostedUrl = '';
  let uploaded = false;

  // On native, prefer binary multipart FormData first (25-33% smaller than base64 JSON, skips backend JSON/XSS string scan)
  if (uri && Platform.OS !== 'web' && !String(uri).startsWith('data:')) {
    try {
      const formData = new FormData();
      formData.append('file', { uri, name: fileName, type: mime });
      if (resolvedGeo) {
        formData.append('geoTag', JSON.stringify(resolvedGeo));
      }
      const upRes = await materialApi.uploadFile(formData, onProgress);
      if (upRes && (upRes.url || upRes.secure_url)) {
        hostedUrl = upRes.url || upRes.secure_url;
        uploaded = true;
      }
    } catch (_) {}
  }

  // Web primary / Native fallback: base64 JSON upload
  if (!uploaded) {
    const rawB64 = base64 || (uri ? await readUriAsBase64(uri) : '');
    if (rawB64) {
      try {
        const upRes = await materialApi.uploadBase64(rawB64, onProgress, {
          name: fileName,
          type: mime,
          ...(resolvedGeo ? { geoTag: resolvedGeo } : {}),
        });
        if (upRes && (upRes.url || upRes.secure_url)) {
          hostedUrl = upRes.url || upRes.secure_url;
          uploaded = true;
        }
      } catch (_) {}
    }
  }

  return {
    url: hostedUrl || uri || '',
    photoUrl: hostedUrl || uri || '',
    uploaded,
    name: fileName,
    type: 'image',
    mime,
    geoTag: resolvedGeo,
    gps: resolvedGeo
      ? {
          latitude: resolvedGeo.latitude,
          longitude: resolvedGeo.longitude,
          lat: resolvedGeo.latitude,
          lng: resolvedGeo.longitude,
          accuracy: resolvedGeo.accuracy,
          address: resolvedGeo.address,
        }
      : null,
    coordinates: resolvedGeo ? [resolvedGeo.longitude, resolvedGeo.latitude] : null,
    uploadedAt: new Date().toISOString(),
  };
};

/**
 * Single shared camera capture helper for ANY form's "Take Photo" / camera button.
 * Pre-warms GPS while the camera is open, compresses to quality 0.5 for fast upload,
 * and stamps the Expense-style geo-tag address onto the photo on Cloudinary.
 */
export const captureGeoTaggedCameraPhoto = async ({
  prefix = 'Photo',
  quality = 0.35,
  onProgress,
} = {}) => {
  const { status } = await ImagePicker.requestCameraPermissionsAsync();
  if (status !== 'granted') {
    Alert.alert('Permission Denied', 'Camera permission is required to capture photos.');
    return { canceled: true };
  }

  // Warm GPS + address in background while user frames & clicks photo
  warmMaterialLocation();

  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    quality,
    allowsEditing: false,
    base64: Platform.OS === 'web',
  });

  if (result.canceled || !result.assets || result.assets.length === 0) {
    return { canceled: true };
  }

  const asset = result.assets[0];
  const fileName = `${prefix}_${Date.now()}.jpg`;
  const mime = asset.mimeType || 'image/jpeg';

  const uploaded = await uploadGeoTaggedPhoto({
    uri: asset.uri,
    base64: asset.base64,
    name: fileName,
    type: mime,
    onProgress,
  });

  return {
    canceled: false,
    ...uploaded,
    size: asset.fileSize || 0,
  };
};

/**
 * Helper to append fast geoTag to an existing FormData for image attachments
 * (no-op for PDFs/non-images).
 */
export const appendGeoTagIfImage = async (formData, fileNameOrMime = '') => {
  const s = String(fileNameOrMime || '').toLowerCase();
  const isImage =
    s.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|heic|heif)$/i.test(s);
  if (!isImage) return null;
  const geo = await getFastMaterialGeoTag({ requirePermissionAlert: false });
  if (geo) {
    formData.append('geoTag', JSON.stringify(geo));
  }
  return geo;
};
