import React, { useState, useRef, useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  Image,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Platform,
  StatusBar,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { X, Camera, MapPin, Check, RefreshCw } from 'lucide-react-native';
import { ZoomableImage } from './MaterialImageZoomModal';
import {
  getFastMaterialGeoTag,
  resolveFastAddress,
  uploadGeoTaggedPhoto,
} from '../utils/materialGeoPhoto';

const GeoCameraModal = ({
  visible,
  onClose,
  onCaptureSuccess,
  onConfirm,
  title = 'Live Camera Verification',
}) => {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef(null);
  const webVideoRef = useRef(null);
  const webStreamRef = useRef(null);
  const locationDeclinedRef = useRef(false);
  const [webStreamAvailable, setWebStreamAvailable] = useState(false);
  const [photoUri, setPhotoUri] = useState(null);
  const [photoBase64, setPhotoBase64] = useState(null);
  const [location, setLocation] = useState(null);
  const [address, setAddress] = useState('');
  const [loadingLoc, setLoadingLoc] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isCameraReady, setIsCameraReady] = useState(false);

  const startWebCamera = async () => {
    if (Platform.OS !== 'web') return;
    try {
      if (typeof navigator !== 'undefined' && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        if (webStreamRef.current) {
          try {
            webStreamRef.current.getTracks().forEach((t) => t.stop());
          } catch (_) {}
        }
        let stream = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch (_) {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }

        if (stream) {
          webStreamRef.current = stream;
          setWebStreamAvailable(true);
          if (webVideoRef.current) {
            webVideoRef.current.srcObject = stream;
            webVideoRef.current.setAttribute('playsinline', 'true');
            webVideoRef.current.setAttribute('autoplay', 'true');
            webVideoRef.current.muted = true;
            try {
              await webVideoRef.current.play();
            } catch (playErr) {
              console.warn('Video auto-play notice:', playErr);
            }
          }
        }
      }
    } catch (err) {
      console.warn('[GeoCameraModal] Web camera access notice:', err.message);
      setWebStreamAvailable(false);
      Alert.alert('Camera Notice', 'Please allow camera access in your browser settings.');
    }
  };

  const stopWebCamera = () => {
    if (webStreamRef.current) {
      try {
        webStreamRef.current.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_) {}
        });
      } catch (_) {}
      webStreamRef.current = null;
    }
    setWebStreamAvailable(false);
  };

  const handleGrantPermission = async () => {
    if (Platform.OS === 'web') {
      await startWebCamera();
    } else {
      await requestPermissionsOnMount();
    }
  };

  useEffect(() => {
    let cancelled = false;
    if (visible) {
      locationDeclinedRef.current = false;
      setPhotoUri(null);
      setPhotoBase64(null);
      setLocation(null);
      setAddress('');
      setIsCameraReady(false);

      (async () => {
        if (Platform.OS === 'web') {
          await startWebCamera();
        } else {
          await requestPermissionsOnMount();
        }
        if (!cancelled) {
          fetchLocationInBackground();
        }
      })();
    } else {
      if (Platform.OS === 'web') {
        stopWebCamera();
      }
    }
    return () => {
      cancelled = true;
      if (Platform.OS === 'web') {
        stopWebCamera();
      }
    };
  }, [visible]);

  // Hook web video stream when ref mounts
  const handleWebVideoRef = (el) => {
    webVideoRef.current = el;
    if (el && webStreamRef.current) {
      el.srcObject = webStreamRef.current;
      el.setAttribute('playsinline', 'true');
      el.setAttribute('autoplay', 'true');
      el.muted = true;
      el.play().catch(() => {});
    }
  };

  const requestPermissionsOnMount = async () => {
    try {
      if (Platform.OS === 'web') {
        await startWebCamera();
        return;
      }
      if (!permission || !permission.granted) {
        await requestPermission();
      }
    } catch (err) {
      console.warn('Error requesting permissions on mount:', err);
    }
  };

  const fetchLocationInBackground = async () => {
    if (locationDeclinedRef.current) return;
    try {
      setLoadingLoc(true);
      if (Platform.OS !== 'web' && typeof Location.getForegroundPermissionsAsync === 'function') {
        const perm = await Location.getForegroundPermissionsAsync();
        if (perm?.status !== 'granted') {
          const userAgreed = await new Promise((resolve) => {
            Alert.alert(
              'Location Access Disclosure',
              'This app collects your location while capturing verification photos so material dispatch and receipt records include accurate GPS coordinates and address proof.',
              [
                { text: 'Not Now', style: 'cancel', onPress: () => resolve(false) },
                { text: 'Continue', onPress: () => resolve(true) },
              ],
              { cancelable: false }
            );
          });
          if (!userAgreed) {
            locationDeclinedRef.current = true;
            return;
          }
          const req = await Location.requestForegroundPermissionsAsync();
          if (req?.status !== 'granted') {
            locationDeclinedRef.current = true;
            return;
          }
        }
      }
      const geo = await getFastMaterialGeoTag({ requirePermissionAlert: false, skipPermissionRequest: true });
      if (geo) {
        setLocation({
          latitude: geo.latitude,
          longitude: geo.longitude,
          accuracy: geo.accuracy || 15,
          timestamp: Date.now(),
        });
        if (geo.address) setAddress(geo.address);
      }
    } catch (_) {
      // Do not substitute fabricated GPS coordinates on location lookup failure
    } finally {
      setLoadingLoc(false);
    }
  };

  const takePhotoAndLocation = async () => {
    try {
      setLoadingLoc(true);

      if (Platform.OS === 'web') {
        const video = webVideoRef.current;
        const webDoc = typeof globalThis !== 'undefined' ? globalThis.document : null;
        if (video && (video.videoWidth > 0 || video.readyState >= 2) && webDoc) {
          const rawW = video.videoWidth || 1280;
          const rawH = video.videoHeight || 720;
          const scale = Math.min(1, 1280 / Math.max(rawW, rawH));
          const canvas = webDoc.createElement('canvas');
          canvas.width = Math.round(rawW * scale);
          canvas.height = Math.round(rawH * scale);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.5);
          const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
          setPhotoUri(dataUrl);
          setPhotoBase64(base64);
        } else {
          await startWebCamera();
        }
      } else {
        if (!cameraRef.current) {
          console.warn('[GeoCameraModal] cameraRef.current is null');
          Alert.alert('Camera Error', 'Camera is initializing. Please try again.');
          return;
        }
        const captured = await cameraRef.current.takePictureAsync({
          quality: 0.35,
          skipProcessing: true,
          base64: false,
        });

        if (captured && captured.uri) {
          setPhotoUri(captured.uri);
          setPhotoBase64(null);
        }
      }

      if (!location && !locationDeclinedRef.current) {
        fetchLocationInBackground();
      }
    } catch (err) {
      console.warn('Camera photo capture error:', err);
      Alert.alert('Camera Error', 'Could not capture live photo. Please try again.');
    } finally {
      setLoadingLoc(false);
    }
  };

  const handleConfirm = async () => {
    const callback = onCaptureSuccess || onConfirm;
    if (!photoUri) {
      Alert.alert('Validation Error', 'Live photo is required.');
      return;
    }

    setSubmitting(true);
    try {
      // 1. Resolve fast cached/live GPS & address BEFORE upload so Cloudinary burns the Expense-style geo-tag onto the photo
      const fallbackUnavailableGeo = {
        latitude: null,
        longitude: null,
        accuracy: null,
        address: 'Location unavailable',
        capturedAt: new Date().toISOString(),
      };
      const liveGeo = (location && location.latitude != null && location.longitude != null)
        ? {
            latitude: location.latitude,
            longitude: location.longitude,
            accuracy: location.accuracy ?? 15,
            address: address || (await resolveFastAddress(location.latitude, location.longitude)),
            capturedAt: new Date().toISOString(),
          }
        : (!locationDeclinedRef.current
            ? (await getFastMaterialGeoTag({ requirePermissionAlert: false, skipPermissionRequest: true })) || fallbackUnavailableGeo
            : fallbackUnavailableGeo);

      const hasValidCoords = liveGeo.latitude != null && liveGeo.longitude != null
        && Number.isFinite(Number(liveGeo.latitude)) && Number.isFinite(Number(liveGeo.longitude));
      const finalLocation = {
        latitude: hasValidCoords ? Number(liveGeo.latitude) : null,
        longitude: hasValidCoords ? Number(liveGeo.longitude) : null,
        accuracy: hasValidCoords ? (liveGeo.accuracy ?? 15) : null,
      };
      const finalAddress = liveGeo.address || '';

      // 2. Upload image with geoTag ONLY when real GPS coordinates exist (never coerce null -> 0,0)
      const upRes = await uploadGeoTaggedPhoto({
        uri: photoUri,
        base64: photoBase64,
        name: `GeoPhoto_${Date.now()}.jpg`,
        type: 'image/jpeg',
        geoTag: hasValidCoords ? liveGeo : null,
        skipGeoFallback: true,
      });
      const hostedUrl = upRes.url || photoUri;
      const uploaded = Boolean(upRes.uploaded);

      // 3. Resolve user metadata
      let employeeName = '';
      try {
        const userStr = await AsyncStorage.getItem('user');
        if (userStr) {
          const u = JSON.parse(userStr);
          employeeName = u.fullName || u.name || '';
        }
      } catch (e) {}

      const capturedAt = liveGeo.capturedAt || new Date().toISOString();

      if (typeof callback === 'function') {
        callback({
          photoUrl: hostedUrl,
          url: hostedUrl,
          uploaded,
          geoTag: hasValidCoords ? liveGeo : null,
          coordinates: hasValidCoords ? [finalLocation.longitude, finalLocation.latitude] : null,
          gps: {
            latitude: finalLocation.latitude,
            longitude: finalLocation.longitude,
            lat: finalLocation.latitude,
            lng: finalLocation.longitude,
            accuracy: finalLocation.accuracy,
            address: finalAddress,
          },
          metadata: {
            lat: finalLocation.latitude,
            lng: finalLocation.longitude,
            accuracy: finalLocation.accuracy,
            address: finalAddress,
            capturedAt,
            date: capturedAt.split('T')[0],
            time: capturedAt.split('T')[1],
            device: `${Platform.OS} ${Platform.Version || 'Web'}`,
            employeeName,
          },
        });
      }

      setPhotoUri(null);
      setPhotoBase64(null);
      setLocation(null);
      setAddress('');
      if (Platform.OS === 'web') stopWebCamera();
      onClose();
    } catch (err) {
      console.warn('Geo confirm error:', err);
      Alert.alert('Error', 'Failed to process geo-tagged evidence. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetake = () => {
    setPhotoUri(null);
    setPhotoBase64(null);
    setIsCameraReady(false);
    if (Platform.OS === 'web') {
      startWebCamera();
    }
  };

  const handleCloseModal = () => {
    if (Platform.OS === 'web') stopWebCamera();
    onClose();
  };

  const hasNativePermission = Boolean(permission && permission.granted);
  const isWeb = Platform.OS === 'web';

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      animationType="none"
      hardwareAccelerated={true}
      presentationStyle="fullScreen"
      statusBarTranslucent={true}
      transparent={false}
      onRequestClose={handleCloseModal}
    >
      <View style={styles.container} pointerEvents="box-none">
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>{title}</Text>
          <TouchableOpacity onPress={handleCloseModal} style={styles.closeBtn}>
            <X size={24} color="#ffffff" />
          </TouchableOpacity>
        </View>

        {/* Camera or Photo Preview */}
        <View style={styles.cameraContainer} pointerEvents="box-none">
          {photoUri ? (
            <ZoomableImage key={photoUri} uri={photoUri} style={styles.fullPreview} resizeMode="contain" />
          ) : isWeb ? (
            <View style={{ flex: 1, width: '100%', height: '100%', position: 'relative', justifyContent: 'center', alignItems: 'center' }}>
              <video
                ref={handleWebVideoRef}
                autoPlay
                playsInline
                muted
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  backgroundColor: '#000000',
                  pointerEvents: 'none',
                }}
              />
              {!webStreamAvailable && (
                <View style={[StyleSheet.absoluteFill, styles.permissionBox, { backgroundColor: 'rgba(15, 23, 42, 0.92)' }]}>
                  <Camera size={48} color="#94a3b8" />
                  <Text style={styles.permissionText}>
                    Camera permission is required for live photo verification.
                  </Text>
                  <TouchableOpacity onPress={handleGrantPermission} activeOpacity={0.7} style={styles.grantBtn}>
                    <Text style={styles.grantBtnText}>Grant Camera Permission</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          ) : !hasNativePermission ? (
            <View style={styles.permissionBox}>
              <Camera size={48} color="#94a3b8" />
              <Text style={styles.permissionText}>
                Camera permission is required for live photo verification.
              </Text>
              <TouchableOpacity onPress={handleGrantPermission} style={styles.grantBtn}>
                <Text style={styles.grantBtnText}>Grant Camera Permission</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <CameraView
              ref={cameraRef}
              facing="back"
              style={styles.cameraViewStyle}
              onCameraReady={() => {
                setIsCameraReady(true);
              }}
            />
          )}
        </View>

        {/* Location Info Banner */}
        <View style={styles.infoBanner}>
          <MapPin size={18} color={location ? '#10b981' : '#f59e0b'} />
          <View style={styles.infoTextContainer}>
            {loadingLoc && !location ? (
              <ActivityIndicator size="small" color="#4f46e5" />
            ) : location ? (
              <>
                <Text style={styles.locText}>
                  Lat: {location.latitude.toFixed(5)}, Lng: {location.longitude.toFixed(5)} (±
                  {Math.round(location.accuracy)}m)
                </Text>
                {address ? (
                  <Text style={styles.locAddressText} numberOfLines={1}>
                    {address}
                  </Text>
                ) : null}
              </>
            ) : (
              <Text style={styles.locTextPending}>GPS Checkpoint Pending...</Text>
            )}
          </View>
        </View>

        {/* Action Controls */}
        <View style={styles.controls}>
          {!photoUri ? (
            <View style={styles.actionButtonsRow}>
              <TouchableOpacity
                onPress={takePhotoAndLocation}
                disabled={loadingLoc && !isWeb && !hasNativePermission}
                style={[styles.snapBtn, { flex: 1, height: 52 }]}
              >
                <Camera size={22} color="#ffffff" />
                <Text style={styles.snapBtnText}>Capture Live Photo</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.confirmRow}>
              <TouchableOpacity onPress={handleRetake} style={styles.retakeBtn}>
                <RefreshCw size={20} color="#475569" />
                <Text style={styles.retakeBtnText}>Retake Photo</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleConfirm}
                disabled={submitting}
                style={[styles.confirmBtn, submitting && { opacity: 0.7 }]}
              >
                {submitting ? (
                  <>
                    <ActivityIndicator size="small" color="#ffffff" />
                    <Text style={styles.confirmBtnText}>Saving Photo...</Text>
                  </>
                ) : (
                  <>
                    <Check size={20} color="#ffffff" />
                    <Text style={styles.confirmBtnText}>Confirm Live Photo</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0f172a',
  },
  header: {
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight || 32) + 12 : 40,
    paddingBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    backgroundColor: '#1e293b',
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: 'bold',
    color: '#ffffff',
  },
  closeBtn: {
    padding: 6,
  },
  cameraContainer: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#000000',
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  cameraViewStyle: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
  fullPreview: {
    flex: 1,
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  permissionBox: {
    padding: 24,
    alignItems: 'center',
    gap: 12,
  },
  permissionText: {
    color: '#94a3b8',
    textAlign: 'center',
    fontSize: 14,
  },
  grantBtn: {
    backgroundColor: '#4f46e5',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 8,
    marginTop: 8,
  },
  grantBtnText: {
    color: '#ffffff',
    fontWeight: 'bold',
  },
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: '#1e293b',
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: '#334155',
  },
  infoTextContainer: {
    flex: 1,
  },
  locText: {
    color: '#10b981',
    fontSize: 13,
    fontWeight: '600',
  },
  locAddressText: {
    color: '#94a3b8',
    fontSize: 11,
    marginTop: 2,
  },
  locTextPending: {
    color: '#f59e0b',
    fontSize: 13,
  },
  controls: {
    padding: 20,
    backgroundColor: '#0f172a',
  },
  actionButtonsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  snapBtn: {
    flex: 1,
    height: 52,
    backgroundColor: '#4f46e5',
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  snapBtnText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: 'bold',
  },
  confirmRow: {
    flexDirection: 'row',
    gap: 12,
  },
  retakeBtn: {
    flex: 1,
    height: 48,
    backgroundColor: '#e2e8f0',
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  retakeBtnText: {
    color: '#334155',
    fontWeight: 'bold',
  },
  confirmBtn: {
    flex: 1,
    height: 48,
    backgroundColor: '#10b981',
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  confirmBtnText: {
    color: '#ffffff',
    fontWeight: 'bold',
  },
});

export default GeoCameraModal;
