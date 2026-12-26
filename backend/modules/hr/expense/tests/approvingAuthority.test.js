/**
 * Expense Approving Authority Matrix tests:
 * - Accommodation / Lodging (Full Payment)         -> Departmental VP + CFO
 * - Food / Travel / Local Conveyance (Full Payment, standalone) -> Departmental VP ONLY (no CFO)
 * - Food / Travel / Conveyance combined with Lodging / Stock / Other (Full Payment) -> Departmental VP + CFO
 * - Other Claims beyond limits (no Full Payment)   -> Reporting Manager ONLY (no CFO)
 * - Stock Item Purchase                            -> Departmental VP + CFO
 * - Fallbacks & Escalations:
 *   - No Departmental VP -> Default VP -> CEO
 *   - Departmental VP is submitter or tagged on claim -> escalates to CEO
 *
 * Run: node --test modules/hr/expense/tests/approvingAuthority.test.js   (from backend/)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const express = require('express');
const request = require('supertest');

let MongoMemoryReplSet;
try { ({ MongoMemoryReplSet } = require('mongodb-memory-server')); } catch (_) { /* optional */ }

const ExpenseClaim = require('../models/ExpenseClaim');
const ExpensePolicy = require('../models/ExpensePolicy');
const ExpenseEntitlement = require('../models/ExpenseEntitlement');
const ExpenseFinanceHead = require('../models/ExpenseFinanceHead');
const CompanyExecutiveConfig = require('../../../../models/CompanyExecutiveConfig');
const User = require('../../../../models/User');
const rules = require('../services/claimRules');
const finance = require('../services/financeApprovalService');

// ─── Part 1: Pure Unit Tests for Authority Matrix ───────────────────────────

test('Unit: resolveApprovalAuthority & needsFinanceApproval enforce exact expense-type matrix', () => {
  // 1. Standalone Food / Travel / Local Conveyance Full Payment -> Departmental VP ONLY (NO CFO)
  for (const expType of ['FOOD', 'TRAVEL', 'CONVEYANCE']) {
    const claim = {
      claimMode: 'NORMAL',
      expenseType: expType,
      requestedAmount: 2000,
      entries: [{ expenseType: expType, requestedAmount: 2000 }],
      fullPayment: { requested: true, reason: 'Exceeded limit' },
    };
    const auth = rules.resolveApprovalAuthority(claim);
    assert.equal(auth.kind, 'FULL_PAYMENT', `${expType} FP kind`);
    assert.equal(auth.firstApproverType, 'DEPARTMENTAL_VP', `${expType} FP -> Departmental VP`);
    assert.equal(auth.isVpOnlyFullPayment, true, `${expType} FP is VP-only`);
    assert.equal(auth.requiresCfo, false, `${expType} FP must NOT require CFO`);
    assert.equal(finance.needsFinanceApproval(claim), false, `${expType} FP needsFinanceApproval must be false`);
  }

  // 2. Combined Food + Travel Full Payment (only food/travel-related) -> Departmental VP ONLY (NO CFO)
  const foodTravelFp = {
    claimMode: 'NORMAL',
    claimType: 'COMBINE',
    requestedAmount: 2500,
    entries: [
      { expenseType: 'FOOD', requestedAmount: 1000 },
      { expenseType: 'TRAVEL', requestedAmount: 1500 },
    ],
    fullPayment: { requested: true, reason: 'Client trip' },
  };
  assert.equal(rules.resolveApprovalAuthority(foodTravelFp).firstApproverType, 'DEPARTMENTAL_VP');
  assert.equal(rules.resolveApprovalAuthority(foodTravelFp).requiresCfo, false);
  assert.equal(finance.needsFinanceApproval(foodTravelFp), false);

  // 3. Lodging Full Payment (with or without Food) -> Departmental VP + CFO
  const lodgingFp = {
    claimMode: 'LODGING',
    expenseType: 'LODGING',
    requestedAmount: 6000,
    fullPayment: { requested: true, reason: 'Peak season hotel rate' },
  };
  assert.equal(rules.resolveApprovalAuthority(lodgingFp).firstApproverType, 'DEPARTMENTAL_VP');
  assert.equal(rules.resolveApprovalAuthority(lodgingFp).requiresCfo, true);
  assert.equal(finance.needsFinanceApproval(lodgingFp), true);

  const lodgingFoodFp = {
    claimMode: 'LODGING',
    expenseType: 'LODGING',
    includeFood: true,
    foodEntries: [{ requestedAmount: 1200 }],
    requestedAmount: 6000,
    fullPayment: { requested: true, reason: 'Hotel + meals' },
  };
  assert.equal(rules.resolveApprovalAuthority(lodgingFoodFp).firstApproverType, 'DEPARTMENTAL_VP');
  assert.equal(rules.resolveApprovalAuthority(lodgingFoodFp).requiresCfo, true);
  assert.equal(finance.needsFinanceApproval(lodgingFoodFp), true);

  // 4. Food or Travel combined with Other / Stock Purchase (Full Payment) -> Departmental VP + CFO
  const foodOtherFp = {
    claimMode: 'NORMAL',
    claimType: 'COMBINE',
    entries: [
      { expenseType: 'FOOD', requestedAmount: 1000 },
      { expenseType: 'OTHER', requestedAmount: 800 },
    ],
    fullPayment: { requested: true, reason: 'Combined claim' },
  };
  assert.equal(rules.resolveApprovalAuthority(foodOtherFp).firstApproverType, 'DEPARTMENTAL_VP');
  assert.equal(rules.resolveApprovalAuthority(foodOtherFp).requiresCfo, true);
  assert.equal(finance.needsFinanceApproval(foodOtherFp), true);

  const travelSpFp = {
    claimMode: 'NORMAL',
    claimType: 'COMBINE',
    entries: [
      { expenseType: 'TRAVEL', requestedAmount: 1500 },
      { expenseType: 'STOCK_PURCHASE', requestedAmount: 2000 },
    ],
    fullPayment: { requested: true, reason: 'Travel + Stock' },
  };
  assert.equal(rules.resolveApprovalAuthority(travelSpFp).firstApproverType, 'DEPARTMENTAL_VP');
  assert.equal(rules.resolveApprovalAuthority(travelSpFp).requiresCfo, true);
  assert.equal(finance.needsFinanceApproval(travelSpFp), true);

  // 5. Stock Item Purchase (without Full Payment) -> Departmental VP + CFO
  const stockPurchase = {
    claimMode: 'NORMAL',
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 500,
    entries: [{ expenseType: 'STOCK_PURCHASE', requestedAmount: 500 }],
    fullPayment: { requested: false },
  };
  assert.equal(rules.resolveApprovalAuthority(stockPurchase, { directLimit: 1000 }).firstApproverType, 'DEPARTMENTAL_VP');
  assert.equal(rules.resolveApprovalAuthority(stockPurchase, { directLimit: 1000 }).requiresCfo, true);
  assert.equal(finance.needsFinanceApproval(stockPurchase), true);

  // 6. Other Claims beyond limit (without Full Payment) -> Reporting Manager ONLY (NO CFO)
  const otherBeyond = {
    claimMode: 'NORMAL',
    expenseType: 'OTHER',
    requestedAmount: 900,
    entries: [{ expenseType: 'OTHER', requestedAmount: 900 }],
    fullPayment: { requested: false },
  };
  const otherAuth = rules.resolveApprovalAuthority(otherBeyond, { directLimit: 500 });
  assert.equal(otherAuth.kind, 'OTHER_EXPENSE');
  assert.equal(otherAuth.firstApproverType, 'REPORTING_MANAGER');
  assert.equal(otherAuth.requiresCfo, false);
  assert.equal(finance.needsFinanceApproval(otherBeyond), false);

  // 7. Standard Lodging / Food / Travel without Full Payment -> NONE (Direct to Accounts)
  for (const expType of ['FOOD', 'TRAVEL', 'CONVEYANCE']) {
    const std = { claimMode: 'NORMAL', expenseType: expType, requestedAmount: 5000, entries: [{ expenseType: expType, requestedAmount: 5000 }], fullPayment: { requested: false } };
    assert.equal(rules.resolveApprovalAuthority(std).kind, 'NONE');
  }
  assert.equal(rules.resolveApprovalAuthority({ claimMode: 'LODGING', expenseType: 'LODGING', requestedAmount: 8000, fullPayment: { requested: false } }).kind, 'NONE');
});

