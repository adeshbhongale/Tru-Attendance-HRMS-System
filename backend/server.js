const express = require('express');
const dotenv = require('dotenv');
const morgan = require('morgan');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const mongoSanitize = require('express-mongo-sanitize');
const helmet = require('helmet');
const xss = require('xss-clean');
const rateLimit = require('express-rate-limit');
const hpp = require('hpp');
const http = require('http');
const socketio = require('socket.io');
const connectDB = require('./config/db');
const trackingCache = require('./services/trackingCache');

// Load env vars
const path = require('path');
dotenv.config({ path: path.join(__dirname, '.env') });

// Connect to database, then start cache flush intervals
connectDB().then(async () => {
  trackingCache.startFlushIntervals();
  console.log('[Server] Tracking cache initialized.');

  try {
    const { startTallyVoucherSyncWorker } = require('./modules/material/services/tallyVoucherQueue.service');
    startTallyVoucherSyncWorker();
  } catch (tallySyncErr) {
    console.warn('[Server] Tally offline voucher sync worker init warning:', tallySyncErr.message);
  }

  // Safe deduplication & v2 index migration (preserves per-mode TRAVEL Level Entitlements)
  try {
    const { deduplicateEntitlements, ensureEntitlementIndexes } = require('./modules/hr/expense/services/seedExpenseMasters');
    const { groups } = await deduplicateEntitlements();
    await ensureEntitlementIndexes(true);
    if (groups > 0) {
      console.log(`[DB Migration] Cleaned up ${groups} duplicate entitlement groups.`);
    }
  } catch (cleanErr) {
    console.warn('[DB Migration] Notice during entitlement deduplication:', cleanErr.message);
  }
});

const app = express();

// Trust Railway Proxy for Rate Limiting
app.set('trust proxy', 1);

// Enable CORS (Must be at the very top)
const allowedOrigins = process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',') : ['http://localhost:5173', 'http://localhost:3000', 'http://localhost:5174'];
const corsOptions = {
  origin: function (origin, callback) {
    // Always allow requests with no origin (mobile apps, Expo Go, curl, Postman)
    if (!origin) return callback(null, true);
    // Allow local network IPs (mobile dev on same WiFi)
    if (/^https?:\/\/(192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|10\.)/.test(origin)) return callback(null, true);
    // Allow registered origins
    if (allowedOrigins.indexOf(origin) !== -1) return callback(null, true);
    // In development, allow everything
    if (process.env.NODE_ENV !== 'production') return callback(null, true);
    // In production, still allow (change this to restrict if needed)
    return callback(null, true);
  },
  methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-company-id', 'companyid', 'x-client-platform', 'x-client-type', 'x-app-version', 'x-app-build'],
  credentials: true,
};
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Disable ETag to prevent 304 Not Modified statuses
app.disable('etag');

const { protect } = require('./middleware/auth');
const { tenantContext, sanitizeTenantPayload } = require('./middleware/tenantMiddleware');

// Global middleware to prevent caching and resolve 304 issues
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

// Gzip compression for JSON payloads
const compression = require('compression');
app.use(compression());

// Body parser
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Cookie parser
app.use(cookieParser());

// Dev logging middleware
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// Sanitize data
app.use(mongoSanitize());

// Set security headers
app.use(helmet());

// Prevent XSS attacks
app.use(xss());

// Rate limiting
const limiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 mins
  max: 500, // Reduced from 1000 for better security
});
app.use(limiter);

// Prevent http param pollution
app.use(hpp());

// Set static folder
app.use(express.static('public'));

// Define Routes
app.get('/', (req, res) => {
  res.status(200).json({ success: true, message: 'Geo-Attendance HRMS System Server is running.' });
});

// Debug: Cache stats endpoint (restricted to Super Admin)
const { protect: debugProtect, authorize: debugAuthorize } = require('./middleware/auth');
app.get('/api/debug/cache-stats', debugProtect, debugAuthorize('superadmin'), (req, res) => {
  res.status(200).json({ success: true, data: trackingCache.getStats() });
});

app.get('/health', (req, res) => {
  res.status(200).json({ success: true, status: 'healthy', timestamp: new Date().toISOString() });
});

