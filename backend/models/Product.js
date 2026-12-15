const mongoose = require('mongoose');

const ProductModelSchema = new mongoose.Schema({
  modelName: {
    type: String,
    required: [true, 'Please add a model name'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
    default: '',
  },
  installationDate: {
    type: Date,
  },
  serialNumbers: [
    {
      type: String,
      trim: true,
    },
  ],
});

const ProductSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: [true, 'Product must belong to a company'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Please add a product name'],
      trim: true,
    },
    // Tally Stock Group hierarchy (Category -> Subcategory)
    category: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    subCategory: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    fullGroupPath: {
      type: String,
      trim: true,
      default: '',
    },
    groupPath: [
      {
        type: String,
        trim: true,
      },
    ],
    partNo: {
      type: String,
      trim: true,
      default: '',
    },
    alias: {
      type: String,
      trim: true,
      default: '',
    },
    uom: {
      type: String,
      trim: true,
      default: 'Nos',
    },
    stockCategory: {
      type: String,
      trim: true,
      default: '',
    },
    // Alternate Units
    additionalUnits: {
      type: String,
      trim: true,
      default: '',
    },
    denominator: {
      type: Number,
      default: 0,
    },
    conversion: {
      type: Number,
      default: 0,
    },
    // Statutory / GST Details (Direct or Inherited from Stock Group / Company)
    gstApplicable: {
      type: String,
      trim: true,
      default: 'Applicable',
    },
    hsnDetailsSource: {
      type: String,
      trim: true,
      default: '',
    },
    hsnCode: {
      type: String,
      trim: true,
      default: '',
    },
    hsnDescription: {
      type: String,
      trim: true,
      default: '',
    },
    hsnSource: {
      type: String,
      trim: true,
      default: '',
    },
    hsnApplicableFrom: {
      type: String,
      trim: true,
      default: '',
    },
    hsnClassification: {
      type: String,
      trim: true,
      default: '',
    },
    gstRateDetailsSource: {
      type: String,
      trim: true,
      default: '',
    },
    taxabilityType: {
      type: String,
      trim: true,
      default: '',
    },
    gstRate: {
      type: Number,
      default: 0,
    },
    cgstRate: {
      type: Number,
      default: 0,
    },
    sgstRate: {
      type: Number,
      default: 0,
    },
    igstRate: {
      type: Number,
      default: 0,
    },
    cessRate: {
      type: Number,
      default: 0,
    },
    cessValuationType: {
      type: String,
      trim: true,
      default: '',
    },
    gstCalcType: {
      type: String,
      trim: true,
      default: '',
    },
    gstSource: {
      type: String,
      trim: true,
      default: '',
    },
    gstApplicableFrom: {
      type: String,
      trim: true,
      default: '',
    },
    gstClassification: {
      type: String,
      trim: true,
      default: '',
    },
    reverseChargeApplicable: {
      type: Boolean,
      default: false,
    },
    ineligibleItc: {
      type: Boolean,
      default: false,
    },
    isNonGstGoods: {
      type: Boolean,
      default: false,
    },
    typeOfSupply: {
      type: String,
      trim: true,
      default: 'Goods',
    },
    rateOfDuty: {
      type: String,
      trim: true,
      default: '',
    },
    // Additional, Batch & Outward Auto-Fill Details
    isBatchWise: {
      type: Boolean,
      default: false,
    },
    trackMfgDate: {
      type: Boolean,
      default: false,
    },
    useExpiryDates: {
      type: Boolean,
      default: false,
    },
    autoFillQtyOutward: {
      type: Boolean,
      default: false,
    },
    itemQty: {
      type: String,
      trim: true,
      default: '',
    },
    // Opening, Closing & Movement Stock Details
    openingQty: {
      type: String,
      trim: true,
      default: '',
    },
    openingRate: {
      type: String,
      trim: true,
      default: '',
    },
    openingRateUnit: {
      type: String,
      trim: true,
      default: '',
    },
    openingValue: {
      type: Number,
      default: 0,
    },
    closingStock: {
      type: String,
      trim: true,
      default: '',
    },
    closingRate: {
      type: String,
      trim: true,
      default: '',
    },
    closingRateUnit: {
      type: String,
      trim: true,
      default: '',
    },
    closingValue: {
      type: Number,
      default: 0,
    },
    inwardQty: {
      type: String,
      trim: true,
      default: '',
    },
    inwardValue: {
      type: Number,
      default: 0,
    },
    outwardQty: {
      type: String,
      trim: true,
      default: '',
    },
    outwardValue: {
      type: Number,
      default: 0,
    },
    openingBatches: [
      {
        godownName: { type: String, trim: true, default: '' },
        batchName: { type: String, trim: true, default: '' },
        mfgDate: { type: String, trim: true, default: '' },
        expiryDate: { type: String, trim: true, default: '' },
        qty: { type: String, trim: true, default: '' },
        rate: { type: String, trim: true, default: '' },
        amount: { type: Number, default: 0 },
      },
    ],
    // Costing, Valuation, Standard Rates, MRP & Reorder
    costingMethod: {
      type: String,
      trim: true,
      default: '',
    },
    valuationMethod: {
      type: String,
      trim: true,
      default: '',
    },
    standardCost: {
      type: String,
      trim: true,
      default: '',
    },
    standardCostDate: {
      type: String,
      trim: true,
      default: '',
    },
    standardPrice: {
      type: String,
      trim: true,
      default: '',
    },
    standardPriceDate: {
      type: String,
      trim: true,
      default: '',
    },
    mrpRate: {
      type: String,
      trim: true,
      default: '',
    },
    mrpInclusiveOfTax: {
      type: Boolean,
      default: false,
    },
    reorderLevel: {
      type: String,
      trim: true,
      default: '',
    },
    minOrderQty: {
      type: String,
      trim: true,
      default: '',
    },
    ignoreNegativeBalances: {
      type: Boolean,
      default: false,
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    // Catch-all for any Tally custom TDL / UDF fields
    tallyCustomFields: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    imageUrl: {
      type: String,
      trim: true,
      default: '',
    },
    images: [
      {
        type: String,
        trim: true,
      },
    ],
    models: [ProductModelSchema],
    tallySync: {
      guid: { type: String, trim: true },
      masterId: { type: String, trim: true },
      alterId: { type: Number },
      itemName: { type: String, trim: true },
      stockGroup: { type: String, trim: true },
      stockCategory: { type: String, trim: true },
      lastSyncedAt: { type: Date },
    },
    createdBy: {
      type: mongoose.Schema.ObjectId,
      ref: 'User',
    },
  },
  { timestamps: true }
);

ProductSchema.index({ companyId: 1, name: 1 });
ProductSchema.index({ companyId: 1, category: 1, subCategory: 1, name: 1 });
ProductSchema.index({ companyId: 1, fullGroupPath: 1, name: 1 });
ProductSchema.index({ companyId: 1, 'tallySync.guid': 1 }, { sparse: true });

module.exports = mongoose.model('Product', ProductSchema);
