const express = require('express');
const multer = require('multer');
const {
    getEmployees,
    getEmployeeById,
    addEmployee,
    updateEmployee,
    deleteEmployee,
    bulkUpload,
    exportEmployees,
    uploadEmployeeDocument,
    getEmployeeMaterialClearance,
} = require('../controllers/employees');

const router = express.Router();
const storage = multer.memoryStorage();
const upload = multer({ storage });

const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.get('/', getEmployees);
router.get('/me', getEmployeeById);
router.get('/export', authorize('admin'), exportEmployees);
router.post('/upload-document', authorize('admin'), uploadEmployeeDocument);
router.post('/', authorize('admin'), upload.single('profileImage'), addEmployee);
router.post('/bulk-upload', authorize('admin'), upload.single('file'), bulkUpload);
router.get('/:id/material-clearance', authorize('admin'), getEmployeeMaterialClearance);
router.get('/:id', getEmployeeById);
router.put('/:id', authorize('admin'), upload.single('profileImage'), updateEmployee);
router.delete('/:id', authorize('admin'), deleteEmployee);

module.exports = router;