// ─── Part 2: End-to-End Integration Tests with CompanyExecutiveConfig ───────

const companyId = new mongoose.Types.ObjectId();
const id = () => new mongoose.Types.ObjectId();
const ids = {
  ceo: id(),
  cfo: id(),
  salesVp: id(),
  defaultVp: id(),
  salesAvp: id(),
  salesGm: id(),
  rm: id(),
  salesEmp: id(),
  opsEmp: id(),
  vpAditya: id(),
  vpPreetam: id(),
  ceoMinal: id(),
  vpNikhil: id(),
  realCompanyAdmin: id(),
};

const U = {
  ceo: { _id: ids.ceo, name: 'Minal CEO', role: 'ceo', designation: 'Chief Executive Officer', department: 'Executive', companyId },
  cfo: { _id: ids.cfo, name: 'Chitra CFO', role: 'employee', designation: 'Chief Financial Officer', department: 'Finance', companyId },
  salesVp: { _id: ids.salesVp, name: 'Vikram Sales VP', role: 'vp', designation: 'Vice President Sales', department: 'Sales', companyId },
  defaultVp: { _id: ids.defaultVp, name: 'Deepak Default VP', role: 'vp', designation: 'Vice President', department: 'Corporate', companyId },
  salesAvp: { _id: ids.salesAvp, name: 'Arjun Sales AVP', role: 'avp', roleCode: 'AVP', designation: 'Assistant Vice President', department: 'Sales', reportsTo: ids.salesVp, companyId },
  salesGm: { _id: ids.salesGm, name: 'Gaurav Sales GM', role: 'general_manager', roleCode: 'GM', designation: 'General Manager', department: 'Sales', reportsTo: ids.salesVp, companyId },
  rm: { _id: ids.rm, name: 'Ramesh RM', role: 'manager', designation: 'Sales Manager', department: 'Sales', companyId },
  salesEmp: { _id: ids.salesEmp, name: 'Esha Sales', role: 'employee', designation: 'Sales Engineer', department: 'Sales', reportsTo: ids.rm, companyId },
  opsEmp: { _id: ids.opsEmp, name: 'Omkar Ops', role: 'employee', designation: 'Ops Engineer', department: 'Operations', reportsTo: ids.rm, companyId },
  // Production-realistic VP/CEO users stored with role: 'admin' + roleCode + roleLevel
  vpAditya: { _id: ids.vpAditya, name: 'Aditya Kashyap', role: 'admin', roleCode: 'TCSS3A', roleLevel: 3, designation: 'management', department: 'Software & Systems', companyId },
  vpPreetam: { _id: ids.vpPreetam, name: 'Preetam Dige', role: 'admin', roleCode: 'TCAC3A', roleLevel: 3, designation: 'management', department: 'Accounts & Purchase Department', companyId },
  ceoMinal: { _id: ids.ceoMinal, name: 'Minal patil', role: 'admin', roleCode: 'TCDR2A', roleLevel: 2, designation: 'management', department: 'director', companyId },
  vpNikhil: { _id: ids.vpNikhil, name: 'Nikhil Doshi', role: 'admin', roleCode: 'TCPA3A', roleLevel: 3, designation: 'management', department: 'Purchase & Audits', companyId },
  realCompanyAdmin: { _id: ids.realCompanyAdmin, name: 'Trucode Admin', role: 'company_admin', roleCode: 'TCCA1', roleLevel: null, designation: 'Company Admin', department: 'Management', companyId },
};

