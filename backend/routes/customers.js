const express = require('express');
const {
  getCustomers,
  getCustomerById,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  uploadCustomerDocument,
} = require('../controllers/customers');
const {
  getTallyCustomerDiff,
  syncCustomersFromTally,
} = require('../controllers/tallyCustomerSync');

const router = express.Router();

const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.post('/upload-document', uploadCustomerDocument);
router.get('/tally-sync/diff', authorize('admin'), getTallyCustomerDiff);
router.post('/tally-sync/apply', authorize('admin'), syncCustomersFromTally);

router.route('/')
  .get(getCustomers)
  .post(createCustomer);

router.route('/:id')
  .get(getCustomerById)
  .put(authorize('admin'), updateCustomer)
  .delete(authorize('admin'), deleteCustomer);

module.exports = router;
