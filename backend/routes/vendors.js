const express = require('express');
const {
  getVendors,
  getVendorById,
  createVendor,
  updateVendor,
  deleteVendor,
  uploadVendorDocument,
} = require('../controllers/vendors');
const {
  getTallyVendorDiff,
  syncVendorsFromTally,
} = require('../controllers/tallyVendorSync');

const router = express.Router();
const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.get('/tally-sync/diff', authorize('admin'), getTallyVendorDiff);
router.post('/tally-sync/apply', authorize('admin'), syncVendorsFromTally);

router.post('/upload-document', uploadVendorDocument);

router.route('/')
  .get(getVendors)
  .post(createVendor);

router.route('/:id')
  .get(getVendorById)
  .put(updateVendor)
  .delete(deleteVendor);

module.exports = router;
