import * as FileSystem from "expo-file-system/legacy";
import {
  AlertCircle,
  Download,
  ExternalLink,
  FileText,
  RefreshCw,
  Share2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import api from "../../../../api/axios";
import { resolveProofImageUrl } from "../../../../utils/imageUrl";
import { getSecureToken } from "../../../../utils/secureStorage";
import expenseApi from "../api/expenseApi";

const prettySize = (b) =>
  !b ? "" : b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

/**
 * Self-contained HTML shell for Android WebView multi-page PDF canvas rendering.
 * Receives PDF bytes strictly as local base64 via postMessage (NEVER sends confidential PDFs to any 3rd-party viewer).
 * Falls back cleanly if offline/CDN blocked so user can open directly in Android's native PDF reader.
 */
const ANDROID_PDF_VIEWER_HTML = `<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, user-scalable=yes" />
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #0f172a; color: #f8fafc; font-family: -apple-system, Roboto, sans-serif; }
    #status { padding: 28px 16px; text-align: center; font-size: 13px; color: #cbd5e1; }
    #pages { display: flex; flex-direction: column; align-items: center; padding: 10px 8px 28px; gap: 12px; }
    .page-wrap { background: #ffffff; border-radius: 6px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.45); position: relative; }
    .page-num { position: absolute; right: 8px; bottom: 6px; background: rgba(15,23,42,0.72); color: #fff; font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px; }
    canvas { display: block; max-width: 100%; height: auto; }
  </style>
</head>
<body>
  <div id="status">Rendering PDF pages...</div>
  <div id="pages"></div>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js" onerror="window.__pdfJsFailed=true;window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'error',message:'Offline viewer unavailable'}));"></script>
  <script>
    var pdfDoc = null;
    var currentScale = 1.25;
    function post(obj) {
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(obj));
    }
    function b64ToUint8(b64) {
      var bin = atob(b64);
      var len = bin.length;
      var bytes = new Uint8Array(len);
      for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    }
    async function renderAllPages(scale) {
      if (!pdfDoc) return;
      currentScale = scale;
      var container = document.getElementById('pages');
      container.innerHTML = '';
      var status = document.getElementById('status');
      status.style.display = 'none';
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (var p = 1; p <= pdfDoc.numPages; p++) {
        var page = await pdfDoc.getPage(p);
        var baseVp = page.getViewport({ scale: 1 });
        var fitScale = (Math.max(window.innerWidth - 20, 300) / baseVp.width) * scale;
        var vp = page.getViewport({ scale: fitScale });
        var wrap = document.createElement('div');
        wrap.className = 'page-wrap';
        var canvas = document.createElement('canvas');
        var ctx = canvas.getContext('2d');
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = Math.floor(vp.width) + 'px';
        canvas.style.height = Math.floor(vp.height) + 'px';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        wrap.appendChild(canvas);
        var badge = document.createElement('div');
        badge.className = 'page-num';
        badge.textContent = p + ' / ' + pdfDoc.numPages;
        wrap.appendChild(badge);
        container.appendChild(wrap);
      }
      post({ type: 'rendered', numPages: pdfDoc.numPages, scale: currentScale });
    }
    window.__loadPdfBase64 = async function(b64) {
      try {
        if (window.__pdfJsFailed || !window.pdfjsLib) {
          post({ type: 'error', message: 'PDF engine could not load. Tap "Open in PDF App" below.' });
          return;
        }
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        var bytes = b64ToUint8(b64);
        pdfDoc = await window.pdfjsLib.getDocument({ data: bytes }).promise;
        await renderAllPages(1.0);
      } catch (e) {
        post({ type: 'error', message: (e && e.message) || 'Unable to render PDF inline.' });
      }
    };
    window.__setPdfScale = function(s) {
      renderAllPages(Math.max(0.75, Math.min(2.5, s)));
    };
  </script>
</body>
</html>`;

/**
 * Full-screen in-app PDF Preview Modal for Gatimaan (Android, iOS, and Web).
 * - Requests short-lived HMAC-signed preview URLs from backend when `documentId` is available
 *   (and regenerates them cleanly on Refresh or expiry).
 * - iOS: Native WKWebView PDFKit rendering (multi-page scroll & pinch-zoom).
 * - Android: Downloads private PDF to cache with progress, renders multi-page zoomable canvas inline
 *   in WebView (PDF bytes stay local), plus 1-tap "Open in PDF App" (`content://`) & Share/Download.
 * - Web: Authenticated Blob inline `<iframe>` preview + Download button.
 */
const PdfPreviewModal = ({
  visible,
  onClose,
  documentId = null,
  url = "",
  name = "Document.pdf",
  size = 0,
  allowDownload = true,
}) => {
  const [loading, setLoading] = useState(false);
  const [downloadPct, setDownloadPct] = useState(0);
  const [error, setError] = useState("");
  const [previewUri, setPreviewUri] = useState("");
  const [localCacheUri, setLocalCacheUri] = useState("");
  const [androidBase64, setAndroidBase64] = useState("");
  const [androidFallbackOnly, setAndroidFallbackOnly] = useState(false);
  const [numPages, setNumPages] = useState(0);
  const [zoomScale, setZoomScale] = useState(1.0);
  const [webViewReady, setWebViewReady] = useState(false);
  const webViewRef = useRef(null);
  const blobUrlRef = useRef("");

  const safeName = String(name || "Document.pdf").trim() || "Document.pdf";
  const finalFileName = safeName.toLowerCase().endsWith(".pdf") ? safeName : `${safeName}.pdf`;

  const cleanupBlob = useCallback(() => {
    if (Platform.OS === "web" && blobUrlRef.current && typeof window !== "undefined") {
      try {
        window.URL.revokeObjectURL(blobUrlRef.current);
      } catch {
        // ignore
      }
      blobUrlRef.current = "";
    }
  }, []);

  const loadPdf = useCallback(async () => {
    if (!visible) return;
    setLoading(true);
    setDownloadPct(0);
    setError("");
    setPreviewUri("");
    setLocalCacheUri("");
    setAndroidBase64("");
    setAndroidFallbackOnly(false);
    setNumPages(0);
    setZoomScale(1.0);
    setWebViewReady(false);
    cleanupBlob();

    try {
      const rawResolvedUrl = resolveProofImageUrl(url);
      const resolvedUrl = rawResolvedUrl ? rawResolvedUrl.replace(/^file:\/(?!\/)/i, "file:///") : rawResolvedUrl;
      const isLocalFile = Boolean(resolvedUrl && (resolvedUrl.startsWith("file://") || resolvedUrl.startsWith("content://")));
      const apiBase = String(api?.defaults?.baseURL || "").replace(/\/+$/, "");

      let fetchUrl = resolvedUrl;
      let needsAuthHeader = false;

      if (!isLocalFile) {
        if (documentId) {
          const res = await expenseApi.getDocumentPreviewUrl(documentId);
          if (!res.success || !res.data?.streamPath) {
            throw new Error(res.message || "Could not generate secure PDF preview link.");
          }
          const origin = apiBase.replace(/\/api\/?$/, "");
          fetchUrl = res.data.streamPath.startsWith("http")
            ? res.data.streamPath
            : `${origin}${res.data.streamPath}`;
          needsAuthHeader = false; // HMAC-signed URL
        } else if (resolvedUrl && /^https?:\/\/res\.cloudinary\.com\//i.test(resolvedUrl)) {
          fetchUrl = `${apiBase}/expense/uploads/view?url=${encodeURIComponent(resolvedUrl)}&name=${encodeURIComponent(finalFileName)}`;
          needsAuthHeader = true;
        }
      }

      if (!fetchUrl) {
        throw new Error("PDF URL is not available yet.");
      }

      // 1. WEB: Fetch authenticated Blob and render inline in iframe
      if (Platform.OS === "web" && typeof window !== "undefined") {
        const res = await api.get(fetchUrl, { responseType: "blob" });
        const blob = new Blob([res.data], { type: "application/pdf" });
        const bUrl = window.URL.createObjectURL(blob);
        blobUrlRef.current = bUrl;
        setPreviewUri(bUrl);
        setLoading(false);
        return;
      }

      // 2. iOS: WKWebView natively renders inline multi-page zoomable PDFs
      if (Platform.OS === "ios") {
        if (isLocalFile) {
          setLocalCacheUri(resolvedUrl);
          setPreviewUri(resolvedUrl);
          setLoading(false);
          return;
        }
        if (needsAuthHeader) {
          const token = await getSecureToken();
          setPreviewUri(token ? `${fetchUrl}&token=${encodeURIComponent(token)}` : fetchUrl);
        } else {
          setPreviewUri(fetchUrl);
        }
        setLoading(false);
        return;
      }

      // 3. ANDROID: Download to local cache (with progress), render inline via local base64 + native fallback
      let cachedPath = isLocalFile ? resolvedUrl : "";
      if (!cachedPath) {
        const token = needsAuthHeader ? await getSecureToken() : null;
        const safeCacheName = `preview_${Date.now()}_${finalFileName.replace(/[^\w.\-]+/g, "_")}`;
        const targetUri = `${FileSystem.cacheDirectory || ""}${safeCacheName}`;
        const dlResumable = FileSystem.createDownloadResumable(
          fetchUrl,
          targetUri,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
          (prog) => {
            if (prog.totalBytesExpectedToWrite > 0) {
              setDownloadPct(Math.min(99, Math.round((prog.totalBytesWritten * 100) / prog.totalBytesExpectedToWrite)));
            }
          }
        );
        const dl = await dlResumable.downloadAsync();
        if (!dl || (dl.status && dl.status !== 200)) {
          throw new Error(
            dl?.status === 401
              ? "Preview link expired or unauthorized. Tap Refresh to reload."
              : dl?.status === 403
                ? "You do not have permission to view this document."
                : `Failed to download PDF (HTTP ${dl?.status || "network error"}).`
          );
        }
        cachedPath = dl.uri;
      }

      setDownloadPct(100);
      setLocalCacheUri(cachedPath);

      // For PDFs <= 8 MB, read as local base64 for inline zoomable canvas preview; larger PDFs use native viewer directly
      let fileSize = 0;
      let b64 = "";
      try {
        const info = await FileSystem.getInfoAsync(cachedPath);
        fileSize = info?.size || 0;
        if (!fileSize || fileSize <= 8 * 1024 * 1024) {
          b64 = await FileSystem.readAsStringAsync(cachedPath, { encoding: "base64" });
        }
      } catch (_) {
        try {
          const ModernFS = require("expo-file-system");
          if (ModernFS?.File) {
            const f = new ModernFS.File(cachedPath);
            fileSize = f.size || 0;
            if (!fileSize || fileSize <= 8 * 1024 * 1024) {
              b64 = await f.base64();
            }
          }
        } catch (_) {}
      }
      if (b64) {
        setAndroidBase64(b64);
      } else {
        setAndroidFallbackOnly(true);
      }
      setLoading(false);
    } catch (err) {
      setError(err?.message || "Unable to load PDF preview. Please check your connection and retry.");
      setLoading(false);
    }
  }, [visible, url, documentId, finalFileName, cleanupBlob]);

  useEffect(() => {
    if (visible) loadPdf();
    else cleanupBlob();
    return () => {
      if (!visible) cleanupBlob();
    };
  }, [visible, loadPdf, cleanupBlob]);

  // Inject local PDF base64 once Android WebView finishes loading its shell
  useEffect(() => {
    if (Platform.OS === "android" && webViewReady && androidBase64 && webViewRef.current) {
      webViewRef.current.injectJavaScript(`window.__loadPdfBase64(${JSON.stringify(androidBase64)}); true;`);
    }
  }, [webViewReady, androidBase64]);

  const handleZoom = (delta) => {
    const next = Math.max(0.75, Math.min(2.5, Number((zoomScale + delta).toFixed(2))));
    setZoomScale(next);
    if (Platform.OS === "android" && webViewRef.current) {
      webViewRef.current.injectJavaScript(`window.__setPdfScale && window.__setPdfScale(${next}); true;`);
    }
  };

  const handleOpenExternal = async () => {
    try {
      if (Platform.OS === "web" && previewUri && typeof window !== "undefined") {
        window.open(previewUri, "_blank", "noopener,noreferrer");
        return;
      }
      if (Platform.OS === "android" && localCacheUri) {
        if (localCacheUri.startsWith("file://") && typeof FileSystem.getContentUriAsync === "function") {
          const contentUri = await FileSystem.getContentUriAsync(localCacheUri);
          await Linking.openURL(contentUri);
          return;
        }
        await Linking.openURL(localCacheUri);
        return;
      }
      if (Platform.OS === "ios" && previewUri) {
        await Linking.openURL(previewUri);
        return;
      }
      Alert.alert("PDF", "Please wait for the PDF to finish loading.");
    } catch {
      Alert.alert("No PDF App Found", "Use the Share button to save or open this PDF in another app.");
    }
  };

  const handleDownloadOrShare = async () => {
    try {
      if (Platform.OS === "web" && previewUri && typeof document !== "undefined") {
        const a = document.createElement("a");
        a.href = previewUri;
        a.download = finalFileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return;
      }
      let shareUri = localCacheUri;
      if (!shareUri && previewUri) {
        const safeCacheName = `share_${Date.now()}_${finalFileName.replace(/[^\w.\-]+/g, "_")}`;
        const targetUri = `${FileSystem.cacheDirectory || ""}${safeCacheName}`;
        const dl = await FileSystem.downloadAsync(previewUri, targetUri);
        shareUri = dl.uri;
        setLocalCacheUri(dl.uri);
      }
      if (!shareUri) {
        Alert.alert("Download", "PDF is still loading.");
        return;
      }
      if (Platform.OS === "android") {
        // Save real PDF bytes to user-selected Downloads/Documents folder via Android Storage Access Framework
        const SAF = FileSystem.StorageAccessFramework;
        if (SAF && typeof SAF.requestDirectoryPermissionsAsync === "function") {
          const perm = await SAF.requestDirectoryPermissionsAsync();
          if (!perm?.granted || !perm?.directoryUri) {
            return;
          }
          let b64 = androidBase64;
          if (!b64) {
            try {
              b64 = await FileSystem.readAsStringAsync(shareUri, { encoding: "base64" });
            } catch (_) {
              const ModernFS = require("expo-file-system");
              if (ModernFS?.File) {
                b64 = await new ModernFS.File(shareUri).base64();
              }
            }
          }
          if (!b64) {
            throw new Error("Unable to read downloaded PDF file.");
          }
          const baseNameNoExt = finalFileName.replace(/\.pdf$/i, "").replace(/[^\w.\-]+/g, "_") || "Claim";
          const destUri = await SAF.createFileAsync(perm.directoryUri, baseNameNoExt, "application/pdf");
          await FileSystem.writeAsStringAsync(destUri, b64, { encoding: "base64" });
          Alert.alert("Saved", `${finalFileName} saved to your selected folder.`);
          return;
        }
      }
      await Share.share({
        url: shareUri,
        title: finalFileName,
        message: finalFileName,
      });
    } catch (err) {
      Alert.alert("Share Failed", err?.message || "Could not share this PDF.");
    }
  };

  return (
    <Modal visible={Boolean(visible)} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.root}>
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <View style={styles.pdfBadge}>
              <FileText size={16} color="#dc2626" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title} numberOfLines={1}>{finalFileName}</Text>
              <Text style={styles.sub} numberOfLines={1}>
                PDF Document{size ? ` · ${prettySize(size)}` : ""}{numPages ? ` · ${numPages} ${numPages === 1 ? "page" : "pages"}` : ""}
              </Text>
            </View>
          </View>
          <View style={styles.headerActions}>
            <TouchableOpacity style={styles.iconBtn} onPress={loadPdf} accessibilityLabel="Refresh PDF preview">
              <RefreshCw size={16} color="#e2e8f0" />
            </TouchableOpacity>
            <TouchableOpacity style={[styles.iconBtn, styles.closeBtn]} onPress={onClose} accessibilityLabel="Close PDF preview">
              <X size={18} color="#ffffff" />
            </TouchableOpacity>
          </View>
        </View>

        {/* Body */}
        <View style={styles.body}>
          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color="#818cf8" />
              <Text style={styles.loadingText}>
                {downloadPct > 0 && downloadPct < 100 ? `Loading PDF (${downloadPct}%)...` : "Preparing secure PDF preview..."}
              </Text>
            </View>
          ) : error ? (
            <View style={styles.center}>
              <AlertCircle size={36} color="#f87171" />
              <Text style={styles.errorTitle}>Unable to Preview PDF</Text>
              <Text style={styles.errorText}>{error}</Text>
              <View style={styles.errorBtnRow}>
                <TouchableOpacity style={styles.primaryBtn} onPress={loadPdf}>
                  <RefreshCw size={15} color="#ffffff" />
                  <Text style={styles.primaryBtnText}>Retry</Text>
                </TouchableOpacity>
                {localCacheUri ? (
                  <TouchableOpacity style={styles.secondaryBtn} onPress={handleOpenExternal}>
                    <ExternalLink size={15} color="#e2e8f0" />
                    <Text style={styles.secondaryBtnText}>Open in PDF App</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          ) : Platform.OS === "web" ? (
            previewUri ? (
              <iframe
                src={previewUri}
                title={finalFileName}
                style={{ width: "100%", height: "100%", border: "none", backgroundColor: "#ffffff" }}
              />
            ) : null
          ) : Platform.OS === "ios" ? (
            <WebView
              source={{ uri: previewUri }}
              style={styles.webView}
              scalesPageToFit
              startInLoadingState
              renderLoading={() => (
                <View style={styles.webViewOverlay}>
                  <ActivityIndicator size="large" color="#818cf8" />
                </View>
              )}
              onHttpError={(e) => {
                if (e.nativeEvent?.statusCode === 401) {
                  setError("Signed preview link expired. Tap Retry to refresh.");
                } else {
                  setError(`Preview failed (HTTP ${e.nativeEvent?.statusCode}).`);
                }
              }}
              onError={() => setError("Network error while displaying PDF. Tap Retry.")}
            />
          ) : androidFallbackOnly ? (
            <View style={styles.center}>
              <View style={styles.largePdfIcon}>
                <FileText size={38} color="#dc2626" />
              </View>
              <Text style={styles.errorTitle}>{finalFileName}</Text>
              <Text style={styles.errorText}>
                PDF downloaded securely to your device. Tap below to read with full pinch-zoom and multi-page scrolling in your device PDF viewer.
              </Text>
              <TouchableOpacity style={styles.primaryBtn} onPress={handleOpenExternal}>
                <ExternalLink size={16} color="#ffffff" />
                <Text style={styles.primaryBtnText}>Open & Read PDF</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <WebView
              ref={webViewRef}
              originWhitelist={["*"]}
              source={{ html: ANDROID_PDF_VIEWER_HTML }}
              style={styles.webView}
              javaScriptEnabled
              domStorageEnabled
              scalesPageToFit
              onLoadEnd={() => setWebViewReady(true)}
              onMessage={(ev) => {
                try {
                  const msg = JSON.parse(ev.nativeEvent.data);
                  if (msg.type === "rendered") {
                    setNumPages(Number(msg.numPages) || 0);
                  } else if (msg.type === "error") {
                    setAndroidFallbackOnly(true);
                  }
                } catch {
                  // ignore
                }
              }}
              onError={() => setAndroidFallbackOnly(true)}
            />
          )}
        </View>

        {/* Bottom Controls Bar */}
        <View style={styles.footer}>
          {Platform.OS === "android" && !androidFallbackOnly && !loading && !error ? (
            <View style={styles.zoomRow}>
              <TouchableOpacity style={styles.footerBtn} onPress={() => handleZoom(-0.25)}>
                <ZoomOut size={16} color="#e2e8f0" />
              </TouchableOpacity>
              <Text style={styles.zoomText}>{Math.round(zoomScale * 100)}%</Text>
              <TouchableOpacity style={styles.footerBtn} onPress={() => handleZoom(0.25)}>
                <ZoomIn size={16} color="#e2e8f0" />
              </TouchableOpacity>
            </View>
          ) : <View />}

          <View style={styles.footerRight}>
            <TouchableOpacity style={styles.footerActionBtn} onPress={handleOpenExternal} disabled={loading}>
              <ExternalLink size={15} color="#e2e8f0" />
              <Text style={styles.footerActionText}>Open App</Text>
            </TouchableOpacity>
            {allowDownload && (
              <TouchableOpacity style={[styles.footerActionBtn, styles.footerPrimaryBtn]} onPress={handleDownloadOrShare} disabled={loading}>
                {Platform.OS === "web" ? <Download size={15} color="#ffffff" /> : <Share2 size={15} color="#ffffff" />}
                <Text style={[styles.footerActionText, { color: "#ffffff" }]}>
                  {Platform.OS === "web" ? "Download" : Platform.OS === "android" ? "Save PDF" : "Share / Save"}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0f172a" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#1e293b",
    gap: 10,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  pdfBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: "#fee2e2",
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 14, fontWeight: "800", color: "#f8fafc" },
  sub: { fontSize: 11, color: "#94a3b8", marginTop: 1 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: "#1e293b",
    alignItems: "center",
    justifyContent: "center",
  },
  closeBtn: { backgroundColor: "#334155" },
  body: { flex: 1, backgroundColor: "#0f172a" },
  webView: { flex: 1, backgroundColor: "#0f172a" },
  webViewOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#0f172a",
    alignItems: "center",
    justifyContent: "center",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, gap: 10 },
  loadingText: { fontSize: 13, fontWeight: "700", color: "#cbd5e1", marginTop: 6 },
  largePdfIcon: {
    width: 68,
    height: 68,
    borderRadius: 18,
    backgroundColor: "#fee2e2",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  errorTitle: { fontSize: 16, fontWeight: "800", color: "#f8fafc", textAlign: "center" },
  errorText: { fontSize: 12.5, color: "#94a3b8", textAlign: "center", lineHeight: 18 },
  errorBtnRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 8 },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#4f46e5",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 12,
  },
  primaryBtnText: { fontSize: 13, fontWeight: "800", color: "#ffffff" },
  secondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#1e293b",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#334155",
  },
  secondaryBtnText: { fontSize: 13, fontWeight: "700", color: "#e2e8f0" },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: "#1e293b",
    backgroundColor: "#0f172a",
    gap: 10,
  },
  zoomRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  footerBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: "#1e293b",
    alignItems: "center",
    justifyContent: "center",
  },
  zoomText: { fontSize: 12, fontWeight: "800", color: "#e2e8f0", minWidth: 42, textAlign: "center" },
  footerRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  footerActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
  },
  footerPrimaryBtn: { backgroundColor: "#4f46e5", borderColor: "#4f46e5" },
  footerActionText: { fontSize: 12, fontWeight: "700", color: "#e2e8f0" },
});

export default PdfPreviewModal;
