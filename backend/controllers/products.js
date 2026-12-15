const mongoose = require('mongoose');
const Product = require('../models/Product');
const { uploadToCloudinary } = require('../config/cloudinary');

const CACHE_TTL_MS = 60 * 1000;
const treeSummaryCache = new Map();
const queryCache = new Map();

// Slim projection for Product Master table rows (keeps payload small & fast)
const SLIM_PRODUCT_SELECT = [
  '_id name category subCategory fullGroupPath groupPath',
  'partNo alias uom additionalUnits',
  'hsnCode hsnDescription hsnSource gstSource gstRate taxabilityType typeOfSupply',
  'isBatchWise trackMfgDate useExpiryDates autoFillQtyOutward itemQty',
  'openingQty openingRate openingValue closingStock closingRate closingValue',
  'description imageUrl images',
].join(' ');

// Lean projection for PDF / Excel exports (all Tally columns, excludes heavy images/batches/models)
const EXPORT_PRODUCT_SELECT = [
  '_id name category subCategory fullGroupPath groupPath',
  'partNo alias uom additionalUnits',
  'gstApplicable hsnCode hsnDescription hsnSource gstSource taxabilityType',
  'gstRate cgstRate sgstRate igstRate cessRate typeOfSupply rateOfDuty',
  'isBatchWise trackMfgDate useExpiryDates',
  'openingQty openingRate openingValue closingStock closingRate closingValue',
  'costingMethod valuationMethod',
].join(' ');

function invalidateProductCache(companyId) {
  if (!companyId) {
    treeSummaryCache.clear();
    queryCache.clear();
    return;
  }
  const cid = String(companyId);
  treeSummaryCache.delete(cid);
  const prefix = `${cid}|`;
  for (const key of queryCache.keys()) {
    if (key.startsWith(prefix)) {
      queryCache.delete(key);
    }
  }
}

function setBoundedCache(map, key, value, maxEntries = 80) {
  if (map.size >= maxEntries && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { ts: Date.now(), value });
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeSegments(doc) {
  if (Array.isArray(doc?.groupPath) && doc.groupPath.length > 0) {
    const clean = doc.groupPath.map((s) => String(s || '').trim()).filter(Boolean);
    if (clean.length > 0) return clean;
  }
  const cat = String(doc?.category || '').trim() || 'Uncategorized';
  const subs = String(doc?.subCategory || '')
    .split('>')
    .map((s) => s.trim())
    .filter(Boolean);
  return [cat, ...subs];
}

async function maybeUploadImageToCloudinary(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || !trimmed.startsWith('data:image/')) return trimmed;
  try {
    const uploaded = await uploadToCloudinary(trimmed, 'trucode/products');
    if (uploaded?.url) return uploaded.url;
  } catch (err) {
    console.warn('Product image Cloudinary upload fallback to inline data:', err.message);
  }
  return trimmed;
}

async function normalizeProductImagesPayload(body) {
  if (!body || typeof body !== 'object') return body;
  const next = { ...body };
  if (typeof next.imageUrl === 'string' && next.imageUrl.startsWith('data:image/')) {
    next.imageUrl = await maybeUploadImageToCloudinary(next.imageUrl);
  }
  if (Array.isArray(next.images) && next.images.some((img) => typeof img === 'string' && img.startsWith('data:image/'))) {
    next.images = await Promise.all(next.images.map(maybeUploadImageToCloudinary));
  }
  return next;
}

