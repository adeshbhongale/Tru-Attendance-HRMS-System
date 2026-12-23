/**
 * 100-Case Comprehensive Material Movement Module E2E Test Suite.
 *
 * Covers EVERY remaining Material Movement area beyond pendingRouting.e2e.test.js:
 *  - Suite 1 (001-015): Sequential 4-digit RDC IDs, per-unit customer/printer info,
 *                       no 'received' status enum, TL/MG reject -> edit & resubmit, cancel
 *  - Suite 2 (016-030): Store Dispatch (per-unit data -> Barcode), Final Checklist,
 *                       Internal Handler flow, External "Other" handler, Confirm/Reject Receipt
 *  - Suite 3 (031-045): Custody Transfers (same-dept & cross-dept write/approve/accept/cancel)
 *  - Suite 4 (046-060): Returns (direct, external "Other", internal handler, bulk return & accept)
 *  - Suite 5 (061-072): Split, Exchange, Merge flows, Material Tree statuses & Barcode Detail
 *  - Suite 6 (073-084): Conversions (DC Internal, DC FOC, Invoice) + Invoice No./PDF visibility security
 *  - Suite 7 (085-090): Material Movement Access Guard (allowed/blocked/store/admin) & Store Config printerTypes
 *  - Suite 8 (091-095): Real Tally XML (grouped Customer Name strictly on Dispatch & DC FOC) + Offline FIFO Queue
 *  - Suite 9 (096-100): Multi-Company (Tenant) Isolation (Company B vs Company A across all endpoints)
 *
 * Zero edits to production code; uses isolated mongodb-memory-server + local mock Tally HTTP server.
 *
 * Run (from backend/):
 *   node --test modules/material/tests/materialMovementFull.e2e.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-material-full-100-secret';

const Company = require('../../../models/Company');
const Department = require('../../../models/Department');
const User = require('../../../models/User');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const TallyConfiguration = require('../../../models/TallyConfiguration');
const MobileAppConfig = require('../../../models/MobileAppConfig');
const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');
const Transfer = require('../models/Transfer');
const Return = require('../models/Return');
const SplitRequest = require('../models/SplitRequest');
const ExchangeRequest = require('../models/ExchangeRequest');
const MergeRequest = require('../models/MergeRequest');
const CloseRequest = require('../models/CloseRequest');
const TallyVoucherQueue = require('../models/TallyVoucherQueue');
const { protect } = require('../../../middleware/auth');
const { tenantContext, sanitizeTenantPayload } = require('../../../middleware/tenantMiddleware');
const { guardMaterialMovementAccess, checkMaterialMovementAccess } = require('../../../controllers/mobileAppConfig');
const materialRoutes = require('../routes');
const tallyController = require('../controllers/tally.controller');
const tallyDcFocController = require('../controllers/tallyDcFoc.controller');
const tallyConfigService = require('../services/tallyConfig.service');
const tallyQueue = require('../services/tallyVoucherQueue.service');

let mongod;
let app;
let guardedApp;
let mockTallyServer;
let mockTallyPort;
let mockTallyCapturedXml = [];
let mockTallyMode = 'online'; // 'online' | 'error'
let ctx = {};

function signToken(user) {
  return jwt.sign(
    { id: String(user._id), tokenVersion: user.tokenVersion || 0 },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

const authReq = (targetApp, method, url, user, body) => {
  const r = request(targetApp)[method](url).set('Authorization', `Bearer ${signToken(user)}`);
  return body !== undefined ? r.send(body) : r;
};

const apiGet = (url, user) => authReq(app, 'get', url, user);
const apiPost = (url, user, body) => authReq(app, 'post', url, user, body);
const apiPut = (url, user, body = {}) => authReq(app, 'put', url, user, body);
const apiPatch = (url, user, body = {}) => authReq(app, 'patch', url, user, body);

function extractList(res) {
  const b = res.body || {};
  if (Array.isArray(b.data)) return b.data;
  if (Array.isArray(b.transactions)) return b.transactions;
  if (Array.isArray(b.transfers)) return b.transfers;
  if (Array.isArray(b.returns)) return b.returns;
  if (Array.isArray(b.splits)) return b.splits;
  if (Array.isArray(b.exchanges)) return b.exchanges;
  if (Array.isArray(b.merges)) return b.merges;
  if (Array.isArray(b.closeRequests)) return b.closeRequests;
  if (Array.isArray(b.barcodes)) return b.barcodes;
  if (Array.isArray(b)) return b;
  return [];
}

function startMockTallyServer() {
  return new Promise((resolve) => {
    mockTallyServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        mockTallyCapturedXml.push(body);
        if (mockTallyMode === 'error') {
          res.writeHead(500, { 'Content-Type': 'text/xml' });
          res.end('<RESPONSE><ERRORS>1</ERRORS><LINEERROR>Simulated Tally Error</LINEERROR></RESPONSE>');
          return;
        }
        if (body.includes('<ID>ActiveCompanies</ID>')) {
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end('<ENVELOPE><BODY><DATA><COLLECTION><COMPANY NAME="Trucode Test Tally"><NAME>Trucode Test Tally</NAME></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>');
          return;
        }
        // Respond cleanly to Godown/StockItem/Ledger/Voucher requests
        if (body.includes('<REPORTNAME>List of Accounts</REPORTNAME>') || (body.includes('<TYPE>Collection</TYPE>') && !body.includes('<VOUCHER'))) {
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>
            <GODOWN NAME="GOKUL SHIRGAON"><NAME>GOKUL SHIRGAON</NAME></GODOWN>
            <GODOWN NAME="Employee A"><NAME>Employee A</NAME></GODOWN>
            <GODOWN NAME="Employee B"><NAME>Employee B</NAME></GODOWN>
            <STOCKITEM NAME="TIJ Printhead"><NAME>TIJ Printhead</NAME><BASEUNITS>Nos</BASEUNITS></STOCKITEM>
            <LEDGER NAME="Acme Packaging"><NAME>Acme Packaging</NAME><GSTIN>27AAAAA0000A1Z5</GSTIN><LEDSTATENAME>Maharashtra</LEDSTATENAME></LEDGER>
            <LEDGER NAME="Sales Account"><NAME>Sales Account</NAME></LEDGER>
          </COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        res.end('<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>1</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS><VCHNUMBER>TC/MOCK/001</VCHNUMBER><LASTVCHID>98765</LASTVCHID></IMPORTRESULT></DATA></BODY></ENVELOPE>');
      });
    });
    mockTallyServer.listen(0, '127.0.0.1', () => {
      mockTallyPort = mockTallyServer.address().port;
      resolve();
    });
  });
}

test.before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await startMockTallyServer();

  // App without module access guard (for core workflow tests)
  app = express();
  app.use(express.json());
  app.use('/api', protect, tenantContext, sanitizeTenantPayload);
  app.use('/api/material', materialRoutes);

  // Guarded app (matching server.js:182 for access control tests)
  guardedApp = express();
  guardedApp.use(express.json());
  guardedApp.use('/api', protect, tenantContext, sanitizeTenantPayload);
  guardedApp.use('/api/material', guardMaterialMovementAccess, materialRoutes);

  // Company A + Departments
  const companyA = await Company.create({ name: 'Trucode Co A', code: 'TCCA', status: 'ACTIVE' });
  const deptSoftA = await Department.create({ companyId: companyA._id, name: 'Software', prefix: 'SF', status: 'active' });
  const deptSalesA = await Department.create({ companyId: companyA._id, name: 'Sales', prefix: 'SL', status: 'active' });
  const deptStoreA = await Department.create({ companyId: companyA._id, name: 'Store', prefix: 'ST', status: 'active' });

  // Company B + Department (for multi-tenant isolation tests)
  const companyB = await Company.create({ name: 'Other Co B', code: 'OTCB', status: 'ACTIVE' });
  const deptSoftB = await Department.create({ companyId: companyB._id, name: 'Software', prefix: 'SF', status: 'active' });
  const deptStoreB = await Department.create({ companyId: companyB._id, name: 'Store', prefix: 'ST', status: 'active' });

  const mkUser = (co, overrides) =>
    User.create({
      companyId: co._id,
      company: co._id,
      status: 'active',
      mobile: '9999999999',
      ...overrides,
    });

  // Company A users
  const superAdmin = await mkUser(companyA, { name: 'Super Admin', email: 'sa@a.com', role: 'super_admin', roleCode: 'TCSA1', scope: 'GLOBAL', department: 'Software', employeeIdCode: 'SA_1' });
  const companyAdmin = await mkUser(companyA, { name: 'Company Admin A', email: 'ca@a.com', role: 'company_admin', roleCode: 'TCCA1', department: 'Software', employeeIdCode: 'CA_1' });
  const tlA = await mkUser(companyA, { name: 'TL A', email: 'tla@a.com', role: 'team_lead', roleCode: 'TCTL1', department: 'Software', employeeIdCode: 'TL_1' });
  const tlB = await mkUser(companyA, { name: 'TL B', email: 'tlb@a.com', role: 'team_lead', roleCode: 'TCTL1', department: 'Software', employeeIdCode: 'TL_2' });
  const empA = await mkUser(companyA, { name: 'Employee A', email: 'empa@a.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'EMP_A' });
  const empB = await mkUser(companyA, { name: 'Employee B', email: 'empb@a.com', role: 'employee', roleCode: 'TCSL11A', roleLevel: 11, department: 'Sales', employeeIdCode: 'EMP_B' });
  const empC = await mkUser(companyA, { name: 'Employee C', email: 'empc@a.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'EMP_C' });
  const mg1 = await mkUser(companyA, { name: 'MG One', email: 'mg1@a.com', role: 'admin', roleCode: 'TCMN1A', roleLevel: 1, designation: 'Management', department: 'Software', employeeIdCode: 'MG_1' });
  const mg2 = await mkUser(companyA, { name: 'MG Two', email: 'mg2@a.com', role: 'admin', roleCode: 'TCMN2A', roleLevel: 1, designation: 'Management', department: 'Sales', employeeIdCode: 'MG_2' });
  const hrAdmin = await mkUser(companyA, { name: 'HR Admin', email: 'hr@a.com', role: 'department_admin', adminType: 'hr', departmentAdminType: 'hr', roleCode: 'TCSF2A', department: 'Software', employeeIdCode: 'HR_1' });
  const storeTL = await mkUser(companyA, { name: 'Store TL', email: 'stl@a.com', role: 'team_lead', roleCode: 'TCST7A', department: 'Store', employeeIdCode: 'STL_1' });
  const storeStaff = await mkUser(companyA, { name: 'Store Staff', email: 'ss@a.com', role: 'employee', roleCode: 'TCST10A', roleLevel: 10, department: 'Store', employeeIdCode: 'SS_1' });
  const storeAdmin = await mkUser(companyA, { name: 'Store Admin', email: 'sadm@a.com', role: 'department_admin', adminType: 'store', departmentAdminType: 'store', roleCode: 'STORE_ADMIN', department: 'Store', employeeIdCode: 'SADM_1' });
  const accountsAdmin = await mkUser(companyA, { name: 'Accounts Admin', email: 'acc@a.com', role: 'accounts_admin', roleCode: 'ACCOUNTS_ADMIN', department: 'Software', employeeIdCode: 'ACC_1' });
  const handler1 = await mkUser(companyA, { name: 'Handler One', email: 'h1@a.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'H_1' });
  const handler2 = await mkUser(companyA, { name: 'Handler Two', email: 'h2@a.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'H_2' });

  // Company B users
  const compBAdmin = await mkUser(companyB, { name: 'Company Admin B', email: 'ca@b.com', role: 'company_admin', roleCode: 'TCCA1', department: 'Software', employeeIdCode: 'CAB_1' });
  const compBEmp = await mkUser(companyB, { name: 'Emp B CoB', email: 'eb@b.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'EB_1' });
  const compBTL = await mkUser(companyB, { name: 'TL CoB', email: 'tl@b.com', role: 'team_lead', roleCode: 'TCTL1', department: 'Software', employeeIdCode: 'TLB_1' });
  const compBMG = await mkUser(companyB, { name: 'MG CoB', email: 'mg@b.com', role: 'admin', roleCode: 'TCMN1A', roleLevel: 1, designation: 'Management', department: 'Software', employeeIdCode: 'MGB_1' });
  const compBStore = await mkUser(companyB, { name: 'Store CoB', email: 'st@b.com', role: 'store_admin', roleCode: 'STORE_ADMIN', department: 'Store', employeeIdCode: 'STB_1' });

  // StoreConfiguration for Company A (point Tally URL to an unreachable localhost port initially so offline sync is tested cleanly!)
  const storeCfgA = await StoreConfiguration.create({
    companyId: companyA._id,
    department: deptStoreA._id,
    teamLead: storeTL._id,
    employees: [storeStaff._id],
    managementApprovers: [mg1._id, mg2._id],
    tallyUrl: 'http://127.0.0.1:19999', // closed port = offline Tally
    tallyCompanyName: 'Trucode Test Tally',
    tallyGodownName: 'GOKUL SHIRGAON',
    tallyCgstLedgerName: 'CGST',
    tallySgstLedgerName: 'SGST',
    printerTypes: ['TIJ Printer', 'CIJ Printer', 'Laser Coder'],
  });

  const tallyCfgA = await TallyConfiguration.create({
    companyId: companyA._id,
    tallyUrl: 'http://127.0.0.1:19999', // closed port = offline Tally
    companyName: 'Trucode Test Tally',
    tallyGodownName: 'GOKUL SHIRGAON',
    tallyCgstLedgerName: 'CGST',
    tallySgstLedgerName: 'SGST',
  });

  await StoreConfiguration.create({
    companyId: companyB._id,
    department: deptStoreB._id,
    teamLead: compBStore._id,
    employees: [],
    managementApprovers: [compBMG._id],
  });

  ctx = {
    companyA, companyB, deptSoftA, deptSalesA, deptStoreA, deptSoftB, deptStoreB, storeCfgA, tallyCfgA,
    superAdmin, companyAdmin, tlA, tlB, empA, empB, empC, mg1, mg2, hrAdmin,
    storeTL, storeStaff, storeAdmin, accountsAdmin, handler1, handler2,
    compBAdmin, compBEmp, compBTL, compBMG, compBStore,
  };
});

test.after(async () => {
  if (mockTallyServer) await new Promise((r) => mockTallyServer.close(r));
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

// =============================================================================
// SUITE 1 (001–015): Sequential 4-Digit RDC ID, Per-Unit Data, Enum, Reject/Edit/Resubmit, Cancel
// =============================================================================

test('001 [Create] Transaction generates 4-digit sequential RDC-YYYY-0001 ID (not 6-digit random)', async () => {
  const res = await apiPost('/api/material/transactions', ctx.empA, {
    materials: [{
      name: 'TIJ Printhead',
      quantity: 2,
      unit: 'Nos',
      units: [
        { customerName: 'Acme Packaging', printerInfo: { printerType: 'TIJ Printer', serialNumber: 'SN-001', barcode: 'PB-001' } },
        { customerName: 'Beta Foods', printerInfo: { printerType: 'CIJ Printer', serialNumber: 'SN-002', barcode: 'PB-002' } },
      ],
    }],
    purpose: 'Demo',
    dueDate: new Date(Date.now() + 86400000).toISOString(),
    isSimplified: true,
    department: String(ctx.deptSoftA._id),
    teamLeadId: String(ctx.tlA._id),
    managementApproverId: String(ctx.mg1._id),
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const txn = res.body.data || res.body.transaction || res.body;
  const year = new Date().getFullYear();
  assert.equal(txn.transactionId, `RDC-${year}-0001`);
  ctx.txn1 = txn;
});

test('002 [Create] Second transaction increments sequentially to RDC-YYYY-0002', async () => {
  const res = await apiPost('/api/material/transactions', ctx.empA, {
    materials: [{ name: 'Solvent Bottle', quantity: 1, unit: 'Nos' }],
    purpose: 'Testing',
    dueDate: new Date(Date.now() + 86400000).toISOString(),
    isSimplified: true,
    department: String(ctx.deptSoftA._id),
    teamLeadId: String(ctx.tlA._id),
    managementApproverId: String(ctx.mg1._id),
  });
  assert.equal(res.status, 201);
  const txn = res.body.data || res.body.transaction || res.body;
  assert.equal(txn.transactionId, `RDC-${new Date().getFullYear()}-0002`);
  ctx.txn2 = txn;
});

test('003 [Create] Per-unit customerName & printerInfo (type, serial, barcode) persisted on Transaction.materials[0].units', async () => {
  const doc = await Transaction.findById(ctx.txn1._id).lean();
  assert.equal(doc.materials[0].units.length, 2);
  assert.equal(doc.materials[0].units[0].customerName, 'Acme Packaging');
  assert.equal(doc.materials[0].units[0].printerInfo.printerType, 'TIJ Printer');
  assert.equal(doc.materials[0].units[0].printerInfo.serialNumber, 'SN-001');
  assert.equal(doc.materials[0].units[0].printerInfo.barcode, 'PB-001');
  assert.equal(doc.materials[0].units[1].customerName, 'Beta Foods');
  assert.equal(doc.materials[0].units[1].printerInfo.printerType, 'CIJ Printer');
});

test('004 [Create] Missing dueDate returns 400 validation error', async () => {
  const res = await apiPost('/api/material/transactions', ctx.empA, {
    materials: [{ name: 'Cable', quantity: 1, unit: 'Nos' }],
    isSimplified: true,
  });
  assert.equal(res.status, 400);
});

test('005 [Create] Empty materials array returns 400 validation error', async () => {
  const res = await apiPost('/api/material/transactions', ctx.empA, {
    materials: [],
    dueDate: new Date(Date.now() + 86400000).toISOString(),
    isSimplified: true,
  });
  assert.equal(res.status, 400);
});

test('006 [Create] Duplicate material name in same request returns 400', async () => {
  const res = await apiPost('/api/material/transactions', ctx.empA, {
    materials: [
      { name: 'Ink Bottle', quantity: 1, unit: 'Nos' },
      { name: 'ink bottle', quantity: 2, unit: 'Nos' },
    ],
    dueDate: new Date(Date.now() + 86400000).toISOString(),
    isSimplified: true,
  });
  assert.equal(res.status, 400);
});

test('007 [Schema] Legacy "received" status is removed from Transaction enum (rejected by Mongoose)', async () => {
  let failed = false;
  try {
    const bad = new Transaction({
      companyId: ctx.companyA._id,
      transactionId: 'RDC-TEST-BAD',
      requester: ctx.empA._id,
      department: ctx.deptSoftA._id,
      status: 'received',
      materials: [{ name: 'Test', quantity: 1 }],
    });
    await bad.validate();
  } catch (err) {
    failed = Boolean(err?.errors?.status);
  }
  assert.equal(failed, true, '"received" must NOT be allowed in Transaction status enum');
});

test('008 [Reject] Rejection without reason returns 400', async () => {
  const res = await apiPut(`/api/material/transactions/${ctx.txn2._id}/reject`, ctx.tlA, { reason: '' });
  assert.equal(res.status, 400);
});

test('009 [Reject] Assigned TL A rejects submitted txn -> status becomes rejected', async () => {
  const res = await apiPut(`/api/material/transactions/${ctx.txn2._id}/reject`, ctx.tlA, { reason: 'Wrong qty' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const updated = await Transaction.findById(ctx.txn2._id).lean();
  assert.equal(updated.status, 'rejected');
  assert.match(updated.rejectionReason || '', /Wrong qty/);
});

test('010 [Resubmit] Requester empA edits & resubmits TL-rejected txn -> returns to submitted cleanly', async () => {
  const res = await apiPut(`/api/material/transactions/${ctx.txn2._id}`, ctx.empA, {
    materials: [{ name: 'Solvent Bottle', quantity: 2, unit: 'Nos' }],
    purpose: 'Repair',
    dueDate: new Date(Date.now() + 172800000).toISOString(),
    teamLeadId: String(ctx.tlA._id),
    managementApproverId: String(ctx.mg1._id),
    resubmit: true,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const updated = await Transaction.findById(ctx.txn2._id).lean();
  assert.equal(updated.status, 'submitted');
  assert.equal(updated.materials[0].quantity, 2);
});

test('011 [Resubmit] TL approves then MG1 rejects -> requester empA can edit & resubmit MG-rejected txn', async () => {
  assert.equal((await apiPut(`/api/material/transactions/${ctx.txn2._id}/approve`, ctx.tlA, { remarks: 'ok' })).status, 200);
  assert.equal((await apiPut(`/api/material/transactions/${ctx.txn2._id}/reject`, ctx.mg1, { reason: 'Need clarification' })).status, 200);
  const afterRej = await Transaction.findById(ctx.txn2._id).lean();
  assert.equal(afterRej.status, 'rejected');

  const resub = await apiPut(`/api/material/transactions/${ctx.txn2._id}`, ctx.empA, {
    materials: [{ name: 'Solvent Bottle', quantity: 1, unit: 'Nos' }],
    remarks: 'Clarified',
    dueDate: new Date(Date.now() + 172800000).toISOString(),
    teamLeadId: String(ctx.tlA._id),
    managementApproverId: String(ctx.mg1._id),
    resubmit: true,
  });
  assert.equal(resub.status, 200, JSON.stringify(resub.body));
  const afterResub = await Transaction.findById(ctx.txn2._id).lean();
  assert.equal(afterResub.status, 'submitted');
});

test('012 [Edit Guard] Editing a non-editable (mgt_approved) txn returns 400', async () => {
  await apiPut(`/api/material/transactions/${ctx.txn1._id}/approve`, ctx.tlA, { remarks: 'TL ok' });
  await apiPut(`/api/material/transactions/${ctx.txn1._id}/approve`, ctx.mg1, { remarks: 'MG ok' });
  const editRes = await apiPut(`/api/material/transactions/${ctx.txn1._id}`, ctx.empA, {
    materials: [{ name: 'Hacked', quantity: 99, unit: 'Nos' }],
  });
  assert.equal(editRes.status, 400);
});

test('013 [Cancel] Requester empA cancels submitted txn2 -> status becomes cancelled', async () => {
  const res = await apiPut(`/api/material/transactions/${ctx.txn2._id}/cancel`, ctx.empA, { reason: 'No longer needed' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const doc = await Transaction.findById(ctx.txn2._id).lean();
  assert.equal(doc.status, 'cancelled');
});

test('014 [Cancel] Cancelling already mgt_approved txn1 returns 400', async () => {
  const res = await apiPut(`/api/material/transactions/${ctx.txn1._id}/cancel`, ctx.empA, { reason: 'Late cancel' });
  assert.equal(res.status, 400);
});

test('015 [Detail] GET /transactions/:id returns populated transaction with units & approvalChain', async () => {
  const res = await apiGet(`/api/material/transactions/${ctx.txn1._id}`, ctx.empA);
  assert.equal(res.status, 200);
  const txn = res.body.data || res.body.transaction || res.body;
  assert.equal(txn.status, 'mgt_approved');
  assert.equal(txn.materials[0].units.length, 2);
});

// =============================================================================
// SUITE 2 (016–030): Store Dispatch, Per-Unit -> Barcode, Offline Tally Queue, Handlers, Receipt
// =============================================================================

test('016 [Dispatch] Store Task Escalate + Dispatch + Final Checklist carries per-unit customerName & printerInfo onto Barcode docs', async () => {
  const escRes = await apiPost('/api/material/store-tasks/escalate', ctx.storeTL, {
    transactionId: String(ctx.txn1._id),
    assignedTo: String(ctx.storeStaff._id),
    taskType: 'DISPATCH',
  });
  assert.equal(escRes.status, 200, JSON.stringify(escRes.body));
  const task = escRes.body.data || escRes.body.task || escRes.body;
  assert.ok(task && task._id, 'Expected StoreTask for mgt_approved txn');
  ctx.dispatchTaskId = task._id;

  const submitRes = await apiPost(`/api/material/store-tasks/${task._id}/submit`, ctx.storeStaff, {
    checklistData: {
      receiver: String(ctx.empA._id),
      dispatchMethod: 'handler',
      handlerId: String(ctx.handler1._id),
      materials: [{
        name: 'TIJ Printhead',
        quantity: 2,
        unit: 'Nos',
        price: 500,
        units: [
          { customerName: 'Acme Packaging', printerInfo: { printerType: 'TIJ Printer', serialNumber: 'SN-001', barcode: 'PB-001' } },
          { customerName: 'Beta Foods', printerInfo: { printerType: 'CIJ Printer', serialNumber: 'SN-002', barcode: 'PB-002' } },
        ],
        barcodes: [
          { barcode: 'BC-DISP-001', customerName: 'Acme Packaging', printerInfo: { printerType: 'TIJ Printer', serialNumber: 'SN-001', barcode: 'PB-001' } },
          { barcode: 'BC-DISP-002', customerName: 'Beta Foods', printerInfo: { printerType: 'CIJ Printer', serialNumber: 'SN-002', barcode: 'PB-002' } },
        ],
      }],
    },
  });
  assert.equal(submitRes.status, 200, JSON.stringify(submitRes.body));

  const approveRes = await apiPost(`/api/material/store-tasks/${task._id}/approve`, ctx.storeTL, { remarks: 'Checklist OK' });
  assert.equal(approveRes.status, 200, JSON.stringify(approveRes.body));

  const bc1 = await Barcode.findOne({ barcode: 'BC-DISP-001' }).lean();
  const bc2 = await Barcode.findOne({ barcode: 'BC-DISP-002' }).lean();
  assert.ok(bc1 && bc2, 'Both barcodes must be created on dispatch');
  assert.equal(bc1.customerName, 'Acme Packaging');
  assert.equal(bc1.printerInfo.printerType, 'TIJ Printer');
  assert.equal(bc1.printerInfo.serialNumber, 'SN-001');
  assert.equal(bc2.customerName, 'Beta Foods');
  assert.equal(bc2.printerInfo.printerType, 'CIJ Printer');
});

test('017 [Dispatch] Offline Tally during Final Checklist does NOT block dispatch and queues Pending Sync', async () => {
  const txnDoc = await Transaction.findById(ctx.txn1._id).lean();
  assert.ok(['handler_assigned', 'dispatched', 'store_accepted'].includes(txnDoc.status), `Unexpected status: ${txnDoc.status}`);
  const qItem = await TallyVoucherQueue.findOne({ companyId: ctx.companyA._id, relatedTransactionId: ctx.txn1._id }).lean();
  assert.ok(qItem, 'Offline dispatch must enqueue TallyVoucherQueue entry');
  assert.equal(qItem.status, 'Pending Sync');
});

test('018 [Dispatch] Transaction.materials[0].barcodes carries per-unit customerName & printerInfo', async () => {
  const txnDoc = await Transaction.findById(ctx.txn1._id).lean();
  assert.equal(txnDoc.materials[0].barcodes.length, 2);
  assert.equal(txnDoc.materials[0].barcodes[0].customerName, 'Acme Packaging');
  assert.equal(txnDoc.materials[0].barcodes[1].customerName, 'Beta Foods');
});

test('019 [Handler] Internal handler1 accepts assignment via PATCH /handler-action (actionType=accept)', async () => {
  await Transaction.updateOne({ _id: ctx.txn1._id }, { $set: { status: 'handler_assigned', handler: ctx.handler1._id, handlerAccepted: false } });
  const res = await apiPatch(`/api/material/transactions/${ctx.txn1._id}/handler-action`, ctx.handler1, { actionType: 'accept' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

test('020 [Handler] Unassigned handler2 blocked from acting on handler1 assignment (403)', async () => {
  const res = await apiPatch(`/api/material/transactions/${ctx.txn1._id}/handler-action`, ctx.handler2, { actionType: 'dispatch' });
  assert.equal(res.status, 403);
});

test('021 [Handler] Handler1 delivers to requester (actionType=dispatch) -> status becomes dispatched', async () => {
  const res = await apiPatch(`/api/material/transactions/${ctx.txn1._id}/handler-action`, ctx.handler1, { actionType: 'dispatch', remarks: 'Handed over' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const doc = await Transaction.findById(ctx.txn1._id).lean();
  assert.equal(doc.status, 'dispatched');
});

test('022 [Receipt] Unrelated empC blocked from confirming empA receipt (403)', async () => {
  const res = await apiPatch(`/api/material/transactions/${ctx.txn1._id}/receive`, ctx.empC, {});
  assert.equal(res.status, 403);
});

test('023 [Receipt] Requester empA confirms receipt -> status becomes "active" (NEVER "received")', async () => {
  const res = await apiPatch(`/api/material/transactions/${ctx.txn1._id}/receive`, ctx.empA, {
    remarks: 'Received OK',
    receiverGeo: { lat: 16.705, lng: 74.243, address: 'Kolhapur' },
    materialCondition: 'Good',
    photo: 'https://res.cloudinary.com/demo/receipt-proof.jpg',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const doc = await Transaction.findById(ctx.txn1._id).lean();
  assert.equal(doc.status, 'active');
  assert.notEqual(doc.status, 'received');
});

test('024 [Receipt] Barcodes become Active owned by empA after receipt confirmation', async () => {
  const bc1 = await Barcode.findOne({ barcode: 'BC-DISP-001' }).lean();
  assert.equal(bc1.status, 'Active');
  assert.equal(String(bc1.owner), String(ctx.empA._id));
});

test('025 [External Handler] assignHandler with OTHER + otherHandlerName skips internal handler flow -> dispatched', async () => {
  const extTxn = await Transaction.create({
    companyId: ctx.companyA._id,
    transactionId: 'RDC-2026-0091',
    requester: ctx.empA._id,
    department: ctx.deptSoftA._id,
    teamLead: ctx.tlA._id,
    managementApprover: ctx.mg1._id,
    status: 'store_accepted',
    materials: [{ name: 'Sensor', quantity: 1, unit: 'Nos' }],
  });
  const res = await apiPut(`/api/material/transactions/${extTxn._id}/assign-handler`, ctx.storeTL, {
    handlerId: 'OTHER',
    otherHandlerName: 'BlueDart Courier',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const updated = await Transaction.findById(extTxn._id).lean();
  assert.equal(updated.otherHandlerName, 'BlueDart Courier');
  assert.equal(updated.handler || null, null);
  assert.equal(updated.status, 'dispatched');
  ctx.extTxn = updated;
});

test('026 [External Handler] assignHandler with OTHER but empty otherHandlerName returns 400', async () => {
  const res = await apiPut(`/api/material/transactions/${ctx.extTxn._id}/assign-handler`, ctx.storeTL, {
    handlerId: 'OTHER',
    otherHandlerName: '   ',
  });
  assert.equal(res.status, 400);
});

test('027 [Reject Receipt] Requester empA can reject delivery on direct-dispatched txn', async () => {
  const directTxn = await Transaction.create({
    companyId: ctx.companyA._id,
    transactionId: 'RDC-2026-0095',
    requester: ctx.empA._id,
    department: ctx.deptSoftA._id,
    status: 'dispatched',
    dispatchMethod: 'direct',
    materials: [{ name: 'Sensor', quantity: 1, unit: 'Nos' }],
  });
  const res = await apiPatch(`/api/material/transactions/${directTxn._id}/reject-receipt`, ctx.empA, {
    reason: 'Damaged box',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const updated = await Transaction.findById(directTxn._id).lean();
  assert.ok(['rejected', 'store_accepted', 'dispatched'].includes(updated.status));
});

test('028 [Store Dispatch] External "Other" handler in store-dispatch sets otherHandlerName & dispatched directly', async () => {
  const t = await Transaction.create({
    companyId: ctx.companyA._id,
    transactionId: 'RDC-2026-0092',
    requester: ctx.empA._id,
    department: ctx.deptSoftA._id,
    teamLead: ctx.tlA._id,
    managementApprover: ctx.mg1._id,
    status: 'mgt_approved',
    materials: [{ name: 'Roller', quantity: 1, unit: 'Nos' }],
  });
  const res = await apiPost(`/api/material/transactions/${t._id}/store-dispatch`, ctx.storeTL, {
    receiver: String(ctx.empA._id),
    dispatchMethod: 'handler',
    handlerId: 'OTHER',
    otherHandlerName: 'Local Auto Driver',
    materials: [{
      name: 'Roller',
      quantity: 1,
      unit: 'Nos',
      price: 200,
      barcodes: [{ barcode: 'BC-EXT-001', customerName: 'Delta Corp' }],
    }],
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const updated = await Transaction.findById(t._id).lean();
  assert.equal(updated.otherHandlerName, 'Local Auto Driver');
  assert.equal(updated.handler || null, null);
});

test('029 [Store Accept] Store TL store-accept moves mgt_approved txn cleanly', async () => {
  const t = await Transaction.create({
    companyId: ctx.companyA._id,
    transactionId: 'RDC-2026-0093',
    requester: ctx.empA._id,
    department: ctx.deptSoftA._id,
    teamLead: ctx.tlA._id,
    managementApprover: ctx.mg1._id,
    status: 'mgt_approved',
    materials: [{ name: 'Belt', quantity: 1, unit: 'Nos' }],
  });
  const res = await apiPut(`/api/material/transactions/${t._id}/store-accept`, ctx.storeTL, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const updated = await Transaction.findById(t._id).lean();
  assert.equal(updated.status, 'store_accepted');
});

test('030 [Store Accept] Regular employee empC blocked from store-accept (403)', async () => {
  const t = await Transaction.create({
    companyId: ctx.companyA._id,
    transactionId: 'RDC-2026-0094',
    requester: ctx.empA._id,
    department: ctx.deptSoftA._id,
    status: 'mgt_approved',
    materials: [{ name: 'Gear', quantity: 1, unit: 'Nos' }],
  });
  const res = await apiPut(`/api/material/transactions/${t._id}/store-accept`, ctx.empC, {});
  assert.equal(res.status, 403);
});

// =============================================================================
// SUITE 3 (031–045): Custody Transfers Write Flows (Same-Dept, Cross-Dept, Cancel)
// =============================================================================

async function seedActiveBarcode(code, ownerUser, extra = {}) {
  return Barcode.create({
    companyId: ctx.companyA._id,
    barcode: code,
    transactionId: ctx.txn1.transactionId,
    materialName: 'TIJ Printhead',
    unit: 'Nos',
    price: 500,
    owner: ownerUser._id,
    status: 'Active',
    customerName: 'Acme Packaging',
    printerInfo: { printerType: 'TIJ Printer', serialNumber: 'SN-100', barcode: 'PB-100' },
    ...extra,
  });
}

test('031 [Transfer] Same-dept transfer (empA -> empC) creates Transfer with requiresApproval=false', async () => {
  await seedActiveBarcode('BC-TR-SAME', ctx.empA);
  const res = await apiPost('/api/material/barcodes/transfer', ctx.empA, {
    barcode: 'BC-TR-SAME',
    toUserId: String(ctx.empC._id),
    remarks: 'Same dept handoff',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const tr = res.body.data || res.body.transfer || res.body;
  assert.equal(tr.requiresApproval, false);
  assert.ok(['pending', 'approved'].includes(tr.status));
  ctx.trSame = tr;
});

test('032 [Transfer] Barcode status becomes Transfer Pending while transfer is open', async () => {
  const bc = await Barcode.findOne({ barcode: 'BC-TR-SAME' }).lean();
  assert.equal(bc.status, 'Transfer Pending');
});

test('033 [Transfer] Non-owner empB cannot initiate transfer of empA barcode (403)', async () => {
  await seedActiveBarcode('BC-TR-OWN', ctx.empA);
  const res = await apiPost('/api/material/barcodes/transfer', ctx.empB, {
    barcode: 'BC-TR-OWN',
    toUserId: String(ctx.empC._id),
  });
  assert.equal(res.status, 403);
});

test('034 [Transfer] Self-transfer (empA -> empA) rejected with 400', async () => {
  const res = await apiPost('/api/material/barcodes/transfer', ctx.empA, {
    barcode: 'BC-TR-OWN',
    toUserId: String(ctx.empA._id),
  });
  assert.equal(res.status, 400);
});

test('035 [Transfer] Unrelated empB blocked from accepting empC same-dept transfer (403)', async () => {
  const res = await apiPost('/api/material/barcodes/handle-transfer', ctx.empB, {
    transferId: String(ctx.trSame._id),
    action: 'accept',
  });
  assert.equal(res.status, 403);
});

test('036 [Transfer] Recipient empC accepts same-dept transfer -> completed & owner becomes empC (even with Tally offline)', async () => {
  const res = await apiPost('/api/material/barcodes/handle-transfer', ctx.empC, {
    transferId: String(ctx.trSame._id),
    action: 'accept',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const tr = await Transfer.findById(ctx.trSame._id).lean();
  const bc = await Barcode.findOne({ barcode: 'BC-TR-SAME' }).lean();
  assert.equal(tr.status, 'completed');
  assert.equal(bc.status, 'Active');
  assert.equal(String(bc.owner), String(ctx.empC._id));
});

test('037 [Transfer] Cross-dept transfer (empA Software -> empB Sales) sets requiresApproval=true', async () => {
  await seedActiveBarcode('BC-TR-CROSS', ctx.empA);
  const res = await apiPost('/api/material/barcodes/transfer', ctx.empA, {
    barcode: 'BC-TR-CROSS',
    toUserId: String(ctx.empB._id),
    requiresApproval: true,
    managementApprover: String(ctx.mg1._id),
    remarks: 'Cross dept',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const tr = res.body.data || res.body.transfer || res.body;
  assert.equal(tr.requiresApproval, true);
  assert.equal(tr.status, 'pending');
  ctx.trCross = tr;
});

test('038 [Transfer] Cross-dept transfer: recipient empB CANNOT accept before Management approves (403)', async () => {
  const res = await apiPost('/api/material/barcodes/handle-transfer', ctx.empB, {
    transferId: String(ctx.trCross._id),
    action: 'accept',
  });
  assert.equal(res.status, 403);
});

test('039 [Transfer] Cross-dept transfer: assigned MG1 approves -> status becomes approved', async () => {
  const res = await apiPost('/api/material/barcodes/handle-transfer', ctx.mg1, {
    transferId: String(ctx.trCross._id),
    action: 'accept',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const tr = await Transfer.findById(ctx.trCross._id).lean();
  assert.equal(tr.status, 'approved');
});

test('040 [Transfer] Cross-dept transfer: after MG1 approval, recipient empB accepts -> completed & owner=empB', async () => {
  const res = await apiPost('/api/material/barcodes/handle-transfer', ctx.empB, {
    transferId: String(ctx.trCross._id),
    action: 'accept',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const tr = await Transfer.findById(ctx.trCross._id).lean();
  const bc = await Barcode.findOne({ barcode: 'BC-TR-CROSS' }).lean();
  assert.equal(tr.status, 'completed');
  assert.equal(String(bc.owner), String(ctx.empB._id));
});

test('041 [Transfer] Cross-dept transfer rejection by MG1 reverts barcode to Active', async () => {
  await seedActiveBarcode('BC-TR-REJ', ctx.empA);
  const cRes = await apiPost('/api/material/barcodes/transfer', ctx.empA, {
    barcode: 'BC-TR-REJ',
    toUserId: String(ctx.empB._id),
    requiresApproval: true,
    managementApprover: String(ctx.mg1._id),
  });
  const tr = cRes.body.data || cRes.body.transfer || cRes.body;
  const rRes = await apiPost('/api/material/barcodes/handle-transfer', ctx.mg1, {
    transferId: String(tr._id),
    action: 'reject',
    reason: 'Denied',
  });
  assert.equal(rRes.status, 200);
  const bc = await Barcode.findOne({ barcode: 'BC-TR-REJ' }).lean();
  assert.equal(bc.status, 'Active');
});

test('042 [Transfer] Sender empA cancels pending transfer -> status cancelled & barcode Active', async () => {
  await seedActiveBarcode('BC-TR-CAN', ctx.empA);
  const cRes = await apiPost('/api/material/barcodes/transfer', ctx.empA, {
    barcode: 'BC-TR-CAN',
    toUserId: String(ctx.empC._id),
  });
  const tr = cRes.body.data || cRes.body.transfer || cRes.body;
  const canRes = await apiPut(`/api/material/barcodes/transfer/${tr._id}/cancel`, ctx.empA, {});
  assert.equal(canRes.status, 200, JSON.stringify(canRes.body));
  const bc = await Barcode.findOne({ barcode: 'BC-TR-CAN' }).lean();
  assert.equal(bc.status, 'Active');
});

test('043 [Transfer] Non-sender empC blocked from cancelling empA transfer (403)', async () => {
  await seedActiveBarcode('BC-TR-CAN2', ctx.empA);
  const cRes = await apiPost('/api/material/barcodes/transfer', ctx.empA, {
    barcode: 'BC-TR-CAN2',
    toUserId: String(ctx.empC._id),
  });
  const tr = cRes.body.data || cRes.body.transfer || cRes.body;
  const canRes = await apiPut(`/api/material/barcodes/transfer/${tr._id}/cancel`, ctx.empC, {});
  assert.equal(canRes.status, 403);
});

test('044 [Transfer] Transferring already Transfer Pending barcode returns 400', async () => {
  const res = await apiPost('/api/material/barcodes/transfer', ctx.empA, {
    barcode: 'BC-TR-CAN2',
    toUserId: String(ctx.empB._id),
  });
  assert.equal(res.status, 400);
});

test('045 [Transfer] Invalid handle-transfer action returns 400', async () => {
  const res = await apiPost('/api/material/barcodes/handle-transfer', ctx.empC, {
    transferId: String(ctx.trSame._id),
    action: 'invalid_action',
  });
  assert.equal(res.status, 400);
});

// =============================================================================
// SUITE 4 (046–060): Returns Write Flows (Direct, External "Other", Internal Handler, Bulk)
// =============================================================================

test('046 [Return] Direct return by owner empA sets barcode to Return Pending', async () => {
  await seedActiveBarcode('BC-RET-DIR', ctx.empA);
  const res = await apiPost('/api/material/barcodes/return', ctx.empA, {
    barcode: 'BC-RET-DIR',
    returnMethod: 'direct',
    reason: 'Demo done',
    condition: 'good',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const ret = res.body.data || res.body.return || res.body;
  assert.equal(ret.status, 'pending');
  const bc = await Barcode.findOne({ barcode: 'BC-RET-DIR' }).lean();
  assert.equal(bc.status, 'Return Pending');
  ctx.retDirect = ret;
});

test('047 [Return] Non-owner empB blocked from returning empA barcode (403)', async () => {
  await seedActiveBarcode('BC-RET-OWN', ctx.empA);
  const res = await apiPost('/api/material/barcodes/return', ctx.empB, {
    barcode: 'BC-RET-OWN',
    returnMethod: 'direct',
    reason: 'Spoof',
  });
  assert.equal(res.status, 403);
});

test('048 [Return] Non-store empC blocked from accepting direct return (403)', async () => {
  const res = await apiPut(`/api/material/barcodes/return/${ctx.retDirect._id}/accept`, ctx.empC, {});
  assert.equal(res.status, 403);
});

test('049 [Return] Store TL accepts direct return -> ready_for_return_checklist (or completed) cleanly with Tally offline', async () => {
  const res = await apiPut(`/api/material/barcodes/return/${ctx.retDirect._id}/accept`, ctx.storeTL, { remarks: 'Checked OK' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const ret = await Return.findById(ctx.retDirect._id).lean();
  assert.ok(['ready_for_return_checklist', 'completed'].includes(ret.status), `Unexpected return status: ${ret.status}`);
});

test('050 [Return/External] External "Other" handler return saves otherHandlerName, skips handler flow (status=pending)', async () => {
  await seedActiveBarcode('BC-RET-EXT', ctx.empA);
  const res = await apiPost('/api/material/barcodes/return', ctx.empA, {
    barcode: 'BC-RET-EXT',
    returnMethod: 'handler',
    handlerId: 'OTHER',
    otherHandlerName: 'Suresh Tempo',
    reason: 'Returned via tempo',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const ret = res.body.data || res.body.return || res.body;
  assert.equal(ret.otherHandlerName, 'Suresh Tempo');
  assert.equal(ret.returnHandler || null, null);
  assert.equal(ret.status, 'pending');
  ctx.retExt = ret;
});

test('051 [Return/External] Store department_admin accepts external "Other" handler return directly -> ready_for_return_checklist', async () => {
  const res = await apiPut(`/api/material/barcodes/return/${ctx.retExt._id}/accept`, ctx.storeAdmin, { remarks: 'Received from Suresh' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const ret = await Return.findById(ctx.retExt._id).lean();
  assert.ok(['ready_for_return_checklist', 'completed'].includes(ret.status));
});

test('052 [Return/Handler] Internal handler return creates status=handler_assigned with returnHandler=handler1', async () => {
  await seedActiveBarcode('BC-RET-HND', ctx.empA);
  const res = await apiPost('/api/material/barcodes/return', ctx.empA, {
    barcode: 'BC-RET-HND',
    returnMethod: 'handler',
    returnHandler: String(ctx.handler1._id),
    reason: 'Via handler1',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const ret = res.body.data || res.body.return || res.body;
  assert.equal(ret.status, 'handler_assigned');
  assert.equal(String(ret.returnHandler?._id || ret.returnHandler), String(ctx.handler1._id));
  ctx.retHnd = ret;
});

test('053 [Return/Handler] Wrong handler2 blocked from collecting handler1 return (403)', async () => {
  const res = await apiPut(`/api/material/barcodes/return/${ctx.retHnd._id}/handler-action`, ctx.handler2, { actionType: 'collect' });
  assert.equal(res.status, 403);
});

test('054 [Return/Handler] Handler1 collects return (actionType=collect) -> status=collected', async () => {
  const res = await apiPut(`/api/material/barcodes/return/${ctx.retHnd._id}/handler-action`, ctx.handler1, { actionType: 'collect' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const ret = await Return.findById(ctx.retHnd._id).lean();
  assert.equal(ret.status, 'collected');
});

test('055 [Return/Handler] Handler1 delivers return to Store (actionType=deliver) -> status=store_received', async () => {
  const res = await apiPut(`/api/material/barcodes/return/${ctx.retHnd._id}/handler-action`, ctx.handler1, { actionType: 'deliver' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const ret = await Return.findById(ctx.retHnd._id).lean();
  assert.equal(ret.status, 'store_received');
});

test('056 [Return/Handler] Store TL accepts delivered handler return -> ready_for_return_checklist', async () => {
  const res = await apiPut(`/api/material/barcodes/return/${ctx.retHnd._id}/accept`, ctx.storeTL, { remarks: 'Accepted' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const ret = await Return.findById(ctx.retHnd._id).lean();
  assert.ok(['ready_for_return_checklist', 'completed'].includes(ret.status));
});

test('057 [Return/Reject] Store TL rejects return -> barcode reverts to Active', async () => {
  await seedActiveBarcode('BC-RET-REJ', ctx.empA);
  const cRes = await apiPost('/api/material/barcodes/return', ctx.empA, {
    barcode: 'BC-RET-REJ',
    returnMethod: 'direct',
    reason: 'Return test',
  });
  const ret = cRes.body.data || cRes.body.return || cRes.body;
  const rejRes = await apiPut(`/api/material/barcodes/return/${ret._id}/reject`, ctx.storeTL, { reason: 'Missing accessory' });
  assert.equal(rejRes.status, 200, JSON.stringify(rejRes.body));
  const bc = await Barcode.findOne({ barcode: 'BC-RET-REJ' }).lean();
  assert.equal(bc.status, 'Active');
});

test('058 [Return/Bulk] POST /return-multiple creates grouped bulkReturnId for 2 barcodes', async () => {
  await seedActiveBarcode('BC-BLK-A', ctx.empA);
  await seedActiveBarcode('BC-BLK-B', ctx.empA);
  const res = await apiPost('/api/material/barcodes/return-multiple', ctx.empA, {
    barcodes: ['BC-BLK-A', 'BC-BLK-B'],
    returnMethod: 'direct',
    reason: 'Bulk return test',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const docs = await Return.find({ barcode: { $in: ['BC-BLK-A', 'BC-BLK-B'] } }).lean();
  assert.equal(docs.length, 2);
  assert.ok(docs[0].bulkReturnId && docs[0].bulkReturnId === docs[1].bulkReturnId);
  ctx.bulkReturnIds = docs.map((d) => String(d._id));
});

test('059 [Return/Bulk] Store TL bulk-accepts both returns -> both move to ready_for_return_checklist / completed', async () => {
  const res = await apiPost('/api/material/barcodes/returns/bulk-accept', ctx.storeTL, {
    returnIds: ctx.bulkReturnIds,
    remarks: 'Bulk OK',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const rets = await Return.find({ _id: { $in: ctx.bulkReturnIds } }).lean();
  assert.equal(rets.every((r) => ['ready_for_return_checklist', 'completed'].includes(r.status)), true);
});

test('060 [Return/External] External "Other" handler return with empty otherHandlerName fails with 400', async () => {
  await seedActiveBarcode('BC-RET-BAD', ctx.empA);
  const res = await apiPost('/api/material/barcodes/return', ctx.empA, {
    barcode: 'BC-RET-BAD',
    returnMethod: 'handler',
    handlerId: 'OTHER',
    otherHandlerName: '',
    reason: 'No name',
  });
  assert.equal(res.status, 400);
});

// =============================================================================
// SUITE 5 (061–072): Split, Exchange, Merge Flows, Material Tree & Barcode Detail
// =============================================================================

test('061 [Split] POST /split-request creates SplitRequest & sets barcode to Split Pending', async () => {
  await seedActiveBarcode('BC-SPL-1', ctx.empA);
  const res = await apiPost('/api/material/barcodes/split-request', ctx.empA, {
    barcode: 'BC-SPL-1',
    reason: 'Need split lot',
    requestedMaterialName: 'Half Printhead',
    newQuantity: 1,
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const bc = await Barcode.findOne({ barcode: 'BC-SPL-1' }).lean();
  assert.equal(bc.status, 'Split Pending');
  ctx.split1 = res.body.data || res.body.splitRequest || res.body;
});

test('062 [Split] Non-store empC blocked from Phase 1 accepting Split (403)', async () => {
  const res = await apiPost(`/api/material/barcodes/split-requests/${ctx.split1._id}/accept`, ctx.empC, {});
  assert.equal(res.status, 403);
});

test('063 [Split] Store TL Phase 1 accept offline -> Phase 2 blocked while Pending Sync -> after Tally sync, Phase 2 creates child barcode & approves', async () => {
  const p1 = await apiPost(`/api/material/barcodes/split-requests/${ctx.split1._id}/accept`, ctx.storeTL, { storeRemark: 'OK' });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  const p2Blocked = await apiPost('/api/material/barcodes/approve-split', ctx.storeTL, {
    requestId: String(ctx.split1._id),
    action: 'approve',
    newBarcode: 'BC-SPL-1-CHILD',
    newQuantity: 1,
  });
  assert.equal(p2Blocked.status, 400, JSON.stringify(p2Blocked.body));
  assert.equal(p2Blocked.body.pendingSync, true);

  const { backfillSourceRecord } = require('../services/tallyVoucherQueue.service');
  await backfillSourceRecord(
    { sourceModel: 'SplitRequest', sourceId: ctx.split1._id },
    { voucherNumber: 'SJ/SPLIT/SYNC/001', voucherDate: new Date() }
  );

  const p2 = await apiPost('/api/material/barcodes/approve-split', ctx.storeTL, {
    requestId: String(ctx.split1._id),
    action: 'approve',
    newBarcode: 'BC-SPL-1-CHILD',
    newQuantity: 1,
  });
  assert.equal(p2.status, 200, JSON.stringify(p2.body));
  const sr = await SplitRequest.findById(ctx.split1._id).lean();
  const childBc = await Barcode.findOne({ barcode: 'BC-SPL-1-CHILD' }).lean();
  assert.equal(sr.status, 'approved');
  assert.ok(childBc, 'Expected child split barcode to be created');
});

test('064 [Exchange] POST /exchange-request creates ExchangeRequest & sets barcode to Exchange Pending', async () => {
  await seedActiveBarcode('BC-EX-1', ctx.empA);
  const res = await apiPost('/api/material/barcodes/exchange-request', ctx.empA, {
    oldBarcode: 'BC-EX-1',
    warrantyReason: 'Nozzle fault under warranty',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const bc = await Barcode.findOne({ barcode: 'BC-EX-1' }).lean();
  assert.equal(bc.status, 'Exchange Pending');
  ctx.ex1 = res.body.data || res.body.exchangeRequest || res.body;
});

test('065 [Exchange] Store TL Phase 1 accept offline -> Phase 2 blocked while Pending Sync -> after Tally sync, Phase 2 marks old barcode Exchanged', async () => {
  const p1 = await apiPost(`/api/material/barcodes/exchange-requests/${ctx.ex1._id}/accept`, ctx.storeTL, { newBarcodeMode: 'existing', newBarcode: '99001122' });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  const p2Blocked = await apiPost(`/api/material/barcodes/exchange-requests/${ctx.ex1._id}/respond`, ctx.storeTL, {
    action: 'approve',
    newBarcode: '99001122',
  });
  assert.equal(p2Blocked.status, 400, JSON.stringify(p2Blocked.body));
  assert.equal(p2Blocked.body.pendingSync, true);

  const { backfillSourceRecord } = require('../services/tallyVoucherQueue.service');
  await backfillSourceRecord(
    { sourceModel: 'ExchangeRequest', sourceId: ctx.ex1._id },
    { voucherNumber: 'SJ/EXCH/SYNC/001', voucherDate: new Date(), tallyNewBarcode: '99001122' }
  );

  const p2 = await apiPost(`/api/material/barcodes/exchange-requests/${ctx.ex1._id}/respond`, ctx.storeTL, {
    action: 'approve',
    newBarcode: '99001122',
  });
  assert.equal(p2.status, 200, JSON.stringify(p2.body));
  const oldBc = await Barcode.findOne({ barcode: 'BC-EX-1' }).lean();
  assert.equal(oldBc.status, 'Exchanged');
});

test('066 [Merge] POST /merge-request with < 2 barcodes returns 400', async () => {
  await seedActiveBarcode('BC-MG-1', ctx.empA);
  const res = await apiPost('/api/material/barcodes/merge-request', ctx.empA, {
    mergeBarcodes: ['BC-MG-1'],
    parentBarcodeMode: 'existing',
    selectedParentBarcode: 'BC-MG-1',
    reason: 'Too few',
  });
  assert.equal(res.status, 400);
});

test('067 [Merge] POST /merge-request with 2 active barcodes sets both to Merge Pending', async () => {
  await seedActiveBarcode('BC-MG-2', ctx.empA);
  const res = await apiPost('/api/material/barcodes/merge-request', ctx.empA, {
    mergeBarcodes: ['BC-MG-1', 'BC-MG-2'],
    parentBarcodeMode: 'existing',
    selectedParentBarcode: 'BC-MG-1',
    reason: 'Combine remnants',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  const bcs = await Barcode.find({ barcode: { $in: ['BC-MG-1', 'BC-MG-2'] } }).lean();
  assert.equal(bcs.every((b) => b.status === 'Merge Pending'), true);
  ctx.merge1 = res.body.data || res.body.mergeRequest || res.body;
});

test('068 [Merge] Store TL approves existing-parent Merge -> merged child becomes Merged', async () => {
  const p2 = await apiPost('/api/material/barcodes/approve-merge', ctx.storeTL, {
    requestId: String(ctx.merge1._id),
    action: 'approve',
    finalParentBarcode: 'BC-MG-1',
  });
  assert.equal(p2.status, 200, JSON.stringify(p2.body));
  const bc2 = await Barcode.findOne({ barcode: 'BC-MG-2' }).lean();
  assert.equal(bc2.status, 'Merged');
});

test('069 [Material Tree] GET /barcodes/tree includes Split, Exchanged, and Merged barcodes accurately', async () => {
  const res = await apiGet('/api/material/barcodes/tree', ctx.companyAdmin);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const raw = JSON.stringify(res.body);
  assert.match(raw, /BC-SPL-1/);
  assert.match(raw, /BC-EX-1/);
  assert.match(raw, /BC-MG-2/);
  assert.match(raw, /Exchanged/);
  assert.match(raw, /Merged/);
});

test('070 [Barcode Detail] GET /barcodes/:barcode succeeds without companyId ReferenceError and returns customerName + printerInfo', async () => {
  const res = await apiGet('/api/material/barcodes/BC-DISP-001', ctx.empA);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const bc = res.body.data || res.body.barcode || res.body;
  assert.equal(bc.customerName, 'Acme Packaging');
  assert.equal(bc.printerInfo.printerType, 'TIJ Printer');
  assert.equal(bc.printerInfo.serialNumber, 'SN-001');
});

test('071 [Barcode Detail] GET /barcodes/:barcode includes pendingTallyVouchers when offline dispatch voucher is pending', async () => {
  const res = await apiGet('/api/material/barcodes/BC-DISP-001', ctx.storeTL);
  assert.equal(res.status, 200);
  const bc = res.body.data || res.body.barcode || res.body;
  const pv = bc.pendingTallyVouchers || res.body.pendingTallyVouchers || [];
  assert.ok(Array.isArray(pv) && pv.length >= 1, 'Expected offline pendingTallyVouchers on barcode detail');
});

test('072 [My Active] GET /barcodes/my-active returns only active barcodes owned by requesting user', async () => {
  const res = await apiGet('/api/material/barcodes/my-active', ctx.empA);
  assert.equal(res.status, 200);
  const list = extractList(res);
  assert.ok(list.some((b) => b.barcode === 'BC-DISP-001'));
  assert.ok(!list.some((b) => b.barcode === 'BC-RET-DIR'), 'Returned barcode must not appear in my-active');
});

// =============================================================================
// SUITE 6 (073–084): Conversions (DC Internal, DC FOC, Invoice) + Invoice Visibility Security
// =============================================================================

test('073 [Close/DC-Internal] POST /close-request creates DC Internal assigned to TL A -> barcode Close Pending', async () => {
  await seedActiveBarcode('BC-CL-INT', ctx.empA);
  const res = await apiPost('/api/material/barcodes/close-request', ctx.empA, {
    barcode: 'BC-CL-INT',
    documentType: 'DC Internal',
    teamLead: String(ctx.tlA._id),
    remarks: 'Internal consumption',
  });
  assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
  ctx.crInt = res.body.data || res.body.closeRequest || res.body;
  const bc = await Barcode.findOne({ barcode: 'BC-CL-INT' }).lean();
  assert.equal(bc.status, 'Close Pending');
});

test('074 [Close/DC-Internal] Assigned TL A approves -> pending_store_acceptance -> Store TL accepts -> approved & Closed', async () => {
  const tlRes = await apiPost(`/api/material/barcodes/close-requests/${ctx.crInt._id}/respond`, ctx.tlA, { action: 'approve' });
  assert.equal(tlRes.status, 200, JSON.stringify(tlRes.body));
  assert.equal((await CloseRequest.findById(ctx.crInt._id).lean()).status, 'pending_store_acceptance');

  const stRes = await apiPost(`/api/material/barcodes/close-requests/${ctx.crInt._id}/respond`, ctx.storeTL, { action: 'approve' });
  assert.equal(stRes.status, 200, JSON.stringify(stRes.body));
  const cr = await CloseRequest.findById(ctx.crInt._id).lean();
  const bc = await Barcode.findOne({ barcode: 'BC-CL-INT' }).lean();
  assert.equal(cr.status, 'approved');
  assert.equal(bc.status, 'Closed');
});

test('075 [Close/DC-FOC] Stage 1: empA creates DC FOC -> MG1 approves -> pending_accounts_approval', async () => {
  await seedActiveBarcode('BC-CL-FOC', ctx.empA);
  const cRes = await apiPost('/api/material/barcodes/close-request', ctx.empA, {
    barcode: 'BC-CL-FOC',
    documentType: 'DC FOC',
    customerName: 'Acme Packaging',
    managementApprover: String(ctx.mg1._id),
    remarks: 'FOC sample',
  });
  assert.ok([200, 201].includes(cRes.status), JSON.stringify(cRes.body));
  ctx.crFoc = cRes.body.data || cRes.body.closeRequest || cRes.body;

  const s1 = await apiPost(`/api/material/barcodes/close-requests/${ctx.crFoc._id}/respond`, ctx.mg1, { action: 'approve' });
  assert.equal(s1.status, 200, JSON.stringify(s1.body));
  const cr = await CloseRequest.findById(ctx.crFoc._id).lean();
  assert.equal(cr.status, 'pending_accounts_approval');
});

test('076 [Close/DC-FOC] Stage 2: Store TL blocked from Accounts stage (403); Accounts Admin approves -> pending_store_acceptance', async () => {
  const blocked = await apiPost(`/api/material/barcodes/close-requests/${ctx.crFoc._id}/respond`, ctx.storeTL, { action: 'approve' });
  assert.equal(blocked.status, 403);

  const s2 = await apiPost(`/api/material/barcodes/close-requests/${ctx.crFoc._id}/respond`, ctx.accountsAdmin, { action: 'approve' });
  assert.equal(s2.status, 200, JSON.stringify(s2.body));
  const cr = await CloseRequest.findById(ctx.crFoc._id).lean();
  assert.equal(cr.status, 'pending_store_acceptance');
});

test('077 [Close/DC-FOC] Stage 3: Accounts Admin blocked from Store stage (403); Store TL approves -> approved & Closed', async () => {
  const blocked = await apiPost(`/api/material/barcodes/close-requests/${ctx.crFoc._id}/respond`, ctx.accountsAdmin, { action: 'approve' });
  assert.equal(blocked.status, 403);

  const s3 = await apiPost(`/api/material/barcodes/close-requests/${ctx.crFoc._id}/respond`, ctx.storeTL, { action: 'approve', storeRemark: 'Verified' });
  assert.equal(s3.status, 200, JSON.stringify(s3.body));
  const cr = await CloseRequest.findById(ctx.crFoc._id).lean();
  const bc = await Barcode.findOne({ barcode: 'BC-CL-FOC' }).lean();
  assert.equal(cr.status, 'approved');
  assert.equal(bc.status, 'Closed');
});

test('078 [Close/Invoice] Full 3-stage Invoice conversion stores invoiceNumber + invoiceUrl + invoiceFiles', async () => {
  await seedActiveBarcode('BC-CL-INV', ctx.empA);
  const cRes = await apiPost('/api/material/barcodes/close-request', ctx.empA, {
    barcode: 'BC-CL-INV',
    documentType: 'Invoice',
    customerName: 'Beta Foods',
    managementApprover: String(ctx.mg1._id),
    remarks: 'Converted to sale',
  });
  assert.ok([200, 201].includes(cRes.status), JSON.stringify(cRes.body));
  ctx.crInv = cRes.body.data || cRes.body.closeRequest || cRes.body;

  assert.equal((await apiPost(`/api/material/barcodes/close-requests/${ctx.crInv._id}/respond`, ctx.mg1, { action: 'approve' })).status, 200);
  const accRes = await apiPost(`/api/material/barcodes/close-requests/${ctx.crInv._id}/respond`, ctx.accountsAdmin, {
    action: 'approve',
    invoiceNumber: 'INV-2026-7788',
    invoiceUrl: 'https://res.cloudinary.com/demo/invoice-7788.pdf',
    invoiceFiles: [{ name: 'invoice-7788.pdf', url: 'https://res.cloudinary.com/demo/invoice-7788.pdf', type: 'application/pdf' }],
  });
  assert.equal(accRes.status, 200, JSON.stringify(accRes.body));
  assert.equal((await apiPost(`/api/material/barcodes/close-requests/${ctx.crInv._id}/respond`, ctx.storeTL, { action: 'approve' })).status, 200);

  const cr = await CloseRequest.findById(ctx.crInv._id).lean();
  assert.equal(cr.status, 'approved');
  assert.equal(cr.invoiceNumber, 'INV-2026-7788');
});

test('079 [Invoice Security] Accounts Admin SEES invoiceNumber & invoiceUrl in close-requests list', async () => {
  const list = extractList(await apiGet('/api/material/barcodes/list/close-requests', ctx.accountsAdmin));
  const row = list.find((c) => String(c._id) === String(ctx.crInv._id));
  assert.ok(row);
  assert.equal(row.invoiceNumber, 'INV-2026-7788');
  assert.match(row.invoiceUrl || '', /invoice-7788\.pdf/);
});

test('080 [Invoice Security] Store TL, Store Admin, Company Admin & Super Admin SEE invoiceNumber & invoiceUrl', async () => {
  for (const u of [ctx.storeTL, ctx.storeAdmin, ctx.companyAdmin, ctx.superAdmin]) {
    const list = extractList(await apiGet('/api/material/barcodes/list/close-requests', u));
    const row = list.find((c) => String(c._id) === String(ctx.crInv._id));
    assert.ok(row, `${u.name} should see invoice close request`);
    assert.equal(row.invoiceNumber, 'INV-2026-7788', `${u.name} must see invoiceNumber`);
  }
});

test('081 [Invoice Security] Regular employee empA (requester) does NOT receive invoiceNumber/invoiceUrl/invoiceFiles', async () => {
  const list = extractList(await apiGet('/api/material/barcodes/list/close-requests', ctx.empA));
  const row = list.find((c) => String(c._id) === String(ctx.crInv._id));
  assert.ok(row);
  assert.equal(row.invoiceNumber, undefined, 'LEAK: empA received invoiceNumber');
  assert.equal(row.invoiceUrl, undefined, 'LEAK: empA received invoiceUrl');
  assert.equal(row.invoiceFiles, undefined, 'LEAK: empA received invoiceFiles');
});

test('082 [Invoice Security] Management MG1 does NOT receive invoiceNumber/invoiceUrl/invoiceFiles', async () => {
  const list = extractList(await apiGet('/api/material/barcodes/list/close-requests', ctx.mg1));
  const row = list.find((c) => String(c._id) === String(ctx.crInv._id));
  assert.ok(row);
  assert.equal(row.invoiceNumber, undefined, 'LEAK: MG1 received invoiceNumber');
  assert.equal(row.invoiceUrl, undefined, 'LEAK: MG1 received invoiceUrl');
});

test('083 [Invoice Security] Barcode Detail strips invoiceNumber/invoiceUrl for empA but shows them to Store TL & Accounts Admin', async () => {
  const empRes = await apiGet('/api/material/barcodes/BC-CL-INV', ctx.empA);
  assert.equal(empRes.status, 200);
  assert.equal(JSON.stringify(empRes.body).includes('INV-2026-7788'), false, 'LEAK: empA saw invoiceNumber on BarcodeDetail');

  const accRes = await apiGet('/api/material/barcodes/BC-CL-INV', ctx.accountsAdmin);
  assert.equal(accRes.status, 200);
  assert.equal(JSON.stringify(accRes.body).includes('INV-2026-7788'), true, 'Accounts Admin must see invoiceNumber on BarcodeDetail');
});

test('084 [Close/Cancel] Requester empA cancels pending close request -> barcode reverts to Active; empC blocked (403)', async () => {
  await seedActiveBarcode('BC-CL-CAN', ctx.empA);
  const cRes = await apiPost('/api/material/barcodes/close-request', ctx.empA, {
    barcode: 'BC-CL-CAN',
    documentType: 'DC Internal',
    teamLead: String(ctx.tlA._id),
  });
  const cr = cRes.body.data || cRes.body.closeRequest || cRes.body;
  assert.equal((await apiPut(`/api/material/barcodes/close-requests/${cr._id}/cancel`, ctx.empC, {})).status, 403);
  assert.equal((await apiPut(`/api/material/barcodes/close-requests/${cr._id}/cancel`, ctx.empA, {})).status, 200);
  const bc = await Barcode.findOne({ barcode: 'BC-CL-CAN' }).lean();
  assert.equal(bc.status, 'Active');
});

// =============================================================================
// SUITE 7 (085–090): Material Movement Access Control & Store Config printerTypes
// =============================================================================

test('085 [Access Guard] Default restrictToStoreUsers=true blocks non-store empC (403) on guarded routes', async () => {
  await MobileAppConfig.findOneAndUpdate(
    { companyId: ctx.companyA._id },
    { $set: { materialMovementControl: { restrictToStoreUsers: true, allowedEmployees: [], blockedEmployees: [] } } },
    { upsert: true }
  );
  const res = await authReq(guardedApp, 'get', '/api/material/transactions', ctx.empC);
  assert.equal(res.status, 403);
});

test('086 [Access Guard] Store TL, Store Staff, Management Approver & Company Admin ALWAYS bypass restriction (200)', async () => {
  for (const u of [ctx.storeTL, ctx.storeStaff, ctx.mg1, ctx.companyAdmin, ctx.superAdmin]) {
    const res = await authReq(guardedApp, 'get', '/api/material/transactions', u);
    assert.equal(res.status, 200, `${u.name} should bypass restrictToStoreUsers`);
  }
});

test('087 [Access Guard] Adding empA to allowedEmployees unlocks Material Movement for empA (200) while empC stays 403', async () => {
  await MobileAppConfig.findOneAndUpdate(
    { companyId: ctx.companyA._id },
    { $set: { 'materialMovementControl.allowedEmployees': [ctx.empA._id] } }
  );
  assert.equal((await authReq(guardedApp, 'get', '/api/material/transactions', ctx.empA)).status, 200);
  assert.equal((await authReq(guardedApp, 'get', '/api/material/transactions', ctx.empC)).status, 403);
});

test('088 [Access Guard] Adding empA to blockedEmployees overrides allowedEmployees & blocks empA (403)', async () => {
  await MobileAppConfig.findOneAndUpdate(
    { companyId: ctx.companyA._id },
    {
      $set: {
        materialMovementControl: {
          restrictToStoreUsers: false,
          allowedEmployees: [ctx.empA._id],
          blockedEmployees: [ctx.empA._id],
        },
      },
    }
  );
  assert.equal((await authReq(guardedApp, 'get', '/api/material/transactions', ctx.empA)).status, 403);
  assert.equal((await authReq(guardedApp, 'get', '/api/material/transactions', ctx.empC)).status, 200);
});

test('089 [Access Guard] Store Config user (storeStaff) stays allowed even if listed in blockedEmployees', async () => {
  const res = await checkMaterialMovementAccess(ctx.storeStaff, ctx.companyA._id, {
    materialMovementControl: { restrictToStoreUsers: true, blockedEmployees: [ctx.storeStaff._id] },
  });
  assert.equal(res.allowed, true);
  assert.equal(res.isStoreConfigured, true);
});

test('090 [StoreConfig] StoreConfiguration persists custom printerTypes list cleanly', async () => {
  await StoreConfiguration.updateOne(
    { _id: ctx.storeCfgA._id },
    { $addToSet: { printerTypes: 'Thermal Transfer Overprinter' } }
  );
  const cfg = await StoreConfiguration.findById(ctx.storeCfgA._id).lean();
  assert.ok(cfg.printerTypes.includes('TIJ Printer'));
  assert.ok(cfg.printerTypes.includes('Thermal Transfer Overprinter'));
});

// =============================================================================
// SUITE 8 (091–095): Real Tally XML Rules & Offline FIFO Dependency Queue
// =============================================================================

test('091 [Tally XML] Dispatch Godown Transfer (isDispatch=true) groups same-customer units into <BASICUSERDESCRIPTION.LIST>', async () => {
  await TallyConfiguration.updateOne(
    { _id: ctx.tallyCfgA._id },
    { $set: { tallyUrl: `http://127.0.0.1:${mockTallyPort}` } }
  );
  tallyConfigService.invalidateTallyConfigCache(ctx.companyA._id);
  mockTallyCapturedXml = [];
  mockTallyMode = 'online';

  await tallyController.createTallyGodownTransfer(
    'RDC-XML-01',
    'dispatch',
    'GOKUL SHIRGAON',
    'Employee A',
    [{
      name: 'TIJ Printhead',
      quantity: 3,
      unit: 'Nos',
      price: 100,
      barcodes: [
        { barcode: 'B1', customerName: 'Acme Packaging' },
        { barcode: 'B2', customerName: 'Acme Packaging' },
        { barcode: 'B3', customerName: 'Beta Foods' },
      ],
    }],
    new Date(),
    ctx.companyA._id,
    { isDispatch: true }
  );

  const voucherXml = mockTallyCapturedXml.find((x) => x.includes('<VOUCHER') && x.includes('ACTION="Create"'));
  assert.ok(voucherXml, 'Expected Godown Transfer Voucher XML');
  assert.match(voucherXml, /<BASICUSERDESCRIPTION>Acme Packaging<\/BASICUSERDESCRIPTION>/);
  assert.match(voucherXml, /<BASICUSERDESCRIPTION>Beta Foods<\/BASICUSERDESCRIPTION>/);
  assert.match(voucherXml, /2 Nos/, 'Same customer (B1 + B2) must be grouped into Qty 2');
});

test('092 [Tally XML] Non-dispatch Godown Transfer (Return/Transfer, isDispatch=false) emits ZERO <BASICUSERDESCRIPTION.LIST>', async () => {
  mockTallyCapturedXml = [];
  await tallyController.createTallyGodownTransfer(
    'RET-XML-01',
    'return',
    'Employee A',
    'GOKUL SHIRGAON',
    [{
      name: 'TIJ Printhead',
      quantity: 1,
      unit: 'Nos',
      price: 100,
      barcodes: [{ barcode: 'B1', customerName: 'Acme Packaging' }],
    }],
    new Date(),
    ctx.companyA._id,
    { isDispatch: false }
  );
  const voucherXml = mockTallyCapturedXml.find((x) => x.includes('<VOUCHER') && x.includes('ACTION="Create"'));
  assert.ok(voucherXml);
  assert.equal(voucherXml.includes('BASICUSERDESCRIPTION'), false, 'Return/Transfer must NEVER emit BASICUSERDESCRIPTION');
});

test('093 [Tally XML] DC FOC Delivery Note uses selected Customer as Party A/C Name and omits <BASICUSERDESCRIPTION.LIST>', async () => {
  await seedActiveBarcode('BC-XML-FOC', ctx.empA, { customerName: 'Acme Packaging' });
  mockTallyCapturedXml = [];
  await tallyDcFocController.postTallyDeliveryNote(
    'BC-XML-FOC',
    'Indumati Ultrapure Water',
    'DCFOC-001',
    new Date(),
    ctx.companyA._id
  );
  const dnXml = mockTallyCapturedXml.find((x) => x.includes('VCHTYPE="Delivery Note"'));
  assert.ok(dnXml, 'Expected Delivery Note XML');
  assert.match(dnXml, /<PARTYLEDGERNAME>Indumati Ultrapure Water<\/PARTYLEDGERNAME>/);
  assert.match(dnXml, /<BASICBUYERNAME>Indumati Ultrapure Water<\/BASICBUYERNAME>/);
  assert.equal(dnXml.includes('BASICUSERDESCRIPTION'), false, 'DC FOC Delivery Note must NOT emit BASICUSERDESCRIPTION');
  assert.equal(dnXml.includes('Acme Packaging'), false, 'Old dispatch customer must NOT appear on DC FOC voucher');
});

test('094 [Offline Queue] isTallyOfflineError correctly identifies ECONNREFUSED / timeout vs business error', () => {
  assert.equal(tallyQueue.isTallyOfflineError({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }), true);
  assert.equal(tallyQueue.isTallyOfflineError({ code: 'ETIMEDOUT', message: 'timeout' }), true);
  assert.equal(tallyQueue.isTallyOfflineError(new Error('Tally import error: Ledger not found')), false);
});

test('095 [Offline Queue] FIFO dependency sync replays older Dispatch voucher BEFORE dependent Return voucher on same barcode', async () => {
  await TallyVoucherQueue.deleteMany({});
  const orderLog = [];
  const baseDate = new Date();
  const fakeTaskId = new mongoose.Types.ObjectId();
  const fakeRetId = new mongoose.Types.ObjectId();

  // Enqueue DISPATCH (older) and dependent RETURN (newer) on same barcode BC-FIFO-1
  await TallyVoucherQueue.create({
    companyId: ctx.companyA._id,
    idempotencyKey: 'test-fifo-dispatch-01',
    voucherType: 'GODOWN_TRANSFER',
    flowLabel: 'Material Dispatch (RDC-FIFO-01)',
    sourceModel: 'StoreTask',
    sourceId: fakeTaskId,
    status: 'Pending Sync',
    createdAt: new Date(baseDate.getTime() - 5000),
    payload: {
      narrationId: 'RDC-FIFO-01',
      flowType: 'dispatch',
      isDispatch: true,
      sourceGodown: 'GOKUL SHIRGAON',
      destinationGodown: 'Employee A',
      materials: [{ name: 'TIJ Printhead', quantity: 1, unit: 'Nos', price: 100, barcodes: [{ barcode: 'BC-FIFO-1', customerName: 'Acme Packaging' }] }],
      voucherDate: baseDate,
    },
  });

  await TallyVoucherQueue.create({
    companyId: ctx.companyA._id,
    idempotencyKey: 'test-fifo-return-01',
    voucherType: 'GODOWN_TRANSFER',
    flowLabel: 'Material Return (RET-FIFO-01)',
    sourceModel: 'Return',
    sourceId: fakeRetId,
    status: 'Pending Sync',
    createdAt: baseDate,
    payload: {
      narrationId: 'RET-FIFO-01',
      flowType: 'return',
      sourceGodown: 'Employee A',
      destinationGodown: 'GOKUL SHIRGAON',
      materials: [{ name: 'TIJ Printhead', quantity: 1, unit: 'Nos', price: 100, barcodes: ['BC-FIFO-1'] }],
      voucherDate: baseDate,
    },
  });

  mockTallyCapturedXml = [];
  await tallyQueue.syncPendingVouchers({ companyId: ctx.companyA._id });

  const voucherXmls = mockTallyCapturedXml.filter((x) => x.includes('<VOUCHER') && x.includes('ACTION="Create"'));
  voucherXmls.forEach((x) => {
    if (x.includes('RDC-FIFO-01')) orderLog.push('DISPATCH');
    if (x.includes('RET-FIFO-01')) orderLog.push('RETURN');
  });
  assert.deepEqual(orderLog, ['DISPATCH', 'RETURN'], `Expected DISPATCH before RETURN, got ${JSON.stringify(orderLog)}`);
});

// =============================================================================
// SUITE 9 (096–100): Multi-Company (Tenant) Isolation (Company B vs Company A)
// =============================================================================

test('096 [Multi-Tenant] Company B Admin, TL, MG & Store see ZERO Company A transactions', async () => {
  for (const u of [ctx.compBAdmin, ctx.compBEmp, ctx.compBTL, ctx.compBMG, ctx.compBStore]) {
    const res = await apiGet('/api/material/transactions', u);
    assert.equal(res.status, 200);
    const list = extractList(res);
    assert.equal(list.some((t) => String(t._id) === String(ctx.txn1._id)), false, `TENANT LEAK: ${u.name} saw Company A txn`);
  }
});

test('097 [Multi-Tenant] Company B Admin & TL blocked from reading or approving Company A transaction by ID', async () => {
  const getRes = await apiGet(`/api/material/transactions/${ctx.txn1._id}`, ctx.compBAdmin);
  assert.ok([403, 404].includes(getRes.status), `TENANT LEAK: compBAdmin got status ${getRes.status} on Co A txn`);

  const appRes = await apiPut(`/api/material/transactions/${ctx.txn1._id}/approve`, ctx.compBAdmin, { remarks: 'Cross-tenant hack' });
  assert.ok([403, 404].includes(appRes.status), `TENANT LEAK: compBAdmin approve returned ${appRes.status}`);
});

test('098 [Multi-Tenant] Company B Admin & Store see ZERO Company A transfers and returns', async () => {
  for (const u of [ctx.compBAdmin, ctx.compBStore, ctx.compBMG]) {
    const trList = extractList(await apiGet('/api/material/barcodes/list/transfers', u));
    const retList = extractList(await apiGet('/api/material/barcodes/list/returns', u));
    assert.equal(trList.some((t) => t.barcode === 'BC-TR-CROSS'), false, `TENANT LEAK: ${u.name} saw Co A transfer`);
    assert.equal(retList.some((r) => r.barcode === 'BC-RET-DIR'), false, `TENANT LEAK: ${u.name} saw Co A return`);
  }
});

test('099 [Multi-Tenant] Company B Admin & Store see ZERO Company A splits, exchanges, merges & close requests', async () => {
  for (const u of [ctx.compBAdmin, ctx.compBStore]) {
    assert.equal(extractList(await apiGet('/api/material/barcodes/list/splits', u)).length, 0, `${u.name} leaked Co A splits`);
    assert.equal(extractList(await apiGet('/api/material/barcodes/list/exchange-requests', u)).length, 0, `${u.name} leaked Co A exchanges`);
    assert.equal(extractList(await apiGet('/api/material/barcodes/list/merge-requests', u)).length, 0, `${u.name} leaked Co A merges`);
    assert.equal(extractList(await apiGet('/api/material/barcodes/list/close-requests', u)).length, 0, `${u.name} leaked Co A close requests`);
  }
});

test('100 [Multi-Tenant] Company B Admin cannot view Company A barcode detail or tree', async () => {
  const detailRes = await apiGet('/api/material/barcodes/BC-DISP-001', ctx.compBAdmin);
  assert.ok([403, 404].includes(detailRes.status), `TENANT LEAK: compBAdmin got ${detailRes.status} on Co A barcode detail`);

  const treeRes = await apiGet('/api/material/barcodes/tree', ctx.compBAdmin);
  assert.equal(treeRes.status, 200);
  assert.equal(JSON.stringify(treeRes.body).includes('BC-DISP-001'), false, 'TENANT LEAK: compBAdmin saw Co A barcode in tree');
});
