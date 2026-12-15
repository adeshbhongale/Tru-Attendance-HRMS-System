const mongoose = require('mongoose');
const Customer = require('../models/Customer');
const { uploadToCloudinary } = require('../config/cloudinary');

const STATS_CACHE_TTL_MS = 60 * 1000;
const customerStatsCache = new Map();

const SLIM_CUSTOMER_SELECT = [
  '_id customerName customerCode creditPeriod email phone mobile contactPerson address industry isActive createdAt',
  'registeredOffice.addressLine1 registeredOffice.addressLine2 registeredOffice.area registeredOffice.city registeredOffice.state registeredOffice.pincode registeredOffice.country',
  'primaryContact.contactPerson primaryContact.mobileNumber primaryContact.email',
  'financialInfo.gstNumber financialInfo.panNumber',
  'tallySync.alias tallySync.gstRegistrationType tallySync.openingBalance tallySync.closingBalance tallySync.guid',
].join(' ');

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function invalidateCustomerCache(companyId) {
  if (!companyId) {
    customerStatsCache.clear();
    return;
  }
  const cid = String(companyId);
  customerStatsCache.delete(`${cid}|all`);
  customerStatsCache.delete(`${cid}|emp`);
}

async function getCustomerSummaryStats(companyId, isEmployeeOnly = false) {
  const key = `${String(companyId)}|${isEmployeeOnly ? 'emp' : 'all'}`;
  const cached = customerStatsCache.get(key);
  if (cached && Date.now() - cached.ts < STATS_CACHE_TTL_MS) {
    return cached.value;
  }

  const matchCompanyId =
    typeof companyId === 'string' && mongoose.Types.ObjectId.isValid(companyId)
      ? new mongoose.Types.ObjectId(companyId)
      : companyId;

  const matchStage = { companyId: matchCompanyId };
  if (isEmployeeOnly) matchStage.isActive = true;

  const [agg] = await Customer.aggregate([
    { $match: matchStage },
    {
      $project: {
        secCount: { $size: { $ifNull: ['$productionSections', []] } },
        machineCount: {
          $reduce: {
            input: { $ifNull: ['$productionSections', []] },
            initialValue: 0,
            in: {
              $add: [
                '$$value',
                { $size: { $ifNull: ['$$this.installedProducts', []] } },
                {
                  $reduce: {
                    input: { $ifNull: ['$$this.subSections', []] },
                    initialValue: 0,
                    in: {
                      $add: [
                        '$$value',
                        { $size: { $ifNull: ['$$this.installedProducts', []] } },
                      ],
                    },
                  },
                },
              ],
            },
          },
        },
      },
    },
    {
      $group: {
        _id: null,
        totalCustomers: { $sum: 1 },
        totalSections: { $sum: '$secCount' },
        totalMachines: { $sum: '$machineCount' },
      },
    },
  ]);

  const value = {
    totalCustomers: agg?.totalCustomers || 0,
    totalSections: agg?.totalSections || 0,
    totalMachines: agg?.totalMachines || 0,
  };
  customerStatsCache.set(key, { ts: Date.now(), value });
  return value;
}

