const express = require('express');
const {
  getOfficeSettings,
  updateOfficeSettings,
  getPublicAppVersion,
  getLocations,
  createLocation,
  updateLocation,
  deleteLocation,
  seedDatabase,
  getRoleConfig,
  updateRoleConfig,
} = require('../controllers/settings');

const router = express.Router();

// Public route for mobile app version check
router.get('/public-version', getPublicAppVersion);

const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.get('/office', getOfficeSettings);
router.put('/office', authorize('admin'), updateOfficeSettings);

router.get('/locations', getLocations);
router.post('/locations', authorize('admin', 'superadmin', 'company_admin', 'hr', 'hr_admin'), createLocation);
router.put('/locations/:id', authorize('admin', 'superadmin', 'company_admin', 'hr', 'hr_admin'), updateLocation);
router.delete('/locations/:id', authorize('admin', 'superadmin', 'company_admin', 'hr', 'hr_admin'), deleteLocation);

router.get('/role-config', getRoleConfig);
router.put('/role-config', authorize('admin'), updateRoleConfig);

router.post('/seed-db', authorize('superadmin'), seedDatabase);

module.exports = router;
