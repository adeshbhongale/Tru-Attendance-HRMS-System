import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as Location from 'expo-location';
import {
  Camera,
  Check,
  CheckCircle,
  ChevronRight,
  Clock,
  Coffee,
  Eye,
  MapPin,
  PlayCircle,
  RotateCcw,
  ShieldAlert,
  X
} from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  Easing,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from 'react-native';
import api from '../api/axios';
// import { useSidebar } from '../context/SidebarContext'; // SIDEBAR COMMENTED OUT
import HRModuleFooter from '../components/HRModuleFooter';
import LivenessCameraModal from '../components/LivenessCameraModal';
import OutstationStatusOverlay from '../components/OutstationStatusOverlay';
import expenseApi from '../modules/hr/expense/api/expenseApi';
import {
  isDeviceOnline,
  isOfflineOrServerUnavailableError,
  loadPendingOfflineAttendance,
  queueOfflineAttendanceEvent,
  subscribeAttendanceOfflineSync,
  syncPendingAttendanceEvents,
} from '../services/attendanceOfflineSync';
import {
  haversineDistance,
  MOBILE_CODES,
  SELFIE_MAX_AGE_MS,
  startLivenessVerification,
  validatePunchLocationInput,
} from '../services/livenessService';
import socket from '../socket';
import { formatWorkingHours } from '../utils/timeFormat';

const LOCATION_TRACKING_TASK = 'background-location-tracking';
const ATTENDANCE_SNAPSHOT_KEY = '@attendance_screen_snapshot_v1';
let attendanceMemorySnapshot = null;

