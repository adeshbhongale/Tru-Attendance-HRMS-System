const Product = require('../models/Product');
const { invalidateProductCache } = require('./products');
const { formatTallyError, resolveTallyConfig } = require('../services/tallyConfigService');
const {
  DEFAULT_TALLY_URL,
  fetchTallyProducts,
  fetchSingleTallyProduct,
  buildProductUpdateSet,
  computeProductDiff,
  applyProductSync,
} = require('../services/tallyProductSyncService');

const PRODUCT_DIFF_SELECT = [
  'name category subCategory fullGroupPath groupPath stockCategory',
  'partNo alias uom additionalUnits denominator conversion',
  'gstApplicable hsnDetailsSource hsnCode hsnDescription hsnSource hsnApplicableFrom hsnClassification',
  'gstRateDetailsSource taxabilityType gstRate cgstRate sgstRate igstRate cessRate cessValuationType',
  'gstCalcType gstSource gstApplicableFrom gstClassification reverseChargeApplicable ineligibleItc isNonGstGoods',
  'typeOfSupply rateOfDuty',
  'isBatchWise trackMfgDate useExpiryDates',
  'openingQty openingRate openingRateUnit openingValue',
  'costingMethod valuationMethod',
  'description notes tallySync',
].join(' ');

// @desc    Compare Tally Stock Items against ERP Products for the current tenant
// @route   GET /api/products/tally-sync/diff
// @access  Private/Admin
exports.getTallyProductDiff = async (req, res) => {
  const companyId = req.tenant?.companyId;
  try {
    const erpProducts = await Product.find({ companyId })
      .select(PRODUCT_DIFF_SELECT)
      .lean();

    let tallyData;
    try {
      tallyData = await fetchTallyProducts({
        companyId,
        companyName: req.query.company || '',
        useCache: req.query.cached === '1',
      });
    } catch (tallyErr) {
      const cfg = await resolveTallyConfig(companyId);
      return res.status(200).json({
        success: true,
        connected: false,
        tallyUrl: cfg.tallyUrl || DEFAULT_TALLY_URL,
        error: formatTallyError(cfg.tallyUrl || DEFAULT_TALLY_URL, tallyErr),
        checkedAt: new Date().toISOString(),
        stockGroups: [],
        summary: {
          tallyTotal: 0,
          erpTotal: erpProducts.length,
          inSync: 0,
          onlyInTally: 0,
          modified: 0,
          onlyInErp: erpProducts.length,
        },
        onlyInTally: [],
        modified: [],
        onlyInErp: [],
      });
    }

    const diff = computeProductDiff(tallyData.items, erpProducts);

    return res.status(200).json({
      success: true,
      connected: true,
      tallyUrl: tallyData.tallyUrl,
      companyName: tallyData.companyName,
      periodFrom: tallyData.periodFrom,
      periodTo: tallyData.periodTo,
      checkedAt: new Date().toISOString(),
      stockGroups: tallyData.stockGroups,
      ...diff,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Apply selected Tally -> ERP stock item imports and updates (one-way pull)
// @route   POST /api/products/tally-sync/apply
// @access  Private/Admin
exports.syncProductsFromTally = async (req, res) => {
  const companyId = req.tenant?.companyId;
  try {
    const {
      importGuids = [],
      updateGuids = [],
      syncAll = false,
      companyName = '',
    } = req.body || {};

    if (!syncAll && !Array.isArray(importGuids) && !Array.isArray(updateGuids)) {
      return res.status(400).json({ success: false, message: 'Provide importGuids, updateGuids, or syncAll=true' });
    }

    const tallyData = await fetchTallyProducts({
      companyId,
      companyName,
      useCache: true,
    });

    let finalImportGuids = Array.isArray(importGuids) ? importGuids : [];
    let finalUpdateGuids = Array.isArray(updateGuids) ? updateGuids : [];

    if (syncAll) {
      const erpProducts = await Product.find({ companyId })
        .select(PRODUCT_DIFF_SELECT)
        .lean();
      const diff = computeProductDiff(tallyData.items, erpProducts);
      finalImportGuids = diff.onlyInTally.map((t) => t.guid);
      finalUpdateGuids = diff.modified.map((m) => m.guid);
    }

    const result = await applyProductSync({
      companyId,
      userId: req.user?.id,
      tallyItems: tallyData.items,
      importGuids: finalImportGuids,
      updateGuids: finalUpdateGuids,
    });

    invalidateProductCache(companyId);

    return res.status(200).json({
      success: true,
      companyName: tallyData.companyName,
      ...result,
    });
  } catch (error) {
    const isConnErr = ['ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT'].includes(error.code);
    return res.status(isConnErr ? 503 : 500).json({
      success: false,
      message: isConnErr
        ? `Unable to reach Tally at ${DEFAULT_TALLY_URL}. Make sure Tally is open.`
        : error.message,
    });
  }
};

// @desc    Fetch ALL raw/UDF/batch/pricing fields for ONE single product from Tally (instant ~30ms, zero Tally load)
// @route   POST /api/products/:id/tally-sync/deep
// @access  Private/Admin
exports.syncSingleProductDeepFromTally = async (req, res) => {
  const companyId = req.tenant?.companyId;
  try {
    const product = await Product.findOne({ _id: req.params.id, companyId });
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const itemName = product.tallySync?.itemName || product.name;
    const { item, companyName } = await fetchSingleTallyProduct({
      companyId,
      itemName,
      companyName: req.body?.companyName || '',
    });

    const $set = buildProductUpdateSet(item, new Date());
    const updated = await Product.findOneAndUpdate(
      { _id: product._id, companyId },
      { $set },
      { new: true }
    );

    invalidateProductCache(companyId);

    return res.status(200).json({
      success: true,
      companyName,
      data: updated,
    });
  } catch (error) {
    const cfg = await resolveTallyConfig(companyId).catch(() => ({ tallyUrl: DEFAULT_TALLY_URL }));
    const isNotFound = error.code === 'TALLY_ITEM_NOT_FOUND';
    const isConnErr = ['ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'TALLY_COMPANY_MISMATCH'].includes(error.code);
    return res.status(isNotFound ? 404 : isConnErr ? 503 : 500).json({
      success: false,
      message: isConnErr ? formatTallyError(cfg.tallyUrl || DEFAULT_TALLY_URL, error) : error.message,
    });
  }
};
