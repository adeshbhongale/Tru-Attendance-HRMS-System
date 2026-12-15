const express = require('express');
const {
  getProductTreeSummary,
  uploadProductImage,
  getProducts,
  getProductById,
  createProduct,
  updateProduct,
  deleteProduct,
} = require('../controllers/products');
const {
  getTallyProductDiff,
  syncProductsFromTally,
  syncSingleProductDeepFromTally,
} = require('../controllers/tallyProductSync');

const router = express.Router();
const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.get('/tree-summary', getProductTreeSummary);
router.post('/upload-image', uploadProductImage);
router.get('/tally-sync/diff', authorize('admin'), getTallyProductDiff);
router.post('/tally-sync/apply', authorize('admin'), syncProductsFromTally);
router.post('/:id/tally-sync/deep', authorize('admin'), syncSingleProductDeepFromTally);

router.route('/')
  .get(getProducts)
  .post(createProduct);

router.route('/:id')
  .get(getProductById)
  .put(updateProduct)
  .delete(deleteProduct);

module.exports = router;