const getISTDateString = (date) => {
  if (!date) return null;
  const d = new Date(date);
  if (isNaN(d.getTime())) return null;
  // Shift by 5.5 hours to represent it in IST (UTC +5:30)
  const istTime = new Date(d.getTime() + (5.5 * 60 * 60 * 1000));
  const year = istTime.getUTCFullYear();
  const month = String(istTime.getUTCMonth() + 1).padStart(2, '0');
  const day = String(istTime.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getSelfieUri = (s) => {
  if (!s || s === 'skipped') return null;
  if (typeof s === 'object') {
    if (s.uri) return s.uri;
    if (s.assets && s.assets[0]?.uri) return s.assets[0].uri;
    if (s.assets && s.assets[0]?.base64) {
      const b = s.assets[0].base64;
      return b.startsWith('data:') ? b : `data:image/jpeg;base64,${b}`;
    }
    if (s.base64) {
      const b = s.base64;
      return b.startsWith('data:') ? b : `data:image/jpeg;base64,${b}`;
    }
  }
  if (typeof s === 'string') {
    const str = s.trim();
    if (str.startsWith('http://') || str.startsWith('https://') || str.startsWith('file://') || str.startsWith('data:image/')) {
      const upgraded = str.replace(/^http:\/\/res\.cloudinary\.com\//, 'https://res.cloudinary.com/');
      if (!__DEV__ && upgraded.startsWith('http://')) {
        return upgraded.replace(/^http:\/\//i, 'https://');
      }
      return upgraded;
    }
    if (str.length > 30) {
      return str.startsWith('data:') ? str : `data:image/jpeg;base64,${str}`;
    }
    return str;
  }
  return null;
};

const AttendanceScreen = ({ navigation }) => {
  // const { openSidebar } = useSidebar(); // SIDEBAR COMMENTED OUT
  const lastFetchAtRef = useRef(0);
  const initialSnap = attendanceMemorySnapshot && attendanceMemorySnapshot.dateIST === getISTDateString(new Date())
    ? attendanceMemorySnapshot
    : null;

  const saveAttendanceSnapshot = (patch) => {
    try {
      const todayIST = getISTDateString(new Date());
      const base = attendanceMemorySnapshot && attendanceMemorySnapshot.dateIST === todayIST
        ? attendanceMemorySnapshot
        : { dateIST: todayIST };
      attendanceMemorySnapshot = { ...base, ...patch, dateIST: todayIST };
      AsyncStorage.setItem(ATTENDANCE_SNAPSHOT_KEY, JSON.stringify(attendanceMemorySnapshot)).catch(() => {});
    } catch (_) {}
  };

  useEffect(() => {
    let mounted = true;
    const hydrateSnapshot = async () => {
      try {
        const [rawSnap, storedUserId] = await Promise.all([
          AsyncStorage.getItem(ATTENDANCE_SNAPSHOT_KEY),
          AsyncStorage.getItem('userId'),
        ]);
        if (!mounted || !rawSnap) return;
        const snap = JSON.parse(rawSnap);
        const todayIST = getISTDateString(new Date());
        if (!snap || snap.dateIST !== todayIST) return;
        if (storedUserId && snap.user?._id && String(snap.user._id) !== String(storedUserId)) {
          attendanceMemorySnapshot = null;
          AsyncStorage.removeItem(ATTENDANCE_SNAPSHOT_KEY).catch(() => {});
          return;
        }
        attendanceMemorySnapshot = snap;
        if (snap.user) setUser((prev) => prev || snap.user);
        if (snap.todayAttendance) setTodayAttendance((prev) => prev || snap.todayAttendance);
        if (snap.office) setOffice((prev) => prev || snap.office);
        if (snap.location) {
          setLocation((prev) => prev || snap.location);
          setLocationLoading(false);
        }
        if (typeof snap.priorMonthBreakMins === 'number') {
          setPriorMonthBreakMins((prev) => prev || snap.priorMonthBreakMins);
        }
        if (snap.backendShiftStatus) setBackendShiftStatus((prev) => prev || snap.backendShiftStatus);
        if (typeof snap.isSundayOrHoliday === 'boolean') setIsSundayOrHoliday(snap.isSundayOrHoliday);
        if (typeof snap.hasBackgroundPermission === 'boolean') setHasBackgroundPermission(snap.hasBackgroundPermission);
      } catch (_) {}
    };

    const fetchData = () => {
      const now = Date.now();
      if (now - lastFetchAtRef.current < 800) return;
      lastFetchAtRef.current = now;
      verifyBackgroundPermission();
      getLocation(true);
      fetchUser();
      fetchOfficeSettings();
      runOfflineAttendanceSync(false);
    };

    hydrateSnapshot();
    refreshPendingOffline();
    fetchData();

    const unsubOfflineNet = subscribeAttendanceOfflineSync({
      onSynced: ({ attendance }) => {
        if (!mounted) return;
        if (attendance) {
          setTodayAttendance(attendance);
          saveAttendanceSnapshot({ todayAttendance: attendance });
        }
        refreshPendingOffline();
        fetchUser();
        setToast({ show: true, message: 'Offline attendance synced to server!', type: 'success' });
        setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      },
    });

    // Re-check permissions and location when app returns from Settings
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        verifyBackgroundPermission();
        getLocation(true);
        runOfflineAttendanceSync(false);
      }
    });

    const unsubscribe = navigation.addListener('focus', () => {
      fetchData();
    });

    return () => {
      mounted = false;
      if (typeof unsubOfflineNet === 'function') unsubOfflineNet();
      appStateSub.remove();
      unsubscribe();
    };
  }, [navigation]);

  const [user, setUser] = useState(initialSnap?.user || null);

  const [selfie, setSelfie] = useState(null);
  const [selfieCapturedAt, setSelfieCapturedAt] = useState(null);
  const [livenessVerified, setLivenessVerified] = useState(false);
  const [livenessBusy, setLivenessBusy] = useState(false);
  const [webLivenessVisible, setWebLivenessVisible] = useState(false);
  const [location, setLocation] = useState(initialSnap?.location || null);
  const [locationLoading, setLocationLoading] = useState(!initialSnap?.location);
  const [punchLoading, setPunchLoading] = useState(false);
  const [punchLoadingMessage, setPunchLoadingMessage] = useState('');
  const [punchInOverlay, setPunchInOverlay] = useState(null); // null | 'loading' | 'success'
  const [punchInSuccessTime, setPunchInSuccessTime] = useState('');
  const successScaleAnim = useRef(new Animated.Value(0)).current;
  const successRingAnim = useRef(new Animated.Value(0)).current;
  const successTextAnim = useRef(new Animated.Value(0)).current;
  const successTimerRef = useRef(null);

  const [todayAttendance, setTodayAttendance] = useState(initialSnap?.todayAttendance || null);
  const [outstationState, setOutstationState] = useState(null);
  const lastOutstationFetchRef = useRef({ time: 0, lat: null, lng: null, punchInKey: null, isOut: null });

  const refreshOutstationState = async (coordsOverride = null) => {
    try {
      const lat = location?.coords?.latitude ?? location?.latitude;
      const lng = location?.coords?.longitude ?? location?.longitude;
      const c = coordsOverride || (lat != null && lng != null ? { lat, lng } : null);
      lastOutstationFetchRef.current = {
        time: Date.now(),
        lat: c?.lat ?? null,
        lng: c?.lng ?? null,
        punchInKey: todayAttendance?.punchIn?.time || null,
        isOut: Boolean(todayAttendance?.isOutstation),
      };
      const res = await expenseApi.getOutstationStatus(c);
      if (res?.success && res?.data) {
        setOutstationState(res.data);
      }
    } catch (_) {}
  };

  useEffect(() => {
    const prev = lastOutstationFetchRef.current;
    const punchInKey = todayAttendance?.punchIn?.time || null;
    const isOut = Boolean(todayAttendance?.isOutstation);
    const curLat = location?.coords?.latitude ?? location?.latitude ?? null;
    const curLng = location?.coords?.longitude ?? location?.longitude ?? null;

    const isFirstFetch = prev.time === 0;
    const attendanceChanged = prev.punchInKey !== punchInKey || prev.isOut !== isOut;
    const gotFirstGps = prev.lat == null && curLat != null && curLng != null;
    if (isFirstFetch || attendanceChanged || gotFirstGps) {
      refreshOutstationState(curLat != null && curLng != null ? { lat: curLat, lng: curLng } : null);
      return;
    }

    // Re-check on GPS coordinate updates when user moves >= 200m (or >= 60s elapsed) so both
    // the Request Outstation card (>= requestDistanceKm) and Near-Workplace popup stay accurate
    if (curLat != null && curLng != null) {
      const movedMeters = prev.lat != null && prev.lng != null
        ? haversineDistance(prev.lat, prev.lng, curLat, curLng)
        : Infinity;
      const elapsedMs = Date.now() - prev.time;
      if (movedMeters >= 200 || elapsedMs >= 60000) {
        refreshOutstationState({ lat: curLat, lng: curLng });
      }
    }
  }, [todayAttendance?.punchIn?.time, todayAttendance?.isOutstation, location?.latitude, location?.longitude, outstationState?.isOutstationActive]);
  const [office, setOffice] = useState(initialSnap?.office || null);
  const [distance, setDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [mapFull, setMapFull] = useState(false);
  const [previewImage, setPreviewImage] = useState(null);
  const [pendingOfflineEvents, setPendingOfflineEvents] = useState([]);
  const [syncingOffline, setSyncingOffline] = useState(false);
  const [apiError, setApiError] = useState(null);

  const [toast, setToast] = useState({ show: false, message: '', type: 'success' });
  const [backendShiftStatus, setBackendShiftStatus] = useState(initialSnap?.backendShiftStatus || null);
  const [isSundayOrHoliday, setIsSundayOrHoliday] = useState(Boolean(initialSnap?.isSundayOrHoliday));
  const [hasBackgroundPermission, setHasBackgroundPermission] = useState(
    typeof initialSnap?.hasBackgroundPermission === 'boolean'
      ? initialSnap.hasBackgroundPermission
      : Platform.OS !== 'android'
  );
  const [earlyPunchOutModal, setEarlyPunchOutModal] = useState(false);
  const [earlyPunchOutReason, setEarlyPunchOutReason] = useState('');
  const [earlyShiftEndLabel, setEarlyShiftEndLabel] = useState('');
  const [breakModal, setBreakModal] = useState(false);
  const [breakReason, setBreakReason] = useState('');
  const [breakNowMs, setBreakNowMs] = useState(Date.now());
  const [priorMonthBreakMins, setPriorMonthBreakMins] = useState(initialSnap?.priorMonthBreakMins || 0);

  const hasRunningBreak = Boolean(
    todayAttendance &&
    !todayAttendance.punchOut?.time &&
    (todayAttendance.breaks || []).some(
      (b) => b && !b.endTime && (b.startTime || b.requestedAt) && b.status !== 'REJECTED'
    )
  );

  useEffect(() => {
    if (!hasRunningBreak) return;
    setBreakNowMs(Date.now());
    const id = setInterval(() => setBreakNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasRunningBreak]);

  const verifyBackgroundPermission = async () => {
    if (Platform.OS === 'android') {
      try {
        const bg = await Location.getBackgroundPermissionsAsync();
        const granted = bg?.status === 'granted';
        setHasBackgroundPermission(granted);
        saveAttendanceSnapshot({ hasBackgroundPermission: granted });
        return granted;
      } catch (_) {
        setHasBackgroundPermission(false);
        return false;
      }
    }
    return true;
  };

  const alreadyPunchedIn = !!todayAttendance?.punchIn?.time;
  const alreadyPunchedOut = !!todayAttendance?.punchOut?.time;

  const fetchUser = async () => {
    try {
      const res = await api.get('/auth/me');
      const userData = res.data?.data;
      const attData = res.data?.todayAttendance || null;
      const priorMins = res.data?.monthlyBreakSummary && typeof res.data.monthlyBreakSummary.priorDaysMins === 'number'
        ? res.data.monthlyBreakSummary.priorDaysMins
        : null;
      const shiftStat = res.data?.shiftStatus || null;
      const sunOrHol = Boolean(res.data?.isSundayOrHoliday);
      setUser(userData);
      setTodayAttendance(attData);
      if (priorMins !== null) {
        setPriorMonthBreakMins(priorMins);
      }
      setBackendShiftStatus(shiftStat);
      setIsSundayOrHoliday(sunOrHol);
      saveAttendanceSnapshot({
        user: userData,
        todayAttendance: attData,
        ...(priorMins !== null ? { priorMonthBreakMins: priorMins } : {}),
        backendShiftStatus: shiftStat,
        isSundayOrHoliday: sunOrHol,
      });
      if (userData?._id) {
        try {
          socket.emit('join', userData._id);
          await AsyncStorage.setItem('userId', userData._id);
        } catch (_) { }
      }
      setApiError(null);
    } catch (err) {
      console.warn('[AttendanceScreen] fetchUser error:', err.message);
      if (err?.response?.status === 401) {
        return; // Session expired or employee removed — global auth interceptor handles redirect
      }
      setApiError(err?.response?.data?.message || 'Unable to connect to server. Please tap retry.');
    }
  };

  const refreshPendingOffline = async () => {
    try {
      const rows = await loadPendingOfflineAttendance(user?._id || null);
      setPendingOfflineEvents(Array.isArray(rows) ? rows : []);
    } catch (_) {}
  };

  const runOfflineAttendanceSync = async (manual = false) => {
    if (manual) setSyncingOffline(true);
    try {
      const result = await syncPendingAttendanceEvents({
        userId: user?._id || null,
        onSynced: ({ attendance }) => {
          if (attendance) {
            setTodayAttendance(attendance);
            saveAttendanceSnapshot({ todayAttendance: attendance });
          }
          fetchUser();
        },
      });
      await refreshPendingOffline();
      if (result.synced > 0) {
        setToast({ show: true, message: 'Offline attendance synced to server!', type: 'success' });
        setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      } else if (manual && result.offline) {
        setToast({ show: true, message: 'Still offline. Attendance will sync automatically when internet returns.', type: 'neutral' });
        setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      }
    } catch (_) {
    } finally {
      if (manual) setSyncingOffline(false);
    }
  };

  const fetchOfficeSettings = async () => {
    try {
      const res = await api.get('/settings/office');
      const officeData = res.data?.data || null;
      setOffice(officeData);
      if (officeData) saveAttendanceSnapshot({ office: officeData });
    } catch (err) {
      console.warn('[AttendanceScreen] fetchOfficeSettings error:', err.message);
    }
  };

  const calculateDistance = haversineDistance;

  const evaluateWorkplaces = (lat, lng, officeData) => {
    const list = Array.isArray(officeData?.workingPlaces) && officeData.workingPlaces.length > 0
      ? officeData.workingPlaces
      : (officeData ? [officeData] : []);
    let best = null;
    for (const wp of list) {
      if (!wp || wp.geofenceEnabled === false) continue;
      const wpLat = Number(wp.latitude);
      const wpLng = Number(wp.longitude);
      if (!Number.isFinite(wpLat) || !Number.isFinite(wpLng)) continue;
      const dist = calculateDistance(lat, lng, wpLat, wpLng);
      const radius = Number(wp.radius) > 0 ? Number(wp.radius) : 200;
      if (dist <= radius) {
        return { inside: true, distance: dist, radius, workplace: wp };
      }
      if (!best || (dist - radius) < (best.distance - best.radius)) {
        best = { inside: false, distance: dist, radius, workplace: wp };
      }
    }
    return best;
  };

  const workplaceEval = location && office
    ? evaluateWorkplaces(location.latitude, location.longitude, office)
    : null;

  const extractLocationFix = (locObj) => {
    if (!locObj?.coords || typeof locObj.coords.latitude !== 'number') return null;
    return {
      ...locObj.coords,
      mocked: Boolean(locObj.mocked || locObj.coords.mocked),
      timestamp: locObj.timestamp || Date.now(),
    };
  };

  useEffect(() => {
    if (location && office) {
      const d = calculateDistance(
        location.latitude,
        location.longitude,
        office.latitude,
        office.longitude
      );
      setDistance(d);
    }
  }, [location, office]);

  // Re-fetch location when office settings change so geofence check updates fast
  const prevOfficeRef = useRef(null);
  useEffect(() => {
    if (office && prevOfficeRef.current) {
      const prev = prevOfficeRef.current;
      if (prev.latitude !== office.latitude || prev.longitude !== office.longitude || prev.radius !== office.radius) {
        getLocation();
      }
    }
    prevOfficeRef.current = office;
  }, [office]);

  // Ref to prevent geocode race conditions
  const geocodeRef = useRef(0);

  // Fast fused location resolver (fused watcher + low + balanced parallel race)
  const fetchFastLocationFix = () => {
    return new Promise(async (resolve) => {
      let resolved = false;
      let watchSub = null;

      const finish = (coords, source) => {
        if (!resolved && coords && typeof coords.latitude === 'number') {
          resolved = true;
          if (watchSub) {
            try { watchSub.remove(); } catch (e) { }
          }
          resolve(coords);
        }
      };

      // 1. One-shot watchPosition (GPS / Fused provider fires in 100-300ms on Android)
      try {
        watchSub = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            timeInterval: 300,
            distanceInterval: 0,
          },
          (loc) => {
            const fix = extractLocationFix(loc);
            if (fix) finish(fix, 'watchPositionAsync');
          }
        );
        if (resolved && watchSub) {
          try { watchSub.remove(); } catch (_) {}
          watchSub = null;
          return;
        }
      } catch (watchErr) {
        // silent
      }

      // 2. Parallel Fast High Accuracy (Direct GPS / Mock GPS hardware fix)
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
        .then(res => { const fix = extractLocationFix(res); if (fix) finish(fix, 'getCurrentPosition(High)'); })
        .catch(() => { });

      // 3. Parallel Balanced accuracy (Fast Network fix, silently handled)
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })
        .then(res => { const fix = extractLocationFix(res); if (fix) finish(fix, 'getCurrentPosition(Balanced)'); })
        .catch(() => { });

      // 4. Safety timeout: if nothing resolved in 4 seconds, finish
      setTimeout(() => {
        if (!resolved) {
          if (watchSub) {
            try { watchSub.remove(); } catch (e) { }
          }
          console.warn('[AttendanceScreen] Fast location resolver reached safety timeout');
          resolve(null);
        }
      }, 4000);
    });
  };

  // Dedicated Actual Address Resolver (Native OS Reverse Geocoding primary; optional env key fallback)
  const resolveActualAddress = async (coords) => {
    if (!coords || typeof coords.latitude !== 'number' || typeof coords.longitude !== 'number') return null;
    let addr = null;

    // Native OS reverse geocoding (zero API key exposure)
    try {
      const geocode = await Location.reverseGeocodeAsync({
        latitude: coords.latitude,
        longitude: coords.longitude,
      });
      if (geocode && geocode[0]) {
        const g = geocode[0];
        const parts = [g.name, g.street, g.city || g.subregion, g.region].filter(Boolean);
        if (parts.length > 0) {
          addr = parts.join(', ');
        }
      }
    } catch (geoErr) { }
    return addr;
  };

  const getLocation = async (silentOnMount = false) => {
    console.log('[AttendanceScreen] getLocation called');
    try {
      setLocationLoading(true);

      // 1. Check if location services are enabled on the phone
      try {
        const hasServices = await Location.hasServicesEnabledAsync();
        if (!hasServices) {
          if (!silentOnMount) {
            try {
              await Location.enableNetworkProviderAsync();
            } catch (enableErr) { }
          }

          const recheck = await Location.hasServicesEnabledAsync();
          if (!recheck) {
            if (!silentOnMount) {
              setToast({ show: true, message: 'Please turn on GPS/Location on your device.', type: 'error' });
              setTimeout(() => setToast(prev => ({ ...prev, show: false })), 3000);
            }
            setLocationLoading(false);
            return null;
          }
        }
      } catch (svcErr) { }

      // 2. Check and request foreground permissions with Prominent Disclosure if not yet granted
      let { status: fgStatus } = await Location.getForegroundPermissionsAsync();
      if (fgStatus !== 'granted') {
        if (silentOnMount) {
          setLocationLoading(false);
          return null;
        }
        const userAcceptedDisclosure = await new Promise((resolve) => {
          Alert.alert(
            'Location Access Disclosure',
            'Gatimaan collects your location to verify workplace geofence compliance during attendance punch-in and punch-out.',
            [
              { text: 'Not Now', style: 'cancel', onPress: () => resolve(false) },
              { text: 'Continue', onPress: () => resolve(true) },
            ],
            { cancelable: false }
          );
        });
        if (userAcceptedDisclosure) {
          const req = await Location.requestForegroundPermissionsAsync();
          fgStatus = req.status;
        }
      }

      if (fgStatus !== 'granted') {
        setToast({ show: true, message: 'Location permission is required to mark attendance.', type: 'error' });
        setTimeout(() => setToast(prev => ({ ...prev, show: false })), 3000);
        setLocationLoading(false);
        return null;
      }

      let resolvedCoords = null;

      // 3. STEP 0: Check OS / Hardware Last Known Position (0ms) & Immediately Update Range
      try {
        const lastKnown = await Location.getLastKnownPositionAsync({ maxAge: 60000 });
        const lastFix = extractLocationFix(lastKnown);
        if (lastFix) {
          resolvedCoords = {
            ...lastFix,
            address: 'Detecting address...',
          };
          setLocation(resolvedCoords);
          if (office && office.latitude && office.longitude) {
            const d = calculateDistance(lastFix.latitude, lastFix.longitude, office.latitude, office.longitude);
            setDistance(d);
          }
          setLocationLoading(false);
        }
      } catch (lastErr) { }

      // 4. STEP 1: Fast Fused Location Resolver & Instant Range Calculation
      const fastCoords = await fetchFastLocationFix();

      if (fastCoords) {
        resolvedCoords = {
          ...fastCoords,
          address: resolvedCoords?.address && resolvedCoords.address !== 'Detecting address...' ? resolvedCoords.address : 'Detecting address...',
        };
        setLocation(prev => ({
          ...fastCoords,
          address: prev?.address && prev.address !== 'Detecting address...' ? prev.address : 'Detecting address...',
        }));
        if (office && office.latitude && office.longitude) {
          const d = calculateDistance(fastCoords.latitude, fastCoords.longitude, office.latitude, office.longitude);
          setDistance(d);
        }
        setLocationLoading(false);
      } else if (!resolvedCoords && !location) {
        // Fallback: try High accuracy as reliable GPS fix
        try {
          const fallbackLoc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
          const fbFix = extractLocationFix(fallbackLoc);
          if (fbFix) {
            resolvedCoords = {
              ...fbFix,
              address: 'Detecting address...',
            };
            setLocation(resolvedCoords);
            if (office && office.latitude && office.longitude) {
              const d = calculateDistance(fbFix.latitude, fbFix.longitude, office.latitude, office.longitude);
              setDistance(d);
            }
          }
        } catch (e) { }
      }

      setLocationLoading(false);

      // 5. STEP 2: Background Reverse Geocoding for clean actual address
      const targetLoc = resolvedCoords || fastCoords || location;
      if (targetLoc && targetLoc.latitude && targetLoc.longitude) {
        const geocodeId = ++geocodeRef.current;
        (async () => {
          const addr = await resolveActualAddress(targetLoc);
          if (addr && geocodeRef.current === geocodeId) {
            console.log('[AttendanceScreen] Reverse geocode resolved actual address:', addr);
            setLocation(prev => {
              const nextLoc = prev ? ({ ...prev, address: addr }) : prev;
              if (nextLoc) saveAttendanceSnapshot({ location: nextLoc });
              return nextLoc;
            });
          }
        })();
      }
      return targetLoc || null;
    } catch (err) {
      console.error('[AttendanceScreen] getLocation top-level error:', err);
      setLocationLoading(false);
      setToast({ show: true, message: 'Could not detect location. Please tap retry.', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2500);
      return null;
    } finally {
      setLocationLoading(false);
    }
  };

  // Ensure attendance/complete day status is based on the current date
  const today = new Date();
  const todayStr = today.toISOString().split('T')[0];
  // Use todayStr for filtering/comparing attendance records
  // Example usage:
  // const isDayComplete = attendanceRecords.some(record => record.date === todayStr && record.status === 'Present');
  const getShiftStatus = () => {
    if (alreadyPunchedIn && alreadyPunchedOut) {
      return { allowed: false, status: 'Completed', message: 'Attendance Complete' };
    }
    return { allowed: true };
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([verifyBackgroundPermission(), getLocation(), fetchUser(), fetchOfficeSettings()]);
    setRefreshing(false);
  };

  // Enterprise Tracking Controller
  useEffect(() => {
    const punchedIn = !!todayAttendance?.punchIn?.time;
    const punchedOut = !!todayAttendance?.punchOut?.time;
    if (punchedIn && !punchedOut && todayAttendance?._id) {
      const { startTrackingSession } = require('../services/trackingManager');
      startTrackingSession(todayAttendance._id);
    }
  }, [todayAttendance]);

  const clearSelfieState = () => {
    setSelfie(null);
    setSelfieCapturedAt(null);
    setLivenessVerified(false);
  };

  useEffect(() => {
    return () => {
      if (successTimerRef.current) clearTimeout(successTimerRef.current);
    };
  }, []);

  const showPunchInSuccessScreen = (timeLabel) => {
    if (successTimerRef.current) clearTimeout(successTimerRef.current);
    setPunchInSuccessTime(timeLabel || '');
    successScaleAnim.setValue(0);
    successRingAnim.setValue(0);
    successTextAnim.setValue(0);
    setPunchInOverlay('success');

    Animated.parallel([
      Animated.spring(successScaleAnim, {
        toValue: 1,
        friction: 5,
        tension: 70,
        useNativeDriver: true,
      }),
      Animated.timing(successRingAnim, {
        toValue: 1,
        duration: 700,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(successTextAnim, {
        toValue: 1,
        duration: 320,
        delay: 120,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start();

    successTimerRef.current = setTimeout(() => {
      setPunchInOverlay(null);
      successTimerRef.current = null;
    }, 1600);
  };

  const applyLivenessResult = (result) => {
    if (
      !result ||
      result.code === MOBILE_CODES.LIVENESS_CANCELLED ||
      result.code === MOBILE_CODES.LIVENESS_ALREADY_OPEN
    ) {
      return;
    }

    if (!result.verified || !result.photo) {
      setToast({ show: true, message: result.message || 'Live verification failed. Please try again.', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2500);
      return;
    }

    setSelfie(result.photo);
    setSelfieCapturedAt(result.capturedAt || Date.now());
    setLivenessVerified(true);
    setToast({ show: true, message: 'Verified ✓ Photo captured!', type: alreadyPunchedIn ? 'success' : 'neutral' });
    setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
  };

  const takeSelfie = async () => {
    if (livenessBusy || webLivenessVisible || punchLoading) return;
    let openedWebModal = false;
    try {
      setLivenessBusy(true);
      clearSelfieState();
      const result = await startLivenessVerification(alreadyPunchedIn ? 'punchOut' : 'punchIn');

      if (result.code === MOBILE_CODES.CAMERA_PERMISSION_DENIED) {
        Alert.alert(
          'Camera Permission Required',
          'Camera access is required to verify live attendance.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
          ]
        );
        return;
      }

      if (result.useWebModal) {
        openedWebModal = true;
        setWebLivenessVisible(true);
        return;
      }

      applyLivenessResult(result);
    } catch (err) {
      console.warn('[AttendanceScreen] takeSelfie error:', err);
      setToast({ show: true, message: `Camera error: ${err.message || 'Could not open camera'}`, type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
    } finally {
      if (!openedWebModal) {
        setLivenessBusy(false);
      }
    }
  };

  const clearExpiredSelfie = () => {
    if (selfie && (!livenessVerified || !selfieCapturedAt || Date.now() - selfieCapturedAt > SELFIE_MAX_AGE_MS)) {
      clearSelfieState();
      setToast({ show: true, message: 'Verified photo expired — reopening live check...', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2500);
      takeSelfie();
      return true;
    }
    return false;
  };

  // Helper: get current location quickly (for use when punching without pre-loaded location)
  const getQuickLocation = async () => {
    try {
      const existingPerm = await Location.getForegroundPermissionsAsync();
      if (existingPerm.status !== 'granted') {
        return await getLocation();
      }

      // 1. Instantaneous cached OS position (<=60s)
      try {
        const lastKnown = await Location.getLastKnownPositionAsync({ maxAge: 60000 });
        const lastFix = extractLocationFix(lastKnown);
        if (lastFix) {
          const quickLoc = { ...lastFix, address: location?.address || 'Detecting address...' };
          setLocation(quickLoc);
          return quickLoc;
        }
      } catch (e) { }

      // 2. Fast fused resolver
      const fastCoords = await fetchFastLocationFix();
      if (fastCoords) {
        const quickLoc = { ...fastCoords, address: location?.address || 'Detecting address...' };
        setLocation(quickLoc);
        return quickLoc;
      }
    } catch (e) {
      console.warn('[AttendanceScreen] Quick location failed:', e.message);
    }
    return null;
  };

  const ensureValidatedPunchLocation = async () => {
    let candidate = location;
    if (!candidate || typeof candidate.latitude !== 'number') {
      setPunchLoading(true);
      candidate = await getQuickLocation();
    }

    let check = validatePunchLocationInput(candidate);
    if (
      !check.valid &&
      (check.code === MOBILE_CODES.GPS_FIX_STALE ||
        check.code === MOBILE_CODES.GPS_ACCURACY_TOO_LOW ||
        check.code === MOBILE_CODES.COORD_INVALID)
    ) {
      setPunchLoading(true);
      const freshFix = await fetchFastLocationFix();
      if (freshFix) {
        candidate = {
          ...freshFix,
          address: candidate?.address || location?.address || 'Detecting address...',
        };
        setLocation(candidate);
        check = validatePunchLocationInput(candidate);
      }
    }

    if (!check.valid) {
      setPunchLoading(false);
      if (check.code === MOBILE_CODES.MOCK_LOCATION_DETECTED) {
        Alert.alert('Mock Location Detected', check.message);
      } else {
        setToast({ show: true, message: check.message, type: 'error' });
        setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2500);
      }
      return null;
    }

    let actualAddress = candidate.address;
    if (!actualAddress || actualAddress === 'Detecting address...' || actualAddress.includes('Detecting')) {
      actualAddress = office?.name || `GPS: ${candidate.latitude.toFixed(5)}, ${candidate.longitude.toFixed(5)}`;
      candidate = { ...candidate, address: actualAddress };
    }
    return candidate;
  };

  // Helper: Extract selfie payload for API submission
  const getSelfiePayload = async (selfieObj) => {
    if (!selfieObj) return null;
    if (selfieObj.base64) {
      return selfieObj.base64.startsWith('data:') ? selfieObj.base64 : `data:image/jpeg;base64,${selfieObj.base64}`;
    }
    // Safe fallback: if base64 was dropped by camera memory, read from local URI
    if (selfieObj.uri) {
      try {
        const base64Data = await FileSystem.readAsStringAsync(selfieObj.uri, {
          encoding: FileSystem.EncodingType ? FileSystem.EncodingType.Base64 : 'base64',
        });
        if (base64Data) {
          return `data:image/jpeg;base64,${base64Data}`;
        }
      } catch (e) {
        console.warn('[AttendanceScreen] FileSystem readAsStringAsync error:', e.message);
      }
    }
    return null;
  };

  // Helper: Extract selfie URI for local preview
  const getSelfieUriForPreview = (selfieObj) => {
    if (!selfieObj) return null;
    return selfieObj.uri || (selfieObj.base64 ? (selfieObj.base64.startsWith('data:') ? selfieObj.base64 : `data:image/jpeg;base64,${selfieObj.base64}`) : null);
  };

  const handlePunchIn = async (bypassBgCheck = false) => {
    if (clearExpiredSelfie()) return;
    // 1. Verify Foreground Location permission FIRST (Android 11-16 requires foreground location to be granted before requesting background location)
    try {
      let fgPerm = await Location.getForegroundPermissionsAsync();
      if (fgPerm?.status !== 'granted') {
        setPunchLoading(false);
        const acceptedFg = await new Promise((resolve) => {
          Alert.alert(
            'Location Access Disclosure',
            'Gatimaan collects your location to verify workplace geofence compliance during attendance punch-in and punch-out.',
            [
              { text: 'Not Now', style: 'cancel', onPress: () => resolve(false) },
              { text: 'Continue', onPress: () => resolve(true) },
            ],
            { cancelable: false }
          );
        });
        if (!acceptedFg) {
          return;
        }
        fgPerm = await Location.requestForegroundPermissionsAsync();
        if (fgPerm?.status !== 'granted') {
          Alert.alert(
            'Location Permission Required',
            'Location permission is required to mark attendance within your office geofence.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
            ]
          );
          return;
        }
      }
    } catch (fgErr) {
      console.warn('[AttendanceScreen] Foreground permission check error:', fgErr?.message);
    }

    // 2. Check background location permission on Android ONLY after foreground location is granted and employee has live route tracking enabled
    const requiresBackgroundTracking = user?.trackingEnabled !== false;
    if (Platform.OS === 'android' && requiresBackgroundTracking && !bypassBgCheck) {
      try {
        const bgPerm = await Location.getBackgroundPermissionsAsync();
        if (bgPerm?.status !== 'granted') {
          setHasBackgroundPermission(false);
          setPunchLoading(false);
          Alert.alert(
            'Background Location Disclosure',
            'Gatimaan collects location data in the background to enable live field route tracking and attendance geofence compliance while you are punched in, even when the app is closed or not in use.\n\nPlease enable "Allow all the time" location access to punch in.',
            [
              {
                text: 'Not Now',
                style: 'cancel',
              },
              {
                text: 'Grant Background Access',
                onPress: async () => {
                  try {
                    const reqBg = await Location.requestBackgroundPermissionsAsync();
                    if (reqBg?.status === 'granted') {
                      setHasBackgroundPermission(true);
                    } else {
                      Alert.alert(
                        'Background Location Permission',
                        'Select "Allow all the time" in App Settings to unlock Punch In.',
                        [
                          { text: 'Cancel', style: 'cancel' },
                          { text: 'Open Settings', onPress: () => Linking.openSettings() },
                        ]
                      );
                    }
                  } catch (_) {
                    Alert.alert(
                      'Background Location Permission',
                      'Select "Allow all the time" in App Settings to unlock Punch In.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        { text: 'Open Settings', onPress: () => Linking.openSettings() },
                      ]
                    );
                  }
                }
              },
            ]
          );
          return;
        }
        setHasBackgroundPermission(true);
      } catch (permErr) {
        console.warn('[AttendanceScreen] Background permission check error:', permErr?.message);
        setHasBackgroundPermission(false);
        return;
      }
    }

    if (!selfie || !livenessVerified) {
      setToast({ show: true, message: 'Live face verification is required before punching in.', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
      return;
    }

    // 3. Ensure live, unspoofed GPS coordinates are ready
    const punchLocation = await ensureValidatedPunchLocation();
    if (!punchLocation) return;

    // Preserve exact punch-in action timestamp in case offline save is needed
    const actionCapturedAt = new Date().toISOString();

    // Background location permission verified at top of handlePunchIn

    setPunchLoading(true);
    setPunchInOverlay('loading');
    setPunchLoadingMessage('Verifying & Punching in...');
    setToast({ show: false, message: '', type: 'info' });

    const punchAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let punchTimedOut = false;
    const punchTimeoutId = setTimeout(() => {
      punchTimedOut = true;
      try { punchAbortController?.abort(); } catch (_) {}
    }, 60000);

    let capturedSelfiePayload = null;
    let capturedSelfieUri = null;

    const savePunchInOfflineNow = async () => {
      try {
        await queueOfflineAttendanceEvent({
          eventType: 'PUNCH_IN',
          userId: user?._id || '',
          latitude: punchLocation.latitude,
          longitude: punchLocation.longitude,
          address: punchLocation.address,
          selfiePayload: capturedSelfiePayload,
          selfieUri: capturedSelfieUri,
          capturedAt: actionCapturedAt,
        });
        clearSelfieState();
        await refreshPendingOffline();
        const savedLabel = new Date(actionCapturedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setToast({
          show: true,
          message: `Saved offline (${savedLabel}). Will sync automatically when online.`,
          type: 'neutral',
        });
        setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 3500);
      } catch (qErr) {
        setToast({ show: true, message: 'Could not save offline punch-in. Please retry.', type: 'error' });
        setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      }
    };

    try {
      capturedSelfiePayload = await getSelfiePayload(selfie);
      if (!capturedSelfiePayload) {
        setPunchInOverlay(null);
        clearSelfieState();
        setToast({ show: true, message: 'Could not read verified photo. Please reopen camera.', type: 'error' });
        setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2500);
        return;
      }
      capturedSelfieUri = getSelfieUriForPreview(selfie);

      // If device is completely offline right now, save immediately to attendance offline queue
      const onlineNow = await isDeviceOnline();
      if (!onlineNow) {
        clearTimeout(punchTimeoutId);
        setPunchInOverlay(null);
        await savePunchInOfflineNow();
        return;
      }

      // 1. Record punch-in session (Sends selfie directly; backend saves to DB before responding)
      const res = await api.post(
        '/attendance/punch-in',
        {
          latitude: punchLocation.latitude,
          longitude: punchLocation.longitude,
          address: punchLocation.address,
          selfie: capturedSelfiePayload,
        },
        {
          timeout: 60000,
          ...(punchAbortController ? { signal: punchAbortController.signal } : {}),
        }
      );
      clearTimeout(punchTimeoutId);

      const updated = res.data?.data;
      const isSavedInDb = Boolean(res.data?.success && updated?._id && updated?.punchIn?.time);
      if (!isSavedInDb) {
        throw new Error(res.data?.message || 'Punch-in could not be confirmed. Please try again.');
      }

      if (updated.punchIn && !updated.punchIn.selfie && capturedSelfieUri) {
        updated.punchIn.selfie = capturedSelfieUri;
      }
      setTodayAttendance(updated);
      saveAttendanceSnapshot({ todayAttendance: updated });
      clearSelfieState(); // Clear selfie after punch

      const punchTimeLabel = new Date(updated.punchIn.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      showPunchInSuccessScreen(punchTimeLabel);
    } catch (err) {
      clearTimeout(punchTimeoutId);
      setPunchInOverlay(null);
      if (isOfflineOrServerUnavailableError(err, punchTimedOut)) {
        Alert.alert(
          punchTimedOut ? 'Punch-In Timed Out' : 'Network Unavailable',
          punchTimedOut
            ? 'Punch-in took more than 60 seconds. You can retry now or save offline (your exact punch-in time will be preserved).'
            : 'Unable to reach server right now. Save offline to preserve your exact punch-in time and sync automatically when internet returns.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Save Offline', onPress: () => savePunchInOfflineNow() },
            { text: 'Retry Punch-In', onPress: () => handlePunchIn(bypassBgCheck) },
          ]
        );
      } else {
        setToast({ show: true, message: err.response?.data?.message || err.message || 'Could not punch in. Please try again.', type: 'error' });
        setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
      }
    } finally {
      clearTimeout(punchTimeoutId);
      setPunchLoading(false);
      setPunchLoadingMessage('');
      setPunchInOverlay((prev) => (prev === 'loading' ? null : prev));
    }
  };

  const getEarlyPunchOutInfo = () => {
    const liveShift = (user?.shift && typeof user.shift === 'object' && user.shift.startTime && user.shift.endTime) ? user.shift : null;
    const shift = liveShift || todayAttendance?.shiftInfo;
    if (!shift || typeof shift !== 'object' || !shift.startTime || !shift.endTime) {
      return { isEarly: false, endLabel: '' };
    }
    const halfDaySession = todayAttendance?.halfDaySession || null;
    let startStr = shift.startTime;
    let endStr = shift.endTime;
    if (halfDaySession === 'Session 1') {
      startStr = shift.secondSession?.startTime || '14:00';
      endStr = shift.secondSession?.endTime || shift.endTime || '18:00';
    } else if (halfDaySession === 'Session 2') {
      startStr = shift.firstSession?.startTime || shift.startTime || '09:30';
      endStr = shift.firstSession?.endTime || '14:00';
    }
    const [sH, sM] = String(startStr).split(':').map(Number);
    const [eH, eM] = String(endStr).split(':').map(Number);
    if (isNaN(sH) || isNaN(eH)) return { isEarly: false, endLabel: '' };

    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const refDate = todayAttendance?.date ? new Date(todayAttendance.date) : new Date();
    const refIST = new Date(refDate.getTime() + IST_OFFSET_MS);
    // On Sundays & Holidays, never prompt for an early leaving request
    if (isSundayOrHoliday || refIST.getUTCDay() === 0) {
      return { isEarly: false, endLabel: '' };
    }
    const y = refIST.getUTCFullYear();
    const m = refIST.getUTCMonth();
    const d = refIST.getUTCDate();

    const makeISTDate = (yr, mo, dy, hr, mi) => new Date(Date.UTC(yr, mo, dy, hr, mi, 0, 0) - IST_OFFSET_MS);
    let shiftEnd = makeISTDate(y, m, d, eH, eM || 0);
    if (eH < sH || (eH === sH && (eM || 0) < (sM || 0))) {
      shiftEnd = makeISTDate(y, m, d + 1, eH, eM || 0);
    }
    const isEarly = Date.now() < shiftEnd.getTime();
    return { isEarly, endLabel: endStr };
  };

  const executePunchOut = async (earlyReason = '') => {
    if (clearExpiredSelfie()) return;
    if (!selfie || !livenessVerified) {
      setToast({ show: true, message: 'Live face verification is required before punching out.', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
      return;
    }

    const punchLocation = await ensureValidatedPunchLocation();
    if (!punchLocation) return;

    setPunchLoading(true);
    setPunchLoadingMessage('Verifying & Punching out...');
    setToast({ show: true, message: 'Verifying & Punching out...', type: 'info' });

    const capturedSelfiePayload = await getSelfiePayload(selfie);
    if (!capturedSelfiePayload) {
      setPunchLoading(false);
      setPunchLoadingMessage('');
      clearSelfieState();
      setToast({ show: true, message: 'Could not read verified photo. Please reopen camera.', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2500);
      return;
    }
    const capturedSelfieUri = getSelfieUriForPreview(selfie);
    const outCapturedAt = new Date().toISOString();

    const savePunchOutOfflineNow = async () => {
      try {
        await queueOfflineAttendanceEvent({
          eventType: 'PUNCH_OUT',
          userId: user?._id || '',
          latitude: punchLocation.latitude,
          longitude: punchLocation.longitude,
          address: punchLocation.address,
          selfiePayload: capturedSelfiePayload,
          selfieUri: capturedSelfieUri,
          earlyPunchOutReason: earlyReason ? earlyReason.trim() : '',
          capturedAt: outCapturedAt,
        });
        setEarlyPunchOutModal(false);
        setEarlyPunchOutReason('');
        clearSelfieState();
        await refreshPendingOffline();
        const savedLabel = new Date(outCapturedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setToast({
          show: true,
          message: `Punch-out saved offline (${savedLabel}). Will sync automatically when online.`,
          type: 'neutral',
        });
        setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 3500);
      } catch (_) {
        setToast({ show: true, message: 'Could not save offline punch-out. Please retry.', type: 'error' });
        setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 2500);
      }
    };

    try {
      const onlineNow = await isDeviceOnline();
      if (!onlineNow) {
        await savePunchOutOfflineNow();
        return;
      }

      const payload = {
        latitude: punchLocation.latitude,
        longitude: punchLocation.longitude,
        address: punchLocation.address,
        selfie: capturedSelfiePayload,
      };
      if (earlyReason && earlyReason.trim()) {
        payload.earlyPunchOutReason = earlyReason.trim();
      }
      // 1. Record punch-out session (Sends selfie directly; backend uploads to Cloudinary asynchronously in background)
      const res = await api.post('/attendance/punch-out', payload);

      const updated = res.data?.data;
      if (updated) {
        if (updated.punchOut && !updated.punchOut.selfie && capturedSelfieUri) {
          updated.punchOut.selfie = capturedSelfieUri;
        }
        setTodayAttendance(updated);
        saveAttendanceSnapshot({ todayAttendance: updated });
      }
      setEarlyPunchOutModal(false);
      setEarlyPunchOutReason('');
      clearSelfieState(); // Clear selfie after punch
      // Clear persistent tracking session upon punch out
      try {
        const { clearTrackingSession } = require('../services/trackingManager');
        await clearTrackingSession();
      } catch (clearErr) {
        console.warn('Failed to clear tracking session:', clearErr);
      }

      const sentForApproval = updated?.earlyPunchOutRequest?.status === 'PENDING';
      const sentHolidayPayForVp = updated?.holidayWorkPayRequest?.status === 'PENDING';
      const holidayPayLabel = updated?.holidayWorkPayRequest?.requestedPayType === 'HALF_DAY' ? 'Half-Day Pay' : 'Full-Day Pay';
      setToast({
        show: true,
        message: sentHolidayPayForVp
          ? `Punched Out! ${holidayPayLabel} request sent to Dept. VP for payroll approval.`
          : sentForApproval
            ? 'Punched Out! Early punch-out request sent to Reporting Manager.'
            : 'Punched Out successfully!',
        type: 'success',
      });
      setTimeout(() => {
        setToast(prev => ({ ...prev, show: false }));
      }, 2500);
    } catch (err) {
      if (err.response?.data?.requireEarlyReason) {
        setEarlyShiftEndLabel(err.response?.data?.shiftEndLabel || '');
        setEarlyPunchOutModal(true);
      } else if (isOfflineOrServerUnavailableError(err)) {
        Alert.alert(
          'Network Unavailable',
          'Unable to reach server right now. Save punch-out offline to preserve your exact time and sync automatically when online?',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Save Offline', onPress: () => savePunchOutOfflineNow() },
          ]
        );
      }
      setToast({ show: true, message: err.response?.data?.message || 'Could not punch out. Please try again.', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2500);
    } finally {
      setPunchLoading(false);
      setPunchLoadingMessage('');
    }
  };

  const handlePunchOut = async () => {
    if (clearExpiredSelfie()) return;
    if (!selfie || !livenessVerified) {
      setToast({ show: true, message: 'Live face verification is required before punching out.', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
      return;
    }

    const earlyInfo = getEarlyPunchOutInfo();
    if (earlyInfo.isEarly) {
      setEarlyShiftEndLabel(earlyInfo.endLabel);
      setEarlyPunchOutReason('');
      setEarlyPunchOutModal(true);
      return;
    }

    Alert.alert('Confirm Punch Out', 'Are you sure you want to end your shift?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Punch Out',
        style: 'destructive',
        onPress: () => executePunchOut(''),
      },
    ]);
  };

  const handleSubmitEarlyPunchOut = () => {
    const trimmed = earlyPunchOutReason.trim();
    if (trimmed.length < 3) {
      Alert.alert('Reason Required', 'Please enter a valid reason for punching out before shift end time (at least 3 characters).');
      return;
    }
    executePunchOut(trimmed);
  };

  const verifyBreakWorkplaceLocation = async (actionLabel = 'started') => {
    try {
      const hasServices = await Location.hasServicesEnabledAsync();
      if (!hasServices) {
        Alert.alert('GPS Disabled', 'Please enable GPS/Location services to verify that you are inside your workplace geo-fence area.');
        return null;
      }

      const fgPerm = await Location.getForegroundPermissionsAsync();
      if (fgPerm?.status !== 'granted') {
        Alert.alert('Location Permission Required', 'Location permission is required to verify your workplace geo-fence for breaks.');
        return null;
      }

      // Always fetch a fresh live GPS fix (never trust stale cached coordinates from punch-in)
      let freshFix = await fetchFastLocationFix();
      if (!freshFix) {
        try {
          const direct = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
          freshFix = extractLocationFix(direct);
        } catch (_) {}
      }

      const check = validatePunchLocationInput(freshFix);
      if (!check.valid) {
        if (check.code === MOBILE_CODES.MOCK_LOCATION_DETECTED) {
          Alert.alert('Mock Location Detected', check.message);
        } else {
          Alert.alert('Location Required', check.message || 'Unable to verify your live GPS location. Please try again.');
        }
        return null;
      }

      const liveAddress = location?.address && location.address !== 'Detecting address...'
        ? location.address
        : (office?.name || `GPS: ${freshFix.latitude.toFixed(5)}, ${freshFix.longitude.toFixed(5)}`);

      setLocation(prev => ({
        ...freshFix,
        address: prev?.address && prev.address !== 'Detecting address...' ? prev.address : liveAddress,
      }));

      // Enforce workplace geo-fence radius strictly on client as well as server (allows any active company workplace)
      const liveEval = office ? evaluateWorkplaces(freshFix.latitude, freshFix.longitude, office) : null;
      if (liveEval) {
        if (!liveEval.inside) {
          const outsideBy = Math.max(1, Math.round(liveEval.distance - liveEval.radius));
          Alert.alert(
            'Outside Workplace Geo-Fence',
            `You are ${outsideBy}m outside ${liveEval.workplace?.name || 'your workplace'} geo-fence area (${Math.round(liveEval.distance)}m away; allowed radius ${liveEval.radius}m).\n\nBreaks can only be ${actionLabel} inside the workplace geo-fence area.`
          );
          return null;
        }
      }

      return {
        latitude: freshFix.latitude,
        longitude: freshFix.longitude,
        address: liveAddress,
      };
    } catch (_) {
      Alert.alert('Location Required', 'Unable to verify your live GPS location. Please enable GPS and try again.');
      return null;
    }
  };

  const executeToggleBreak = async (reasonText = '', actionLabel = 'started') => {
    try {
      setPunchLoading(true);
      const coords = await verifyBreakWorkplaceLocation(actionLabel);
      if (!coords) {
        if (actionLabel === 'started') setBreakModal(false);
        return;
      }
      const payload = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        address: coords.address,
        ...(reasonText ? { reason: reasonText } : {}),
      };
      const res = await api.post('/attendance/break', payload);
      const updatedAtt = res.data.data;
      setTodayAttendance(updatedAtt);
      if (typeof res.data?.monthlyBreakMins === 'number') {
        const todayDone = (updatedAtt?.breaks || []).reduce(
          (acc, b) => acc + (b && b.endTime && b.status !== 'REJECTED' ? (Number(b.duration) || 0) : 0),
          0
        );
        setPriorMonthBreakMins(Math.max(0, res.data.monthlyBreakMins - todayDone));
      }
      setBreakNowMs(Date.now());
      setBreakModal(false);
      setBreakReason('');
      setToast({ show: true, message: res.data.message || 'Break updated', type: 'success' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 3500);
    } catch (err) {
      const errMsg = err.response?.data?.message || 'Could not update break.';
      if (err.response?.data?.requireBreakReason) {
        setBreakModal(true);
        return;
      }
      if (err.response?.data?.outsideGeofence) {
        setBreakModal(false);
        Alert.alert('Outside Workplace Geo-Fence', errMsg);
        return;
      }
      if (breakModal) {
        Alert.alert('Break Request Failed', errMsg);
      } else {
        setToast({ show: true, message: errMsg, type: 'error' });
        setTimeout(() => setToast(prev => ({ ...prev, show: false })), 3500);
      }
    } finally {
      setPunchLoading(false);
    }
  };

  const handleSubmitBreakRequest = () => {
    const trimmed = breakReason.trim();
    if (trimmed.length < 3) {
      Alert.alert('Reason Required', 'Please enter a valid reason for taking a break (at least 3 characters).');
      return;
    }
    executeToggleBreak(trimmed, 'started');
  };

  const handleToggleBreak = async () => {
    const breaks = todayAttendance?.breaks || [];
    const activeBreak = breaks.find(
      (b) => b && !b.endTime && (b.startTime || b.requestedAt) && b.status !== 'REJECTED'
    );

    setPunchLoading(true);
    const verifiedCoords = await verifyBreakWorkplaceLocation(activeBreak ? 'ended' : 'started');
    setPunchLoading(false);
    if (!verifiedCoords) return;

    if (activeBreak) {
      Alert.alert(
        'End Break',
        'You are inside your workplace geo-fence area. Your break will stop immediately (no approval required) and your Reporting Manager will be notified. Continue?',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'End Break',
            onPress: () => executeToggleBreak('', 'ended'),
          },
        ]
      );
      return;
    }

    setBreakReason('');
    setBreakModal(true);
  };

  return (
    <View className="flex-1 bg-slate-50">
      <StatusBar barStyle="dark-content" />

      {/* Header */}
      <View className="pt-14 px-6 pb-5 bg-blue-600 border-b border-slate-100 flex-row justify-between items-center">
        <View className="flex-row items-center">
          {/* SIDEBAR BUTTON COMMENTED OUT
          <TouchableOpacity
            className="w-10 h-10 rounded-xl bg-slate-50 justify-center items-center border border-slate-100 mr-4"
            onPress={openSidebar}
          >
            <Menu size={20} color="#64748b" />
          </TouchableOpacity>
          */}
          <View>
            <Text className="text-2xl font-extrabold text-white tracking-tight">Attendance</Text>
            <Text className="text-white font-bold text-xs">Verify location to mark</Text>
          </View>
        </View>
        <TouchableOpacity
          onPress={onRefresh}
          className="w-10 h-10 rounded-xl bg-slate-50 justify-center items-center border border-slate-100"
        >
          <RotateCcw size={18} color="#64748b" />
        </TouchableOpacity>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 24, paddingBottom: 120 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#4f46e5']} />
        }
      >
        {/* Connection Error Banner with Instant Retry */}
        {apiError && (
          <View className="bg-rose-50 border border-rose-200 rounded-2xl p-4 mb-4 flex-row items-center justify-between shadow-sm">
            <View className="flex-1 mr-3">
              <Text className="text-xs font-extrabold text-rose-800">Connection Error</Text>
              <Text className="text-[11px] text-rose-600 font-semibold mt-0.5">{apiError}</Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                setApiError(null);
                getLocation();
                fetchUser();
                fetchOfficeSettings();
              }}
              className="bg-rose-600 px-3.5 py-2 rounded-xl flex-row items-center shadow-sm"
              activeOpacity={0.8}
            >
              <RotateCcw size={13} color="#ffffff" />
              <Text className="text-xs font-bold text-white ml-1.5">Retry</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Pending Offline Attendance Sync Banner */}
        {pendingOfflineEvents.length > 0 && (
          <View className="bg-amber-50 border border-amber-200 rounded-2xl p-4 mb-4 flex-row items-center justify-between shadow-sm">
            <View className="flex-1 mr-3">
              <Text className="text-xs font-extrabold text-amber-900">
                Offline Attendance Pending Sync ({pendingOfflineEvents.length})
              </Text>
              <Text className="text-[11px] text-amber-700 font-semibold mt-0.5">
                {pendingOfflineEvents
                  .map((e) => {
                    const lbl = e.eventType === 'PUNCH_OUT' ? 'Punch-Out' : 'Punch-In';
                    const tm = e.capturedAt
                      ? new Date(e.capturedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                      : '';
                    return `${lbl}${tm ? ` (${tm})` : ''}`;
                  })
                  .join(', ')}{' '}
                — original time saved, auto-syncs when online.
              </Text>
            </View>
            <TouchableOpacity
              disabled={syncingOffline}
              onPress={() => runOfflineAttendanceSync(true)}
              className="bg-amber-600 px-3.5 py-2 rounded-xl flex-row items-center shadow-sm"
              activeOpacity={0.8}
            >
              {syncingOffline ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <>
                  <RotateCcw size={13} color="#ffffff" />
                  <Text className="text-xs font-bold text-white ml-1.5">Sync</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        )}

        {/* Location Card */}
        <View className="bg-white rounded-3xl p-5 border border-slate-100 mb-5 shadow-sm">
          <View className="flex-row items-center">
            <View className="w-12 h-12 rounded-2xl bg-indigo-50 justify-center items-center">
              <MapPin size={22} color="#4f46e5" />
            </View>
            <View className="ml-4 flex-1">
              <Text className="text-[10px] font-bold text-slate-400 tracking-widest">YOUR LOCATION</Text>
              {locationLoading && !location ? (
                <View className="flex-row items-center mt-1">
                  <ActivityIndicator size="small" color="#4f46e5" />
                  <Text className="text-xs font-bold text-indigo-600 ml-2">Detecting location...</Text>
                </View>
              ) : location ? (
                <>
                  <Text className="text-sm font-bold text-slate-800 mt-0.5">{location.address || 'Detecting address...'}</Text>
                  <View className="flex-row items-center mt-1">
                    {workplaceEval?.inside ? (
                      <>
                        <CheckCircle size={12} color="#10b981" />
                        <Text className="text-xs font-bold text-emerald-600 ml-1">
                          In Office Range{workplaceEval.workplace?.name ? ` · ${workplaceEval.workplace.name}` : ''}
                        </Text>
                      </>
                    ) : workplaceEval ? (
                      <>
                        <X size={12} color="#f43f5e" />
                        <Text className="text-xs font-bold text-rose-500 ml-1">Outside Office · {Math.max(1, Math.round(workplaceEval.distance - workplaceEval.radius))}m away</Text>
                      </>
                    ) : (
                      <>
                        <CheckCircle size={12} color={alreadyPunchedIn ? '#10b981' : '#64748b'} />
                        <Text className={`text-xs font-bold ml-1 ${alreadyPunchedIn ? 'text-emerald-600' : 'text-slate-500'}`}>Location Detected</Text>
                      </>
                    )}
                  </View>
                  {/* Subtle Outstation Indicator (shown ONLY when approved Outstation session is ACTIVE) */}
                  {outstationState?.isOutstationActive && (
                    <View className="mt-2.5 pt-2 border-t border-slate-100 flex-row items-center justify-between">
                      <View className="flex-row items-center flex-1 mr-5">
                        <View className="w-1.5 h-1.5 rounded-full bg-purple-600 mr-1.5" />
                        <Text className="text-[11px] font-bold text-purple-800">Outstation Duty</Text>
                        <Text className="text-[10px] text-slate-400 font-medium ml-1" numberOfLines={1}>
                          · {outstationState?.activeSession?.maxDistanceKm || todayAttendance?.outstationDistanceKm || Math.round(distance / 1000)} km from office
                        </Text>
                      </View>
                    </View>
                  )}
                </>
              ) : (
                <View className="mt-1">
                  <Text className="text-sm font-bold text-rose-500">Location not detected</Text>
                  <TouchableOpacity
                    onPress={getLocation}
                    className="mt-1.5 bg-indigo-50 border border-indigo-200 rounded-xl px-2.5 py-1 flex-row items-center self-start"
                    activeOpacity={0.8}
                  >
                    <RotateCcw size={11} color="#4f46e5" />
                    <Text className="text-[11px] font-bold text-indigo-600 ml-1">Retry GPS Fix</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
            <View className="flex-row items-center gap-2">
              <TouchableOpacity onPress={getLocation} className="p-2 bg-indigo-50 rounded-xl">
                <RotateCcw size={16} color="#4f46e5" />
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* Selfie Section - only if punch action is pending */}
        {!alreadyPunchedOut && selfie && (() => {
          const selfieUri = selfie?.uri || (selfie?.base64 ? (selfie.base64.startsWith('data:') ? selfie.base64 : `data:image/jpeg;base64,${selfie.base64}`) : (typeof selfie === 'string' ? selfie : null));
          return (
            <View className="mb-5 items-center">
              <View className={`w-48 h-48 rounded-3xl bg-slate-100 border-2 overflow-hidden shadow-sm relative ${alreadyPunchedIn ? 'border-emerald-500' : 'border-slate-400'}`}>
                {selfieUri ? (
                  <Image
                    source={{ uri: selfieUri }}
                    style={{ width: '100%', height: '100%' }}
                    resizeMode="cover"
                    onError={(e) => {
                      console.warn('[AttendanceScreen] Selfie preview render error:', e.nativeEvent?.error);
                    }}
                  />
                ) : null}

                {/* Top Left Eye (Preview) & Top Right Reopen Liveness Camera */}
                <TouchableOpacity
                  onPress={() => setPreviewImage(selfieUri)}
                  className="absolute top-2.5 left-2.5 w-8 h-8 rounded-full bg-black/60 justify-center items-center shadow-sm"
                  activeOpacity={0.7}
                >
                  <Eye size={16} color="white" />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={takeSelfie}
                  disabled={punchLoading || livenessBusy}
                  className="absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-indigo-600 justify-center items-center shadow-sm"
                  activeOpacity={0.7}
                >
                  <RotateCcw size={15} color="white" />
                </TouchableOpacity>
              </View>

              <View className="flex-row items-center mt-2.5 gap-2">
                <View className={`flex-row items-center px-3 py-1.5 rounded-full border ${alreadyPunchedIn ? 'bg-emerald-50 border-emerald-200' : 'bg-slate-100 border-slate-300'}`}>
                  <CheckCircle size={13} color={alreadyPunchedIn ? '#059669' : '#64748b'} />
                  <Text className={`text-[11px] font-extrabold ml-1.5 ${alreadyPunchedIn ? 'text-emerald-700' : 'text-slate-600'}`}>Liveness Verified ✓</Text>
                </View>
                <TouchableOpacity
                  onPress={takeSelfie}
                  disabled={punchLoading || livenessBusy}
                  className="flex-row items-center bg-indigo-50 border border-indigo-200 px-3 py-1.5 rounded-full"
                  activeOpacity={0.8}
                >
                  <RotateCcw size={12} color="#4f46e5" />
                  <Text className="text-[11px] font-extrabold text-indigo-600 ml-1.5">Reopen Camera</Text>
                </TouchableOpacity>
              </View>
            </View>
          );
        })()}

        {/* Background Location Disclosure Notice (shown if background location is revoked while punched in) */}
        {Platform.OS === 'android' && user?.trackingEnabled !== false && !hasBackgroundPermission && alreadyPunchedIn && !alreadyPunchedOut && (
          <View className="bg-amber-50 border border-amber-200 rounded-2xl p-4 mb-4 flex-row items-center justify-between">
            <View className="flex-1 mr-3">
              <View className="flex-row items-center mb-1">
                <ShieldAlert size={16} color="#d97706" />
                <Text className="text-amber-800 font-bold text-xs ml-1.5 tracking-wide">
                  Background Location Disclosure
                </Text>
              </View>
              <Text className="text-amber-700 text-xs">
                Gatimaan collects location data in the background for live field route tracking while punched in, even when the app is closed or not in use.
              </Text>
            </View>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={async () => {
                try {
                  let fg = await Location.getForegroundPermissionsAsync();
                  if (fg?.status !== 'granted') {
                    Alert.alert(
                      'Location Access Disclosure',
                      'Gatimaan requires foreground location access first to verify your attendance punch-in/out location.',
                      [
                        { text: 'Not Now', style: 'cancel' },
                        {
                          text: 'Continue',
                          onPress: async () => {
                            const reqFg = await Location.requestForegroundPermissionsAsync();
                            if (reqFg?.status === 'granted') {
                              getLocation(true);
                            } else {
                              Alert.alert(
                                'Location Permission Required',
                                'Please enable Location permission in App Settings to continue.',
                                [
                                  { text: 'Cancel', style: 'cancel' },
                                  { text: 'Open Settings', onPress: () => Linking.openSettings() },
                                ]
                              );
                            }
                          },
                        },
                      ]
                    );
                    return;
                  }
                  Alert.alert(
                    'Background Location Disclosure',
                    'Gatimaan collects location data in the background to enable live field route tracking and attendance geofence compliance while you are punched in, even when the app is closed or not in use.',
                    [
                      { text: 'Not Now', style: 'cancel' },
                      {
                        text: 'Continue',
                        onPress: async () => {
                          const reqBg = await Location.requestBackgroundPermissionsAsync();
                          if (reqBg?.status === 'granted') {
                            setHasBackgroundPermission(true);
                          } else {
                            Alert.alert(
                              'Background Location Permission',
                              'Select "Allow all the time" in App Settings to enable background route tracking while on duty.',
                              [
                                { text: 'Cancel', style: 'cancel' },
                                { text: 'Open Settings', onPress: () => Linking.openSettings() },
                              ]
                            );
                          }
                        },
                      },
                    ]
                  );
                } catch (_) { }
              }}
              className="bg-amber-600 px-3 py-2 rounded-xl"
            >
              <Text className="text-white font-bold text-xs">Allow</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Action Button */}
        {(() => {
          const activeShiftStatus = (backendShiftStatus && !backendShiftStatus.allowed) ? backendShiftStatus : getShiftStatus();
          // Shift being 'Upcoming' should not block employee from punching in early on a new day
          const isShiftBlocked = activeShiftStatus && !activeShiftStatus.allowed && activeShiftStatus.status !== 'Upcoming';
          if (alreadyPunchedOut || isShiftBlocked) {
            return (
              <View className="rounded-3xl p-8 items-center border bg-slate-100 border-slate-200">
                <View className="w-16 h-16 rounded-full justify-center items-center mb-4 bg-emerald-100">
                  <CheckCircle size={32} color="#10b981" />
                </View>
                <Text className="font-extrabold text-lg text-slate-800">
                  {alreadyPunchedOut ? 'Attendance Complete' : activeShiftStatus.message}
                </Text>
                <Text className="text-slate-500 font-bold text-sm mt-1 text-center">
                  {alreadyPunchedOut
                    ? 'You have finished your shift for today.'
                    : (activeShiftStatus.detail || 'Attendance is currently unavailable.')}
                </Text>
              </View>
            );
          }

          // Hide Punch In button until "Allow all the time" background location is enabled for tracked employees
          if (!alreadyPunchedIn && Platform.OS === 'android' && user?.trackingEnabled !== false && hasBackgroundPermission !== true) {
            return (
              <View className="rounded-3xl p-6 items-center border bg-amber-50/70 border-amber-200">
                <View className="w-14 h-14 rounded-2xl justify-center items-center mb-3 bg-amber-100">
                  <ShieldAlert size={28} color="#d97706" />
                </View>
                <Text className="font-extrabold text-base text-slate-800 text-center">
                  Enable "Allow all the time" Location
                </Text>
                <Text className="text-slate-600 font-semibold text-xs mt-1.5 text-center leading-relaxed">
                  Punch In becomes available once Location permission is set to "Allow all the time" for active duty route tracking.
                </Text>
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={async () => {
                    try {
                      let fg = await Location.getForegroundPermissionsAsync();
                      if (fg?.status !== 'granted') {
                        Alert.alert(
                          'Location Access Disclosure',
                          'Gatimaan requires foreground location access first to verify your attendance punch-in/out location.',
                          [
                            { text: 'Not Now', style: 'cancel' },
                            {
                              text: 'Continue',
                              onPress: async () => {
                                const reqFg = await Location.requestForegroundPermissionsAsync();
                                if (reqFg?.status === 'granted') {
                                  getLocation(true);
                                } else {
                                  Alert.alert(
                                    'Location Permission Required',
                                    'Please enable Location permission in App Settings to continue.',
                                    [
                                      { text: 'Cancel', style: 'cancel' },
                                      { text: 'Open Settings', onPress: () => Linking.openSettings() },
                                    ]
                                  );
                                }
                              },
                            },
                          ]
                        );
                        return;
                      }
                      Alert.alert(
                        'Background Location Disclosure',
                        'Gatimaan collects location data in the background to enable live field route tracking and attendance geofence compliance while you are punched in, even when the app is closed or not in use.',
                        [
                          { text: 'Not Now', style: 'cancel' },
                          {
                            text: 'Continue',
                            onPress: async () => {
                              const reqBg = await Location.requestBackgroundPermissionsAsync();
                              if (reqBg?.status === 'granted') {
                                setHasBackgroundPermission(true);
                              } else {
                                Alert.alert(
                                  'Background Location Permission',
                                  'Select "Allow all the time" in App Settings to unlock Punch In.',
                                  [
                                    { text: 'Cancel', style: 'cancel' },
                                    { text: 'Open Settings', onPress: () => Linking.openSettings() },
                                  ]
                                );
                              }
                            },
                          },
                        ]
                      );
                    } catch (_) { }
                  }}
                  className="mt-4 w-full bg-amber-600 rounded-2xl py-3.5 px-5 flex-row justify-center items-center shadow-sm"
                >
                  <Text className="text-white font-bold text-sm">Enable Background Location</Text>
                  <ChevronRight size={18} color="white" className="ml-1.5" />
                </TouchableOpacity>
              </View>
            );
          }

          return (
            <TouchableOpacity
              className={`h-18 rounded-2xl justify-center items-center shadow-lg ${alreadyPunchedIn
                ? 'bg-rose-500 shadow-rose-200'
                : 'bg-indigo-600 shadow-indigo-200'
                }`}
              style={{ height: 64 }}
              onPress={async () => {
                if (!selfie) {
                  takeSelfie();
                } else {
                  if (alreadyPunchedIn) {
                    handlePunchOut();
                  } else {
                    handlePunchIn(false);
                  }
                }
              }}
              disabled={punchLoading || livenessBusy}
              activeOpacity={0.85}
            >
              {punchLoading || livenessBusy ? (
                <View className="flex-row items-center justify-center">
                  <ActivityIndicator color="white" className="mr-2" />
                  <Text className="text-white font-bold text-base">
                    {livenessBusy
                      ? 'Opening Live Check...'
                      : punchLoadingMessage || (alreadyPunchedIn ? 'Verifying & Punching out...' : 'Verifying & Punching in...')}
                  </Text>
                </View>
              ) : (
                <View className="flex-row items-center">
                  <Text className="text-white font-bold text-lg">
                    {alreadyPunchedIn ? (selfie ? 'Save & Punch Out' : 'Punch Out Now') : (selfie ? 'Save & Punch In' : 'Punch In Now')}
                  </Text>
                  <ChevronRight size={20} color="white" className="ml-2" />
                </View>
              )}
            </TouchableOpacity>
          );
        })()}

        {/* Recent Attendance / Today's Record Card (Shown below action button after punch-in) */}
        {alreadyPunchedIn && todayAttendance && (() => {
          const punchInSelfieUri = getSelfieUri(todayAttendance.punchIn?.selfie) || getSelfieUri(todayAttendance.selfie) || getSelfieUri(user?.profileImage);
          const punchOutSelfieUri = getSelfieUri(todayAttendance.punchOut?.selfie) || getSelfieUri(user?.profileImage);
          const punchInAddress = todayAttendance.punchIn?.location?.address ||
            (todayAttendance.punchIn?.location?.latitude ? `${todayAttendance.punchIn.location.latitude.toFixed(6)}, ${todayAttendance.punchIn.location.longitude.toFixed(6)}` : 'Location verified');
          const punchOutAddress = todayAttendance.punchOut?.location?.address ||
            (todayAttendance.punchOut?.location?.latitude ? `${todayAttendance.punchOut.location.latitude.toFixed(6)}, ${todayAttendance.punchOut.location.longitude.toFixed(6)}` : 'Location verified');

          const breaks = Array.isArray(todayAttendance.breaks) ? todayAttendance.breaks : [];
          const activeBreak = !alreadyPunchedOut
            ? breaks.find((b) => b && !b.endTime && (b.startTime || b.requestedAt) && b.status !== 'REJECTED')
            : null;
          const validBreakCount = breaks.filter((b) => b && b.status !== 'REJECTED').length;
          const completedBreakMins = breaks.reduce(
            (acc, b) => acc + (b && b.endTime && b.status !== 'REJECTED' ? (Number(b.duration) || 0) : 0),
            0
          );
          const activeStartMs = activeBreak
            ? new Date(activeBreak.startTime || activeBreak.requestedAt).getTime()
            : null;
          const activeElapsedSec = activeStartMs && !isNaN(activeStartMs)
            ? Math.max(0, Math.floor((breakNowMs - activeStartMs) / 1000))
            : 0;
          const liveTotalBreakSec = completedBreakMins * 60 + activeElapsedSec;
          const totalTodayBreakMins = Math.floor(liveTotalBreakSec / 60);
          const exceededOneHour = liveTotalBreakSec > 3600;
          const displayStatus = exceededOneHour ? 'Half Day' : todayAttendance.status;
          const fmtTimer = (sec) => {
            const h = Math.floor(sec / 3600);
            const m = Math.floor((sec % 3600) / 60);
            const s = sec % 60;
            const mm = String(m).padStart(2, '0');
            const ss = String(s).padStart(2, '0');
            return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
          };

          return (
            <View className="bg-white w-full rounded-3xl p-5 border border-slate-100 mt-5 shadow-sm">
              <View className="flex-row justify-between items-center mb-3">
                <Text className="text-[10px] font-bold text-slate-400 tracking-widest">RECENT ATTENDANCE</Text>
                {displayStatus && (
                  <View className={`px-2 py-0.5 rounded-md ${displayStatus === 'Late' ? 'bg-amber-50' : displayStatus === 'Half Day' ? 'bg-orange-50' : 'bg-emerald-50'}`}>
                    <Text className={`text-[8px] font-bold ${displayStatus === 'Late' ? 'text-amber-600' : displayStatus === 'Half Day' ? 'text-orange-600' : 'text-emerald-600'}`}>{displayStatus}</Text>
                  </View>
                )}
              </View>

              {/* Time Metrics Grid */}
              <View className="flex-row justify-between items-center py-2 border-t border-slate-50">
                <View className="items-start flex-1">
                  <Text className="text-[8px] font-bold text-slate-400">In</Text>
                  <Text className="text-sm font-bold text-slate-800">{todayAttendance.punchIn?.time ? new Date(todayAttendance.punchIn.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--:--'}</Text>
                </View>
                <View className="items-center flex-1">
                  <Text className="text-[8px] font-bold text-slate-400">Worked</Text>
                  <Text className="text-sm font-bold text-slate-800">
                    {formatWorkingHours(
                      todayAttendance.punchOut?.time
                        ? todayAttendance.workingHours
                        : Math.max(0, (breakNowMs - new Date(todayAttendance.punchIn?.time).getTime() - liveTotalBreakSec * 1000) / 3600000)
                    )}
                  </Text>
                </View>
                <View className="items-center flex-1">
                  <View className="flex-row items-center">
                    <Text className="text-[8px] font-bold text-slate-400">Break</Text>
                    <View className="ml-1 px-1 bg-amber-50 rounded">
                      <Text className="text-[6px] font-bold text-amber-600">{validBreakCount}</Text>
                    </View>
                  </View>
                  <Text className={`text-sm font-bold ${exceededOneHour ? 'text-rose-600' : activeBreak ? 'text-emerald-600' : 'text-amber-600'}`}>
                    {activeBreak
                      ? fmtTimer(liveTotalBreakSec)
                      : `${Math.floor(completedBreakMins / 60)}h ${completedBreakMins % 60}m`}
                  </Text>
                </View>
                <View className="items-end flex-1">
                  <Text className="text-[8px] font-bold text-slate-400">Out</Text>
                  <Text className="text-sm font-bold text-slate-800">{todayAttendance.punchOut?.time ? new Date(todayAttendance.punchOut.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--:--'}</Text>
                </View>
              </View>

              {/* Punch In Details: Selfie + Full Untruncated Location */}
              <View className="mt-3 pt-3 border-t border-slate-100 bg-slate-50/70 p-3 rounded-2xl">
                <View className="flex-row items-center justify-between mb-2">
                  <View className="flex-row items-center">
                    <View className="w-2 h-2 rounded-full bg-emerald-500 mr-2" />
                    <Text className="text-[10px] font-extrabold text-slate-700 tracking-wide">PUNCH IN DETAILS</Text>
                  </View>
                </View>

                <View className="flex-row items-start">
                  {punchInSelfieUri ? (
                    <TouchableOpacity
                      onPress={() => setPreviewImage(punchInSelfieUri)}
                      activeOpacity={0.8}
                      className="w-16 h-16 rounded-xl overflow-hidden bg-slate-200 border border-slate-200 mr-3 relative shadow-sm"
                    >
                      <Image
                        source={{ uri: punchInSelfieUri }}
                        style={{ width: '100%', height: '100%' }}
                        resizeMode="cover"
                      />
                      <View className="absolute bottom-1 right-1 w-5 h-5 rounded-full bg-black/60 justify-center items-center">
                        <Eye size={10} color="white" />
                      </View>
                    </TouchableOpacity>
                  ) : (
                    <View className="w-16 h-16 rounded-xl bg-slate-200/80 border border-slate-300 mr-3 justify-center items-center">
                      <Camera size={20} color="#64748b" />
                      <Text className="text-[8px] font-bold text-slate-500 mt-0.5">Selfie</Text>
                    </View>
                  )}

                  <View className="flex-1 justify-center">
                    <View className="flex-row items-start">
                      <MapPin size={13} color="#4f46e5" style={{ marginTop: 2, marginRight: 4 }} />
                      <Text className="text-sm font-semibold text-slate-700 leading-snug flex-1 flex-wrap">
                        {punchInAddress}
                      </Text>
                    </View>
                  </View>
                </View>
              </View>

              {/* Punch Out Details: Selfie + Full Untruncated Location (if punched out) */}
              {todayAttendance.punchOut?.time && (
                <View className="mt-2.5 bg-rose-50/50 p-3 rounded-2xl border border-rose-100/60">
                  <View className="flex-row items-center justify-between mb-2">
                    <View className="flex-row items-center">
                      <View className="w-2 h-2 rounded-full bg-rose-500 mr-2" />
                      <Text className="text-[10px] font-extrabold text-slate-700 tracking-wide">PUNCH OUT DETAILS</Text>
                    </View>
                  </View>

                  <View className="flex-row items-start">
                    {punchOutSelfieUri ? (
                      <TouchableOpacity
                        onPress={() => setPreviewImage(punchOutSelfieUri)}
                        activeOpacity={0.8}
                        className="w-16 h-16 rounded-xl overflow-hidden bg-slate-200 border border-slate-200 mr-3 relative shadow-sm"
                      >
                        <Image
                          source={{ uri: punchOutSelfieUri }}
                          style={{ width: '100%', height: '100%' }}
                          resizeMode="cover"
                        />
                        <View className="absolute bottom-1 right-1 w-5 h-5 rounded-full bg-black/60 justify-center items-center">
                          <Eye size={10} color="white" />
                        </View>
                      </TouchableOpacity>
                    ) : (
                      <View className="w-16 h-16 rounded-xl bg-rose-100/80 border border-rose-200 mr-3 justify-center items-center">
                        <Camera size={20} color="#e11d48" />
                        <Text className="text-[8px] font-bold text-rose-500 mt-0.5">Selfie</Text>
                      </View>
                    )}

                    <View className="flex-1 justify-center">
                      <View className="flex-row items-start">
                        <MapPin size={13} color="#e11d48" style={{ marginTop: 2, marginRight: 4 }} />
                        <Text className="text-sm font-semibold text-slate-700 leading-snug flex-1 flex-wrap">
                          {punchOutAddress}
                        </Text>
                      </View>
                    </View>
                  </View>
                </View>
              )}

              {!alreadyPunchedOut && (
                <View className="mt-4">
                  <TouchableOpacity
                    onPress={handleToggleBreak}
                    disabled={punchLoading}
                    activeOpacity={0.8}
                    className={`h-14 rounded-2xl flex-row justify-center items-center border ${
                      activeBreak
                        ? (exceededOneHour ? 'bg-rose-50 border-rose-200' : 'bg-emerald-50 border-emerald-200')
                        : 'bg-amber-50 border-amber-200'
                    }`}
                  >
                    {activeBreak ? (
                      <>
                        <PlayCircle size={20} color={exceededOneHour ? '#e11d48' : '#10b981'} />
                        <Text className={`ml-3 font-bold ${exceededOneHour ? 'text-rose-600' : 'text-emerald-600'}`}>
                          END BREAK SESSION • {fmtTimer(activeElapsedSec)}
                        </Text>
                      </>
                    ) : (
                      <>
                        <Coffee size={20} color="#f59e0b" />
                        <Text className="ml-3 font-bold text-amber-600">START / REQUEST BREAK</Text>
                      </>
                    )}
                  </TouchableOpacity>
                  {activeBreak && activeBreak.status === 'PENDING' && (
                    <View className="flex-row items-center justify-center mt-1.5">
                      <Clock size={12} color="#4f46e5" />
                      <Text className="text-[11px] font-semibold text-indigo-600 ml-1">
                        Timer running • Manager approval pending (you can end anytime inside workplace)
                      </Text>
                    </View>
                  )}
                  {exceededOneHour && (
                    <Text className="text-[11px] font-bold text-rose-600 text-center mt-1">
                      Break exceeded 1 hr — today&apos;s attendance status is marked Half Day.
                    </Text>
                  )}
                  {workplaceEval && !workplaceEval.inside && (
                    <Text className="text-[11px] font-bold text-rose-500 text-center mt-1.5">
                      Outside workplace geo-fence ({Math.max(1, Math.round(workplaceEval.distance - workplaceEval.radius))}m away) — breaks can only {activeBreak ? 'end' : 'start'} inside workplace
                    </Text>
                  )}
                  {(() => {
                    const dailyLimitSec = 60 * 60;
                    const monthlyLimitSec = 120 * 60;
                    const dailyRemainingSec = Math.max(0, dailyLimitSec - liveTotalBreakSec);
                    const dailyOverSec = Math.max(0, liveTotalBreakSec - dailyLimitSec);
                    const liveMonthlyBreakSec = priorMonthBreakMins * 60 + liveTotalBreakSec;
                    const monthlyRemainingSec = Math.max(0, monthlyLimitSec - liveMonthlyBreakSec);
                    const monthlyOverSec = Math.max(0, liveMonthlyBreakSec - monthlyLimitSec);
                    const fmtMinsOrTimer = (sec, isLive) => (
                      isLive ? fmtTimer(sec) : `${Math.floor(sec / 60)} min`
                    );
                    return (
                      <View className="mt-2.5 bg-slate-50 border border-slate-200/80 rounded-2xl p-3">
                        <View className="flex-row justify-between items-center pb-2 border-b border-slate-200/70">
                          <View>
                            <Text className="text-[10px] font-bold text-slate-400">TODAY&apos;S BREAK (60 min)</Text>
                            <Text className="text-xs font-extrabold text-slate-700 mt-0.5">
                              Used: {fmtMinsOrTimer(liveTotalBreakSec, Boolean(activeBreak))}
                            </Text>
                          </View>
                          <View className="items-end">
                            <Text className="text-[10px] font-bold text-slate-400">REMAINING TODAY</Text>
                            <Text className={`text-xs font-extrabold mt-0.5 ${dailyOverSec > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                              {dailyOverSec > 0
                                ? `0 min (Over by ${fmtMinsOrTimer(dailyOverSec, Boolean(activeBreak))})`
                                : `${fmtMinsOrTimer(dailyRemainingSec, Boolean(activeBreak))} left`}
                            </Text>
                          </View>
                        </View>
                        <View className="flex-row justify-between items-center pt-2">
                          <View>
                            <Text className="text-[10px] font-bold text-slate-400">MONTHLY BREAK (120 min)</Text>
                            <Text className="text-xs font-extrabold text-slate-700 mt-0.5">
                              Used: {fmtMinsOrTimer(liveMonthlyBreakSec, Boolean(activeBreak))}
                            </Text>
                          </View>
                          <View className="items-end">
                            <Text className="text-[10px] font-bold text-slate-400">REMAINING THIS MONTH</Text>
                            <Text className={`text-xs font-extrabold mt-0.5 ${monthlyOverSec > 0 ? 'text-rose-600' : 'text-indigo-600'}`}>
                              {monthlyOverSec > 0
                                ? `0 min (Over by ${fmtMinsOrTimer(monthlyOverSec, Boolean(activeBreak))})`
                                : `${fmtMinsOrTimer(monthlyRemainingSec, Boolean(activeBreak))} left`}
                            </Text>
                          </View>
                        </View>
                      </View>
                    );
                  })()}
                </View>
              )}
            </View>
          );
        })()}


      </ScrollView>

      {/* Expo Go / Cross-Platform On-Device Live Verification Camera Modal */}
      <LivenessCameraModal
        visible={webLivenessVisible}
        purpose={alreadyPunchedIn ? 'punchOut' : 'punchIn'}
        onComplete={(res) => {
          setWebLivenessVisible(false);
          setLivenessBusy(false);
          applyLivenessResult(res);
        }}
      />

      {/* Early Punch-Out Reason Modal (shown when punching out before shift end time) */}
      <Modal
        visible={earlyPunchOutModal}
        transparent
        animationType="fade"
        onRequestClose={() => !punchLoading && setEarlyPunchOutModal(false)}
      >
        <KeyboardAvoidingView
          style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 20 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={{ width: '100%', maxWidth: 420, backgroundColor: '#ffffff', borderRadius: 22, padding: 20 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: '#0f172a' }}>Early Punch-Out Request</Text>
              <TouchableOpacity
                disabled={punchLoading}
                onPress={() => setEarlyPunchOutModal(false)}
              >
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
            <Text style={{ fontSize: 12, color: '#64748b', lineHeight: 18, marginBottom: 12 }}>
              You are punching out before your shift end time{earlyShiftEndLabel ? ` (${earlyShiftEndLabel})` : ''}. Your request will be sent to your Reporting Manager — if approved, your attendance will be marked Present; if rejected, it will be marked Half Day.
            </Text>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 6 }}>
              Reason for Early Punch-Out *
            </Text>
            <TextInput
              value={earlyPunchOutReason}
              onChangeText={setEarlyPunchOutReason}
              placeholder="Enter reason for leaving early (required)"
              placeholderTextColor="#94a3b8"
              multiline
              maxLength={500}
              style={{
                borderWidth: 1,
                borderColor: '#cbd5e1',
                borderRadius: 12,
                padding: 12,
                minHeight: 84,
                fontSize: 13,
                color: '#0f172a',
                backgroundColor: '#f8fafc',
                textAlignVertical: 'top',
              }}
            />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <TouchableOpacity
                disabled={punchLoading}
                onPress={() => setEarlyPunchOutModal(false)}
                style={{ flex: 1, paddingVertical: 12, borderRadius: 12, backgroundColor: '#f1f5f9', alignItems: 'center' }}
              >
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#475569' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={punchLoading}
                onPress={handleSubmitEarlyPunchOut}
                style={{ flex: 1, paddingVertical: 12, borderRadius: 12, backgroundColor: '#ea580c', alignItems: 'center' }}
              >
                {punchLoading ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#ffffff' }}>Submit & Punch Out</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Break Start Request Modal (Workplace geofence + Reporting Manager approval) */}
      <Modal
        visible={breakModal}
        transparent
        animationType="fade"
        onRequestClose={() => !punchLoading && setBreakModal(false)}
      >
        <KeyboardAvoidingView
          style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 20 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={{ width: '100%', maxWidth: 420, backgroundColor: '#ffffff', borderRadius: 22, padding: 20 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: '#0f172a' }}>Request Break</Text>
              <TouchableOpacity disabled={punchLoading} onPress={() => setBreakModal(false)}>
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
            <Text style={{ fontSize: 12, color: '#64748b', lineHeight: 18, marginBottom: 12 }}>
              Breaks can only be started and stopped inside your workplace geo-fence. Your break timer starts immediately when you apply, and you can stop it without waiting for approval. Exceeding 1 hr/day marks Half Day (2 hrs/month free).
            </Text>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 6 }}>
              Reason for Break *
            </Text>
            <TextInput
              value={breakReason}
              onChangeText={setBreakReason}
              placeholder="Enter reason for emergency/office break (required)"
              placeholderTextColor="#94a3b8"
              multiline
              maxLength={500}
              style={{
                borderWidth: 1,
                borderColor: '#cbd5e1',
                borderRadius: 12,
                padding: 12,
                minHeight: 84,
                fontSize: 13,
                color: '#0f172a',
                backgroundColor: '#f8fafc',
                textAlignVertical: 'top',
              }}
            />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <TouchableOpacity
                disabled={punchLoading}
                onPress={() => setBreakModal(false)}
                style={{ flex: 1, paddingVertical: 12, borderRadius: 12, backgroundColor: '#f1f5f9', alignItems: 'center' }}
              >
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#475569' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={punchLoading}
                onPress={handleSubmitBreakRequest}
                style={{ flex: 1, paddingVertical: 12, borderRadius: 12, backgroundColor: '#d97706', alignItems: 'center' }}
              >
                {punchLoading ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#ffffff' }}>Send for Approval</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Unified Full-Screen Punch-In Overlay (seamless 'loading' -> 'success' transition with zero modal flicker) */}
      <Modal
        visible={punchInOverlay !== null}
        transparent={false}
        animationType="fade"
        statusBarTranslucent={true}
        onRequestClose={() => {}}
      >
        {punchInOverlay === 'loading' ? (
          <View style={{ flex: 1, backgroundColor: '#ffffff', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32 }}>
            <View style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: '#eef2ff', justifyContent: 'center', alignItems: 'center', marginBottom: 24 }}>
              <ActivityIndicator size="large" color="#4f46e5" />
            </View>
            <Text style={{ fontSize: 22, fontWeight: '800', color: '#0f172a', textAlign: 'center' }}>
              Punching In...
            </Text>
            <Text style={{ fontSize: 14, fontWeight: '600', color: '#64748b', textAlign: 'center', marginTop: 10, lineHeight: 21 }}>
              Please wait and do not close this screen until punch-in is complete.
            </Text>
          </View>
        ) : (
          <View style={{ flex: 1, backgroundColor: '#ffffff', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 28 }}>
            <View style={{ width: 168, height: 168, justifyContent: 'center', alignItems: 'center', marginBottom: 28 }}>
              <Animated.View
                style={{
                  position: 'absolute',
                  width: 112,
                  height: 112,
                  borderRadius: 56,
                  backgroundColor: '#22c55e',
                  opacity: successRingAnim.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0.35, 0.2, 0] }),
                  transform: [{ scale: successRingAnim.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1.75] }) }],
                }}
              />
              <Animated.View
                style={{
                  width: 112,
                  height: 112,
                  borderRadius: 56,
                  backgroundColor: '#16a34a',
                  justifyContent: 'center',
                  alignItems: 'center',
                  elevation: 10,
                  shadowColor: '#16a34a',
                  shadowOpacity: 0.35,
                  shadowRadius: 16,
                  shadowOffset: { width: 0, height: 8 },
                  transform: [{ scale: successScaleAnim }],
                }}
              >
                <Check size={58} color="#ffffff" strokeWidth={3.5} />
              </Animated.View>
            </View>

            <Animated.View
              style={{
                alignItems: 'center',
                opacity: successTextAnim,
                transform: [{ translateY: successTextAnim.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }],
              }}
            >
              <Text style={{ fontSize: 24, fontWeight: '800', color: '#0f172a', textAlign: 'center' }}>
                Logged in successfully
              </Text>
              <Text style={{ fontSize: 14, fontWeight: '600', color: '#64748b', textAlign: 'center', marginTop: 8 }}>
                {punchInSuccessTime ? `Punch-in recorded at ${punchInSuccessTime}` : 'Your attendance punch-in is saved'}
              </Text>
            </Animated.View>
          </View>
        )}
      </Modal>

      {/* Full Screen Image Preview Modal */}
      <Modal visible={!!previewImage} transparent={true} animationType="fade">
        <View className="flex-1 bg-black/90 justify-center items-center">
          <TouchableOpacity
            onPress={() => setPreviewImage(null)}
            className="absolute top-14 right-6 w-12 h-12 bg-white/10 rounded-2xl justify-center items-center border border-white/20"
          >
            <X size={24} color="white" />
          </TouchableOpacity>
          <Image
            source={{ uri: previewImage }}
            style={{ width: '100%', height: '70%', borderRadius: 24 }}
            resizeMode="contain"
          />
          <View className="absolute bottom-14 bg-white/10 px-6 py-3 rounded-2xl border border-white/20">
            <Text className="text-white font-bold text-sm">Selfie Verification Proof</Text>
          </View>
        </View>
      </Modal>

      {/* Bottom Toast Notification */}
      {toast.show && (
        <View className={`absolute bottom-20 left-6 right-6 p-4 rounded-2xl shadow-2xl flex-row items-center border ${toast.type === 'success'
          ? 'bg-emerald-500 border-emerald-400'
          : toast.type === 'neutral'
            ? 'bg-slate-600 border-slate-500'
          : toast.type === 'info'
            ? 'bg-indigo-600 border-indigo-500'
            : 'bg-rose-500 border-rose-400'
          }`}>
          {toast.type === 'info' && <ActivityIndicator color="white" size="small" style={{ marginRight: 8 }} />}
          <Text className="text-white font-bold text-sm text-center flex-1">{toast.message}</Text>
        </View>
      )}

      {/* Outstation Request Card / Pending Banner / Near-Workplace Close Popup */}
      <OutstationStatusOverlay
        outstationState={outstationState}
        coords={(location?.coords?.latitude ?? location?.latitude) != null && (location?.coords?.longitude ?? location?.longitude) != null
          ? { lat: location?.coords?.latitude ?? location?.latitude, lng: location?.coords?.longitude ?? location?.longitude }
          : null}
        showBanner={false}
        bannerStyle={{ marginHorizontal: 16, marginTop: 6, marginBottom: 6 }}
        onStateUpdated={(next) => {
          setOutstationState(next);
          if (!next?.isOutstationActive && todayAttendance?.isOutstation) {
            setTodayAttendance((prev) => (prev ? { ...prev, isOutstation: false, outstationDistanceKm: 0 } : prev));
          }
        }}
      />

      {/* HR Module Footer */}
      <HRModuleFooter navigation={navigation} currentScreen="attendance" />
    </View>
  );
};

export default AttendanceScreen;