app.get('/api/health', (req, res) => {
  res.status(200).json({ success: true, status: 'healthy', timestamp: new Date().toISOString() });
});

app.get('/api', (req, res) => {
  res.status(200).json({ success: true, message: 'Geo-Attendance HRMS API is online.' });
});

app.use('/api/auth', require('./routes/auth'));
app.get('/api/settings/public-version', require('./controllers/settings').getPublicAppVersion);
// Short-lived HMAC-signed PDF/document stream (verifies exp + HMAC-SHA256 signature; never requires JWT in URL)
const expenseUploadCtrl = require('./modules/hr/expense/controllers/expenseUpload.controller');
app.get('/api/expense/uploads/documents/:id/stream', expenseUploadCtrl.streamSignedDocument);
app.get('/api/expenses/uploads/documents/:id/stream', expenseUploadCtrl.streamSignedDocument);
app.use('/api', protect, tenantContext, sanitizeTenantPayload);
app.use('/api/employees', require('./routes/employees'));
app.use('/api/attendance', require('./routes/attendance'));
app.use('/api/leaves', require('./routes/leaves'));
app.use('/api/leave/admin', require('./routes/leaveAdmin'));
app.use('/api/shifts', require('./routes/shifts'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/ai', require('./routes/ai'));
app.use('/api/departments', require('./routes/departments'));
app.use('/api/designations', require('./routes/designations'));
app.use('/api/holidays', require('./routes/holidays'));
app.use('/api/leave-types', require('./routes/leaveTypes'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/vendors', require('./routes/vendors'));
app.use('/api/products', require('./routes/products'));
app.use('/api/materials', require('./routes/materials'));
app.use('/api/visits', require('./routes/customerVisits'));
app.use('/api/permissions', require('./routes/permissions'));
app.use('/api/tasks', require('./routes/tasks'));
app.use('/api/admin/console', require('./routes/adminConsole'));
app.use('/api/admin-console', require('./routes/adminConsole'));
app.use('/api/mobile-config', require('./routes/mobileAppConfig'));
app.use('/api/store-config', require('./routes/storeConfig.routes'));
app.use('/api/tally-config', require('./routes/tallyConfig.routes'));

// Material Management Module Routes
const { guardMaterialMovementAccess } = require('./controllers/mobileAppConfig');
const materialModuleRoutes = require('./modules/material/routes');
app.use('/api/material', guardMaterialMovementAccess, materialModuleRoutes);

// Material direct endpoints for backward compatibility
app.use('/api/dashboard', guardMaterialMovementAccess, require('./modules/material/routes/dashboard.routes'));
app.use('/api/transactions', guardMaterialMovementAccess, require('./modules/material/routes/transaction.routes'));
app.use('/api/barcodes', guardMaterialMovementAccess, require('./modules/material/routes/barcode.routes'));
app.use('/api/chat', require('./modules/material/routes/chat.routes'));
app.use('/api/receiving', guardMaterialMovementAccess, require('./modules/material/routes/receiving.routes'));
app.use('/api/tally', guardMaterialMovementAccess, require('./modules/material/routes/tally.routes'));
app.use('/api/audit-logs', require('./modules/material/routes/audit.routes'));
app.use('/api/search', require('./modules/material/routes/search.routes'));
app.use('/api/upload', require('./modules/material/routes/upload.routes'));

// Expense Management Module (HR module - combined multi-employee claims)
app.use('/api/expense', require('./modules/hr/expense/routes'));
app.use('/api/expenses', require('./modules/hr/expense/routes'));

// Payroll Module (HR module - web admin panel only)
app.use('/api/payroll', require('./modules/hr/payroll/routes'));

// Centralized JSON Error Handler (ensures next(new ErrorResponse(...)) always returns structured JSON instead of raw HTML)
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  const statusCode = err?.statusCode || err?.status || (err?.name === 'CastError' ? 400 : 500);
  const message = err?.name === 'CastError'
    ? `Invalid ${err.path || 'identifier'} provided.`
    : (err?.message || 'Server error');
  res.status(statusCode).json({
    success: false,
    message,
  });
});

const PORT = process.env.PORT || 5000;

const server = http.createServer(app);

// ─── Socket.IO Setup with Authentication ───
const io = socketio(server, {
  cors: {
    origin: function (origin, callback) {
      if (!origin) return callback(null, true);
      if (/^https?:\/\/(192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|10\.)/.test(origin)) return callback(null, true);
      if (allowedOrigins.indexOf(origin) !== -1) return callback(null, true);
      if (process.env.NODE_ENV !== 'production') return callback(null, true);
      return callback(null, true);
    },
    methods: ['GET', 'POST'],
    credentials: true
  },
  transports: ['websocket', 'polling']
});

// ─── Socket.IO JWT Authentication Middleware ───
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const isGlobalSocketUser = (u) => {
  if (!u) return false;
  const role = (u.role || '').toLowerCase();
  const roleCode = (u.roleCode || '').toUpperCase();
  return u.scope === 'GLOBAL' || role === 'superadmin' || role === 'super_admin' || roleCode === 'TCSA1';
};

io.use(async (socket, next) => {
  try {
    let token = socket.handshake.auth?.token;
    if (token && token.startsWith('Bearer ')) {
      token = token.split(' ')[1];
    }
    if (token) {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const User = require('./models/User');
      const user = await User.findById(decoded.id || decoded.userId).select('_id name email role roleCode companyId company scope').lean();
      if (user) {
        const requestedCompId = socket.handshake.auth?.companyId;
        const validRequestedCompId = isGlobalSocketUser(user) && requestedCompId && mongoose.Types.ObjectId.isValid(requestedCompId)
          ? requestedCompId.toString()
          : null;
        const compId = validRequestedCompId || user.companyId || user.company || decoded.companyId || null;
        socket.user = {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          roleCode: user.roleCode,
          companyId: compId ? compId.toString() : null,
          scope: user.scope
        };
      }
    }
    next();
  } catch (err) {
    next();
  }
});

// Make io accessible in controllers & set global socket singleton
app.set('io', io);
const globalSocket = require('./config/socket');
globalSocket.setIO(io);

// Start background notification scheduler service
const { startScheduler } = require('./services/notificationSchedulerService');
startScheduler(io);

const User = require('./models/User');
const trackingRooms = require('./config/trackingRooms');

// Only non-employee (admin/manager) sockets may watch live tracking
const isTrackingViewer = (sock) => !!sock.user && (sock.user.role || '').toLowerCase() !== 'employee';

// Socket.io integration
io.on('connection', (socket) => {
  const setupSocketRooms = async (sock) => {
    try {
      if (!sock.user) return;
      const resolvedUserId = sock.user.id;
      sock.userId = resolvedUserId;
      sock.join(resolvedUserId);
      sock.join(`user:${resolvedUserId}`);

      // Live tracking rooms are opt-in (see tracking:subscribe_* below), so
      // phones and idle admin tabs never receive GPS traffic.
      const compId = sock.user?.companyId;
      if (compId) {
        sock.join(`company:${compId}`);
        sock.join(`company:${compId}:notifications`);
        if (isTrackingViewer(sock)) {
          sock.join(`company:${compId}:admin`);
        }
      }

      await User.findByIdAndUpdate(resolvedUserId, { isOnline: true });
      if (compId) {
        io.to(`company:${compId}`).emit('userStatusChanged', { userId: resolvedUserId, status: 'online' });
      }
    } catch (err) { }
  };

  // Auto-join immediately on authenticated connection (so admin-panel receives all broadcasts without explicit 'join' emit)
  if (socket.user) {
    setupSocketRooms(socket);
  }

  // Local Windows Tally Bridge Agent WebSocket registration & XML relay
  try {
    const { attachTallyBridgeSocketHandlers } = require('./modules/material/services/tallyBridge.service');
    attachTallyBridgeSocketHandlers(socket);
  } catch (_) { }

  socket.on('join', async () => {
    await setupSocketRooms(socket);
  });

  // Material module transaction chat rooms
  socket.on('join_transaction', (transactionId) => {
    if (socket.user?.companyId && transactionId) socket.join(`company:${socket.user.companyId}:txn:${transactionId}`);
  });

  socket.on('leave_transaction', (transactionId) => {
    if (socket.user?.companyId && transactionId) socket.leave(`company:${socket.user.companyId}:txn:${transactionId}`);
  });

  socket.on('typing', ({ transactionId, userName }) => {
    if (socket.user?.companyId) socket.to(`company:${socket.user.companyId}:txn:${transactionId}`).emit('user_typing', { userId: socket.userId, userName });
  });

  socket.on('stop_typing', ({ transactionId }) => {
    if (socket.user?.companyId) socket.to(`company:${socket.user.companyId}:txn:${transactionId}`).emit('user_stop_typing', { userId: socket.userId });
  });

  // Resolve company scope for tracking subscriptions:
  // Global/SuperAdmin users may target the company they selected in the portal;
  // all company-scoped users are strictly locked to their own companyId.
  const resolveTrackingCompanyId = (data) => {
    const reqComp = data?.companyId;
    if (isGlobalSocketUser(socket.user) && reqComp && mongoose.Types.ObjectId.isValid(reqComp)) {
      return String(reqComp);
    }
    return socket.user?.companyId || null;
  };

  // Opt-in live tracking subscriptions (admin pages join while open, leave on unmount)
  socket.on('tracking:subscribe_dashboard', (data) => {
    const compId = resolveTrackingCompanyId(data);
    if (compId && isTrackingViewer(socket)) socket.join(trackingRooms.dashboardRoom(compId));
  });
  socket.on('tracking:unsubscribe_dashboard', (data) => {
    const compId = resolveTrackingCompanyId(data);
    if (compId) socket.leave(trackingRooms.dashboardRoom(compId));
  });
  socket.on('tracking:subscribe_user', (data) => {
    const compId = resolveTrackingCompanyId(data);
    const targetUserId = data?.userId ? String(data.userId) : null;
    if (compId && targetUserId && isTrackingViewer(socket)) socket.join(trackingRooms.userRoom(compId, targetUserId));
  });
  socket.on('tracking:unsubscribe_user', (data) => {
    const compId = resolveTrackingCompanyId(data);
    const targetUserId = data?.userId ? String(data.userId) : null;
    if (compId && targetUserId) socket.leave(trackingRooms.userRoom(compId, targetUserId));
  });

  socket.on('updateLocation', (data) => {
    // Legacy client stream: forward only to admins actively viewing this employee
    const compId = socket.user?.companyId;
    const uid = socket.user?.id;
    if (compId && uid && trackingRooms.roomSize(io, trackingRooms.userRoom(compId, uid)) > 0) {
      io.to(trackingRooms.userRoom(compId, uid)).emit('locationUpdated', { ...data, userId: uid });
    }
  });

  // Enterprise Tracking Batch (with acknowledgment)
  const enterpriseTracking = require('./services/enterpriseTrackingService');
  socket.on('trackingBatch', async (payload, ack) => {
    try {
      // Strictly require authenticated socket user to prevent GPS/Outstation spoofing
      const userId = socket.user?.id;
      const { batch } = payload || {};
      if (!userId) {
        if (typeof ack === 'function') ack({ success: false, error: 'Authentication required' });
        return;
      }
      if (batch) {
        const result = await enterpriseTracking.processTrackingBatch(userId, batch, io);
        if (typeof ack === 'function') {
          ack(result || { success: true });
        }
      } else {
        if (typeof ack === 'function') {
          ack({ success: false, error: 'Missing batch' });
        }
      }
    } catch (err) {
      console.error('Socket trackingBatch error:', err);
      if (typeof ack === 'function') {
        ack({ success: false, error: err.message });
      }
    }
  });

  // Tracking Health Monitoring: Heartbeat socket handler
  socket.on('heartbeat', async (data) => {
    try {
      const trackingHealthService = require('./services/trackingHealthService');
      const userId = socket.user?.id;
      if (userId) {
        await trackingHealthService.processHeartbeat(userId, data, socket.user?.companyId || null);
      }
    } catch (err) {
      console.error('Socket heartbeat error:', err);
    }
  });

  // Tracking Health Monitoring: Custom health update socket handler
  socket.on('trackingHealthUpdate', async (data) => {
    try {
      const trackingHealthService = require('./services/trackingHealthService');
      const userId = socket.user?.id;
      if (userId) {
        await trackingHealthService.processHealthUpdate(userId, data, socket.user?.companyId || null);
      }
    } catch (err) {
      console.error('Socket trackingHealthUpdate error:', err);
    }
  });

  socket.on('disconnect', async () => {
    try {
      if (socket.userId) {
        await User.findByIdAndUpdate(socket.userId, { isOnline: false });
        if (socket.user?.companyId) io.to(`company:${socket.user.companyId}`).emit('userStatusChanged', { userId: socket.userId, status: 'offline' });
      }
    } catch (err) { }
  });
});

// Start tracking health watchdog cycle for punched-in users (runs every 30 seconds)
const trackingHealthService = require('./services/trackingHealthService');
setInterval(async () => {
  await trackingHealthService.runWatchdogCycle(io);
}, 30000);

// Auto Punch-Out Watchdog Cycle: closes past-day unclosed sessions (on startup, then every 15 minutes).
// Punch-in also closes the employee's own prior-day session immediately, so 15 min is ample.
const autoPunchOutService = require('./services/autoPunchOutService');
autoPunchOutService.runAutoPunchOutCycle(io);
setInterval(async () => {
  await autoPunchOutService.runAutoPunchOutCycle(io);
}, 15 * 60 * 1000);

// Daily Tracking Cleanup: summarize old GPS points into a compact daily summary and delete raw data after retention.
const trackingCleanupService = require('./services/trackingCleanupService');
(async () => {
  try {
    await trackingCleanupService.summarizeAndDeleteOldPoints();
    console.log('[Server] Initial tracking cleanup completed.');
  } catch (err) {
    console.error('[Server] Initial tracking cleanup failed:', err.message);
  }
})();
setInterval(async () => {
  await trackingCleanupService.checkAndRunCleanup();
}, 60000);

// NotificationLog Cleanup: delete notification delivery logs older than 15 days (only NotificationLog collection).
// Runs once on startup, then once daily at midnight — no hourly polling.
const notificationLogCleanupService = require('./services/notificationLogCleanupService');
(async () => {
  try {
    await notificationLogCleanupService.runCleanup();
    console.log('[Server] Initial notification log cleanup completed.');
  } catch (err) {
    console.error('[Server] Initial notification log cleanup failed:', err.message);
  }
})();
notificationLogCleanupService.scheduleDailyCleanup();

// Enhanced Petty Cash Daily Penalty & Deadline Reminder Cycle (runs on startup, then every 30 minutes).
const enhancedPettyCashService = require('./modules/hr/expense/services/enhancedPettyCashService');
const runEnhancedPenaltySafe = async () => {
  try {
    await enhancedPettyCashService.runDailyPenaltyCycle({ now: new Date(), io });
  } catch (err) {
    console.error('[Server] Enhanced Petty Cash penalty cycle failed:', err.message);
  }
};
setTimeout(runEnhancedPenaltySafe, 15000);
setInterval(runEnhancedPenaltySafe, 30 * 60 * 1000);

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[Server] Port ${PORT} is already in use (EADDRINUSE). Stop the existing process on port ${PORT} or change PORT.`);
    process.exit(1);
  }
  console.error('[Server] HTTP server error:', err);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (err, promise) => {
  console.error('[Server] Unhandled Rejection:', err?.message || err);
  try { io.close(); } catch (_) { }
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  server.close(() => process.exit(1));
});

// Graceful shutdown: flush all cache buffers and release port immediately (prevents nodemon EADDRINUSE)
let isShuttingDown = false;
const gracefulShutdown = async (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[Server] ${signal} received. Starting graceful shutdown...`);
  try {
    await trackingCache.stopFlushIntervals();
  } catch (err) {
    console.error('[Server] Cache flush error during shutdown:', err.message);
  }
  try {
    io.close();
  } catch (_) { }
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  server.close(() => {
    console.log('[Server] HTTP server closed.');
    if (signal === 'SIGUSR2') {
      process.kill(process.pid, 'SIGUSR2');
    } else {
      process.exit(0);
    }
  });
  // Force exit after 3s if graceful shutdown hangs
  setTimeout(() => {
    console.error('[Server] Forced shutdown after timeout.');
    process.exit(1);
  }, 3000).unref();
};
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.once('SIGUSR2', () => gracefulShutdown('SIGUSR2'));
