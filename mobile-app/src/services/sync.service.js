import AsyncStorage from '@react-native-async-storage/async-storage';
import api from '../api/axios';
import socket from '../socket';
import { cleanupSyncedPoints, getPendingCount, getPendingPoints, markPointsFailed, markPointsSynced } from './database.service';

/**
 * Enterprise Sync Service
 * Single responsibility: Upload pending SQLite records to the server
 * Handles batching, retries, and duplicate prevention
 */

const MAX_BATCH_SIZE = 20;
const MAX_RETRIES = 5;
// Upload batches at most every 15s (points are still captured every 5s locally).
// Well inside the server watchdog's 90s GPS-delay threshold; heartbeat runs every 30s.
const MIN_SYNC_INTERVAL = 15000;

let isSyncing = false;
let syncTimer = null;
let retryCount = 0;
let lastSyncTime = 0;

/**
 * Start the background sync loop
 * Runs every 5 seconds when there are pending points
 */
export const startSyncLoop = () => {
  if (syncTimer) return;

  syncTimer = setInterval(async () => {
    await syncPendingPoints();
  }, 5000);

  console.log('[SyncService] Background sync loop started');
};

/**
 * Stop the background sync loop
 */
export const stopSyncLoop = () => {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
  console.log('[SyncService] Background sync loop stopped');
};

/**
 * Sync pending points from SQLite to the server
 * Uses Socket.IO with acknowledgment, falls back to REST API
 * @param {boolean} force - Legacy flag from the background task. Still batched to
 *   MIN_SYNC_INTERVAL (the background task fires every ~5s, so it hits the window).
 * @param {boolean} immediate - Skip the batching window (first point, backlog drain, punch-out)
 */
export const syncPendingPoints = async (force = false, immediate = false) => {
  // Prevent concurrent syncs
  if (isSyncing) return;

  // Batch window: one upload per MIN_SYNC_INTERVAL unless explicitly immediate
  const now = Date.now();
  if (!immediate && now - lastSyncTime < MIN_SYNC_INTERVAL) return;

  try {
    isSyncing = true;

    // Get pending points from SQLite
    const pendingPoints = await getPendingPoints(MAX_BATCH_SIZE);
    if (pendingPoints.length === 0) {
      retryCount = 0;
      // Periodic cleanup of old synced records
      await cleanupSyncedPoints(24);
      return;
    }

    // Only advance the batch window when we actually have points to upload
    lastSyncTime = now;

    let userId = await AsyncStorage.getItem('userId');
    if (!userId) {
      const userStr = await AsyncStorage.getItem('user');
      if (userStr) {
        try {
          const user = JSON.parse(userStr);
          userId = user._id || user.id;
          if (userId) {
            await AsyncStorage.setItem('userId', userId);
          }
        } catch (e) { }
      }
    }

    if (!userId) {
      console.warn('[SyncService] No userId found, skipping sync');
      return;
    }

    // Convert SQLite rows to batch format expected by the server.
    // Sort by timestamp ascending so offline-flush interleaving never
    // corrupts the drawn route on the server side.
    const batch = pendingPoints
      .map(row => {
        return {
          latitude: row.latitude,
          longitude: row.longitude,
          speed: row.speed,
          heading: row.heading,
          accuracy: row.accuracy,
          altitude: row.altitude,
          battery: row.battery,
          tripId: row.tripId,
          deviceId: row.deviceId,
          timestamp: row.timestamp,
          isMock: row.isMock === 1,
          isOffline: row.isOffline === 1
        };
      })
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const pointIds = pendingPoints.map(row => row.id);

    console.log(`[SyncService] Uploading batch of ${batch.length} points...`);

    let success = false;

    // Try Socket.IO first (faster, real-time)
    if (socket && socket.connected) {
      success = await syncViaSocket(userId, batch);
    }

    // Fallback to REST API
    if (!success) {
      success = await syncViaREST(userId, batch);
    }

    if (success) {
      // Mark points as synced in SQLite
      await markPointsSynced(pointIds);
      retryCount = 0;
      console.log(`[SyncService] ✓ ${batch.length} points synced successfully`);

      // If there are more pending points (offline backlog), drain them quickly
      const remaining = await getPendingCount();
      if (remaining > 0) {
        setTimeout(() => syncPendingPoints(false, true), 500);
      }
    } else {
      // Mark as failed with retry counter
      await markPointsFailed(pointIds);
      retryCount = Math.min(retryCount + 1, MAX_RETRIES);
      const delay = Math.min(5000 * Math.pow(2, retryCount - 1), 60000);
      console.warn(`[SyncService] ✗ Sync failed (retry #${retryCount} in ${delay / 1000}s)`);
    }
  } catch (err) {
    console.error('[SyncService] Sync error:', err.message);
  } finally {
    isSyncing = false;
  }
};

/**
 * Sync via Socket.IO with acknowledgment callback
 */
const syncViaSocket = (userId, batch) => {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      console.warn('[SyncService] Socket acknowledgment timeout (3.5s) - falling back to REST');
      resolve(false);
    }, 3500);

    socket.emit('trackingBatch', { userId, batch }, (response) => {
      clearTimeout(timeout);
      if (response && response.success) {
        resolve(true);
      } else {
        console.warn('[SyncService] Socket batch rejected:', response?.error || 'unknown');
        resolve(false);
      }
    });
  });
};

/**
 * Sync via REST API (fallback)
 */
const syncViaREST = async (userId, batch) => {
  try {
    const response = await api.post(
      '/attendance/track-batch',
      { userId, batch },
      { timeout: 5000 }
    );
    return response.data && response.data.success;
  } catch (err) {
    console.warn('[SyncService] REST sync failed:', err.message);
    return false;
  }
};

/**
 * Force an immediate sync (called on demand, e.g., before punch-out)
 */
export const forceSyncAll = async () => {
  const startCount = await getPendingCount();
  let remaining = startCount;
  let consecutiveNoProgress = 0;
  let loopCount = 0;

  while (remaining > 0 && loopCount < 12) {
    await syncPendingPoints(false, true);
    await new Promise(resolve => setTimeout(resolve, 1200));

    const nextRemaining = await getPendingCount();
    if (nextRemaining === remaining) {
      consecutiveNoProgress++;
    } else {
      consecutiveNoProgress = 0;
    }

    remaining = nextRemaining;
    loopCount++;

    if (consecutiveNoProgress >= 3) {
      console.warn('[SyncService] Force sync stopping after repeated no-progress cycles');
      break;
    }
  }

  const synced = startCount - remaining;
  if (remaining > 0) {
    console.warn(`[SyncService] Force sync completed with ${remaining} remaining points`);
  }

  console.log(`[SyncService] Force sync complete: ${synced} points processed`);
  return synced;
};

/**
 * Get sync status for UI display
 * @returns {Object} { pending, syncing, retryCount }
 */
export const getSyncStatus = async () => {
  const pending = await getPendingCount();
  return {
    pending,
    syncing: isSyncing,
    retryCount,
    connected: socket?.connected || false
  };
};
