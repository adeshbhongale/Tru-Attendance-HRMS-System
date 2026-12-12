import * as SQLite from 'expo-sqlite';

const DB_NAME = 'geo_tracking.db';
let db = null;

/**
 * Database Service for local GPS tracking storage
 * Uses expo-sqlite for offline-first GPS point persistence
 */

/**
 * Initialize the database and create tables
 */
let dbPromise = null;

/**
 * Initialize the database and create tables
 */
export const initDatabase = async () => {
  if (db) return db;
  if (dbPromise) return dbPromise;

  dbPromise = (async () => {
    try {
      db = await SQLite.openDatabaseAsync(DB_NAME);

      // Create tracking_points table
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS tracking_points (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tripId TEXT,
          deviceId TEXT,
          latitude REAL NOT NULL,
          longitude REAL NOT NULL,
          speed REAL DEFAULT 0,
          heading REAL DEFAULT 0,
          accuracy REAL DEFAULT 0,
          altitude REAL DEFAULT 0,
          battery REAL DEFAULT 100,
          timestamp INTEGER NOT NULL,
          syncStatus TEXT DEFAULT 'pending',
          roadStatus TEXT DEFAULT 'pending',
          retryCount INTEGER DEFAULT 0,
          isOffline INTEGER DEFAULT 0,
          isMock INTEGER DEFAULT 0,
          createdAt TEXT DEFAULT (datetime('now'))
        );
      `);

      // Backwards compatibility migrations
      try {
        await db.execAsync(`ALTER TABLE tracking_points ADD COLUMN isOffline INTEGER DEFAULT 0;`);
      } catch (e) {
        // Already exists
      }
      try {
        await db.execAsync(`ALTER TABLE tracking_points ADD COLUMN isMock INTEGER DEFAULT 0;`);
      } catch (e) {
        // Already exists
      }

      // Create index for faster queries
      await db.execAsync(`
        CREATE INDEX IF NOT EXISTS idx_sync_status ON tracking_points(syncStatus);
        CREATE INDEX IF NOT EXISTS idx_trip_timestamp ON tracking_points(tripId, timestamp);
      `);

      // Attendance-only offline queue table (independent from GPS tracking)
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS pending_attendance_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          clientEventId TEXT UNIQUE NOT NULL,
          userId TEXT NOT NULL,
          eventType TEXT NOT NULL,
          latitude REAL NOT NULL,
          longitude REAL NOT NULL,
          address TEXT DEFAULT '',
          selfieFileUri TEXT DEFAULT '',
          earlyPunchOutReason TEXT DEFAULT '',
          capturedAt TEXT NOT NULL,
          syncStatus TEXT DEFAULT 'pending',
          attempts INTEGER DEFAULT 0,
          lastError TEXT DEFAULT '',
          createdAt TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_att_offline_status ON pending_attendance_events(syncStatus, capturedAt);
      `);

      // Safely deduplicate historical points before creating UNIQUE index
      try {
        await db.execAsync(`
          DELETE FROM tracking_points 
          WHERE id NOT IN (
            SELECT MIN(id) 
            FROM tracking_points 
            GROUP BY COALESCE(tripId, ''), timestamp
          );
        `);
        await db.execAsync(`
          CREATE UNIQUE INDEX IF NOT EXISTS idx_trip_timestamp_unique ON tracking_points(tripId, timestamp);
        `);
      } catch (uniqueErr) {
        console.warn('[DatabaseService] Unique index creation notice:', uniqueErr?.message);
      }

      console.log('[DatabaseService] Initialized successfully');
      return db;
    } catch (err) {
      console.error('[DatabaseService] Init failed:', err);
      dbPromise = null; // reset on error to allow retry
      throw err;
    }
  })();

  return dbPromise;
};

// Stationary throttle: while the device is standing still, store one point every
// STATIONARY_KEEPALIVE_MS instead of one every 5s. Moving points are always stored.
// (Heartbeat GPS freshness is tracked separately via setLastPoint, so the
// server watchdog still sees GPS as active.)
const STATIONARY_RADIUS_M = 10;
const STATIONARY_MAX_SPEED_MS = 1; // < 3.6 km/h
const STATIONARY_KEEPALIVE_MS = 45000;
let lastStoredPoint = null;

