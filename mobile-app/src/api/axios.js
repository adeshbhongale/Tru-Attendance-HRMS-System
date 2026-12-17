import AsyncStorage from "@react-native-async-storage/async-storage";
import axios from "axios";
import Constants from "expo-constants";
import { Platform } from "react-native";
import { resetGlobal } from "../utils/navigation";

const PRODUCTION_API_URL = "https://tru-attendance-hrms-system-production.up.railway.app/api";

const isLocalOrLanHost = (hostPart) => {
  if (!hostPart) return false;
  if (
    hostPart.includes('railway.app') ||
    hostPart.includes('vercel.app') ||
    hostPart.includes('render.com')
  ) {
    return false;
  }
  return (
    hostPart.includes('localhost') ||
    hostPart.includes('127.0.0.1') ||
    hostPart.includes('10.0.2.2') ||
    /^(https?:\/\/)?(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(hostPart)
  );
};

const getLocalDevHost = () => {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
      return window.location.hostname;
    }
    const hostUri = Constants?.expoConfig?.hostUri || Constants?.manifest2?.extra?.expoClient?.hostUri;
    if (hostUri) {
      return hostUri.split(":")[0];
    }
  } catch (_) { }
  return Platform.OS === "android" ? "10.0.2.2" : "localhost";
};

const ensurePortIfLocal = (urlStr) => {
  if (!urlStr) return urlStr;
  try {
    const match = urlStr.match(/^(https?:\/\/[^/:]+)(\/.*)?$/);
    if (match) {
      const hostPart = match[1];
      const rest = match[2] || '';
      if (!hostPart.includes('railway.app') && !hostPart.includes('vercel.app') && !hostPart.includes('render.com') && !hostPart.includes('herokuapp.com')) {
        if (/^(https?:\/\/)(192\.168\.|10\.|172\.|localhost|127\.0\.0\.1)/.test(hostPart)) {
          return `${hostPart}:5000${rest}`;
        }
      }
    }
  } catch (_) { }
  return urlStr;
};

const getApiUrl = () => {
  const envUrl = process.env.EXPO_PUBLIC_API_URL;
  if (envUrl && envUrl.trim()) {
    let cleaned = envUrl.trim().replace(/^['"]|['"]$/g, "").replace(/\/+$/, "");

    // STRICT SAFEGUARD: Never connect to deprecated backends under any circumstance
    if (
      cleaned.includes('render.com') ||
      cleaned.includes('onrender.com') ||
      cleaned.includes('gatimaan-production.up.railway.app')
    ) {
      return PRODUCTION_API_URL;
    }

    // SAFEGUARD: In release/preview/production builds (!__DEV__), localhost is unreachable on physical devices
    if (!__DEV__ && isLocalOrLanHost(cleaned)) {
      console.warn('[Axios] Localhost detected in release/preview build. Falling back to production API.');
      return PRODUCTION_API_URL;
    }

    // Auto-resolve local development hosts dynamically (handles IP changes & web localhost)
    if (isLocalOrLanHost(cleaned)) {
      const devHost = getLocalDevHost();
      if (Platform.OS === "web" && typeof window !== "undefined" && window.location?.hostname) {
        cleaned = cleaned.replace(/^(https?:\/\/)([^/:]+)/, `$1${window.location.hostname}`);
      } else if (devHost) {
        cleaned = cleaned.replace(/^(https?:\/\/)([^/:]+)/, `$1${devHost}`);
      }
    }

    cleaned = ensurePortIfLocal(cleaned);

    if (!__DEV__ && cleaned.startsWith("http://") && !isLocalOrLanHost(cleaned)) {
      cleaned = cleaned.replace(/^http:\/\//i, "https://");
    }

    if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
      return cleaned;
    }
  }

  return PRODUCTION_API_URL;
};

const API_URL = getApiUrl();

const api = axios.create({
  baseURL: API_URL,
  timeout: 60000, // 60s timeout to allow Render cloud backend to spin up from sleep
});

// Attach token to every request automatically
api.interceptors.request.use(
  async (config) => {
    config.headers = config.headers || {};
    if (typeof config.headers.set === 'function') {
      config.headers.set('X-Client-Platform', 'mobile');
      try { config.headers.set('X-App-Version', Constants?.expoConfig?.version || '1.0.1'); config.headers.set('X-App-Build', String(Constants?.expoConfig?.android?.versionCode || '2')); } catch (_) {}
    } else {
      config.headers['X-Client-Platform'] = 'mobile';
      try { config.headers['X-App-Version'] = Constants?.expoConfig?.version || '1.0.1'; config.headers['X-App-Build'] = String(Constants?.expoConfig?.android?.versionCode || '2'); } catch (_) {}
    }
    const { getSecureToken } = require("../utils/secureStorage");
    const token = await getSecureToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

let isAutoLoggingOut = false;

// Auto-retry on network failure or Render cold-start connection drops
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config;
    if (!config) return Promise.reject(error);

    // If 401 Unauthorized and not an explicit login attempt, clear token and auto-redirect to Login
    if (error.response?.status === 401 && !config.url?.includes('/auth/login') && !config.url?.includes('/settings/public-version')) {
      if (!isAutoLoggingOut) {
        isAutoLoggingOut = true;
        try {
          const { clearTrackingSession } = require("../services/trackingManager");
          await clearTrackingSession();
        } catch (_) {}
        try {
          const { removeSecureToken } = require("../utils/secureStorage");
          await removeSecureToken();
          const companyCode = await AsyncStorage.getItem("companyCode");
          await AsyncStorage.multiRemove([
            "token",
            "user",
            "userId",
            "activeTripId",
            "@mobileAccessConfig",
            "@dashboard_user_shortcuts"
          ]);
          if (companyCode) {
            await AsyncStorage.setItem("companyCode", companyCode);
          }
        } catch (_) {}

        try {
          const socket = require("../socket").default;
          if (socket?.connected) {
            socket.disconnect();
          }
        } catch (_) {}

        resetGlobal("Login");

        setTimeout(() => {
          isAutoLoggingOut = false;
        }, 3000);
      }
      return Promise.reject(error);
    }

    // Check if error is network error or timeout (e.g. Render cold start or transient dropout)
    const isNetworkError = !error.response && (
      error.code === 'ECONNABORTED' ||
      error.code === 'ERR_NETWORK' ||
      (error.message && (
        error.message.includes('Network Error') ||
        error.message.includes('timeout') ||
        error.message.includes('Network request failed')
      ))
    );

    // Auto-retry ONLY safe idempotent HTTP methods (GET/HEAD/OPTIONS) to prevent duplicate POST/PUT/PATCH mutations & Tally vouchers
    const reqMethod = String(config.method || 'get').toLowerCase();
    const isSafeMethod = ['get', 'head', 'options'].includes(reqMethod);
    config.__retryCount = config.__retryCount || 0;
    if (isNetworkError && isSafeMethod && config.__retryCount < 2) {
      config.__retryCount += 1;
      console.log(`[Axios] Auto-retrying safe ${reqMethod.toUpperCase()} request #${config.__retryCount}...`);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return api(config);
    }

    return Promise.reject(error);
  }
);

export default api;