let replSet;
let app;
let skipReason = null;
const as = (who) => ({ 'x-test-user': who });
const it = (name, fn) => test(name, async (t) => { if (skipReason) return t.skip(skipReason); await fn(t); });

test.before(async () => {
  if (!MongoMemoryReplSet) { skipReason = 'mongodb-memory-server not installed'; return; }
  try {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  } catch (err) { skipReason = `could not start in-memory MongoDB: ${err.message}`; return; }
  await mongoose.connect(replSet.getUri(), { dbName: 'approving_authority_test' });
  await Promise.all([ExpenseClaim.init(), ExpenseFinanceHead.init(), CompanyExecutiveConfig.init()]);
  await User.collection.insertMany(
    Object.values(U).map((u, i) => ({
      ...u,
      employeeIdCode: `EMP-${200 + i}`,
      mobile: `98765000${String(10 + i).padStart(2, '0')}`,
      email: `${u._id}@t.io`,
      status: 'active',
    }))
  );

  // Configure Office Setup VP / CFO / CEO
  await CompanyExecutiveConfig.create({
    companyId,
    company: companyId,
    ceo: ids.ceo,
    cfo: ids.cfo,
    defaultVp: ids.defaultVp,
    departmentalVps: [
      { departmentName: 'Sales', vp: ids.salesVp },
    ],
  });
  await ExpenseFinanceHead.create({
    companyId,
    company: companyId,
    employee: ids.cfo,
    employeeName: 'Chitra CFO',
    applyOnFullPayment: true,
    applicableClaimTypes: ['STOCK_PURCHASE'],
  });

  app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const u = U[req.headers['x-test-user']];
    if (!u) return res.status(401).json({ success: false });
    req.user = u;
    req.tenant = { companyId: String(u.companyId) };
    next();
  });
  app.use('/api/expense', require('../routes'));

  // Trigger master seed & set predictable policy limits so Food/Lodging/Conveyance produce excess
  const cfg = await request(app).get('/api/expense/claim-config?mode=NORMAL').set(as('salesEmp'));
  assert.equal(cfg.status, 200);
  const activePolicy = await ExpensePolicy.findOne({ companyId, status: 'active' });
  assert.ok(activePolicy, 'Active policy seeded');
  activePolicy.approvalLimitRules = [{ roleName: 'Team Lead', levelNumber: 7, maxAmount: 500, status: 'active' }];
  activePolicy.conveyanceDailyKmLimits = { twoWheeler: 100, car: 100, eBike: 100, eCar: 100 };
  activePolicy.claimRules = { ...(activePolicy.claimRules || {}), normalClaimMaxPastDays: 365 };
  activePolicy.outstationRules = { ...(activePolicy.outstationRules || {}), enabled: false };
  await activePolicy.save();
  // Seed low FOOD & LODGING entitlements for ALL levels/cities so claims above ₹200 / ₹500 produce excess
  await ExpenseEntitlement.updateMany(
    { companyId, policyId: activePolicy._id, expenseTypeCode: 'FOOD' },
    { $set: { amount: 200 } }
  );
  await ExpenseEntitlement.updateMany(
    { companyId, policyId: activePolicy._id, expenseTypeCode: 'LODGING' },
    { $set: { amount: 500 } }
  );
});

