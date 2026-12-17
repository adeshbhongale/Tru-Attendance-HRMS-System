const mongoose = require('mongoose');
const Notification = require('../../../models/Notification');
const EmployeeNotification = require('../../../models/EmployeeNotification');
const User = require('../../../models/User');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const { emitToUser } = require('../../../config/socket');
const firebaseService = require('../../../services/firebaseService');

const extractObjectIdString = (val) => {
  if (!val) return null;
  if (typeof val === 'string') return mongoose.Types.ObjectId.isValid(val) ? val : null;
  if (val instanceof mongoose.Types.ObjectId) return val.toString();
  if (typeof val === 'object') {
    const raw = val._id || val.id;
    if (raw) return extractObjectIdString(raw);
  }
  return null;
};

/**
 * Resolve the single configured Store Team Lead / Manager for a company.
 * Used when notifying Store so notifications go to the particular Store lead
 * instead of broadcasting to all admins/employees.
 */
const getStoreTeamLeadId = async (companyId) => {
  try {
    const query = companyId ? { companyId } : {};
    const cfg = await StoreConfiguration.findOne(query).select('teamLead').lean();
    return extractObjectIdString(cfg?.teamLead);
  } catch (_) {
    return null;
  }
};

/**
 * Send a Material Movement notification STRICTLY to ONE particular target user:
 * - Notification document: targetType = 'Specific Employees', employees = [targetUserId]
 * - EmployeeNotification feed entry: employeeId = targetUserId (private in-app inbox + unread badge)
 * - Socket.IO real-time events: emitted ONLY to that user's private room
 * - Firebase FCM push: sent ONLY to that user's fcmToken (if registered)
 */
const notifyMaterialUser = async ({
  companyId = null,
  userId,
  type = 'material',
  title = 'Material Notification',
  message = '',
  transactionId = null,
  barcodeId = null,
}) => {
  try {
    const targetIdStr = extractObjectIdString(userId);
    if (!targetIdStr) return null;

    const targetObjectId = new mongoose.Types.ObjectId(targetIdStr);
    const userDoc = await User.findById(targetObjectId)
      .select('_id companyId fcmToken deviceType status')
      .lean();
    if (!userDoc) return null;

    const effectiveCompanyId = companyId || userDoc.companyId || null;
    const safeTitle = String(title || 'Material Notification').trim();
    const safeBody = String(message || safeTitle).trim();
    const metadata = {
      module: 'material',
      actionType: String(type || 'material'),
      ...(transactionId ? { transactionId: String(transactionId) } : {}),
      ...(barcodeId ? { barcodeId: String(barcodeId) } : {}),
    };

    // 1. Create Notification strictly scoped to this single Specific Employee (NEVER 'All Employees')
    const notif = await Notification.create({
      companyId: effectiveCompanyId,
      title: safeTitle,
      description: safeBody,
      type: 'general notification',
      frequency: 'Instant',
      targetType: 'Specific Employees',
      departments: [],
      employees: [targetObjectId],
      scheduledAt: new Date(),
      status: 'sent',
      isAuto: false,
    });

    // 2. Create private EmployeeNotification entry for ONLY this particular user's mobile feed & unread badge
    let empNotif = null;
    try {
      empNotif = await EmployeeNotification.create({
        employeeId: targetObjectId,
        notificationId: notif._id,
        title: safeTitle,
        body: safeBody,
        type: 'general notification',
        autoType: 'general',
        isRead: false,
        metadata,
      });
    } catch (empNotifErr) {
      console.warn('Material EmployeeNotification warning:', empNotifErr.message);
    }

    // 3. Emit real-time socket events strictly to this one user's room
    try {
      emitToUser(targetIdStr, 'notification', notif, effectiveCompanyId);
      emitToUser(targetIdStr, `notificationBadgeUpdate:${targetIdStr}`, { unreadCountIncrement: 1 }, effectiveCompanyId);
      emitToUser(
        targetIdStr,
        `notificationReceived:${targetIdStr}`,
        {
          id: empNotif?._id?.toString() || notif._id.toString(),
          notificationId: notif._id.toString(),
          title: safeTitle,
          body: safeBody,
          type: 'general notification',
          metadata,
        },
        effectiveCompanyId
      );
    } catch (_) {}

    // 4. Send FCM push strictly to this user's registered device token (non-blocking)
    if (userDoc.fcmToken && firebaseService && typeof firebaseService.sendMulticast === 'function') {
      firebaseService
        .sendMulticast([userDoc.fcmToken], safeTitle, safeBody, {
          notificationId: notif._id.toString(),
          type: 'general notification',
          module: 'material',
          actionType: String(type || 'material'),
          ...(transactionId ? { transactionId: String(transactionId) } : {}),
          ...(barcodeId ? { barcodeId: String(barcodeId) } : {}),
        })
        .catch(() => {});
    }

    return notif;
  } catch (err) {
    console.warn('Material targeted notification warning (ignored):', err.message);
    return null;
  }
};

module.exports = {
  notifyMaterialUser,
  getStoreTeamLeadId,
};