// @desc    Get lightweight category / subcategory tree summary with item counts (~3 KB)
// @route   GET /api/products/tree-summary
// @access  Private
exports.getProductTreeSummary = async (req, res) => {
  try {
    const companyId = req.tenant.companyId;
    const cid = String(companyId);

    const cached = treeSummaryCache.get(cid);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return res.status(200).json(cached.value);
    }

    const matchCompanyId =
      typeof companyId === 'string' && mongoose.Types.ObjectId.isValid(companyId)
        ? new mongoose.Types.ObjectId(companyId)
        : companyId;

    const buckets = await Product.aggregate([
      { $match: { companyId: matchCompanyId } },
      {
        $group: {
          _id: {
            category: { $ifNull: ['$category', ''] },
            subCategory: { $ifNull: ['$subCategory', ''] },
            groupPath: { $ifNull: ['$groupPath', []] },
          },
          count: { $sum: 1 },
        },
      },
    ]);

    const pathCounts = new Map();
    const categoryCounts = new Map();
    const subCategoryCountsByCat = new Map();
    let totalProducts = 0;

    for (const b of buckets) {
      const count = b.count || 0;
      if (count <= 0) continue;
      totalProducts += count;

      const segments = normalizeSegments(b._id);
      const pathKey = segments.join(' > ');
      const topCat = segments[0] || 'Uncategorized';
      const subPath = segments.slice(1).join(' > ');

      const existing = pathCounts.get(pathKey);
      if (existing) {
        existing.count += count;
      } else {
        pathCounts.set(pathKey, { pathKey, segments, count });
      }

      categoryCounts.set(topCat, (categoryCounts.get(topCat) || 0) + count);
      if (subPath) {
        if (!subCategoryCountsByCat.has(topCat)) {
          subCategoryCountsByCat.set(topCat, new Map());
        }
        const subMap = subCategoryCountsByCat.get(topCat);
        subMap.set(subPath, (subMap.get(subPath) || 0) + count);
      }
    }

    const categories = Array.from(categoryCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    const subCategoriesByCategory = {};
    for (const [cat, subMap] of subCategoryCountsByCat.entries()) {
      subCategoriesByCategory[cat] = Array.from(subMap.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }

    const groups = Array.from(pathCounts.values()).sort((a, b) =>
      a.pathKey.localeCompare(b.pathKey, undefined, { sensitivity: 'base' })
    );

    const payload = {
      success: true,
      totalProducts,
      categories,
      subCategoriesByCategory,
      groups,
    };

    treeSummaryCache.set(cid, { ts: Date.now(), value: payload });
    return res.status(200).json(payload);
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Upload a single product image to Cloudinary (keeps MongoDB documents tiny)
// @route   POST /api/products/upload-image
// @access  Private
exports.uploadProductImage = async (req, res) => {
  try {
    const raw = req.body?.image || req.body?.file;
    if (!raw || typeof raw !== 'string') {
      return res.status(400).json({ success: false, message: 'No image data provided' });
    }
    const uploaded = await uploadToCloudinary(raw, 'trucode/products');
    if (!uploaded?.url) {
      return res.status(400).json({ success: false, message: 'Image upload returned no URL' });
    }
    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId || uploaded.public_id || '',
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Image upload failed' });
  }
};

// @desc    Get products (supports lean/slim/export projections, exactPath lazy folder loading, search & caching)
// @route   GET /api/products
// @access  Private
exports.getProducts = async (req, res) => {
  try {
    const {
      search = '',
      category = '',
      subCategory = '',
      exactPath = '',
      view = '',
      page = 1,
      limit = 2000,
    } = req.query;

    const companyId = req.tenant.companyId;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(5000, Math.max(1, parseInt(limit, 10) || 2000));
    const skip = (pageNum - 1) * limitNum;

    // Serve repeat slim/export/folder reads from short in-memory cache (< 10ms)
    const cacheKey = `${String(companyId)}|${view}|${category}|${subCategory}|${exactPath}|${search.trim().toLowerCase()}|${pageNum}|${limitNum}`;
    if (!search && (view === 'slim' || view === 'export')) {
      const cached = queryCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
        return res.status(200).json(cached.value);
      }
    }

    const andConditions = [{ companyId }];

    if (exactPath) {
      const cleanPath = String(exactPath).trim();
      if (cleanPath === 'Uncategorized') {
        andConditions.push({
          $or: [
            { category: '' },
            { category: null },
            { category: { $exists: false } },
            { category: 'Uncategorized' },
          ],
        });
        andConditions.push({
          $or: [
            { subCategory: '' },
            { subCategory: null },
            { subCategory: { $exists: false } },
          ],
        });
      } else {
        const parts = cleanPath.split('>').map((s) => s.trim()).filter(Boolean);
        const topCat = parts[0] || '';
        const subStr = parts.slice(1).join(' > ');
        andConditions.push({
          $or: [
            { fullGroupPath: cleanPath },
            {
              category: topCat,
              subCategory: subStr ? subStr : { $in: ['', null] },
            },
          ],
        });
      }
    } else {
      if (category) {
        if (category === 'Uncategorized') {
          andConditions.push({
            $or: [
              { category: '' },
              { category: null },
              { category: { $exists: false } },
              { category: 'Uncategorized' },
            ],
          });
        } else {
          andConditions.push({ category });
        }
      }
      if (subCategory) {
        andConditions.push({ subCategory });
      }
    }

    if (search && search.trim()) {
      const q = escapeRegex(search.trim());
      andConditions.push({
        $or: [
          { name: { $regex: q, $options: 'i' } },
          { category: { $regex: q, $options: 'i' } },
          { subCategory: { $regex: q, $options: 'i' } },
          { stockCategory: { $regex: q, $options: 'i' } },
          { partNo: { $regex: q, $options: 'i' } },
          { alias: { $regex: q, $options: 'i' } },
          { hsnCode: { $regex: q, $options: 'i' } },
          { hsnDescription: { $regex: q, $options: 'i' } },
          { hsnSource: { $regex: q, $options: 'i' } },
          { gstSource: { $regex: q, $options: 'i' } },
          { taxabilityType: { $regex: q, $options: 'i' } },
          { typeOfSupply: { $regex: q, $options: 'i' } },
          { description: { $regex: q, $options: 'i' } },
          { notes: { $regex: q, $options: 'i' } },
          { 'models.modelName': { $regex: q, $options: 'i' } },
          { 'models.description': { $regex: q, $options: 'i' } },
          { 'models.serialNumbers': { $regex: q, $options: 'i' } },
        ],
      });
    }

    const query = andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    let findQuery = Product.find(query)
      .sort({ name: 1 })
      .skip(skip)
      .limit(limitNum)
      .batchSize(Math.min(limitNum, 2000))
      .lean();

    if (view === 'slim') {
      findQuery = findQuery.select(SLIM_PRODUCT_SELECT);
    } else if (view === 'export') {
      findQuery = findQuery.select(EXPORT_PRODUCT_SELECT);
    }

    // Skip extra countDocuments round-trip on page 1 when fewer than limit rows are returned
    let products;
    let total;
    if (pageNum === 1) {
      products = await findQuery;
      total = products.length < limitNum ? products.length : await Product.countDocuments(query);
    } else {
      [total, products] = await Promise.all([Product.countDocuments(query), findQuery]);
    }

    const payload = {
      success: true,
      total,
      data: products,
    };

    if (!search && (view === 'slim' || view === 'export')) {
      setBoundedCache(queryCache, cacheKey, payload);
    }

    return res.status(200).json(payload);
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get single product (full document for View & Edit modals)
// @route   GET /api/products/:id
// @access  Private
exports.getProductById = async (req, res) => {
  try {
    const product = await Product.findOne({
      _id: req.params.id,
      companyId: req.tenant.companyId,
    }).lean();
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }
    return res.status(200).json({ success: true, data: product });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Create new product
// @route   POST /api/products
// @access  Private
exports.createProduct = async (req, res) => {
  try {
    const normalizedBody = await normalizeProductImagesPayload(req.body);
    const product = await Product.create({
      ...normalizedBody,
      companyId: req.tenant.companyId,
      createdBy: req.user ? req.user.id : null,
    });

    invalidateProductCache(req.tenant.companyId);
    return res.status(201).json({ success: true, data: product });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Update product
// @route   PUT /api/products/:id
// @access  Private
exports.updateProduct = async (req, res) => {
  try {
    const existing = await Product.findOne({ _id: req.params.id, companyId: req.tenant.companyId }).select('_id').lean();
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const normalizedBody = await normalizeProductImagesPayload(req.body);
    const product = await Product.findOneAndUpdate(
      { _id: req.params.id, companyId: req.tenant.companyId },
      normalizedBody,
      {
        new: true,
        runValidators: true,
      }
    ).lean();

    invalidateProductCache(req.tenant.companyId);
    return res.status(200).json({ success: true, data: product });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Delete product
// @route   DELETE /api/products/:id
// @access  Private
exports.deleteProduct = async (req, res) => {
  try {
    const existing = await Product.findOne({ _id: req.params.id, companyId: req.tenant.companyId }).select('_id').lean();
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    await Product.deleteOne({ _id: req.params.id, companyId: req.tenant.companyId });
    invalidateProductCache(req.tenant.companyId);
    return res.status(200).json({ success: true, data: {} });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

exports.invalidateProductCache = invalidateProductCache;
