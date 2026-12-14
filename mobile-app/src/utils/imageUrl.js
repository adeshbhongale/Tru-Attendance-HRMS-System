const PRODUCTION_API_URL = "https://tru-attendance-hrms-system-production.up.railway.app/api";

const getApiUrl = () => {
  const envUrl = process.env.EXPO_PUBLIC_API_URL;
  if (envUrl && envUrl.trim()) {
    const cleaned = envUrl.trim().replace(/^['"]|['"]$/g, "").replace(/\/+$/, "");
    if (
      cleaned.includes("render.com") ||
      cleaned.includes("onrender.com") ||
      cleaned.includes("gatimaan-production.up.railway.app")
    ) {
      return PRODUCTION_API_URL;
    }
    if (!__DEV__ && /^(https?:\/\/)?(localhost|127\.0\.0\.1|10\.0\.2\.2|192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(cleaned)) {
      return PRODUCTION_API_URL;
    }
    if ((cleaned.startsWith("http://") || cleaned.startsWith("https://")) && !cleaned.includes("192.168.1.100")) {
      if (!__DEV__ && cleaned.startsWith("http://")) {
        return cleaned.replace(/^http:\/\//i, "https://");
      }
      return cleaned;
    }
  }
  return PRODUCTION_API_URL;
};

const BASE_SERVER_URL = getApiUrl().replace(/\/api\/?$/, "");

/**
 * Resolves profile image URL.
 */
export function getFullProfileImageUrl(path) {
  if (!path || path === "skipped" || typeof path !== "string") return null;
  const str = path.trim();
  if (!str) return null;
  if (str.startsWith("http://") || str.startsWith("https://") || str.startsWith("file://") || str.startsWith("data:image/")) {
    const upgraded = str.replace(/^http:\/\/res\.cloudinary\.com\//, "https://res.cloudinary.com/");
    if (!__DEV__ && upgraded.startsWith("http://")) {
      return upgraded.replace(/^http:\/\//i, "https://");
    }
    return upgraded;
  }
  if (str.startsWith("uploads/") || str.startsWith("/uploads/")) {
    return `${BASE_SERVER_URL}/${str.replace(/^\/+/, "")}`;
  }
  if (str.length > 50 && !str.includes("/")) {
    return `data:image/jpeg;base64,${str}`;
  }
  return str;
}

/**
 * Resolves bill, receipt, or proof document URL for React Native Image.
 * Cloudinary URLs are guaranteed HTTPS for Android security.
 */
export function resolveProofImageUrl(pathOrObj) {
  if (!pathOrObj) return null;
  const url = typeof pathOrObj === "string" ? pathOrObj : (pathOrObj.url || pathOrObj.secure_url || pathOrObj.fileUrl || pathOrObj.uri);
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed === "null" || trimmed === "undefined") return null;
  // Upgrade insecure Cloudinary HTTP (and any production cleartext HTTP) to HTTPS for Android cleartext traffic policy
  const upgraded = trimmed.replace(/^http:\/\/res\.cloudinary\.com\//, "https://res.cloudinary.com/");
  if (!__DEV__ && upgraded.startsWith("http://")) {
    return upgraded.replace(/^http:\/\//i, "https://");
  }
  return upgraded;
}

/**
 * Open an uploaded PDF or supporting document reliably on Android, iOS, and Web.
 * Routes Cloudinary PDFs through the authenticated backend `/expense/uploads/view` endpoint
 * so Cloudinary's unsigned PDF ACL (401) never blocks viewing.
 */
export async function openProofDocument(rawUrlOrObj, rawName = "document.pdf") {
  const { Alert, Linking, Platform, Share } = require("react-native");
  const url = resolveProofImageUrl(rawUrlOrObj);
  if (!url) {
    Alert.alert("Document", "Document URL is not available yet.");
    return;
  }
  const safeName = String(rawName || "document.pdf")
    .replace(/[^\w.\- ]+/g, "_")
    .trim() || "document.pdf";
  const finalName = safeName.toLowerCase().endsWith(".pdf") ? safeName : `${safeName}.pdf`;
  const isCloudinary = /^https?:\/\/res\.cloudinary\.com\//i.test(url);

  try {
    // Local device file (e.g. tapped before upload completes)
    if (url.startsWith("file://") || url.startsWith("content://")) {
      if (Platform.OS === "android") {
        const FileSystem = require("expo-file-system/legacy");
        if (url.startsWith("file://") && typeof FileSystem.getContentUriAsync === "function") {
          const contentUri = await FileSystem.getContentUriAsync(url);
          await Linking.openURL(contentUri);
          return;
        }
      }
      await Linking.openURL(url);
      return;
    }

    if (Platform.OS === "web" && typeof window !== "undefined") {
      if (isCloudinary) {
        const api = require("../api/axios").default;
        const res = await api.get("/expense/uploads/view", {
          params: { url, name: finalName },
          responseType: "blob",
        });
        const blob = new Blob([res.data], { type: "application/pdf" });
        const blobUrl = window.URL.createObjectURL(blob);
        window.open(blobUrl, "_blank", "noopener,noreferrer");
        setTimeout(() => window.URL.revokeObjectURL(blobUrl), 60000);
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }

    // Native (Android / iOS)
    const api = require("../api/axios").default;
    const { getSecureToken } = require("./secureStorage");
    const FileSystem = require("expo-file-system/legacy");
    const token = await getSecureToken();
    const baseUrl = (api?.defaults?.baseURL || getApiUrl()).replace(/\/+$/, "");
    const viewUrl = isCloudinary
      ? `${baseUrl}/expense/uploads/view?url=${encodeURIComponent(url)}&name=${encodeURIComponent(finalName)}`
      : url;

    if (Platform.OS === "ios" && isCloudinary && token) {
      // Safari renders inline PDFs cleanly when served with Content-Type: application/pdf
      await Linking.openURL(`${viewUrl}&token=${encodeURIComponent(token)}`);
      return;
    }

    const cacheName = `doc_${Date.now()}_${finalName.replace(/[^\w.\-]+/g, "_")}`;
    const targetUri = `${FileSystem.cacheDirectory || ""}${cacheName}`;
    const dl = await FileSystem.downloadAsync(viewUrl, targetUri, {
      headers: isCloudinary && token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (dl?.status && dl.status !== 200) {
      throw new Error(`Could not load document (HTTP ${dl.status}).`);
    }

    if (Platform.OS === "android" && typeof FileSystem.getContentUriAsync === "function") {
      try {
        const contentUri = await FileSystem.getContentUriAsync(dl.uri);
        await Linking.openURL(contentUri);
        return;
      } catch (_) {
        // Fallback to Share sheet if no PDF viewer is installed
      }
    }
    await Share.share({
      url: dl.uri,
      title: finalName,
      message: finalName,
    });
  } catch (err) {
    console.warn("openProofDocument error:", err);
    Alert.alert("Unable to Open Document", err?.message || "Could not open this PDF document.");
  }
}
