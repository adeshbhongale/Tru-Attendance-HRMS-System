import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import {
  Camera,
  CircleAlert,
  CircleCheck,
  CloudUpload,
  Eye,
  FileText,
  Image as ImageIcon,
  RefreshCw,
  X,
} from 'lucide-react-native';
import { useCallback, useState } from 'react';
import {
  Alert,
  Image,
  Linking,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { getFastMaterialGeoTag, warmMaterialLocation } from '../utils/materialGeoPhoto';
import PdfPreviewModal from '../../hr/expense/components/PdfPreviewModal';
import { resolveProofImageUrl } from '../../../utils/imageUrl';
import materialApi from '../api/materialApi';
import MaterialImageZoomModal from './MaterialImageZoomModal';

// Exact design tokens matching Expense module ReceiptUploader (ExpenseUI.js)
const C = {
  primary: '#4f46e5',
  primarySoft: '#eef2ff',
  border: '#e2e8f0',
  text: '#0f172a',
  muted: '#64748b',
  faint: '#94a3b8',
  success: '#059669',
  danger: '#dc2626',
};

const EXT_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: 'application/pdf',
};

const guessMime = (name, fallback) => {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return EXT_MIME[ext] || fallback || 'application/octet-stream';
};

const prettySize = (b) =>
  !b
    ? ''
    : b > 1048576
      ? `${(b / 1048576).toFixed(1)} MB`
      : `${Math.max(1, Math.round(b / 1024))} KB`;

let seq = 0;

export const isCloudinaryUrl = (url) =>
  /^https?:\/\/res\.cloudinary\.com\//i.test(String(url || '').trim());

const isPdfFile = (f) => {
  if (!f) return false;
  const mime = String(f.type || f.mimeType || '').toLowerCase();
  const name = String(f.name || '').toLowerCase();
  const url = String(f.url || f.uri || '').toLowerCase();
  return mime === 'application/pdf' || /\.pdf($|\?)/i.test(name) || /\.pdf($|\?)/i.test(url);
};

export const materialUploadsBusy = (files = []) =>
  files.some((f) => f.status === 'uploading');

export const materialUploadsFailed = (files = []) =>
  files.some((f) => f.status === 'error');

// Return verified remote/server URLs (Cloudinary or existing persisted server URLs; never local file:// or content:// URIs)
const isRemoteAttachmentUrl = (url) => {
  const s = String(url || '').trim();
  return isCloudinaryUrl(s) || /^https?:\/\//i.test(s) || s.startsWith('/uploads/');
};

export const materialFilesToUrls = (files = []) =>
  files
    .filter((f) => f.status === 'done' && isRemoteAttachmentUrl(f.url))
    .map((f) => resolveProofImageUrl(f.url) || f.url);

const DEFAULT_ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
];

export const urlsToMaterialFiles = (urls = [], prefix = 'Document') =>
  (Array.isArray(urls) ? urls : [])
    .map((u) => (typeof u === 'string' ? u : u?.url || ''))
    .filter(Boolean)
    .map((rawUrl, idx) => {
      const url = resolveProofImageUrl(rawUrl) || rawUrl;
      const cleanName = decodeURIComponent(String(url).split('/').pop().split('?')[0] || '');
      const isPdf = /\.pdf$/i.test(cleanName);
      return {
        localId: `srv_${++seq}_${idx}`,
        uri: url,
        url,
        name: cleanName || `${prefix}_${idx + 1}.${isPdf ? 'pdf' : 'jpg'}`,
        type: isPdf ? 'application/pdf' : guessMime(cleanName, 'image/jpeg'),
        size: 0,
        status: 'done',
        progress: 100,
      };
    });

