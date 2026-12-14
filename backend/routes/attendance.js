const express = require('express');
const {
  punchIn,
  punchOut,
  getHistory,
  getAllAttendance,
  trackLocation,
  getMonthlyView,
  toggleBreak,
  trackBatch,
  adminEditAttendance,
  gpsStatusUpdate,
  uploadPunchSelfie,
  getEarlyPunchOutApprovals,
  decideEarlyPunchOut,
  getHolidayWorkApprovals,
  decideHolidayWorkPay,
  getBreakApprovals,
  decideBreakRequest,
  getAdminOtherApprovals,
  exportAttendanceReportExcel
} = require('../controllers/attendance');

const router = express.Router();

const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.post('/punch-in', punchIn);
router.post('/punch-out', punchOut);
router.get('/other-approvals/admin', getAdminOtherApprovals);
router.get('/early-punchout-approvals', getEarlyPunchOutApprovals);
router.post('/early-punchout-approvals/:id/decide', decideEarlyPunchOut);
router.get('/holiday-work-approvals', getHolidayWorkApprovals);
router.post('/holiday-work-approvals/:id/decide', decideHolidayWorkPay);
router.get('/break-approvals', getBreakApprovals);
router.post('/break-approvals/:attendanceId/:breakId/decide', decideBreakRequest);
router.post('/upload-selfie', uploadPunchSelfie);
router.post('/break', toggleBreak);
router.get('/history', getHistory);
router.get('/monthly-view', getMonthlyView);
router.post('/track', trackLocation);
router.post('/track-batch', trackBatch);
router.post('/gps-status', gpsStatusUpdate);
router.get('/', authorize('admin'), getAllAttendance);
router.post('/reports/export-excel', authorize('admin'), exportAttendanceReportExcel);

// Admin-only: edit any attendance record directly
router.put('/admin-edit/:attendanceId', authorize('admin'), adminEditAttendance);

module.exports = router;

