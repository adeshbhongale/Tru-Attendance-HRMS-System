const express = require('express');
const {
  getStoreConfig,
  upsertStoreConfig,
  previewTallyConnection,
} = require('../controllers/storeConfig.controller');

const router = express.Router();

const { protect, authorize } = require('../middleware/auth');

router.use(protect);

// Only SuperAdmin or appropriate roles can manage store config
router.route('/')
  .get(getStoreConfig)
  .post(authorize('superadmin', 'TCSA1', 'admin', 'company_admin'), upsertStoreConfig);

// Preview live Tally connection, open companies, and godowns from Store Config page
router.route('/tally-preview')
  .get(authorize('superadmin', 'TCSA1', 'admin', 'company_admin'), previewTallyConnection)
  .post(authorize('superadmin', 'TCSA1', 'admin', 'company_admin'), previewTallyConnection);

module.exports = router;