const MaterialProofUploader = ({
  files = [],
  setFiles,
  maxFiles = 7,
  maxSizeMb = 15,
  allowedTypes = DEFAULT_ALLOWED_TYPES,
  prefix = 'Document',
  title = 'Add Photos or PDF',
  subtitle = 'Tap to upload or take photo',
  cameraSub = 'Use the camera to capture document',
  pdfSub = 'Select a PDF document',
  onPreview,
  error,
}) => {
  const [sheet, setSheet] = useState(false);
  const [internalPreviewUrl, setInternalPreviewUrl] = useState(null);
  const [pdfPreviewFile, setPdfPreviewFile] = useState(null);
  const remaining = Math.max(0, maxFiles - files.length);

  const patch = useCallback(
    (localId, changes) => {
      setFiles((prev) =>
        prev.map((f) => (f.localId === localId ? { ...f, ...changes } : f))
      );
    },
    [setFiles]
  );

  const startUpload = useCallback(
    async (item) => {
      patch(item.localId, { status: 'uploading', progress: 10, error: '' });
      try {
        const pdf = isPdfFile(item);
        const mimeType = pdf ? 'application/pdf' : (item.type || 'image/jpeg');
        const safeFileName =
          pdf && !String(item.name || '').toLowerCase().endsWith('.pdf')
            ? `${item.name || prefix}.pdf`
            : (item.name || `${prefix}_${Date.now()}.${pdf ? 'pdf' : 'jpg'}`);
        const photoGeoTag = pdf ? null : (item.geoTag || null);

        let res = null;

        // Method 1: Reliable JSON base64 upload to Cloudinary for images & native PDFs
        // (avoids Android/iOS multipart FormData boundary issues)
        let b64 = item.base64 || null;
        if (!b64 && Platform.OS !== 'web' && item.uri) {
          try {
            if (FileSystem && typeof FileSystem.readAsStringAsync === 'function') {
              patch(item.localId, { progress: 18 });
              b64 = await FileSystem.readAsStringAsync(item.uri, { encoding: 'base64' });
              patch(item.localId, { progress: 28 });
            }
          } catch (_) {
            b64 = null;
          }
        }

        if (b64) {
          res = await materialApi.uploadBase64(
            b64,
            (p) => patch(item.localId, { progress: Math.max(28, p) }),
            {
              name: safeFileName,
              type: mimeType,
              ...(photoGeoTag ? { geoTag: photoGeoTag } : {}),
            }
          );
        }

        // Method 2: Multipart FormData fallback (Web or when FileSystem base64 unavailable)
        if (!res || !isCloudinaryUrl(res?.url || res?.data?.url)) {
          if (!b64 || Platform.OS === 'web') {
            const formData = new FormData();
            if (Platform.OS === 'web') {
              if (item.file) {
                formData.append('file', item.file, safeFileName);
              } else {
                const resp = await fetch(item.uri);
                const blob = await resp.blob();
                formData.append('file', blob, safeFileName);
              }
            } else {
              formData.append('file', {
                uri: item.uri,
                name: safeFileName,
                type: mimeType,
              });
            }
            if (photoGeoTag) {
              formData.append('geoTag', JSON.stringify(photoGeoTag));
            }
            res = await materialApi.uploadFile(formData, (p) =>
              patch(item.localId, { progress: p })
            );
          }
        }

        const rawUploadedUrl = res?.url || res?.data?.url || '';
        const uploadedUrl = resolveProofImageUrl(rawUploadedUrl) || rawUploadedUrl;

        if (isCloudinaryUrl(uploadedUrl)) {
          patch(item.localId, {
            status: 'done',
            progress: 100,
            url: uploadedUrl,
            publicId: res?.publicId || res?.data?.publicId || '',
            name: safeFileName,
            type: mimeType,
            base64: undefined,
            error: '',
          });
        } else {
          patch(item.localId, {
            status: 'error',
            error: res?.message || 'Cloudinary upload failed. Please retry.',
          });
        }
      } catch (e) {
        patch(item.localId, {
          status: 'error',
          error: e?.message || 'Cloudinary upload failed',
        });
      }
    },
    [patch, prefix]
  );

  const addAssets = useCallback(
    (assets) => {
      const rejected = [];
      const accepted = [];
      for (const a of assets) {
        const rawMime = String(a.mimeType || '').toLowerCase();
        const rawName = String(a.fileName || a.name || '').trim();
        const isPdfMime = rawMime === 'application/pdf' || /\.pdf$/i.test(rawName);
        const name =
          rawName || `${prefix}_${Date.now()}_${++seq}.${isPdfMime ? 'pdf' : 'jpg'}`;
        const guessed = guessMime(name, isPdfMime ? 'application/pdf' : 'image/jpeg');
        const type =
          isPdfMime
            ? 'application/pdf'
            : rawMime && rawMime !== 'image/*' && rawMime !== 'application/octet-stream'
              ? rawMime
              : guessed;
        const size = a.fileSize || a.size || 0;
        if (!allowedTypes.includes(type)) {
          rejected.push(`${name}: unsupported file type`);
          continue;
        }
        if (size && size > maxSizeMb * 1048576) {
          rejected.push(`${name}: larger than ${maxSizeMb} MB`);
          continue;
        }
        if (files.length + accepted.length >= maxFiles) {
          rejected.push(`${name}: maximum ${maxFiles} files allowed`);
          continue;
        }
        accepted.push({
          localId: `loc_${Date.now()}_${++seq}`,
          uri: a.uri,
          file: a.file,
          base64: a.base64,
          geoTag: type === 'application/pdf' ? null : (a.geoTag || null),
          name,
          type,
          size,
          status: 'uploading',
          progress: 0,
        });
      }
      if (accepted.length) {
        setFiles((prev) => [...prev, ...accepted]);
        accepted.forEach(startUpload);
      }
      if (rejected.length) {
        Alert.alert('Some files were not added', rejected.join('\n'));
      }
    },
    [prefix, allowedTypes, maxSizeMb, files.length, maxFiles, setFiles, startUpload]
  );

  const pick = async (source) => {
    setSheet(false);
    if (remaining <= 0) {
      Alert.alert('Limit reached', `You can attach a maximum of ${maxFiles} files.`);
      return;
    }
    try {
      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert(
            'Camera permission needed',
            'Allow camera access to photograph documents.',
            [
              { text: 'Cancel' },
              { text: 'Open Settings', onPress: () => Linking.openSettings() },
            ]
          );
          return;
        }
        // Pre-warm GPS & address in background while camera is open
        warmMaterialLocation();
        const r = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
          quality: 0.5,
          base64: true,
        });
        if (!r.canceled && r.assets?.length) {
          const geoTag = await getFastMaterialGeoTag({ requirePermissionAlert: true });
          if (!geoTag) return;
          addAssets(r.assets.map((a) => ({ ...a, geoTag })));
        }
      } else if (source === 'gallery') {
        warmMaterialLocation();
        const r = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: 0.5,
          allowsMultipleSelection: true,
          selectionLimit: remaining,
          base64: true,
        });
        if (!r.canceled && r.assets?.length) {
          const geoTag = await getFastMaterialGeoTag({ requirePermissionAlert: true });
          if (!geoTag) return;
          addAssets(r.assets.map((a) => ({ ...a, geoTag })));
        }
      } else if (source === 'pdf') {
        warmMaterialLocation();
        const r = await DocumentPicker.getDocumentAsync({
          type: ['application/pdf', 'image/*'],
          multiple: true,
          copyToCacheDirectory: true,
        });
        if (!r.canceled && r.assets?.length) {
          const hasAnyImage = r.assets.some((a) => {
            const m = String(a.mimeType || '').toLowerCase();
            const n = String(a.name || a.fileName || '').toLowerCase();
            return m !== 'application/pdf' && !n.endsWith('.pdf');
          });
          let geoTag = null;
          if (hasAnyImage) {
            geoTag = await getFastMaterialGeoTag({ requirePermissionAlert: true });
            if (!geoTag) return;
          }
          addAssets(
            r.assets.map((a) => {
              const m = String(a.mimeType || '').toLowerCase();
              const n = String(a.name || a.fileName || '').toLowerCase();
              const isPdfAsset = m === 'application/pdf' || n.endsWith('.pdf');
              return { ...a, geoTag: isPdfAsset ? null : geoTag };
            })
          );
        }
      }
    } catch (e) {
      Alert.alert('Could not open', e?.message || 'Please try again.');
    }
  };

  const remove = (f) => {
    const doRemove = () =>
      setFiles((prev) => prev.filter((x) => x.localId !== f.localId));
    if (f.status === 'uploading') {
      Alert.alert('Remove file?', 'This upload is still in progress.', [
        { text: 'Keep' },
        { text: 'Remove', style: 'destructive', onPress: doRemove },
      ]);
    } else {
      doRemove();
    }
  };

  return (
    <View>
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={() => setSheet(true)}
        style={[
          styles.drop,
          error && { borderColor: C.danger, backgroundColor: '#fffafa' },
          remaining === 0 && { opacity: 0.5 },
        ]}
        accessibilityRole="button"
        accessibilityLabel={title}
      >
        <View style={styles.dropIcon}>
          <CloudUpload size={24} color={C.primary} />
        </View>
        <Text style={styles.dropTitle}>{title}</Text>
        <Text style={styles.dropSub}>{subtitle}</Text>
        <Text style={styles.dropMeta}>
          JPG, PNG, HEIC or PDF · max {maxSizeMb} MB · {files.length}/{maxFiles} files
        </Text>
      </TouchableOpacity>

      {files.length ? (
        <View style={styles.grid}>
          {files.map((f) => {
            const isPdf = isPdfFile(f);
            const resolvedRemoteUrl = f.url ? resolveProofImageUrl(f.url) || f.url : '';
            // Once uploaded to Cloudinary, show the geo-tagged Cloudinary image on both thumbnail & preview
            const thumbUri = (f.status === 'done' && resolvedRemoteUrl) ? resolvedRemoteUrl : (f.uri || resolvedRemoteUrl);
            const previewUrl = resolvedRemoteUrl || f.uri;
            return (
              <View
                key={f.localId}
                style={[styles.tile, f.status === 'error' && { borderColor: '#fecaca' }]}
              >
                <TouchableOpacity
                  activeOpacity={0.85}
                  style={[styles.thumb, isPdf && styles.pdfThumb]}
                  onPress={() => {
                    if (isPdf && previewUrl) {
                      setPdfPreviewFile({
                        url: previewUrl,
                        name: f.name || `${prefix}.pdf`,
                        size: f.size || 0,
                      });
                    } else if (previewUrl) {
                      if (onPreview) onPreview(previewUrl);
                      else setInternalPreviewUrl(previewUrl);
                    }
                  }}
                >
                  {isPdf ? (
                    <View style={styles.pdfThumbInner}>
                      <FileText size={26} color={C.danger} />
                      <View style={styles.pdfBadge}>
                        <Text style={styles.pdfBadgeText}>PDF</Text>
                      </View>
                    </View>
                  ) : thumbUri ? (
                    <Image source={{ uri: thumbUri }} style={styles.thumbImg} resizeMode="cover" />
                  ) : (
                    <ImageIcon size={24} color={C.muted} />
                  )}

                  {f.status === 'uploading' ? (
                    <View style={styles.overlay}>
                      <Text style={styles.overlayText}>{f.progress || 0}%</Text>
                    </View>
                  ) : previewUrl ? (
                    <View style={styles.previewBadge}>
                      <Eye size={10} color="#ffffff" />
                    </View>
                  ) : null}
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.remove}
                  onPress={() => remove(f)}
                  accessibilityLabel={`Remove ${f.name}`}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <X size={12} color="#fff" />
                </TouchableOpacity>

                <Text style={styles.name} numberOfLines={1}>
                  {f.name}
                </Text>
                <Text style={styles.type}>
                  {isPdf ? 'PDF · Tap to view' : 'Image · Tap to zoom'}
                  {f.size ? ` · ${prettySize(f.size)}` : ''}
                </Text>

                {f.status === 'uploading' ? (
                  <View style={styles.bar}>
                    <View style={[styles.barFill, { width: `${f.progress || 3}%` }]} />
                  </View>
                ) : f.status === 'done' ? (
                  <View style={styles.statusRow}>
                    <CircleCheck size={12} color={C.success} />
                    <Text style={[styles.statusText, { color: C.success }]}>Uploaded</Text>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={styles.statusRow}
                    onPress={() => startUpload(f)}
                    accessibilityLabel={`Retry ${f.name}`}
                  >
                    <CircleAlert size={12} color={C.danger} />
                    <Text style={[styles.statusText, { color: C.danger }]} numberOfLines={1}>
                      Failed ·{' '}
                    </Text>
                    <RefreshCw size={11} color={C.primary} />
                    <Text style={[styles.statusText, { color: C.primary }]}>Retry</Text>
                  </TouchableOpacity>
                )}
              </View>
            );
          })}
        </View>
      ) : null}

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      <Modal
        visible={sheet}
        transparent
        animationType="slide"
        onRequestClose={() => setSheet(false)}
      >
        <TouchableOpacity
          style={styles.backdrop}
          activeOpacity={1}
          onPress={() => setSheet(false)}
        />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <Text style={styles.sheetTitle}>{title}</Text>
          {[
            { key: 'camera', label: 'Take Photo', sub: cameraSub, icon: Camera },
            {
              key: 'gallery',
              label: 'Choose From Gallery',
              sub: 'Select one or more images',
              icon: ImageIcon,
            },
            { key: 'pdf', label: 'Choose PDF Document', sub: pdfSub, icon: FileText },
          ].map((o) => {
            const Icon = o.icon;
            return (
              <TouchableOpacity
                key={o.key}
                style={styles.option}
                onPress={() => pick(o.key)}
              >
                <View style={styles.optionIcon}>
                  <Icon size={20} color={C.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optionLabel}>{o.label}</Text>
                  <Text style={styles.optionSub}>{o.sub}</Text>
                </View>
              </TouchableOpacity>
            );
          })}
          <TouchableOpacity style={styles.cancel} onPress={() => setSheet(false)}>
            <Text style={styles.cancelText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </Modal>

      {!onPreview ? (
        <MaterialImageZoomModal
          visible={Boolean(internalPreviewUrl)}
          uri={internalPreviewUrl}
          title={title}
          onClose={() => setInternalPreviewUrl(null)}
        />
      ) : null}

      <PdfPreviewModal
        visible={Boolean(pdfPreviewFile?.url)}
        url={pdfPreviewFile?.url || ''}
        name={pdfPreviewFile?.name || `${prefix}.pdf`}
        size={pdfPreviewFile?.size || 0}
        onClose={() => setPdfPreviewFile(null)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  drop: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: '#93c5fd',
    backgroundColor: '#f8fbff',
    borderRadius: 14,
    alignItems: 'center',
    paddingVertical: 18,
    paddingHorizontal: 12,
  },
  dropIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: C.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  dropTitle: { fontSize: 15, fontWeight: '800', color: C.primary },
  dropSub: { fontSize: 13, color: C.muted, marginTop: 2 },
  dropMeta: { fontSize: 11, color: C.faint, marginTop: 6, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 12, marginHorizontal: -4 },
  tile: {
    width: '31%',
    marginHorizontal: '1.1%',
    marginBottom: 10,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    padding: 6,
    backgroundColor: '#fff',
  },
  thumb: {
    height: 74,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  pdfThumb: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  pdfThumbInner: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  pdfBadge: {
    backgroundColor: C.danger,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
  },
  pdfBadgeText: {
    color: '#ffffff',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  previewBadge: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(15, 23, 42, 0.68)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbImg: { width: '100%', height: '100%' },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(15,23,42,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlayText: { color: '#fff', fontWeight: '800' },
  remove: {
    position: 'absolute',
    top: 2,
    right: 2,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(15,23,42,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: { fontSize: 11, fontWeight: '700', color: C.text, marginTop: 6 },
  type: { fontSize: 10, color: C.muted, marginTop: 1 },
  bar: {
    height: 4,
    borderRadius: 2,
    backgroundColor: '#e2e8f0',
    marginTop: 5,
    overflow: 'hidden',
  },
  barFill: { height: 4, backgroundColor: C.primary },
  statusRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  statusText: { fontSize: 10, fontWeight: '700', marginLeft: 3 },
  errorText: { fontSize: 12, color: C.danger, fontWeight: '600', marginTop: 6 },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)' },
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 16,
    paddingBottom: 30,
  },
  handle: {
    width: 42,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#cbd5e1',
    alignSelf: 'center',
    marginBottom: 12,
  },
  sheetTitle: { fontSize: 17, fontWeight: '800', color: C.text, marginBottom: 10 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    minHeight: 60,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  optionIcon: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: C.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  optionLabel: { fontSize: 15, fontWeight: '700', color: C.text },
  optionSub: { fontSize: 12, color: C.muted, marginTop: 2 },
  cancel: {
    height: 50,
    borderRadius: 12,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
  },
  cancelText: { fontSize: 15, fontWeight: '700', color: C.text },
});

export default MaterialProofUploader;
