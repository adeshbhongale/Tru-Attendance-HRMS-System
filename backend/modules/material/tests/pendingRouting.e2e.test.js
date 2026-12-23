/**
 * 100-Case Automated E2E Routing, Authorization & Mobile Pending Count Test Suite.
 *
 * - Boots an isolated in-memory MongoDB + real Express app mounting `/api/material`.
 * - Runs REAL JWT `protect`, `tenantContext`, RBAC `requirePermission`,
 *   `transaction.controller.js`, and `barcode.controller.js`.
 * - Loads the REAL `mobile-app/src/modules/material/utils/pendingCount.js` directly
 *   from disk and wires its `materialApi` straight to `supertest(app)` so every
 *   badge/pending count test runs real production code end-to-end.
 * - Touches ZERO production/dev databases and ZERO application code files.
 *
 * Run (from backend/):
 *   node --test modules/material/tests/pendingRouting.e2e.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-pending-routing-100-secret';

const Company = require('../../../models/Company');
const Department = require('../../../models/Department');
const User = require('../../../models/User');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');
const Transfer = require('../models/Transfer');
const Return = require('../models/Return');
const SplitRequest = require('../models/SplitRequest');
const ExchangeRequest = require('../models/ExchangeRequest');
const MergeRequest = require('../models/MergeRequest');
const CloseRequest = require('../models/CloseRequest');
const { protect } = require('../../../middleware/auth');
const { tenantContext, sanitizeTenantPayload } = require('../../../middleware/tenantMiddleware');
const materialRoutes = require('../routes');

let mongod;
let app;
let ctx = {};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function signToken(user) {
  return jwt.sign(
    { id: String(user._id), tokenVersion: user.tokenVersion || 0 },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function authGet(url, user) {
  return request(app)
    .get(url)
    .set('Authorization', `Bearer ${signToken(user)}`);
}

function authPost(url, user, body) {
  return request(app)
    .post(url)
    .set('Authorization', `Bearer ${signToken(user)}`)
    .send(body);
}

function authPut(url, user, body = {}) {
  return request(app)
    .put(url)
    .set('Authorization', `Bearer ${signToken(user)}`)
    .send(body);
}

function extractList(res) {
  const body = res.body || {};
  if (Array.isArray(body.data)) return body.data;
  if (Array.isArray(body.transactions)) return body.transactions;
  if (Array.isArray(body.transfers)) return body.transfers;
  if (Array.isArray(body.returns)) return body.returns;
  if (Array.isArray(body.splits)) return body.splits;
  if (Array.isArray(body.exchanges)) return body.exchanges;
  if (Array.isArray(body.merges)) return body.merges;
  if (Array.isArray(body.closeRequests)) return body.closeRequests;
  if (Array.isArray(body)) return body;
  return [];
}

function hasId(list, id) {
  const target = String(id);
  return list.some((item) => String(item._id || item.id) === target);
}

async function clearMaterialData() {
  await Promise.all([
    Transaction.deleteMany({}),
    Barcode.deleteMany({}),
    Transfer.deleteMany({}),
    Return.deleteMany({}),
    SplitRequest.deleteMany({}),
    ExchangeRequest.deleteMany({}),
    MergeRequest.deleteMany({}),
    CloseRequest.deleteMany({}),
  ]);
}

// Load the REAL mobile pendingCount.js source directly from disk and bind it to live supertest(app)
const pendingCountSource = fs.readFileSync(
  path.resolve(__dirname, '../../../../mobile-app/src/modules/material/utils/pendingCount.js'),
  'utf8'
);

const pendingCountFactory = new Function(
  'AsyncStorage',
  'materialApi',
  pendingCountSource
    .replace(/^import .*$/gm, '')
    .replace(/export const /g, 'const ') +
    '\nreturn { fetchLivePendingRequestsCount, saveCachedPendingCount, getCachedPendingCount };'
);

async function getLiveMobilePendingCount(user) {
  const store = new Map();
  const serializedUser = {
    _id: String(user._id),
    id: String(user._id),
    name: user.name,
    fullName: user.name,
    email: user.email,
    role: user.role,
    roleCode: user.roleCode,
    roleLevel: user.roleLevel,
    adminType: user.adminType || '',
    departmentAdminType: user.departmentAdminType || '',
    designation: user.designation || '',
    department: user.department || '',
    scope: user.scope || 'COMPANY',
    isTeamLead: Boolean(user.isTeamLead),
    isSuperAdmin: user.role === 'super_admin' || user.scope === 'GLOBAL',
    employeeId: user.employeeIdCode || '',
  };
  store.set('user', JSON.stringify(serializedUser));

  const mockAsyncStorage = {
    getItem: async (k) => (store.has(k) ? store.get(k) : null),
    setItem: async (k, v) => { store.set(k, String(v)); },
  };

  const liveMaterialApi = {
    getTransactions: async () => (await authGet('/api/material/transactions', user)).body,
    getAllTransfers: async () => (await authGet('/api/material/barcodes/list/transfers', user)).body,
    getAllSplits: async () => (await authGet('/api/material/barcodes/list/splits', user)).body,
    getAllReturns: async () => (await authGet('/api/material/barcodes/list/returns', user)).body,
    getAllCloseRequests: async () => (await authGet('/api/material/barcodes/list/close-requests', user)).body,
    getAllExchanges: async () => (await authGet('/api/material/barcodes/list/exchange-requests', user)).body,
    getAllMerges: async () => (await authGet('/api/material/barcodes/list/merge-requests', user)).body,
    getStoreEmployees: async () => (await authGet('/api/material/store-tasks/employees', user)).body,
  };

  const { fetchLivePendingRequestsCount } = pendingCountFactory(mockAsyncStorage, liveMaterialApi);
  return fetchLivePendingRequestsCount();
}

// ─── Global Setup & Teardown ─────────────────────────────────────────────────

test.before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  app = express();
  app.use(express.json());
  app.use('/api', protect, tenantContext, sanitizeTenantPayload);
  app.use('/api/material', materialRoutes);

  const company = await Company.create({
    name: 'Trucode 100-Test Co',
    code: 'TC100',
    status: 'ACTIVE',
  });

  const deptSoftware = await Department.create({
    companyId: company._id,
    name: 'Software',
    prefix: 'SF',
    status: 'active',
  });

  const deptSales = await Department.create({
    companyId: company._id,
    name: 'Sales',
    prefix: 'SL',
    status: 'active',
  });

  const deptStore = await Department.create({
    companyId: company._id,
    name: 'Store',
    prefix: 'ST',
    status: 'active',
  });

  const makeUser = (overrides) =>
    User.create({
      companyId: company._id,
      company: company._id,
      status: 'active',
      mobile: '9999999999',
      ...overrides,
    });

  const superAdmin = await makeUser({
    name: 'Super Admin',
    email: 'super@test.com',
    role: 'super_admin',
    roleCode: 'TCSA1',
    scope: 'GLOBAL',
    employeeIdCode: 'TCSA1_001',
    department: 'Software',
  });

  const companyAdmin = await makeUser({
    name: 'Company Admin',
    email: 'companyadmin@test.com',
    role: 'company_admin',
    roleCode: 'TCCA1',
    employeeIdCode: 'TCCA1_001',
    department: 'Software',
  });

  const tlA = await makeUser({
    name: 'Team Lead A',
    email: 'tla@test.com',
    role: 'team_lead',
    roleCode: 'TCTL1',
    employeeIdCode: 'TCTL1_001',
    department: 'Software',
  });

  const tlB = await makeUser({
    name: 'Team Lead B',
    email: 'tlb@test.com',
    role: 'team_lead',
    roleCode: 'TCTL1',
    employeeIdCode: 'TCTL1_002',
    department: 'Software',
  });

  const tlSales = await makeUser({
    name: 'Sales Team Lead',
    email: 'tlsales@test.com',
    role: 'team_lead',
    roleCode: 'TCTL1',
    employeeIdCode: 'TCTL1_003',
    department: 'Sales',
  });

  // empA has reportsTo = tlB intentionally so we can verify explicit teamLead = tlA still blocks tlB!
  const empA = await makeUser({
    name: 'Employee A',
    email: 'empa@test.com',
    role: 'employee',
    roleCode: 'TCSF11A',
    roleLevel: 11,
    employeeIdCode: 'TCSF11A_001',
    department: 'Software',
    reportsTo: tlB._id,
  });

  const empB = await makeUser({
    name: 'Employee B',
    email: 'empb@test.com',
    role: 'employee',
    roleCode: 'TCSL11A',
    roleLevel: 11,
    employeeIdCode: 'TCSL11A_001',
    department: 'Sales',
  });

  const empC = await makeUser({
    name: 'Employee C',
    email: 'empc@test.com',
    role: 'employee',
    roleCode: 'TCSF11A',
    roleLevel: 11,
    employeeIdCode: 'TCSF11A_002',
    department: 'Software',
  });

  const mg1 = await makeUser({
    name: 'Management One',
    email: 'mg1@test.com',
    role: 'admin',
    roleCode: 'TCMN1A',
    roleLevel: 1,
    designation: 'Management',
    employeeIdCode: 'TCMN1A_001',
    department: 'Software',
  });

  const mg2 = await makeUser({
    name: 'Management Two',
    email: 'mg2@test.com',
    role: 'admin',
    roleCode: 'TCMN2A',
    roleLevel: 1,
    designation: 'Management',
    employeeIdCode: 'TCMN2A_002',
    department: 'Sales',
  });

  const hrAdmin = await makeUser({
    name: 'HR Dept Admin',
    email: 'hradmin@test.com',
    role: 'department_admin',
    adminType: 'hr',
    departmentAdminType: 'hr',
    roleCode: 'TCSF2A',
    employeeIdCode: 'HR_001',
    department: 'Software',
  });

  const storeTL = await makeUser({
    name: 'Store Team Lead',
    email: 'storetl@test.com',
    role: 'team_lead',
    roleCode: 'TCST7A',
    employeeIdCode: 'STTL_001',
    department: 'Store',
  });

  const storeStaff1 = await makeUser({
    name: 'Store Staff One',
    email: 'storestaff1@test.com',
    role: 'employee',
    roleCode: 'TCST10A',
    roleLevel: 10,
    employeeIdCode: 'STEMP_001',
    department: 'Store',
  });

  const storeStaff2 = await makeUser({
    name: 'Store Staff Two',
    email: 'storestaff2@test.com',
    role: 'employee',
    roleCode: 'TCST10A',
    roleLevel: 10,
    employeeIdCode: 'STEMP_002',
    department: 'Store',
  });

  const storeAdmin = await makeUser({
    name: 'Store Dept Admin',
    email: 'storeadmin@test.com',
    role: 'department_admin',
    adminType: 'store',
    departmentAdminType: 'store',
    roleCode: 'STORE_ADMIN',
    employeeIdCode: 'STADM_001',
    department: 'Store',
  });

  const accountsAdmin = await makeUser({
    name: 'Accounts Admin',
    email: 'accounts@test.com',
    role: 'accounts_admin',
    roleCode: 'ACCOUNTS_ADMIN',
    employeeIdCode: 'ACC_001',
    department: 'Software',
  });

  const handler1 = await makeUser({
    name: 'Handler One',
    email: 'handler1@test.com',
    role: 'employee',
    roleCode: 'TCSF11A',
    roleLevel: 11,
    employeeIdCode: 'HND_001',
    department: 'Software',
  });

  const handler2 = await makeUser({
    name: 'Handler Two',
    email: 'handler2@test.com',
    role: 'employee',
    roleCode: 'TCSF11A',
    roleLevel: 11,
    employeeIdCode: 'HND_002',
    department: 'Software',
  });

  const gokulUser = await makeUser({
    name: 'Gokul Shirgaon Store',
    email: 'gokul@test.com',
    role: 'store_admin',
    roleCode: 'TCSTR1',
    employeeIdCode: 'GOKUL_001',
    department: 'Store',
  });

  await StoreConfiguration.create({
    companyId: company._id,
    department: deptStore._id,
    teamLead: storeTL._id,
    employees: [storeStaff1._id, storeStaff2._id],
    managementApprovers: [mg1._id, mg2._id],
  });

  ctx = {
    company, deptSoftware, deptSales, deptStore,
    superAdmin, companyAdmin,
    empA, empB, empC,
    tlA, tlB, tlSales,
    mg1, mg2,
    hrAdmin,
    storeTL, storeStaff1, storeStaff2, storeAdmin,
    accountsAdmin,
    handler1, handler2,
    gokulUser,
  };
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

// =============================================================================
// SUITE A: Material Request — `submitted` Stage (Cases 1–14)
// =============================================================================

test('001 [Material/submitted] POST creates real submitted transaction for TL A + MG1', async () => {
  await clearMaterialData();
  const { empA, tlA, mg1, deptSoftware } = ctx;
  const res = await authPost('/api/material/transactions', empA, {
    materials: [{ name: 'TIJ Printhead', quantity: 1, unit: 'Nos' }],
    purpose: 'Demo',
    dueDate: new Date(Date.now() + 86400000).toISOString(),
    isSimplified: true,
    department: String(deptSoftware._id),
    teamLeadId: String(tlA._id),
    managementApproverId: String(mg1._id),
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const txn = res.body.data || res.body.transaction || res.body;
  assert.equal(txn.status, 'submitted');
  ctx.mainTxnId = txn._id;
});

test('002 [Material/submitted] Assigned TL A sees txn in API and Mobile pending count = 1', async () => {
  const res = await authGet('/api/material/transactions', ctx.tlA);
  assert.equal(res.status, 200);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), true);
  assert.equal(await getLiveMobilePendingCount(ctx.tlA), 1);
});

test('003 [Material/submitted] Requester empA sees own txn for tracking, Mobile pending count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.empA);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), true);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('004 [Material/submitted] Unassigned TL B (SAME dept) blocked in API and Mobile count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.tlB);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), false);
  assert.equal(await getLiveMobilePendingCount(ctx.tlB), 0);
});

test('005 [Material/submitted] Sales TL (OTHER dept) blocked in API and Mobile count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.tlSales);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), false);
  assert.equal(await getLiveMobilePendingCount(ctx.tlSales), 0);
});

test('006 [Material/submitted] HR department_admin (SAME dept) blocked in API and Mobile count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.hrAdmin);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), false);
  assert.equal(await getLiveMobilePendingCount(ctx.hrAdmin), 0);
});

test('007 [Material/submitted] Unassigned MG2 (exec admin) blocked in API and Mobile count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.mg2);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), false);
  assert.equal(await getLiveMobilePendingCount(ctx.mg2), 0);
});

test('008 [Material/submitted] Assigned MG1 Mobile pending count = 0 while waiting on TL A', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 0);
});

test('009 [Material/submitted] Store TL, Store Admin, Store Staff & Accounts blocked at submitted', async () => {
  for (const u of [ctx.storeTL, ctx.storeAdmin, ctx.storeStaff1, ctx.accountsAdmin, ctx.empC]) {
    const res = await authGet('/api/material/transactions', u);
    assert.equal(hasId(extractList(res), ctx.mainTxnId), false, `${u.name} leaked submitted txn`);
    assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} count must be 0`);
  }
});

test('010 [Material/submitted] Company Admin sees txn in API and Mobile pending count = 1', async () => {
  const res = await authGet('/api/material/transactions', ctx.companyAdmin);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), true);
  assert.equal(await getLiveMobilePendingCount(ctx.companyAdmin), 1);
});

test('011 [Material/submitted] Super Admin sees txn in API and Mobile pending count = 1', async () => {
  const res = await authGet('/api/material/transactions', ctx.superAdmin);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), true);
  assert.equal(await getLiveMobilePendingCount(ctx.superAdmin), 1);
});

test('012 [Material/submitted] Unassigned TL B direct PUT /approve rejected with 403', async () => {
  const res = await authPut(`/api/material/transactions/${ctx.mainTxnId}/approve`, ctx.tlB, { remarks: 'Spoof' });
  assert.equal(res.status, 403);
});

test('013 [Material/submitted] Unassigned MG2 direct PUT /approve rejected with 403', async () => {
  const res = await authPut(`/api/material/transactions/${ctx.mainTxnId}/approve`, ctx.mg2, { remarks: 'Spoof' });
  assert.equal(res.status, 403);
});

test('014 [Material/submitted] Assigned TL A PUT /approve succeeds (200) -> tl_approved', async () => {
  const res = await authPut(`/api/material/transactions/${ctx.mainTxnId}/approve`, ctx.tlA, { remarks: 'TL OK' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const updated = res.body.data || res.body.transaction || res.body;
  assert.equal(updated.status, 'tl_approved');
});

// =============================================================================
// SUITE B: Material Request — `tl_approved` Stage (Cases 15–24)
// =============================================================================

test('015 [Material/tl_approved] Assigned MG1 sees txn in API and Mobile pending count = 1', async () => {
  const res = await authGet('/api/material/transactions', ctx.mg1);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), true);
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 1);
});

test('016 [Material/tl_approved] Unassigned MG2 (exec admin) blocked in API and Mobile count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.mg2);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), false);
  assert.equal(await getLiveMobilePendingCount(ctx.mg2), 0);
});

test('017 [Material/tl_approved] HR Admin blocked in API and Mobile count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.hrAdmin);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), false);
  assert.equal(await getLiveMobilePendingCount(ctx.hrAdmin), 0);
});

test('018 [Material/tl_approved] Requester empA Mobile pending count = 0', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('019 [Material/tl_approved] TL A retains API visibility for History, Mobile pending count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.tlA);
  assert.equal(hasId(extractList(res), ctx.mainTxnId), true);
  assert.equal(await getLiveMobilePendingCount(ctx.tlA), 0);
});

test('020 [Material/tl_approved] Store TL, Store Admin & Store Staff blocked before MG approves', async () => {
  for (const u of [ctx.storeTL, ctx.storeAdmin, ctx.storeStaff1]) {
    const res = await authGet('/api/material/transactions', u);
    assert.equal(hasId(extractList(res), ctx.mainTxnId), false, `${u.name} saw tl_approved txn early`);
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('021 [Material/tl_approved] Accounts Admin & TL B blocked at tl_approved', async () => {
  for (const u of [ctx.accountsAdmin, ctx.tlB, ctx.tlSales]) {
    const res = await authGet('/api/material/transactions', u);
    assert.equal(hasId(extractList(res), ctx.mainTxnId), false);
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('022 [Material/tl_approved] Company Admin & Super Admin see txn and Mobile count = 1', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.companyAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.superAdmin), 1);
});

test('023 [Material/tl_approved] Unassigned MG2 direct PUT /approve rejected with 403', async () => {
  const res = await authPut(`/api/material/transactions/${ctx.mainTxnId}/approve`, ctx.mg2, { remarks: 'MG2 spoof' });
  assert.equal(res.status, 403);
});

test('024 [Material/tl_approved] Assigned MG1 PUT /approve succeeds (200) -> mgt_approved', async () => {
  const res = await authPut(`/api/material/transactions/${ctx.mainTxnId}/approve`, ctx.mg1, { remarks: 'MG1 OK' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const updated = res.body.data || res.body.transaction || res.body;
  assert.equal(updated.status, 'mgt_approved');
});

// =============================================================================
// SUITE C: 1-Step TL-Bypassed & Unassigned MG Fallback (Cases 25–32)
// =============================================================================

test('025 [Material/1-step] teamLead:null + mg1 -> MG1 sees in API and Mobile count = 1', async () => {
  await clearMaterialData();
  ctx.bypassTxn = await Transaction.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0101',
    requester: ctx.empA._id,
    department: ctx.deptSoftware._id,
    teamLead: null,
    managementApprover: ctx.mg1._id,
    status: 'submitted',
    materials: [{ name: 'Ink', quantity: 1, unit: 'Nos' }],
  });
  const res = await authGet('/api/material/transactions', ctx.mg1);
  assert.equal(hasId(extractList(res), ctx.bypassTxn._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 1);
});

test('026 [Material/1-step] teamLead:null + mg1 -> MG2 blocked in API and Mobile count = 0', async () => {
  const res = await authGet('/api/material/transactions', ctx.mg2);
  assert.equal(hasId(extractList(res), ctx.bypassTxn._id), false);
  assert.equal(await getLiveMobilePendingCount(ctx.mg2), 0);
});

test('027 [Material/1-step] teamLead:null + mg1 -> TL B & Sales TL blocked (API & count = 0)', async () => {
  for (const u of [ctx.tlB, ctx.tlSales]) {
    const res = await authGet('/api/material/transactions', u);
    assert.equal(hasId(extractList(res), ctx.bypassTxn._id), false);
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('028 [Material/1-step] teamLead:null + mg1 -> HR Admin & Store TL blocked', async () => {
  for (const u of [ctx.hrAdmin, ctx.storeTL, ctx.empA]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('029 [Material/unassigned-MG] tl_approved + managementApprover:null -> MG1 sees it (count = 1)', async () => {
  await clearMaterialData();
  ctx.noMgTxn = await Transaction.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0102',
    requester: ctx.empA._id,
    department: ctx.deptSoftware._id,
    teamLead: ctx.tlA._id,
    managementApprover: null,
    status: 'tl_approved',
    materials: [{ name: 'Solvent', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.mg1)), ctx.noMgTxn._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 1);
});

test('030 [Material/unassigned-MG] tl_approved + managementApprover:null -> MG2 also sees fallback (count = 1)', async () => {
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.mg2)), ctx.noMgTxn._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.mg2), 1);
});

test('031 [Material/unassigned-MG] tl_approved + managementApprover:null -> HR Admin still blocked (count = 0)', async () => {
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.hrAdmin)), ctx.noMgTxn._id), false);
  assert.equal(await getLiveMobilePendingCount(ctx.hrAdmin), 0);
});

test('032 [Material/unassigned-MG] tl_approved + managementApprover:null -> Store TL, Accounts, empC count = 0', async () => {
  for (const u of [ctx.storeTL, ctx.storeAdmin, ctx.accountsAdmin, ctx.empC]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

// =============================================================================
// SUITE D: Store Fulfillment, Final Checklist & Gokul Block (Cases 33–44)
// =============================================================================

test('033 [Material/mgt_approved] Store TL sees mgt_approved in API and Mobile count = 1', async () => {
  await clearMaterialData();
  ctx.storeTxn = await Transaction.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0201',
    requester: ctx.empA._id,
    department: ctx.deptSoftware._id,
    teamLead: ctx.tlA._id,
    managementApprover: ctx.mg1._id,
    assignedStoreUser: ctx.storeStaff1._id,
    status: 'mgt_approved',
    approvalChain: [
      { user: ctx.tlA._id, role: 'team_lead', action: 'approved' },
      { user: ctx.mg1._id, role: 'management', action: 'approved' },
    ],
    materials: [{ name: 'Nozzle Kit', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.storeTL)), ctx.storeTxn._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
});

test('034 [Material/mgt_approved] Store department_admin sees mgt_approved in API and Mobile count = 1', async () => {
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.storeAdmin)), ctx.storeTxn._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
});

test('035 [Material/mgt_approved] Explicitly assigned Store Staff 1 sees mgt_approved (count = 1); unassigned Store Staff 2 gets 0', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.storeStaff1), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeStaff2), 0);
});

test('036 [Material/mgt_approved] MG1 retains API History visibility but Mobile pending count = 0; MG2 blocked from both', async () => {
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.mg1)), ctx.storeTxn._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 0);
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.mg2)), ctx.storeTxn._id), false);
  assert.equal(await getLiveMobilePendingCount(ctx.mg2), 0);
});

test('037 [Material/mgt_approved] Requester empA Mobile pending count = 0', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('038 [Material/mgt_approved] Accounts Admin, HR Admin & Sales TL blocked (count = 0)', async () => {
  for (const u of [ctx.accountsAdmin, ctx.hrAdmin, ctx.tlSales]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('039 [Material/mgt_approved] Explicitly blocked Gokul user gets Mobile pending count = 0', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.gokulUser), 0);
});

test('040 [Material/checklist] ready_for_dispatch_checklist -> assigned Store Staff 1 count drops to 0', async () => {
  await Transaction.updateOne({ _id: ctx.storeTxn._id }, { $set: { status: 'ready_for_dispatch_checklist' } });
  assert.equal(await getLiveMobilePendingCount(ctx.storeStaff1), 0);
});

test('041 [Material/checklist] ready_for_dispatch_checklist -> Store TL Mobile pending count = 1', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
});

test('042 [Material/checklist] ready_for_dispatch_checklist -> Store Admin Mobile pending count = 1', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
});

test('043 [Material/checklist] ready_for_dispatch_checklist -> MG1, MG2, empA, TL A count = 0', async () => {
  for (const u of [ctx.mg1, ctx.mg2, ctx.empA, ctx.tlA]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('044 [Material/checklist] ready_for_return_checklist -> Store Staff 1 = 0; Store TL & Store Admin = 1', async () => {
  await Transaction.updateOne({ _id: ctx.storeTxn._id }, { $set: { status: 'ready_for_return_checklist' } });
  assert.equal(await getLiveMobilePendingCount(ctx.storeStaff1), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
});

// =============================================================================
// SUITE E: Handler Flow, Delivery Receipt & History Retention (Cases 45–54)
// =============================================================================

test('045 [Material/handler] handler_assigned -> Handler 1 count = 1; Handler 2 count = 0', async () => {
  await clearMaterialData();
  ctx.hTxn = await Transaction.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0301',
    requester: ctx.empA._id,
    department: ctx.deptSoftware._id,
    teamLead: ctx.tlA._id,
    managementApprover: ctx.mg1._id,
    handler: ctx.handler1._id,
    status: 'handler_assigned',
    approvalChain: [
      { user: ctx.tlA._id, role: 'team_lead', action: 'approved' },
      { user: ctx.mg1._id, role: 'management', action: 'approved' },
    ],
    materials: [{ name: 'Printer Cable', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(await getLiveMobilePendingCount(ctx.handler1), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.handler2), 0);
});

test('046 [Material/handler] handler_assigned -> Requester empA count = 0 until delivered', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('047 [Material/handler] pendingHandlerTransfer to Handler 2 -> Handler 2 sees it (count = 1)', async () => {
  await Transaction.updateOne(
    { _id: ctx.hTxn._id },
    {
      $set: {
        pendingHandlerTransfer: {
          fromHandler: ctx.handler1._id,
          toHandler: ctx.handler2._id,
          status: 'pending',
        },
      },
    }
  );
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.handler2)), ctx.hTxn._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.handler2), 1);
});

test('048 [Material/dispatched] After delivery (dispatched) -> Handler 1 count drops to 0 (no longer stuck!)', async () => {
  await Transaction.updateOne(
    { _id: ctx.hTxn._id },
    { $set: { status: 'dispatched', pendingHandlerTransfer: { status: null } } }
  );
  assert.equal(await getLiveMobilePendingCount(ctx.handler1), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.handler2), 0);
});

test('049 [Material/dispatched] After delivery (dispatched) -> Requester empA count = 1 (must confirm receipt)', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 1);
});

test('050 [Material/dispatched] Dispatched with receiver=empB -> Receiver empB count = 1; Handler 1 = 0', async () => {
  await Transaction.updateOne({ _id: ctx.hTxn._id }, { $set: { receiver: ctx.empB._id } });
  assert.equal(await getLiveMobilePendingCount(ctx.empB), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.handler1), 0);
});

test('051 [Material/dispatched] MG1, MG2, Store TL, TL A count = 0 on dispatched', async () => {
  for (const u of [ctx.mg1, ctx.mg2, ctx.storeTL, ctx.tlA]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('052 [Material/final] active, closed, rejected, cancelled -> ALL roles Mobile pending count = 0', async () => {
  for (const st of ['active', 'closed', 'rejected', 'cancelled']) {
    await Transaction.updateOne({ _id: ctx.hTxn._id }, { $set: { status: st } });
    for (const u of [ctx.empA, ctx.empB, ctx.tlA, ctx.mg1, ctx.storeTL, ctx.handler1, ctx.companyAdmin]) {
      assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} leaked count on status=${st}`);
    }
  }
});

test('053 [Material/history] TL A retains API visibility of closed txn they approved', async () => {
  await Transaction.updateOne({ _id: ctx.hTxn._id }, { $set: { status: 'closed' } });
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.tlA)), ctx.hTxn._id), true);
});

test('054 [Material/history] MG1 retains API visibility of closed txn they approved; MG2 gets 0', async () => {
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.mg1)), ctx.hTxn._id), true);
  assert.equal(hasId(extractList(await authGet('/api/material/transactions', ctx.mg2)), ctx.hTxn._id), false);
});

// =============================================================================
// SUITE F: Custody Transfers (Cross-Dept & Same-Dept) (Cases 55–64)
// =============================================================================

test('055 [Transfer/cross-dept] pending requiresApproval -> Assigned MG1 sees in API & count = 1', async () => {
  await clearMaterialData();
  ctx.xTransfer = await Transfer.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0401',
    barcode: 'BC-TR-001',
    fromUser: ctx.empA._id,
    toUser: ctx.empB._id,
    fromDepartment: ctx.deptSoftware._id,
    toDepartment: ctx.deptSales._id,
    type: 'cross_department',
    requiresApproval: true,
    managementApprover: ctx.mg1._id,
    status: 'pending',
  });
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/transfers', ctx.mg1)), ctx.xTransfer._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 1);
});

test('056 [Transfer/cross-dept] pending requiresApproval -> Unassigned MG2 (exec admin) blocked in API & count = 0', async () => {
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/transfers', ctx.mg2)), ctx.xTransfer._id), false);
  assert.equal(await getLiveMobilePendingCount(ctx.mg2), 0);
});

test('057 [Transfer/cross-dept] Sender empA Mobile pending count = 0', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('058 [Transfer/cross-dept] Recipient empB Mobile pending count = 0 BEFORE MG approves', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.empB), 0);
});

test('059 [Transfer/cross-dept] Store TL, Store Admin, TL A, Accounts count = 0 BEFORE MG approves', async () => {
  for (const u of [ctx.storeTL, ctx.storeAdmin, ctx.tlA, ctx.accountsAdmin]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('060 [Transfer/cross-dept] Company Admin & Super Admin see cross-dept pending transfer (count = 1)', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.companyAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.superAdmin), 1);
});

test('061 [Transfer/cross-dept] After MG approves (status=approved) -> empB count = 1; MG1 = 0; empA = 0', async () => {
  await Transfer.updateOne({ _id: ctx.xTransfer._id }, { $set: { status: 'approved', approvedBy: ctx.mg1._id } });
  assert.equal(await getLiveMobilePendingCount(ctx.empB), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('062 [Transfer/same-dept] requiresApproval:false pending -> Recipient empB count = 1; Sender empA = 0', async () => {
  await clearMaterialData();
  ctx.iTransfer = await Transfer.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0402',
    barcode: 'BC-TR-002',
    fromUser: ctx.empA._id,
    toUser: ctx.empC._id,
    fromDepartment: ctx.deptSoftware._id,
    toDepartment: ctx.deptSoftware._id,
    type: 'internal',
    requiresApproval: false,
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.empC), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('063 [Transfer/same-dept] MG1, MG2, TL A, TL B, Store TL, Store Admin count = 0 on same-dept transfer', async () => {
  for (const u of [ctx.mg1, ctx.mg2, ctx.tlA, ctx.tlB, ctx.storeTL, ctx.storeAdmin]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('064 [Transfer/final] completed, rejected, cancelled -> ALL roles Mobile pending count = 0', async () => {
  for (const st of ['completed', 'rejected', 'cancelled']) {
    await Transfer.updateOne({ _id: ctx.iTransfer._id }, { $set: { status: st } });
    for (const u of [ctx.empA, ctx.empC, ctx.mg1, ctx.storeTL, ctx.companyAdmin]) {
      assert.equal(await getLiveMobilePendingCount(u), 0);
    }
  }
});

// =============================================================================
// SUITE G: Returns (Direct, External "Other", Internal Handler, Bulk, Self) (Cases 65–76)
// =============================================================================

test('065 [Return/direct] Direct pending return from empA -> Store TL & Store Admin count = 1', async () => {
  await clearMaterialData();
  ctx.retDirect = await Return.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0501',
    barcode: 'BC-RET-001',
    fromUser: ctx.empA._id,
    returnMethod: 'direct',
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
});

test('066 [Return/direct] Direct pending return -> Requester empA count = 0 (own outgoing return)', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('067 [Return/direct] Direct pending return -> MG1, MG2, TL A, Accounts, Store Staff 1, Gokul count = 0', async () => {
  for (const u of [ctx.mg1, ctx.mg2, ctx.tlA, ctx.accountsAdmin, ctx.storeStaff1, ctx.gokulUser]) {
    assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} leaked direct return`);
  }
});

test('068 [Return/external] External "Other" handler return goes straight to Store TL & Store Admin (count = 1), NOT empA/handler1', async () => {
  await clearMaterialData();
  await Return.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0502',
    barcode: 'BC-RET-EXT',
    fromUser: ctx.empA._id,
    otherHandlerName: 'Ramesh External Courier',
    returnMethod: 'direct',
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.handler1), 0);
});

test('069 [Return/handler] Internal handler return (handler_assigned) -> Handler 1 count = 1', async () => {
  await clearMaterialData();
  ctx.retHandler = await Return.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0503',
    barcode: 'BC-RET-HND',
    fromUser: ctx.empA._id,
    returnHandler: ctx.handler1._id,
    returnMethod: 'handler',
    status: 'handler_assigned',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.handler1), 1);
});

test('070 [Return/handler] Internal handler return (handler_assigned) -> Store TL & Store Admin count = 0 until delivered', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('071 [Return/handler] Internal handler return (collected) -> Handler 1 = 1; Store TL = 0; empA = 0', async () => {
  await Return.updateOne({ _id: ctx.retHandler._id }, { $set: { status: 'collected' } });
  assert.equal(await getLiveMobilePendingCount(ctx.handler1), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('072 [Return/handler] After delivery to Store (store_received) -> Handler 1 drops to 0; Store TL & Store Admin = 1', async () => {
  await Return.updateOne({ _id: ctx.retHandler._id }, { $set: { status: 'store_received' } });
  assert.equal(await getLiveMobilePendingCount(ctx.handler1), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
});

test('073 [Return/checklist] ready_for_return_checklist -> Store TL & Store Admin = 1; Handler 1 & Store Staff 1 = 0', async () => {
  await Return.updateOne({ _id: ctx.retHandler._id }, { $set: { status: 'ready_for_return_checklist' } });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.handler1), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.storeStaff1), 0);
});

test('074 [Return/transfer] pendingHandlerTransfer to Handler 2 -> Handler 2 sees return (count = 1)', async () => {
  await Return.updateOne(
    { _id: ctx.retHandler._id },
    {
      $set: {
        status: 'handler_assigned',
        pendingHandlerTransfer: {
          fromHandler: ctx.handler1._id,
          toHandler: ctx.handler2._id,
          status: 'pending',
        },
      },
    }
  );
  assert.equal(await getLiveMobilePendingCount(ctx.handler2), 1);
});

test('075 [Return/bulk] 3 barcodes in same bulkReturnId group into 1 pending count for Store TL', async () => {
  await clearMaterialData();
  for (const bc of ['BC-BLK-1', 'BC-BLK-2', 'BC-BLK-3']) {
    await Return.create({
      companyId: ctx.company._id,
      transactionId: 'RDC-2026-0504',
      bulkReturnId: 'BULK-RET-TEST-01',
      barcode: bc,
      fromUser: ctx.empA._id,
      returnMethod: 'direct',
      status: 'pending',
    });
  }
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
});

test('076 [Return/self] Store Admin own direct return -> Store Admin count = 0 (cannot self-approve); Store TL = 1', async () => {
  await clearMaterialData();
  await Return.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0505',
    barcode: 'BC-RET-SELF',
    fromUser: ctx.storeAdmin._id,
    returnMethod: 'direct',
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
});

// =============================================================================
// SUITE H: Splits, Exchanges & Merges (Cases 77–85)
// =============================================================================

test('077 [Split/pending] Split by empA -> Store TL & Store Admin = 1; empA, MG1, MG2, TL A, Accounts = 0', async () => {
  await clearMaterialData();
  ctx.splitDoc = await SplitRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0601',
    barcode: 'BC-SPL-001',
    materialName: 'Ribbon Roll',
    requester: ctx.empA._id,
    reason: 'Need half roll',
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
  for (const u of [ctx.empA, ctx.mg1, ctx.mg2, ctx.tlA, ctx.accountsAdmin, ctx.gokulUser]) {
    assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} leaked split`);
  }
});

test('078 [Split/Phase2] Split store_accepted -> Store TL & Store Admin = 1; empA = 0', async () => {
  await SplitRequest.updateOne({ _id: ctx.splitDoc._id }, { $set: { status: 'store_accepted' } });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('079 [Split/self] Split requested by Store Admin -> Store Admin count = 0; Store TL = 1', async () => {
  await clearMaterialData();
  await SplitRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0602',
    barcode: 'BC-SPL-SELF',
    materialName: 'Ribbon Roll',
    requester: ctx.storeAdmin._id,
    reason: 'Self split',
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
});

test('080 [Exchange/pending] Exchange by empA -> Store TL & Store Admin = 1; empA, MG1, MG2, Accounts = 0', async () => {
  await clearMaterialData();
  ctx.exDoc = await ExchangeRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0701',
    oldBarcode: 'BC-EX-001',
    materialName: 'Printhead',
    requester: ctx.empA._id,
    warrantyReason: 'Dead nozzle',
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
  for (const u of [ctx.empA, ctx.mg1, ctx.mg2, ctx.tlA, ctx.accountsAdmin]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('081 [Exchange/Phase2] Exchange store_accepted -> Store TL & Store Admin = 1; empA = 0', async () => {
  await ExchangeRequest.updateOne({ _id: ctx.exDoc._id }, { $set: { status: 'store_accepted' } });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('082 [Exchange/self] Exchange requested by Store Admin -> Store Admin count = 0; Store TL = 1', async () => {
  await clearMaterialData();
  await ExchangeRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0702',
    oldBarcode: 'BC-EX-SELF',
    materialName: 'Printhead',
    requester: ctx.storeAdmin._id,
    warrantyReason: 'Self exchange',
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 0);
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
});

test('083 [Merge/pending] Merge by empA -> Store TL & Store Admin = 1; empA, MG1, MG2, Accounts = 0', async () => {
  await clearMaterialData();
  ctx.mergeDoc = await MergeRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0801',
    mergeBarcodes: ['BC-M-1', 'BC-M-2'],
    parentBarcodeMode: 'existing',
    selectedParentBarcode: 'BC-M-1',
    requester: ctx.empA._id,
    reason: 'Consolidate remnants',
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
  for (const u of [ctx.empA, ctx.mg1, ctx.mg2, ctx.tlA, ctx.accountsAdmin]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('084 [Merge/Phase2] Merge store_accepted -> Store TL & Store Admin = 1; empA = 0', async () => {
  await MergeRequest.updateOne({ _id: ctx.mergeDoc._id }, { $set: { status: 'store_accepted' } });
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.empA), 0);
});

test('085 [Split/Exchange/Merge/final] Approved & rejected requests give 0 count for ALL roles', async () => {
  await clearMaterialData();
  await SplitRequest.create({ companyId: ctx.company._id, transactionId: 'T1', barcode: 'B1', materialName: 'M1', requester: ctx.empA._id, reason: 'R', status: 'approved' });
  await ExchangeRequest.create({ companyId: ctx.company._id, transactionId: 'T2', oldBarcode: 'B2', materialName: 'M2', requester: ctx.empA._id, warrantyReason: 'R', status: 'rejected' });
  await MergeRequest.create({ companyId: ctx.company._id, transactionId: 'T3', mergeBarcodes: ['B3', 'B4'], parentBarcodeMode: 'new', requester: ctx.empA._id, reason: 'R', status: 'approved' });
  for (const u of [ctx.storeTL, ctx.storeAdmin, ctx.empA, ctx.companyAdmin, ctx.superAdmin]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

// =============================================================================
// SUITE I: Close / Conversion Requests (DC Internal, DC FOC, Invoice) (Cases 86–100)
// =============================================================================

test('086 [Close/DC-Internal] pending with teamLead=tlA -> TL A sees in API & Mobile count = 1', async () => {
  await clearMaterialData();
  ctx.crInt = await CloseRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0901',
    barcode: 'BC-CR-INT1',
    documentType: 'DC Internal',
    requester: ctx.empA._id, // note: empA.reportsTo === tlB!
    teamLead: ctx.tlA._id,
    status: 'pending',
  });
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.tlA)), ctx.crInt._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.tlA), 1);
});

test('087 [Close/DC-Internal] pending with explicit teamLead=tlA -> TL B (even though empA.reportsTo=tlB!) blocked (API & count = 0)', async () => {
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.tlB)), ctx.crInt._id), false);
  assert.equal(await getLiveMobilePendingCount(ctx.tlB), 0);
});

test('088 [Close/DC-Internal] pending with teamLead=tlA -> Sales TL, MG1, MG2, Store TL, Accounts, empA ALL get 0', async () => {
  for (const u of [ctx.tlSales, ctx.mg1, ctx.mg2, ctx.storeTL, ctx.storeAdmin, ctx.accountsAdmin, ctx.empA]) {
    assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} leaked DC Internal`);
  }
});

test('089 [Close/DC-Internal] pending with teamLead=null -> same-dept TL A & TL B see it (count = 1); Sales TL = 0', async () => {
  await clearMaterialData();
  const crNoTl = await CloseRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0902',
    barcode: 'BC-CR-INT2',
    documentType: 'DC Internal',
    requester: ctx.empA._id,
    teamLead: null,
    status: 'pending',
  });
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.tlA)), crNoTl._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.tlA), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.tlB), 1);
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.tlSales)), crNoTl._id), false);
  assert.equal(await getLiveMobilePendingCount(ctx.tlSales), 0);
});

test('090 [Close/DC-Internal] Company Admin & Super Admin NOT locked out of DC Internal (count = 1)', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.companyAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.superAdmin), 1);
});

test('091 [Close/DC-FOC] Stage 1 pending with managementApprover=mg1 -> MG1 sees in API & count = 1', async () => {
  await clearMaterialData();
  ctx.crFoc = await CloseRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0903',
    barcode: 'BC-CR-FOC1',
    documentType: 'DC FOC',
    requester: ctx.empA._id,
    managementApprover: ctx.mg1._id,
    status: 'pending',
  });
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.mg1)), ctx.crFoc._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 1);
});

test('092 [Close/DC-FOC] Stage 1 pending -> Unassigned MG2 (exec admin) blocked in API & count = 0', async () => {
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.mg2)), ctx.crFoc._id), false);
  assert.equal(await getLiveMobilePendingCount(ctx.mg2), 0);
});

test('093 [Close/DC-FOC] Stage 1 pending -> TL A, Accounts Admin, Store TL, Store Admin, empA get 0', async () => {
  for (const u of [ctx.tlA, ctx.accountsAdmin, ctx.storeTL, ctx.storeAdmin, ctx.empA]) {
    assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} leaked DC FOC stage 1`);
  }
});

test('094 [Close/Invoice] Stage 1 pending with mg1 -> MG1 = 1; MG2, Accounts, Store TL, empA = 0', async () => {
  await clearMaterialData();
  ctx.crInv = await CloseRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0904',
    barcode: 'BC-CR-INV1',
    documentType: 'Invoice',
    requester: ctx.empA._id,
    managementApprover: ctx.mg1._id,
    status: 'pending',
  });
  assert.equal(await getLiveMobilePendingCount(ctx.mg1), 1);
  for (const u of [ctx.mg2, ctx.accountsAdmin, ctx.storeTL, ctx.empA]) {
    assert.equal(await getLiveMobilePendingCount(u), 0);
  }
});

test('095 [Close/Accounts] Stage 2 pending_accounts_approval -> Accounts Admin sees in API & count = 1', async () => {
  await CloseRequest.updateOne({ _id: ctx.crInv._id }, { $set: { status: 'pending_accounts_approval' } });
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.accountsAdmin)), ctx.crInv._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.accountsAdmin), 1);
});

test('096 [Close/Accounts] Stage 2 pending_accounts_approval -> MG1, MG2, Store TL, Store Admin, TL A, empA get 0', async () => {
  for (const u of [ctx.mg1, ctx.mg2, ctx.storeTL, ctx.storeAdmin, ctx.tlA, ctx.empA]) {
    assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} leaked accounts approval stage`);
  }
});

test('097 [Close/Accounts] Stage 2 pending_accounts_approval -> Company Admin & Super Admin NOT locked out (count = 1)', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.companyAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.superAdmin), 1);
});

test('098 [Close/Store] Stage 3 pending_store_acceptance -> Store TL & Store department_admin see in API & count = 1', async () => {
  await CloseRequest.updateOne({ _id: ctx.crInv._id }, { $set: { status: 'pending_store_acceptance' } });
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.storeTL)), ctx.crInv._id), true);
  assert.equal(hasId(extractList(await authGet('/api/material/barcodes/list/close-requests', ctx.storeAdmin)), ctx.crInv._id), true);
  assert.equal(await getLiveMobilePendingCount(ctx.storeTL), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.storeAdmin), 1);
});

test('099 [Close/Store] Stage 3 pending_store_acceptance -> MG1, MG2, Accounts, TL A, empA, Gokul get 0', async () => {
  for (const u of [ctx.mg1, ctx.mg2, ctx.accountsAdmin, ctx.tlA, ctx.empA, ctx.gokulUser]) {
    assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} leaked store acceptance stage`);
  }
});

test('100 [Close/Store & Final] Stage 3 -> Company/Super Admin = 1; approved/rejected/cancelled -> ALL roles = 0', async () => {
  assert.equal(await getLiveMobilePendingCount(ctx.companyAdmin), 1);
  assert.equal(await getLiveMobilePendingCount(ctx.superAdmin), 1);

  for (const st of ['approved', 'rejected', 'cancelled']) {
    await CloseRequest.updateOne({ _id: ctx.crInv._id }, { $set: { status: st } });
    for (const u of [ctx.empA, ctx.tlA, ctx.mg1, ctx.accountsAdmin, ctx.storeTL, ctx.storeAdmin, ctx.companyAdmin, ctx.superAdmin]) {
      assert.equal(await getLiveMobilePendingCount(u), 0, `${u.name} leaked count on close status=${st}`);
    }
  }
});