const metersBetween = (lat1, lon1, lat2, lon2) => {
  const R = 6371e3;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const isRedundantStationaryPoint = (point) => {
  const prev = lastStoredPoint;
  if (!prev || prev.tripId !== (point.tripId || null)) return false;
  const ts = point.timestamp || Date.now();
  if (ts - prev.timestamp >= STATIONARY_KEEPALIVE_MS) return false;
  if ((point.speed || 0) >= STATIONARY_MAX_SPEED_MS) return false;
  return metersBetween(prev.latitude, prev.longitude, point.latitude, point.longitude) < STATIONARY_RADIUS_M;
};

/**
 * Insert a GPS tracking point into SQLite
 * @param {Object} point - GPS point with lat, lng, speed, etc.
 * @returns {Promise<number|null>} Inserted row ID (null if skipped as a redundant stationary point)
 */
export const insertTrackingPoint = async (point) => {
  try {
    if (isRedundantStationaryPoint(point)) return null;

    const database = await initDatabase();

    const result = await database.runAsync(
      `INSERT OR IGNORE INTO tracking_points 
        (tripId, deviceId, latitude, longitude, speed, heading, accuracy, altitude, battery, timestamp, syncStatus, roadStatus, isOffline, isMock)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?, ?)`,
      [
        point.tripId || null,
        point.deviceId || null,
        point.latitude,
        point.longitude,
        point.speed || 0,
        point.heading || 0,
        point.accuracy || 0,
        point.altitude || 0,
        point.battery || 100,
        point.timestamp || Date.now(),
        point.isOffline ? 1 : 0,
        point.isMock ? 1 : 0
      ]
    );

    lastStoredPoint = {
      tripId: point.tripId || null,
      latitude: point.latitude,
      longitude: point.longitude,
      timestamp: point.timestamp || Date.now()
    };

    return result.lastInsertRowId;
  } catch (err) {
    console.error('[DatabaseService] Insert failed:', err);
    throw err;
  }
};

/**
 * Get pending (unsynchronized) tracking points
 * @param {number} limit - Max number of points to retrieve
 * @returns {Promise<Array>} Array of pending tracking points
 */
export const getPendingPoints = async (limit = 100) => {
  try {
    const database = await initDatabase();

    const rows = await database.getAllAsync(
      `SELECT * FROM tracking_points 
       WHERE syncStatus = 'pending' OR syncStatus = 'failed'
       ORDER BY timestamp ASC 
       LIMIT ?`,
      [limit]
    );

    return rows;
  } catch (err) {
    console.error('[DatabaseService] Get pending failed:', err);
    return [];
  }
};

/**
 * Mark points as synced after successful upload
 * @param {Array<number>} ids - Array of row IDs to mark as synced
 */
export const markPointsSynced = async (ids) => {
  try {
    if (!ids || ids.length === 0) return;
    const database = await initDatabase();

    const placeholders = ids.map(() => '?').join(',');
    await database.runAsync(
      `UPDATE tracking_points SET syncStatus = 'synced' WHERE id IN (${placeholders})`,
      ids
    );
  } catch (err) {
    console.error('[DatabaseService] Mark synced failed:', err);
  }
};

/**
 * Mark points as failed with incremented retry count
 * @param {Array<number>} ids - Array of row IDs to mark as failed
 */
export const markPointsFailed = async (ids) => {
  try {
    if (!ids || ids.length === 0) return;
    const database = await initDatabase();

    const placeholders = ids.map(() => '?').join(',');
    await database.runAsync(
      `UPDATE tracking_points SET syncStatus = 'failed', retryCount = retryCount + 1 WHERE id IN (${placeholders})`,
      ids
    );
  } catch (err) {
    console.error('[DatabaseService] Mark failed error:', err);
  }
};

/**
 * Delete synced points older than specified hours
 * @param {number} hours - Delete synced points older than this many hours
 */
export const cleanupSyncedPoints = async (hours = 24) => {
  try {
    const database = await initDatabase();
    const cutoffMs = Date.now() - (hours * 60 * 60 * 1000);

    await database.runAsync(
      `DELETE FROM tracking_points WHERE syncStatus = 'synced' AND timestamp < ?`,
      [cutoffMs]
    );
  } catch (err) {
    console.error('[DatabaseService] Cleanup failed:', err);
  }
};

/**
 * Get count of pending points (for UI status display)
 * @returns {Promise<number>} Count of pending points
 */
export const getPendingCount = async () => {
  try {
    const database = await initDatabase();
    const result = await database.getFirstAsync(
      `SELECT COUNT(*) as count FROM tracking_points WHERE syncStatus = 'pending' OR syncStatus = 'failed'`
    );
    return result?.count || 0;
  } catch (err) {
    return 0;
  }
};

/**
 * Get all points for a specific trip
 * @param {string} tripId - Trip ID to query
 * @returns {Promise<Array>} Array of tracking points for the trip
 */
export const getPointsByTrip = async (tripId) => {
  try {
    const database = await initDatabase();
    const rows = await database.getAllAsync(
      `SELECT * FROM tracking_points WHERE tripId = ? ORDER BY timestamp ASC`,
      [tripId]
    );
    return rows;
  } catch (err) {
    console.error('[DatabaseService] Get by trip failed:', err);
    return [];
  }
};

/**
 * Purge all local tracking points (called on logout / forceLogout to prevent multi-user data leakage)
 */
export const clearAllPoints = async () => {
  try {
    const database = await initDatabase();
    await database.runAsync(`DELETE FROM tracking_points`);
  } catch (err) {
    console.warn('[DatabaseService] Clear all points notice:', err?.message);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Attendance-Only Offline Queue Helpers
// ─────────────────────────────────────────────────────────────────────────────

export const insertPendingAttendanceEvent = async (evt) => {
  const database = await initDatabase();
  const result = await database.runAsync(
    `INSERT OR REPLACE INTO pending_attendance_events
      (clientEventId, userId, eventType, latitude, longitude, address, selfieFileUri, earlyPunchOutReason, capturedAt, syncStatus, attempts, lastError)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, '')`,
    [
      evt.clientEventId,
      String(evt.userId || ''),
      evt.eventType,
      evt.latitude,
      evt.longitude,
      evt.address || '',
      evt.selfieFileUri || '',
      evt.earlyPunchOutReason || '',
      evt.capturedAt,
    ]
  );
  return result.lastInsertRowId;
};

export const getPendingAttendanceEvents = async (userId = null) => {
  try {
    const database = await initDatabase();
    if (userId) {
      return await database.getAllAsync(
        `SELECT * FROM pending_attendance_events
         WHERE syncStatus = 'pending' AND (userId = ? OR userId = '')
         ORDER BY capturedAt ASC`,
        [String(userId)]
      );
    }
    return await database.getAllAsync(
      `SELECT * FROM pending_attendance_events
       WHERE syncStatus = 'pending'
       ORDER BY capturedAt ASC`
    );
  } catch (err) {
    console.warn('[DatabaseService] getPendingAttendanceEvents error:', err?.message);
    return [];
  }
};

export const markAttendanceEventSynced = async (clientEventId) => {
  try {
    const database = await initDatabase();
    await database.runAsync(
      `UPDATE pending_attendance_events SET syncStatus = 'synced', lastError = '' WHERE clientEventId = ?`,
      [clientEventId]
    );
  } catch (err) {
    console.warn('[DatabaseService] markAttendanceEventSynced error:', err?.message);
  }
};

export const markAttendanceEventAttempt = async (clientEventId, errorMsg = '', permanentFailure = false) => {
  try {
    const database = await initDatabase();
    await database.runAsync(
      `UPDATE pending_attendance_events
       SET attempts = attempts + 1,
           lastError = ?,
           syncStatus = ?
       WHERE clientEventId = ?`,
      [String(errorMsg || '').slice(0, 300), permanentFailure ? 'failed' : 'pending', clientEventId]
    );
  } catch (err) {
    console.warn('[DatabaseService] markAttendanceEventAttempt error:', err?.message);
  }
};

export const cleanupSyncedAttendanceEvents = async () => {
  try {
    const database = await initDatabase();
    await database.runAsync(
      `DELETE FROM pending_attendance_events WHERE syncStatus = 'synced'`
    );
  } catch (err) {
    console.warn('[DatabaseService] cleanupSyncedAttendanceEvents error:', err?.message);
  }
};
