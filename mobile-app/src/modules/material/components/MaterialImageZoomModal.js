import { useEffect, useState } from 'react';
import { Image as ImageIcon, MapPin, X } from 'lucide-react-native';
import { ActivityIndicator, Image, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { resolveProofImageUrl } from '../../../utils/imageUrl';

const MIN_SCALE = 1;
const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;

const AnimatedImage = Animated.createAnimatedComponent(Image);

const optimizeCloudinaryViewUrl = (url) => {
  if (!url || typeof url !== 'string') return url;
  if (!/^https?:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/v\d+\//i.test(url)) return url;
  return url.replace('/image/upload/', '/image/upload/f_auto,q_auto:good,w_1200,c_limit/');
};

/**
 * Pinch-to-zoom, pan while zoomed, and double-tap zoom in/out image viewer.
 * Matches Expense module's ZoomableImage component.
 * Wrapped in its own GestureHandlerRootView because RN <Modal> renders outside the app root on Android.
 */
export const ZoomableImage = ({ uri, style, resizeMode = 'contain' }) => {
  const resolvedUri = optimizeCloudinaryViewUrl(resolveProofImageUrl(uri) || uri);
  const [loading, setLoading] = useState(() => /^https?:\/\//i.test(String(resolvedUri || '')));
  useEffect(() => {
    setLoading(/^https?:\/\//i.test(String(resolvedUri || '')));
  }, [resolvedUri]);
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  const width = useSharedValue(0);
  const height = useSharedValue(0);

  const clamp = (v, max) => {
    'worklet';
    return Math.min(Math.max(v, -max), max);
  };

  const reset = () => {
    'worklet';
    scale.value = withTiming(1);
    savedScale.value = 1;
    tx.value = withTiming(0);
    ty.value = withTiming(0);
    savedTx.value = 0;
    savedTy.value = 0;
  };

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = Math.min(Math.max(savedScale.value * e.scale, MIN_SCALE * 0.8), MAX_SCALE);
    })
    .onEnd(() => {
      if (scale.value <= MIN_SCALE) {
        reset();
        return;
      }
      savedScale.value = scale.value;
      const maxX = (width.value * (scale.value - 1)) / 2;
      const maxY = (height.value * (scale.value - 1)) / 2;
      tx.value = withTiming(clamp(tx.value, maxX));
      ty.value = withTiming(clamp(ty.value, maxY));
      savedTx.value = clamp(tx.value, maxX);
      savedTy.value = clamp(ty.value, maxY);
    });

  const pan = Gesture.Pan()
    .averageTouches(true)
    .onUpdate((e) => {
      if (scale.value <= 1) return;
      const maxX = (width.value * (scale.value - 1)) / 2;
      const maxY = (height.value * (scale.value - 1)) / 2;
      tx.value = clamp(savedTx.value + e.translationX, maxX);
      ty.value = clamp(savedTy.value + e.translationY, maxY);
    })
    .onEnd(() => {
      savedTx.value = tx.value;
      savedTy.value = ty.value;
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      if (scale.value > 1) {
        reset();
      } else {
        scale.value = withTiming(DOUBLE_TAP_SCALE);
        savedScale.value = DOUBLE_TAP_SCALE;
      }
    });

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }));

  return (
    <GestureHandlerRootView
      style={styles.zoomRoot}
      onLayout={(e) => {
        width.value = e.nativeEvent.layout.width;
        height.value = e.nativeEvent.layout.height;
      }}
    >
      <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, doubleTap)}>
        <AnimatedImage
          source={{ uri: resolvedUri }}
          style={[style, animatedStyle]}
          resizeMode={resizeMode}
          onLoad={() => setLoading(false)}
          onLoadEnd={() => setLoading(false)}
          onError={() => setLoading(false)}
        />
      </GestureDetector>
      {loading ? (
        <View style={styles.loaderOverlay} pointerEvents="none">
          <ActivityIndicator size="large" color="#ffffff" />
        </View>
      ) : null}
    </GestureHandlerRootView>
  );
};