test.after(async () => {
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

const receipt = (name) => ({ name, url: `https://res.cloudinary.com/demo/${name}`, type: 'image/jpeg', size: 1000 });
let dayOffset = 1;
const nextDate = () => { const d = new Date('2026-11-20T00:00:00Z'); d.setUTCDate(d.getUTCDate() - (dayOffset++)); return d.toISOString().slice(0, 10); };

async function createClaim(who, payload) {
  const r = await request(app).post('/api/expense/claims').set(as(who)).send({
    submit: true,
    claimMode: 'NORMAL',
    claimDate: nextDate(),
    numberOfEmployees: 1,
    employeeIds: ['self'],
    customerName: 'Acme Corp',
    destinationCity: 'Pune',
    remark: 'Client site visit expense claim.',
    receipts: [receipt('bill.jpg')],
    ...payload,
  });
  assert.equal(r.status < 300, true, `create failed: ${r.status} ${JSON.stringify(r.body?.errors || r.body?.message)}`);
  return r.body.data;
}
const approve = (who, cid, remarks = 'Approved') => request(app).post(`/api/expense/claims/${cid}/approve`).set(as(who)).send({ remarks });
const load = (cid) => ExpenseClaim.findById(cid).lean();

it('E2E 1. Standalone Food Full Payment -> Departmental VP ONLY (no CFO)', async () => {
  const c = await createClaim('salesEmp', {
    expenseType: 'FOOD',
    requestedAmount: 800,
    fullPayment: { requested: true, reason: 'Client dinner exceeded daily food allowance' },
  });
  let db = await load(c._id);
  assert.equal(db.status, 'APPROVAL_PENDING');
  assert.equal(String(db.managerApproval.approver), String(ids.salesVp), 'Routes to Sales Departmental VP');
  assert.equal(db.managerApproval.approverRole, 'DEPARTMENTAL_VP');

  // Reporting Manager cannot approve; Sales VP approves -> goes directly to SUBMITTED (NO CFO!)
  assert.equal((await approve('rm', c._id)).status, 404);
  assert.equal((await approve('salesVp', c._id, 'VP approved food FP')).status, 200);
  db = await load(c._id);
  assert.equal(db.status, 'SUBMITTED', 'Standalone Food FP must go directly to Accounts without CFO');
  assert.equal(db.financeApproval.status, 'NOT_REQUIRED');
  assert.equal(db.fullPayment.status, 'APPROVED');
  assert.equal(db.payableAmount, 800);
});

it('E2E 2. Standalone Local Conveyance Full Payment -> Departmental VP ONLY (no CFO)', async () => {
  const c = await createClaim('salesEmp', {
    expenseType: 'CONVEYANCE',
    vehicle: 'twoWheeler',
    distanceKm: 150, // exceeds 100 km daily cap -> excess > 0
    requestedAmount: 525,
    numberPlatePhotos: [receipt('plate.jpg')],
    startKmPhotos: [receipt('start.jpg')],
    endKmPhotos: [receipt('end.jpg')],
    fullPayment: { requested: true, reason: 'Extra site visits required' },
  });
  let db = await load(c._id);
  assert.equal(db.status, 'APPROVAL_PENDING');
  assert.equal(String(db.managerApproval.approver), String(ids.salesVp));
  assert.equal(db.managerApproval.approverRole, 'DEPARTMENTAL_VP');

  assert.equal((await approve('salesVp', c._id, 'VP approved conveyance FP')).status, 200);
  db = await load(c._id);
  assert.equal(db.status, 'SUBMITTED', 'Standalone Conveyance FP must skip CFO and go to Accounts');
  assert.equal(db.financeApproval.status, 'NOT_REQUIRED');
  assert.equal(db.fullPayment.status, 'APPROVED');
});

it('E2E 3. Accommodation / Lodging Full Payment -> Departmental VP + CFO', async () => {
  const d1 = nextDate();
  const d2 = new Date(new Date(`${d1}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
  const c = await createClaim('salesEmp', {
    claimMode: 'LODGING',
    lodgingType: 'LODGING',
    stayType: 'IN_HOTEL',
    claimDate: undefined,
    fromDate: d1,
    toDate: d2,
    expenseType: 'LODGING',
    requestedAmount: 4000,
    serviceReports: [receipt('sr.jpg')],
    fullPayment: { requested: true, reason: 'Peak tariff hotel near client site' },
  });
  let db = await load(c._id);
  assert.equal(db.status, 'APPROVAL_PENDING');
  assert.equal(String(db.managerApproval.approver), String(ids.salesVp), '1st approver is Departmental VP');
  assert.equal(db.managerApproval.approverRole, 'DEPARTMENTAL_VP');

  assert.equal((await approve('salesVp', c._id, 'VP approved lodging')).status, 200);
  db = await load(c._id);
  assert.equal(db.status, 'APPROVAL_PENDING', 'Still pending CFO 2nd approval');
  assert.equal(db.financeApproval.status, 'PENDING');
  assert.equal(String(db.financeApproval.approver), String(ids.cfo), '2nd approver is CFO');

  assert.equal((await approve('cfo', c._id, 'CFO approved lodging')).status, 200);
  db = await load(c._id);
  assert.equal(db.status, 'SUBMITTED');
  assert.equal(db.financeApproval.status, 'APPROVED');
  assert.equal(db.fullPayment.status, 'APPROVED');
  assert.equal(db.payableAmount, 4000);
});

it('E2E 4. Combined Food + Other Full Payment -> Departmental VP + CFO', async () => {
  const c = await createClaim('salesEmp', {
    expenseType: 'FOOD',
    requestedAmount: 1400,
    entries: [
      { expenseType: 'FOOD', requestedAmount: 800, remark: 'Client lunch meal', receipts: [receipt('f.jpg')] },
      { expenseType: 'OTHER', otherSubType: 'NORMAL', requestedAmount: 600, remark: 'Site stationery', receipts: [receipt('o.jpg')] },
    ],
    fullPayment: { requested: true, reason: 'Combined food and site materials' },
  });
  let db = await load(c._id);
  assert.equal(String(db.managerApproval.approver), String(ids.salesVp));
  assert.equal(db.managerApproval.approverRole, 'DEPARTMENTAL_VP');

  assert.equal((await approve('salesVp', c._id, 'VP approved combined')).status, 200);
  db = await load(c._id);
  assert.equal(db.status, 'APPROVAL_PENDING', 'Combined Food + Other FP must go to CFO after VP');
  assert.equal(db.financeApproval.status, 'PENDING');
  assert.equal(String(db.financeApproval.approver), String(ids.cfo));

  assert.equal((await approve('cfo', c._id, 'CFO approved combined')).status, 200);
  assert.equal((await load(c._id)).status, 'SUBMITTED');
});

it('E2E 5. Stock Item Purchase -> Departmental VP + CFO', async () => {
  const c = await createClaim('salesEmp', {
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 3500,
    materialName: 'PLC Module',
    barcodeNumber: 'BC-PLC-1',
    quantity: '1 unit',
    fullPayment: { requested: false },
  });
  let db = await load(c._id);
  assert.equal(db.status, 'APPROVAL_PENDING');
  assert.equal(String(db.managerApproval.approver), String(ids.salesVp), 'Stock Purchase 1st approver is Departmental VP');
  assert.equal(db.managerApproval.approverRole, 'DEPARTMENTAL_VP');

  assert.equal((await approve('salesVp', c._id, 'VP approved stock purchase')).status, 200);
  db = await load(c._id);
  assert.equal(db.status, 'APPROVAL_PENDING');
  assert.equal(db.financeApproval.status, 'PENDING');
  assert.equal(String(db.financeApproval.approver), String(ids.cfo), 'Stock Purchase 2nd approver is CFO');

  assert.equal((await approve('cfo', c._id, 'CFO approved stock purchase')).status, 200);
  assert.equal((await load(c._id)).status, 'SUBMITTED');
});

it('E2E 6. Other Claims beyond limit -> Reporting Manager ONLY (NOT VP, NO CFO)', async () => {
  const c = await createClaim('salesEmp', {
    expenseType: 'OTHER',
    otherSubType: 'NORMAL',
    requestedAmount: 900, // > ₹500 directAccountLimit
    fullPayment: { requested: false },
  });
  let db = await load(c._id);
  assert.equal(db.status, 'APPROVAL_PENDING');
  assert.equal(String(db.managerApproval.approver), String(ids.rm), 'Other beyond limit routes to Reporting Manager');
  assert.equal(db.managerApproval.approverRole, 'REPORTING_MANAGER');

  assert.equal((await approve('rm', c._id, 'RM approved other claim')).status, 200);
  db = await load(c._id);
  assert.equal(db.status, 'SUBMITTED', 'Other beyond limit goes directly to Accounts after RM (no CFO)');
  assert.equal(db.financeApproval.status, 'NOT_REQUIRED');
});

it('E2E 7. Fallback chain: No Departmental VP -> Default VP -> CEO', async () => {
  // Operations dept has no Departmental VP -> falls back to Default VP
  const c1 = await createClaim('opsEmp', {
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 2200,
    materialName: 'Sensor',
    barcodeNumber: 'BC-OPS-1',
    quantity: '2 pcs',
    fullPayment: { requested: false },
  });
  let db1 = await load(c1._id);
  assert.equal(String(db1.managerApproval.approver), String(ids.defaultVp), 'Falls back to Default VP');
  assert.equal(db1.managerApproval.approverRole, 'DEPARTMENTAL_VP');

  // Remove Default VP -> Operations employee falls back to CEO
  await CompanyExecutiveConfig.updateOne({ companyId }, { $set: { defaultVp: null } });
  const c2 = await createClaim('opsEmp', {
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 2400,
    materialName: 'Relay',
    barcodeNumber: 'BC-OPS-2',
    quantity: '3 pcs',
    fullPayment: { requested: false },
  });
  let db2 = await load(c2._id);
  assert.equal(String(db2.managerApproval.approver), String(ids.ceo), 'Falls back to CEO when neither Dept VP nor Default VP exists');
  assert.equal(db2.managerApproval.approverRole, 'CEO');

  // Restore Default VP
  await CompanyExecutiveConfig.updateOne({ companyId }, { $set: { defaultVp: ids.defaultVp } });
});

it('E2E 8. Approval bypass strictly limited to CEO & Departmental VP (AVP / GM NEVER bypass; tagged VP still escalates to CEO)', async () => {
  // 8a. Sales employee tags Sales VP on Stock Purchase -> escalates to CEO, then CFO
  const cTagged = await createClaim('salesEmp', {
    numberOfEmployees: 2,
    employeeIds: ['self', String(ids.salesVp)],
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 4500,
    materialName: 'Drive Unit',
    barcodeNumber: 'BC-TAG-1',
    quantity: '1 unit',
    fullPayment: { requested: false },
  });
  let dbTagged = await load(cTagged._id);
  assert.equal(dbTagged.status, 'APPROVAL_PENDING');
  assert.equal(String(dbTagged.managerApproval.approver), String(ids.ceo), 'Tagged Departmental VP escalates to CEO');
  assert.equal(dbTagged.managerApproval.approverRole, 'CEO');
  assert.equal((await approve('ceo', cTagged._id, 'CEO approved')).status, 200);
  dbTagged = await load(cTagged._id);
  assert.equal(dbTagged.financeApproval.status, 'PENDING');
  assert.equal(String(dbTagged.financeApproval.approver), String(ids.cfo));
  assert.equal((await approve('cfo', cTagged._id, 'CFO approved')).status, 200);
  assert.equal((await load(cTagged._id)).status, 'SUBMITTED');

  // 8b. CEO & Departmental VP bypass approvals on their own claims -> straight to Accounts (SUBMITTED)
  const cCeoOwn = await createClaim('ceo', {
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 6500,
    materialName: 'Exec Device',
    barcodeNumber: 'BC-CEO-1',
    quantity: '1 unit',
    fullPayment: { requested: false },
  });
  let dbCeoOwn = await load(cCeoOwn._id);
  assert.equal(dbCeoOwn.status, 'SUBMITTED', 'CEO own claim bypasses approvals directly to Accounts');
  assert.equal(dbCeoOwn.financeApproval.status, 'NOT_REQUIRED');

  const cVpOwn = await createClaim('salesVp', {
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 5500,
    materialName: 'Controller',
    barcodeNumber: 'BC-VP-OWN-1',
    quantity: '1 unit',
    fullPayment: { requested: false },
  });
  let dbVpOwn = await load(cVpOwn._id);
  assert.equal(dbVpOwn.status, 'SUBMITTED', 'Departmental VP own claim bypasses approvals directly to Accounts');
  assert.equal(dbVpOwn.financeApproval.status, 'NOT_REQUIRED');

  // 8c. AVP (Assistant Vice President) NEVER bypasses! Stock Purchase -> Departmental VP + CFO
  const cAvpSp = await createClaim('salesAvp', {
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 4200,
    materialName: 'AVP Switchgear',
    barcodeNumber: 'BC-AVP-1',
    quantity: '1 unit',
    fullPayment: { requested: false },
  });
  let dbAvpSp = await load(cAvpSp._id);
  assert.equal(dbAvpSp.status, 'APPROVAL_PENDING', 'AVP MUST NOT bypass approval');
  assert.equal(String(dbAvpSp.managerApproval.approver), String(ids.salesVp), 'AVP Stock Purchase goes to Departmental VP');
  assert.equal(dbAvpSp.managerApproval.approverRole, 'DEPARTMENTAL_VP');
  assert.equal((await approve('salesVp', cAvpSp._id, 'VP approved AVP stock purchase')).status, 200);
  dbAvpSp = await load(cAvpSp._id);
  assert.equal(dbAvpSp.financeApproval.status, 'PENDING');
  assert.equal(String(dbAvpSp.financeApproval.approver), String(ids.cfo));
  assert.equal((await approve('cfo', cAvpSp._id, 'CFO approved AVP stock purchase')).status, 200);
  assert.equal((await load(cAvpSp._id)).status, 'SUBMITTED');

  // 8d. AVP standalone Food Full Payment -> Departmental VP ONLY (NO CFO, NO bypass)
  const cAvpFood = await createClaim('salesAvp', {
    expenseType: 'FOOD',
    requestedAmount: 900,
    fullPayment: { requested: true, reason: 'Client dinner with AVP' },
  });
  let dbAvpFood = await load(cAvpFood._id);
  assert.equal(dbAvpFood.status, 'APPROVAL_PENDING', 'AVP Food Full Payment MUST NOT bypass');
  assert.equal(String(dbAvpFood.managerApproval.approver), String(ids.salesVp));
  assert.equal(dbAvpFood.managerApproval.approverRole, 'DEPARTMENTAL_VP');
  assert.equal((await approve('salesVp', cAvpFood._id, 'VP approved AVP food')).status, 200);
  dbAvpFood = await load(cAvpFood._id);
  assert.equal(dbAvpFood.status, 'SUBMITTED');
  assert.equal(dbAvpFood.financeApproval.status, 'NOT_REQUIRED');

  // 8e. General Manager (and any other role below VP/CEO) NEVER bypasses!
  const cGmSp = await createClaim('salesGm', {
    expenseType: 'STOCK_PURCHASE',
    requestedAmount: 3800,
    materialName: 'GM Meter',
    barcodeNumber: 'BC-GM-1',
    quantity: '1 unit',
    fullPayment: { requested: false },
  });
  let dbGmSp = await load(cGmSp._id);
  assert.equal(dbGmSp.status, 'APPROVAL_PENDING', 'GM MUST NOT bypass approval');
  assert.equal(String(dbGmSp.managerApproval.approver), String(ids.salesVp));
  assert.equal(dbGmSp.managerApproval.approverRole, 'DEPARTMENTAL_VP');
});

it('E2E 9. Double-claim prevention: concurrent taps with requestId OR identical burst create strictly ONE claim', async () => {
  const claimDate = nextDate();
  const basePayload = {
    submit: true,
    claimMode: 'NORMAL',
    claimDate,
    numberOfEmployees: 1,
    employeeIds: ['self'],
    customerName: 'DoubleCheck Ltd',
    destinationCity: 'Pune',
    expenseType: 'OTHER',
    otherSubType: 'NORMAL',
    requestedAmount: 350,
    remark: 'Rapid double tap test claim',
    receipts: [receipt('dup.jpg')],
    fullPayment: { requested: false },
  };

  // 9a. Two simultaneous POST /claims with the mobile app's `requestId` field
  const reqId = `req_double_${Date.now()}_abc12345`;
  const [r1, r2] = await Promise.all([
    request(app).post('/api/expense/claims').set(as('salesEmp')).send({ ...basePayload, requestId: reqId }),
    request(app).post('/api/expense/claims').set(as('salesEmp')).send({ ...basePayload, requestId: reqId }),
  ]);
  assert.equal(r1.status < 300, true);
  assert.equal(r2.status < 300, true);
  assert.equal(String(r1.body.data._id), String(r2.body.data._id), 'Concurrent requestId submits must return the exact same claim');

  // 9b. A 3rd identical burst request within 15s even with a DIFFERENT requestId must also deduplicate
  const r3 = await request(app)
    .post('/api/expense/claims')
    .set(as('salesEmp'))
    .send({ ...basePayload, clientRequestId: `req_different_${Date.now()}_xyz999` });
  assert.equal(r3.status, 200);
  assert.equal(r3.body.duplicate, true);
  assert.equal(String(r3.body.data._id), String(r1.body.data._id), 'Identical burst submit must not create a second claim');

  const totalCreated = await ExpenseClaim.countDocuments({
    companyId,
    submittedBy: ids.salesEmp,
    'trip.customerName': 'DoubleCheck Ltd',
  });
  assert.equal(totalCreated, 1, 'Strictly ONE claim must exist in the database');
});

it('E2E 10. Production VP Cross-VP flow (role="admin" VPs): NO self-approval, NO 2nd-click override by 1st VP, strict 2nd VP approval', async () => {
  const access = require('../services/expenseAccess');

  // Verify VPs/CEO with role:"admin" + roleLevel/roleCode are NOT treated as Company Admin
  assert.equal(access.isCompanyAdmin(U.vpAditya), false, 'VP Aditya (role:admin, TCSS3A) must NOT be Company Admin');
  assert.equal(access.isCompanyAdmin(U.vpPreetam), false, 'VP Preetam (role:admin, TCAC3A) must NOT be Company Admin');
  assert.equal(access.isCompanyAdmin(U.ceoMinal), false, 'CEO Minal (role:admin, TCDR2A) must NOT be Company Admin');
  assert.equal(access.isCompanyAdmin(U.vpNikhil), false, 'VP Nikhil (role:admin, TCPA3A) must NOT be Company Admin');
  assert.equal(access.isCompanyAdmin(U.realCompanyAdmin), true, 'Real Company Admin (TCCA1) MUST be Company Admin');

  // Configure production-matching Cross-VP mappings and Preetam as CFO
  await CompanyExecutiveConfig.updateOne(
    { companyId },
    {
      $set: {
        ceo: ids.ceoMinal,
        cfo: ids.vpPreetam,
        defaultVp: ids.vpAditya,
        crossVpApprovals: [
          { vp: ids.vpAditya, approverVps: [ids.vpPreetam, ids.ceoMinal] },
          { vp: ids.vpNikhil, approverVps: [ids.vpAditya, ids.ceoMinal] },
        ],
      },
    }
  );
  await ExpenseFinanceHead.updateOne(
    { companyId },
    { $set: { employee: ids.vpPreetam, employeeName: 'Preetam Dige' } }
  );

  try {
    // 10a. Aditya submits Combine Full Payment (FOOD + OTHER) -> must route to [Preetam, Minal]
    const cAditya = await createClaim('vpAditya', {
      expenseType: 'FOOD',
      requestedAmount: 2285,
      entries: [
        { expenseType: 'FOOD', requestedAmount: 1585, remark: 'Meals', receipts: [receipt('f1.jpg')] },
        { expenseType: 'OTHER', otherSubType: 'NORMAL', requestedAmount: 700, remark: 'Fuel', receipts: [receipt('o1.jpg')] },
      ],
      fullPayment: { requested: true, reason: 'Client visit combined' },
    });

    let db = await load(cAditya._id);
    assert.equal(db.status, 'APPROVAL_PENDING');
    assert.equal(db.managerApproval.approvers.length, 2);
    assert.deepEqual(
      db.managerApproval.approvers.map((s) => String(s.approver)),
      [String(ids.vpPreetam), String(ids.ceoMinal)]
    );

    // 10b. Aditya opens own claim -> MUST NOT see canApprove, and POST /approve MUST fail with 403
    const selfView = await request(app).get(`/api/expense/claims/${cAditya._id}`).set(as('vpAditya'));
    assert.equal(selfView.status, 200);
    assert.equal(selfView.body.data.permissions.canApprove, false, 'VP Aditya MUST NOT have canApprove on own claim');
    const selfApprove = await approve('vpAditya', cAditya._id, 'Self approve attempt');
    assert.equal(selfApprove.status, 403, 'VP Aditya MUST be blocked from approving own claim');

    // 10c. Preetam approves 1st -> Slot 1 APPROVED, Slot 2 (Minal) STILL PENDING, status STILL APPROVAL_PENDING
    const p1 = await approve('vpPreetam', cAditya._id, 'Okay');
    assert.equal(p1.status, 200);
    assert.equal(p1.body.data.status, 'APPROVAL_PENDING');
    assert.equal(p1.body.data.permissions.canApprove, false, 'Preetam MUST NOT have canApprove after approving his own slot');

    // Verify Preetam viewing claim detail also has canApprove === false
    const preetamView = await request(app).get(`/api/expense/claims/${cAditya._id}`).set(as('vpPreetam'));
    assert.equal(preetamView.status, 200);
    assert.equal(preetamView.body.data.permissions.canApprove, false, 'Preetam detail view MUST have canApprove === false after 1st approval');

    // 10d. Preetam tries to approve a 2nd time -> MUST return 409 and MUST NOT override Minal!
    const p2 = await approve('vpPreetam', cAditya._id, 'Okay again');
    assert.equal(p2.status, 409, 'Preetam MUST be rejected with 409 on 2nd approval attempt');
    db = await load(cAditya._id);
    assert.equal(db.status, 'APPROVAL_PENDING', 'Claim must remain APPROVAL_PENDING waiting for Minal');
    assert.equal(db.managerApproval.approvers[0].status, 'APPROVED');
    assert.equal(db.managerApproval.approvers[1].status, 'PENDING', 'Minal slot must remain PENDING');

    // 10e. Minal views claim -> canApprove === true; Minal approves 2nd -> moves to SUBMITTED (Preetam is CFO & already approved)
    const minalView = await request(app).get(`/api/expense/claims/${cAditya._id}`).set(as('ceoMinal'));
    assert.equal(minalView.status, 200);
    assert.equal(minalView.body.data.permissions.canApprove, true, 'Minal MUST have canApprove === true');
    const m1 = await approve('ceoMinal', cAditya._id, 'Approved by CEO');
    assert.equal(m1.status, 200);

    db = await load(cAditya._id);
    assert.equal(db.status, 'SUBMITTED', 'Claim moves to Accounts only after BOTH Preetam and Minal approve');
    assert.equal(String(db.managerApproval.approvers[0].decidedBy), String(ids.vpPreetam));
    assert.equal(String(db.managerApproval.approvers[1].decidedBy), String(ids.ceoMinal));
    assert.equal(db.financeApproval.status, 'NOT_REQUIRED');

    // Verify GET /claims/:id does NOT attach a fake pending CFO preview once at Accounts
    const finalView = await request(app).get(`/api/expense/claims/${cAditya._id}`).set(as('vpAditya'));
    assert.equal(finalView.status, 200);
    assert.equal(finalView.body.data.financeApproval.approver, null, 'Skipped CFO must not be injected as fake pending preview');

    // 10f. Nikhil (Cross-VPs = [Aditya, Minal], neither is CFO Preetam) -> Aditya + Minal -> then Preetam CFO -> Accounts
    const cNikhil = await createClaim('vpNikhil', {
      expenseType: 'FOOD',
      requestedAmount: 2100,
      entries: [
        { expenseType: 'FOOD', requestedAmount: 1500, remark: 'Lunch', receipts: [receipt('nf1.jpg')] },
        { expenseType: 'OTHER', otherSubType: 'NORMAL', requestedAmount: 600, remark: 'Tools', receipts: [receipt('no1.jpg')] },
      ],
      fullPayment: { requested: true, reason: 'Audit visit' },
    });
    assert.equal((await approve('vpNikhil', cNikhil._id, 'Self try')).status, 403);
    assert.equal((await approve('vpAditya', cNikhil._id, 'Aditya ok')).status, 200);
    assert.equal((await approve('vpAditya', cNikhil._id, 'Aditya duplicate try')).status, 409);
    assert.equal((await approve('ceoMinal', cNikhil._id, 'Minal ok')).status, 200);
    let dbNikhil = await load(cNikhil._id);
    assert.equal(dbNikhil.status, 'APPROVAL_PENDING', 'After both non-CFO Cross-VPs approve, must route to CFO');
    assert.equal(dbNikhil.financeApproval.status, 'PENDING');
    assert.equal(String(dbNikhil.financeApproval.approver), String(ids.vpPreetam));
    assert.equal((await approve('vpPreetam', cNikhil._id, 'CFO ok')).status, 200);
    dbNikhil = await load(cNikhil._id);
    assert.equal(dbNikhil.status, 'SUBMITTED', 'Moves to Accounts after CFO approval');
    assert.equal(dbNikhil.financeApproval.status, 'APPROVED');
  } finally {
    // Restore original executive config for clean state
    await CompanyExecutiveConfig.updateOne(
      { companyId },
      { $set: { ceo: ids.ceo, cfo: ids.cfo, defaultVp: ids.defaultVp, crossVpApprovals: [] } }
    );
    await ExpenseFinanceHead.updateOne(
      { companyId },
      { $set: { employee: ids.cfo, employeeName: 'Chitra CFO' } }
    );
  }
});
