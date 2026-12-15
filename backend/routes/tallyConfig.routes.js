const express = require('express');
const {
  getTallyConfig,
  testTallyUrl,
  upsertTallyConfig,
} = require('../controllers/tallyConfig.controller');
const { protect, authorize } = require('../middleware/auth');

const router = express.Router();

router.use(protect);

router.get('/', getTallyConfig);
router.post('/test', authorize('admin'), testTallyUrl);
router.post('/', authorize('admin'), upsertTallyConfig);
router.put('/', authorize('admin'), upsertTallyConfig);

module.exports = router;