export const isImageAttachment = (docOrUrl) => {
  if (!docOrUrl) return false;
  if (typeof docOrUrl === 'string') {
    const s = docOrUrl.trim();
    if (!s) return false;
    if (/\.pdf($|\?)/i.test(s) || /\.(doc|docx|xls|xlsx|csv|txt)($|\?)/i.test(s)) return false;
    return s.startsWith('data:image') || /\.(jpg|jpeg|png|webp|gif|heic|heif)($|\?)/i.test(s) || /\/image\/upload\//i.test(s);
  }
  const url = String(docOrUrl.url || docOrUrl.uri || '').trim();
  const name = String(docOrUrl.name || '').toLowerCase();
  const mime = String(docOrUrl.mime || docOrUrl.mimeType || docOrUrl.type || '').toLowerCase();
  if (mime.includes('pdf') || name.endsWith('.pdf') || /\.pdf($|\?)/i.test(url)) return false;
  if (/\.(doc|docx|xls|xlsx|csv|txt)$/i.test(name) || /\.(doc|docx|xls|xlsx|csv|txt)($|\?)/i.test(url)) return false;
  return (
    mime === 'image' ||
    mime.startsWith('image/') ||
    url.startsWith('data:image') ||
    /\.(jpg|jpeg|png|webp|gif|heic|heif)$/i.test(name) ||
    /\.(jpg|jpeg|png|webp|gif|heic|heif)($|\?)/i.test(url) ||
    /\/image\/upload\//i.test(url)
  );
};

/**
 * Fullscreen Zoomable Photo Preview Modal for all Material Movement screens.
 * Matches Expense module's High-Resolution Photo Preview Modal (pinch, pan, double-tap zoom).
 */
const MaterialImageZoomModal = ({ visible, uri, title = 'Photo Preview', geoTag = null, address = '', onClose }) => {
  const isVisible = visible !== undefined ? Boolean(visible && uri) : Boolean(uri);
  const resolvedUri = resolveProofImageUrl(uri) || uri;
  const resolvedAddress = String(address || geoTag?.address || '').trim();
  const hasCoords =
    Number.isFinite(Number(geoTag?.latitude ?? geoTag?.lat)) &&
    Number.isFinite(Number(geoTag?.longitude ?? geoTag?.lng));
  const latVal = hasCoords ? Number(geoTag?.latitude ?? geoTag?.lat) : null;
  const lngVal = hasCoords ? Number(geoTag?.longitude ?? geoTag?.lng) : null;
  const showGeoBanner = Boolean(resolvedAddress || hasCoords);

  if (!isVisible) return null;

  return (
    <Modal visible={isVisible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <ImageIcon size={18} color="#ffffff" />
              <Text style={styles.title} numberOfLines={1}>
                {title || 'Photo Preview'}
              </Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} activeOpacity={0.8}>
              <X size={20} color="#ffffff" />
            </TouchableOpacity>
          </View>

          <View style={styles.body}>
            {resolvedUri ? (
              <ZoomableImage
                key={resolvedUri}
                uri={resolvedUri}
                style={styles.image}
                resizeMode="contain"
              />
            ) : (
              <View style={styles.noImgBox}>
                <Text style={styles.noImgText}>No image preview available</Text>
              </View>
            )}
          </View>

          {showGeoBanner ? (
            <View style={styles.geoBanner}>
              <MapPin size={15} color="#34d399" style={{ marginTop: 1 }} />
              <View style={{ flex: 1 }}>
                {resolvedAddress ? (
                  <Text style={styles.geoAddressText} numberOfLines={2}>
                    {resolvedAddress}
                  </Text>
                ) : null}
                {hasCoords ? (
                  <Text style={styles.geoCoordText}>
                    Lat {latVal.toFixed(6)} • Long {lngVal.toFixed(6)}
                    {geoTag?.accuracy ? ` (±${Math.round(Number(geoTag.accuracy))}m)` : ''}
                  </Text>
                ) : null}
              </View>
            </View>
          ) : null}

          <View style={styles.footerHint}>
            <Text style={styles.hintText}>Pinch or double-tap to zoom</Text>
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  zoomRoot: {
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  loaderOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.96)',
  },
  safeArea: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255, 255, 255, 0.12)',
  },
  headerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginRight: 12,
  },
  title: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    color: '#ffffff',
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
  },
  image: {
    width: '100%',
    height: '100%',
  },
  noImgBox: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  noImgText: {
    fontSize: 14,
    color: '#94a3b8',
  },
  footerHint: {
    paddingVertical: 10,
    alignItems: 'center',
  },
  geoBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginHorizontal: 14,
    marginBottom: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  geoAddressText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#ffffff',
    lineHeight: 16,
  },
  geoCoordText: {
    fontSize: 10.5,
    color: '#cbd5e1',
    marginTop: 2,
  },
  hintText: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.65)',
    fontWeight: '500',
  },
});

export default MaterialImageZoomModal;
