const express = require('express');
const {
  getHolidays,
  createHoliday,
  updateHoliday,
  deleteHoliday,
  importHolidays,
  getHolidayPolicies,
  createHolidayPolicy,
  updateHolidayPolicy,
  deleteHolidayPolicy,
  assignHolidayPolicyEmployees,
} = require('../controllers/holidays');

const router = express.Router();

const { protect, authorize } = require('../middleware/auth');

router.use(protect);

// Holiday Policies (Multiple Holiday Calendars per Company)
router.route('/policies')
  .get(getHolidayPolicies)
  .post(authorize('admin'), createHolidayPolicy);

router.route('/policies/:policyId')
  .put(authorize('admin'), updateHolidayPolicy)
  .delete(authorize('admin'), deleteHolidayPolicy);

router.put('/policies/:policyId/employees', authorize('admin'), assignHolidayPolicyEmployees);

// Holidays CRUD
router.route('/')
  .get(getHolidays)
  .post(authorize('admin'), createHoliday);

router.post('/import', authorize('admin'), importHolidays);

router.route('/:id')
  .put(authorize('admin'), updateHoliday)
  .delete(authorize('admin'), deleteHoliday);

module.exports = router;
