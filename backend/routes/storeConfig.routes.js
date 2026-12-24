const express = require('express');
const {
  getStoreConfig,
  upsertStoreConfig,
  previewTallyConnection,
  getMyApprovers,
} = require('../controllers/storeConfig.controller');

const router = express.Router();

const { protect, authorize } = require('../middleware/auth');

router.use(protect);

// Resolved hierarchy approvers for the logged-in employee (Reporting Manager, Material MG + Optional, DC FOC/Invoice MG + Optional)
router.get('/my-approvers', getMyApprovers);

// Only SuperAdmin or appropriate roles can manage store config
router.route('/')
  .get(getStoreConfig)
  .post(authorize('superadmin', 'TCSA1', 'admin', 'company_admin'), upsertStoreConfig);

// Preview live Tally connection, open companies, and godowns from Store Config page
router.route('/tally-preview')
  .get(authorize('superadmin', 'TCSA1', 'admin', 'company_admin'), previewTallyConnection)
  .post(authorize('superadmin', 'TCSA1', 'admin', 'company_admin'), previewTallyConnection);

module.exports = router;
