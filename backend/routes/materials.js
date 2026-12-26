const express = require('express');
const {
  getMaterials,
  getMaterialById,
  createMaterial,
  updateMaterial,
  deleteMaterial,
} = require('../controllers/materials');

const router = express.Router();
const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.route('/')
  .get(getMaterials)
  .post(authorize('admin'), createMaterial);

router.route('/:id')
  .get(getMaterialById)
  .put(authorize('admin'), updateMaterial)
  .delete(authorize('admin'), deleteMaterial);

module.exports = router;
