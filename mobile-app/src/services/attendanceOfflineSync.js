import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as FileSystem from 'expo-file-system/legacy';
import api from '../api/axios';
import {
  cleanupSyncedAttendanceEvents,
  getPendingAttendanceEvents,
  insertPendingAttendanceEvent,
  markAttendanceEventAttempt,
  markAttendanceEventSynced,
} from './database.service';

/**
 * Attendance-Only Offline Sync Service
 *
 * Queues Punch-In / Punch-Out actions locally in SQLite when the employee has no
 * internet or server connectivity, preserving the exact action timestamp (`capturedAt`)
 * and selfie file on disk so that when internet returns (even hours later on the same day),
 * the backend records the attendance at the original punch time.
 */

let isSyncingAttendance = false;

export const isOfflineOrServerUnavailableError = (err, timedOut = false) => {
  if (timedOut) return true;
  if (!err) return false;
  if (!err.response) return true;
  const status = err.response.status;
  return status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
};

export const isDeviceOnline = async () => {
  try {
    const state = await NetInfo.fetch();
    return Boolean(state?.isConnected && state?.isInternetReachable !== false);
  } catch (_) {
    return true;
  }
};

const persistOfflineSelfieFile = async (clientEventId, selfiePayload, selfieUri) => {
  try {
    const dir = FileSystem.documentDirectory || FileSystem.cacheDirectory;
    if (!dir) return selfieUri || '';
    const targetPath = `${dir}offline_attendance_${clientEventId}.jpg`;

    if (selfiePayload && typeof selfiePayload === 'string') {
      const cleanBase64 = selfiePayload.includes(',')
        ? selfiePayload.slice(selfiePayload.indexOf(',') + 1)
        : selfiePayload;
      await FileSystem.writeAsStringAsync(targetPath, cleanBase64, {
        encoding: FileSystem.EncodingType ? FileSystem.EncodingType.Base64 : 'base64',
      });
      return targetPath;
    }

    if (selfieUri && selfieUri.startsWith('file://')) {
      await FileSystem.copyAsync({ from: selfieUri, to: targetPath });
      return targetPath;
    }
  } catch (err) {
    console.warn('[AttendanceOfflineSync] Could not persist offline selfie file:', err?.message);
  }
  return selfieUri || '';
};

const readOfflineSelfiePayload = async (selfieFileUri) => {
  if (!selfieFileUri) return null;
  if (selfieFileUri.startsWith('data:image/')) return selfieFileUri;
  try {
    const b64 = await FileSystem.readAsStringAsync(selfieFileUri, {
      encoding: FileSystem.EncodingType ? FileSystem.EncodingType.Base64 : 'base64',
    });
    return b64 ? `data:image/jpeg;base64,${b64}` : null;
  } catch (err) {
    console.warn('[AttendanceOfflineSync] Could not read offline selfie file:', err?.message);
    return null;
  }
};

const removeOfflineSelfieFile = async (selfieFileUri) => {
  if (!selfieFileUri || !selfieFileUri.includes('offline_attendance_')) return;
  try {
    await FileSystem.deleteAsync(selfieFileUri, { idempotent: true });
  } catch (_) {}
};

