const mongoose = require('mongoose');
const Vendor = require('../models/Vendor');
const { uploadToCloudinary } = require('../config/cloudinary');

const STATS_CACHE_TTL_MS = 60 * 1000;
const vendorStatsCache = new Map();

const SLIM_VENDOR_SELECT = [
  '_id vendorName companyName vendorCode creditPeriod deliveryPeriod email phone mobile contactPerson address gstin industry isActive createdAt',
  'registeredOffice.addressLine1 registeredOffice.addressLine2 registeredOffice.area registeredOffice.city registeredOffice.state registeredOffice.pincode registeredOffice.country',
  'primaryContact.contactPerson primaryContact.mobileNumber primaryContact.email',
  'financialInfo.gstNumber financialInfo.panNumber',
  'tallySync.alias tallySync.gstRegistrationType tallySync.openingBalance tallySync.closingBalance tallySync.guid',
].join(' ');

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function invalidateVendorCache(companyId) {
  if (!companyId) {
    vendorStatsCache.clear();
    return;
  }
  const cid = String(companyId);
  vendorStatsCache.delete(`${cid}|all`);
  vendorStatsCache.delete(`${cid}|emp`);
}

async function getVendorSummaryStats(companyId, isEmployeeOnly = false) {
  const key = `${String(companyId)}|${isEmployeeOnly ? 'emp' : 'all'}`;
  const cached = vendorStatsCache.get(key);
  if (cached && Date.now() - cached.ts < STATS_CACHE_TTL_MS) {
    return cached.value;
  }

  const matchCompanyId =
    typeof companyId === 'string' && mongoose.Types.ObjectId.isValid(companyId)
      ? new mongoose.Types.ObjectId(companyId)
      : companyId;

  const matchStage = { companyId: matchCompanyId };
  if (isEmployeeOnly) matchStage.isActive = true;

  const [agg] = await Vendor.aggregate([
    { $match: matchStage },
    {
      $project: {
        matCount: { $size: { $ifNull: ['$materialsSupplied', []] } },
        city: { $trim: { input: { $ifNull: ['$registeredOffice.city', ''] } } },
        state: { $trim: { input: { $ifNull: ['$registeredOffice.state', ''] } } },
      },
    },
    {
      $group: {
        _id: null,
        totalVendors: { $sum: 1 },
        totalMaterials: { $sum: '$matCount' },
        cities: { $addToSet: '$city' },
        states: { $addToSet: '$state' },
      },
    },
  ]);

  const nonEmptyCities = (agg?.cities || []).filter(Boolean);
  const nonEmptyStates = (agg?.states || []).filter(Boolean);
  const value = {
    totalVendors: agg?.totalVendors || 0,
    totalMaterials: agg?.totalMaterials || 0,
    uniqueLocations: nonEmptyCities.length > 0 ? nonEmptyCities.length : nonEmptyStates.length,
  };
  vendorStatsCache.set(key, { ts: Date.now(), value });
  return value;
}