// @desc    Get all customers (supports fast server-side pagination via view=slim / view=export)
// @route   GET /api/customers
// @access  Private
exports.getCustomers = async (req, res) => {
  try {
    const {
      search = '',
      isActive,
      industry,
      state,
      view = '',
      includeStats = '',
      page = 1,
      limit = 100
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
        { customerName: { $regex: q, $options: 'i' } },
        { customerCode: { $regex: q, $options: 'i' } },
        { 'tallySync.alias': { $regex: q, $options: 'i' } },
        { contactPerson: { $regex: q, $options: 'i' } },
        { email: { $regex: q, $options: 'i' } },
        { phone: { $regex: q, $options: 'i' } },
        { mobile: { $regex: q, $options: 'i' } },
        { address: { $regex: q, $options: 'i' } },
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
        { 'productionSections.sectionName': { $regex: q, $options: 'i' } },
        { 'productionSections.subSections.subSectionName': { $regex: q, $options: 'i' } },
        { 'productionSections.subSections.installedProducts.machineSerialNo': { $regex: q, $options: 'i' } },
        { 'productionSections.subSections.installedProducts.productName': { $regex: q, $options: 'i' } },
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(5000, Math.max(1, parseInt(limit, 10) || 100));
    const skip = (pageNum - 1) * limitNum;

    const isSlimOrExport = view === 'slim' || view === 'export';
    let findQuery = Customer.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    if (isSlimOrExport) {
      findQuery = findQuery.select(SLIM_CUSTOMER_SELECT).batchSize(Math.min(limitNum, 2000)).lean();
    } else {
      findQuery = findQuery
        .populate('productionSections.installedProducts.productRef', 'name imageUrl models')
        .lean();
    }

    const tasks = [Customer.countDocuments(query), findQuery];
    if (includeStats === '1') {
      tasks.push(getCustomerSummaryStats(companyId, isEmployeeOnly));
    }

    const [total, customers, stats] = await Promise.all(tasks);

    return res.status(200).json({
      success: true,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(total / limitNum)),
      ...(stats ? { stats } : {}),
      data: customers,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get single customer
// @route   GET /api/customers/:id
// @access  Private
exports.getCustomerById = async (req, res) => {
  try {
    const customer = await Customer.findOne({ _id: req.params.id, companyId: req.tenant.companyId })
      .populate('productionSections.installedProducts.productRef', 'name imageUrl models')
      .lean();
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }
    return res.status(200).json({ success: true, data: customer });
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
        const uploadRes = await uploadToCloudinary(fileUrl, 'hrms/customer_documents');
        if (uploadRes && uploadRes.url) {
          fileUrl = uploadRes.url;
        }
      } catch (err) {
        console.error('Document Cloudinary upload error:', err.message);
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

// @desc    Create new customer
// @route   POST /api/customers
// @access  Private
exports.createCustomer = async (req, res) => {
  try {
    if (!req.body.customerCode) {
      const count = await Customer.countDocuments({ companyId: req.tenant.companyId });
      req.body.customerCode = 'CUST-' + String(10001 + count);
    }

    if (req.body.primaryContact && req.body.primaryContact.contactPerson) {
      req.body.contactPerson = req.body.primaryContact.contactPerson;
      req.body.mobile = req.body.primaryContact.mobileNumber;
    }

    if (req.body.registeredOffice && req.body.registeredOffice.addressLine1) {
      const reg = req.body.registeredOffice;
      req.body.address = `${reg.addressLine1 || ''}, ${reg.city || ''}, ${reg.state || ''} ${reg.pincode || ''}`;
    }

    if (req.body.documents && Array.isArray(req.body.documents)) {
      req.body.documents = await processDocumentsCloudinary(req.body.documents);
    }

    const customerData = {
      ...req.body,
      companyId: req.tenant.companyId,
      createdBy: req.user ? req.user.id : undefined,
    };

    const customer = await Customer.create(customerData);
    invalidateCustomerCache(req.tenant.companyId);
    return res.status(201).json({ success: true, data: customer });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ success: false, message: 'Customer code must be unique' });
    }
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Update customer
// @route   PUT /api/customers/:id
// @access  Private/Admin
exports.updateCustomer = async (req, res) => {
  try {
    let customer = await Customer.findOne({ _id: req.params.id, companyId: req.tenant.companyId }).select('_id').lean();
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    if (req.body.primaryContact && req.body.primaryContact.contactPerson) {
      req.body.contactPerson = req.body.primaryContact.contactPerson;
      req.body.mobile = req.body.primaryContact.mobileNumber;
    }

    if (req.body.registeredOffice && req.body.registeredOffice.addressLine1) {
      const reg = req.body.registeredOffice;
      req.body.address = `${reg.addressLine1 || ''}, ${reg.city || ''}, ${reg.state || ''} ${reg.pincode || ''}`;
    }

    if (req.body.documents && Array.isArray(req.body.documents)) {
      req.body.documents = await processDocumentsCloudinary(req.body.documents);
    }

    customer = await Customer.findOneAndUpdate({ _id: req.params.id, companyId: req.tenant.companyId }, req.body, {
      new: true,
      runValidators: true,
    });

    invalidateCustomerCache(req.tenant.companyId);
    return res.status(200).json({ success: true, data: customer });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Delete customer
// @route   DELETE /api/customers/:id
// @access  Private/Admin
exports.deleteCustomer = async (req, res) => {
  try {
    const customer = await Customer.findOne({ _id: req.params.id, companyId: req.tenant.companyId }).select('_id').lean();
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    await Customer.deleteOne({ _id: req.params.id, companyId: req.tenant.companyId });
    invalidateCustomerCache(req.tenant.companyId);
    return res.status(200).json({ success: true, data: {} });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Upload customer document directly to Cloudinary
// @route   POST /api/customers/upload-document
// @access  Private
exports.uploadCustomerDocument = async (req, res) => {
  try {
    const { file, docType } = req.body;
    if (!file) {
      return res.status(400).json({ success: false, message: 'Please provide file data' });
    }

    const uploadRes = await uploadToCloudinary(file, `company/${req.tenant.companyId}/customers`);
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

exports.invalidateCustomerCache = invalidateCustomerCache;