export const queueOfflineAttendanceEvent = async ({
  eventType,
  userId,
  latitude,
  longitude,
  address,
  selfiePayload,
  selfieUri,
  earlyPunchOutReason = '',
  capturedAt = new Date().toISOString(),
}) => {
  let resolvedUserId = userId;
  if (!resolvedUserId) {
    try {
      resolvedUserId = (await AsyncStorage.getItem('userId')) || '';
    } catch (_) {
      resolvedUserId = '';
    }
  }

  const clientEventId = `att_${eventType}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const selfieFileUri = await persistOfflineSelfieFile(clientEventId, selfiePayload, selfieUri);

  const evt = {
    clientEventId,
    userId: String(resolvedUserId || ''),
    eventType,
    latitude,
    longitude,
    address: address || '',
    selfieFileUri,
    earlyPunchOutReason: earlyPunchOutReason || '',
    capturedAt,
  };

  await insertPendingAttendanceEvent(evt);
  return evt;
};

export const loadPendingOfflineAttendance = async (userId = null) => {
  let uid = userId;
  if (!uid) {
    try {
      uid = await AsyncStorage.getItem('userId');
    } catch (_) {
      uid = null;
    }
  }
  return await getPendingAttendanceEvents(uid);
};

export const syncPendingAttendanceEvents = async ({ userId = null, onSynced } = {}) => {
  if (isSyncingAttendance) return { synced: 0, remaining: 0, skipped: true };

  const online = await isDeviceOnline();
  if (!online) {
    const pending = await loadPendingOfflineAttendance(userId);
    return { synced: 0, remaining: pending.length, offline: true };
  }

  isSyncingAttendance = true;
  let syncedCount = 0;

  try {
    const pendingRows = await loadPendingOfflineAttendance(userId);
    if (!pendingRows || pendingRows.length === 0) {
      return { synced: 0, remaining: 0 };
    }

    for (const row of pendingRows) {
      const endpoint = row.eventType === 'PUNCH_OUT' ? '/attendance/punch-out' : '/attendance/punch-in';
      const selfieData = await readOfflineSelfiePayload(row.selfieFileUri);

      const payload = {
        latitude: row.latitude,
        longitude: row.longitude,
        address: row.address,
        selfie: selfieData || 'skipped',
        clientEventId: row.clientEventId,
        offlineCapturedAt: row.capturedAt,
        isOfflineSync: true,
      };
      if (row.eventType === 'PUNCH_OUT' && row.earlyPunchOutReason) {
        payload.earlyPunchOutReason = row.earlyPunchOutReason;
      }

      try {
        const res = await api.post(endpoint, payload, { timeout: 60000 });
        const savedDoc = res.data?.data;
        const confirmed = Boolean(
          res.data?.success &&
          savedDoc?._id &&
          (row.eventType === 'PUNCH_OUT' ? savedDoc?.punchOut?.time : savedDoc?.punchIn?.time)
        );

        if (confirmed || res.data?.alreadySynced) {
          await markAttendanceEventSynced(row.clientEventId);
          await removeOfflineSelfieFile(row.selfieFileUri);
          syncedCount += 1;
          if (typeof onSynced === 'function') {
            onSynced({ event: row, attendance: savedDoc || null });
          }
        } else {
          await markAttendanceEventAttempt(row.clientEventId, 'Unconfirmed server response', false);
        }
      } catch (err) {
        const status = err?.response?.status;
        const msg = String(err?.response?.data?.message || err?.message || '');

        // Treat duplicate-session errors as already recorded on server so queue drains cleanly
        if (
          status === 400 &&
          (msg.toLowerCase().includes('already have an active session') ||
            msg.toLowerCase().includes('already completed your attendance'))
        ) {
          await markAttendanceEventSynced(row.clientEventId);
          await removeOfflineSelfieFile(row.selfieFileUri);
          syncedCount += 1;
          if (typeof onSynced === 'function') {
            onSynced({ event: row, attendance: null });
          }
          continue;
        }

        if (status === 401) {
          // Session expired; stop loop without discarding queue
          break;
        }

        const isPermanent = Boolean(status && status >= 400 && status < 500 && status !== 408 && status !== 429);
        await markAttendanceEventAttempt(row.clientEventId, msg, isPermanent);
        if (!isPermanent) {
          // Network dropped mid-sync; preserve chronological order for next reconnect
          break;
        }
      }
    }

    if (syncedCount > 0) {
      await cleanupSyncedAttendanceEvents();
    }

    const remainingRows = await loadPendingOfflineAttendance(userId);
    return { synced: syncedCount, remaining: remainingRows.length };
  } finally {
    isSyncingAttendance = false;
  }
};

export const subscribeAttendanceOfflineSync = ({ userId = null, onSynced } = {}) => {
  const unsubscribe = NetInfo.addEventListener((state) => {
    if (state?.isConnected && state?.isInternetReachable !== false) {
      syncPendingAttendanceEvents({ userId, onSynced }).catch(() => {});
    }
  });
  return unsubscribe;
};