// @desc    Get all vendors (supports fast server-side pagination via view=slim / view=export)
// @route   GET /api/vendors
// @access  Private
exports.getVendors = async (req, res) => {
  try {
    const {
      search = '',
      isActive,
      industry,
      state,
      view = '',
      includeStats = '',
      page = 1,
      limit = 500
    } = req.query;

    const companyId = req.tenant.companyId;
    const isEmployeeOnly = Boolean(req.user && req.user.role === 'employee');
    const query = { companyId };

    if (isEmployeeOnly) {
      query.isActive = true;
    } else if (isActive !== undefined) {
      query.isActive = isActive === 'true';
    }

    if (industry) query.industry = { $regex: escapeRegex(industry), $options: 'i' };
    if (state) query['registeredOffice.state'] = { $regex: escapeRegex(state), $options: 'i' };

    if (search && search.trim()) {
      const q = escapeRegex(search.trim());
      query.$or = [
        { vendorName: { $regex: q, $options: 'i' } },
        { vendorCode: { $regex: q, $options: 'i' } },
        { companyName: { $regex: q, $options: 'i' } },
        { 'tallySync.alias': { $regex: q, $options: 'i' } },
        { contactPerson: { $regex: q, $options: 'i' } },
        { email: { $regex: q, $options: 'i' } },
        { phone: { $regex: q, $options: 'i' } },
        { mobile: { $regex: q, $options: 'i' } },
        { address: { $regex: q, $options: 'i' } },
        { gstin: { $regex: q, $options: 'i' } },
        { industry: { $regex: q, $options: 'i' } },
        { 'financialInfo.gstNumber': { $regex: q, $options: 'i' } },
        { 'financialInfo.panNumber': { $regex: q, $options: 'i' } },
        { 'financialInfo.msmeNumber': { $regex: q, $options: 'i' } },
        { 'primaryContact.contactPerson': { $regex: q, $options: 'i' } },
        { 'primaryContact.mobileNumber': { $regex: q, $options: 'i' } },
        { 'primaryContact.email': { $regex: q, $options: 'i' } },
        { 'registeredOffice.addressLine1': { $regex: q, $options: 'i' } },
        { 'registeredOffice.addressLine2': { $regex: q, $options: 'i' } },
        { 'registeredOffice.area': { $regex: q, $options: 'i' } },
        { 'registeredOffice.city': { $regex: q, $options: 'i' } },
        { 'registeredOffice.state': { $regex: q, $options: 'i' } },
        { 'registeredOffice.pincode': { $regex: q, $options: 'i' } },
        { 'products.productName': { $regex: q, $options: 'i' } },
        { 'products.productCode': { $regex: q, $options: 'i' } },
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(5000, Math.max(1, parseInt(limit, 10) || 500));
    const skip = (pageNum - 1) * limitNum;

    const isSlimOrExport = view === 'slim' || view === 'export';
    let findQuery = Vendor.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    if (isSlimOrExport) {
      findQuery = findQuery.select(SLIM_VENDOR_SELECT).batchSize(Math.min(limitNum, 2000)).lean();
    } else {
      findQuery = findQuery
        .populate('materialsSupplied.material', 'name code category uom barcode')
        .lean();
    }

    const tasks = [Vendor.countDocuments(query), findQuery];
    if (includeStats === '1') {
      tasks.push(getVendorSummaryStats(companyId, isEmployeeOnly));
    }

    const [total, vendors, stats] = await Promise.all(tasks);

    return res.status(200).json({
      success: true,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(total / limitNum)),
      ...(stats ? { stats } : {}),
      data: vendors,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get single vendor
// @route   GET /api/vendors/:id
// @access  Private
exports.getVendorById = async (req, res) => {
  try {
    const vendor = await Vendor.findOne({ _id: req.params.id, companyId: req.tenant.companyId })
      .populate('materialsSupplied.material', 'name code category uom barcode')
      .lean();
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }
    return res.status(200).json({ success: true, data: vendor });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// Helper function to upload document base64 to Cloudinary
const processDocumentsCloudinary = async (documents = []) => {
  const processedDocs = [];
  for (const doc of documents) {
    let fileUrl = doc.fileUrl;
    if (fileUrl && fileUrl.startsWith('data:')) {
      try {
        const uploadRes = await uploadToCloudinary(fileUrl, 'hrms/vendor_documents');
        if (uploadRes && uploadRes.url) {
          fileUrl = uploadRes.url;
        }
      } catch (err) {
        console.error('Vendor Document Cloudinary upload error:', err.message);
      }
    }
    processedDocs.push({
      ...doc,
      fileUrl,
      uploadedOn: doc.uploadedOn || new Date(),
    });
  }
  return processedDocs;
};

// @desc    Create new vendor
// @route   POST /api/vendors
// @access  Private
exports.createVendor = async (req, res) => {
  try {
    if (!req.body.vendorCode) {
      const count = await Vendor.countDocuments({ companyId: req.tenant.companyId });
      req.body.vendorCode = 'VEND-' + String(10001 + count);
    }

    if (req.body.vendorName && !req.body.companyName) {
      req.body.companyName = req.body.vendorName;
    }

    if (req.body.primaryContact && req.body.primaryContact.contactPerson) {
      req.body.contactPerson = req.body.primaryContact.contactPerson;
      req.body.mobile = req.body.primaryContact.mobileNumber;
    }

    if (req.body.financialInfo && req.body.financialInfo.gstNumber) {
      req.body.gstin = req.body.financialInfo.gstNumber;
    }

    if (req.body.registeredOffice && req.body.registeredOffice.addressLine1) {
      const reg = req.body.registeredOffice;
      req.body.address = `${reg.addressLine1 || ''}, ${reg.city || ''}, ${reg.state || ''} ${reg.pincode || ''}`;
    }

    if (req.body.documents && Array.isArray(req.body.documents)) {
      req.body.documents = await processDocumentsCloudinary(req.body.documents);
    }

    const vendorData = {
      ...req.body,
      companyId: req.tenant.companyId,
      createdBy: req.user ? req.user.id : undefined,
    };

    const vendor = await Vendor.create(vendorData);
    invalidateVendorCache(req.tenant.companyId);
    return res.status(201).json({ success: true, data: vendor });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ success: false, message: 'Vendor code must be unique' });
    }
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Update vendor
// @route   PUT /api/vendors/:id
// @access  Private
exports.updateVendor = async (req, res) => {
  try {
    let vendor = await Vendor.findOne({ _id: req.params.id, companyId: req.tenant.companyId }).select('_id').lean();
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    if (req.body.vendorName && !req.body.companyName) {
      req.body.companyName = req.body.vendorName;
    }

    if (req.body.primaryContact && req.body.primaryContact.contactPerson) {
      req.body.contactPerson = req.body.primaryContact.contactPerson;
      req.body.mobile = req.body.primaryContact.mobileNumber;
    }

    if (req.body.financialInfo && req.body.financialInfo.gstNumber) {
      req.body.gstin = req.body.financialInfo.gstNumber;
    }

    if (req.body.registeredOffice && req.body.registeredOffice.addressLine1) {
      const reg = req.body.registeredOffice;
      req.body.address = `${reg.addressLine1 || ''}, ${reg.city || ''}, ${reg.state || ''} ${reg.pincode || ''}`;
    }

    if (req.body.documents && Array.isArray(req.body.documents)) {
      req.body.documents = await processDocumentsCloudinary(req.body.documents);
    }

    vendor = await Vendor.findOneAndUpdate({ _id: req.params.id, companyId: req.tenant.companyId }, req.body, {
      new: true,
      runValidators: true,
    });

    invalidateVendorCache(req.tenant.companyId);
    return res.status(200).json({ success: true, data: vendor });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Delete vendor
// @route   DELETE /api/vendors/:id
// @access  Private
exports.deleteVendor = async (req, res) => {
  try {
    const vendor = await Vendor.findOne({ _id: req.params.id, companyId: req.tenant.companyId }).select('_id').lean();
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    await Vendor.deleteOne({ _id: req.params.id, companyId: req.tenant.companyId });
    invalidateVendorCache(req.tenant.companyId);
    return res.status(200).json({ success: true, data: {} });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Upload vendor document directly to Cloudinary
// @route   POST /api/vendors/upload-document
// @access  Private
exports.uploadVendorDocument = async (req, res) => {
  try {
    const { file, docType } = req.body;
    if (!file) {
      return res.status(400).json({ success: false, message: 'Please provide file data' });
    }

    const uploadRes = await uploadToCloudinary(file, `company/${req.tenant.companyId}/vendors`);
    if (!uploadRes || !uploadRes.url) {
      return res.status(500).json({ success: false, message: 'Cloudinary upload failed' });
    }

    return res.status(200).json({
      success: true,
      url: uploadRes.url,
      publicId: uploadRes.publicId,
      docType: docType || 'Document'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.invalidateVendorCache = invalidateVendorCache;
