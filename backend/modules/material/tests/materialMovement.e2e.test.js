/**
 * Comprehensive End-to-End Audit & Functional Verification Test Suite
 * Material Movement Module (Parts A, B, C, D, E, G, H)
 *
 * Uses isolated mongodb-memory-server + real Express routes/JWT/RBAC/Tenant middleware
 * + local mock Tally Prime HTTP XML server. NEVER touches production DB or real Tally.
 *
 * Run: node --test modules/material/tests/materialMovement.e2e.test.js  (from backend/)
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'audit-test-jwt-secret-key-2026';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Company = require('../../../models/Company');
const Department = require('../../../models/Department');
const User = require('../../../models/User');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const TallyConfiguration = require('../../../models/TallyConfiguration');
const { seedAllPermissions } = require('../../../scripts/seed_permissions');
const { syncPermissionsFromDB, syncDepartmentsFromDB, syncLevelsFromDB } = require('../../../middleware/rbac');

const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');
const StoreTask = require('../models/StoreTask');
const Transfer = require('../models/Transfer');
const Return = require('../models/Return');
const SplitRequest = require('../models/SplitRequest');
const MergeRequest = require('../models/MergeRequest');
const ExchangeRequest = require('../models/ExchangeRequest');
const CloseRequest = require('../models/CloseRequest');

const { protect } = require('../../../middleware/auth');
const { tenantContext, sanitizeTenantPayload } = require('../../../middleware/tenantMiddleware');

// ─── Local Mock Tally Prime XML Server ───────────────────────────────────────
const mockTallyState = {
  mode: 'normal', // 'normal' | 'offline' | 'lineError' | 'createdZero'
  voucherCounter: 1000,
  vouchersPosted: [],
  inventory: [
    { name: 'Laser Sensor', unit: 'Nos', closingBalance: '5 Nos', closingRate: '1500.00/Nos', parent: 'Sensors' },
    { name: 'Cable Reel', unit: 'Nos', closingBalance: '10 Nos', closingRate: '800.00/Nos', parent: 'Cables' },
    { name: 'Out Of Stock Valve', unit: 'Nos', closingBalance: '0 Nos', closingRate: '500.00/Nos', parent: 'Valves' },
  ],
  customers: ['Valid Customer Ltd', 'Beta & Co Traders'],
  godowns: ['MAIN STORE', 'Employee One', 'Employee Two', 'Ops Employee'],
  nextGeneratedBarcode: '01890099',
  reset() {
    this.mode = 'normal';
    this.vouchersPosted = [];
  },
};

function startMockTallyServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk.toString(); });
      req.on('end', () => {
        if (mockTallyState.mode === 'offline') {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('Tally Prime Offline');
          return;
        }

        // 1. ActiveCompanies
        if (body.includes('ActiveCompanies')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION><COMPANY NAME="TCSL TEST CO"><NAME>TCSL TEST CO</NAME></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        // 2. LiveStockItems / StockItemsCollection
        if (body.includes('LiveStockItems') || body.includes('StockItemsCollection')) {
          const itemsXml = mockTallyState.inventory.map((it) => `
            <STOCKITEM NAME="${it.name}">
              <NAME>${it.name}</NAME>
              <BASEUNITS>${it.unit}</BASEUNITS>
              <CLOSINGBALANCE>${it.closingBalance}</CLOSINGBALANCE>
              <CLOSINGRATE>${it.closingRate}</CLOSINGRATE>
              <PARENT>${it.parent}</PARENT>
            </STOCKITEM>`).join('');
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>${itemsXml}</COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        // 3. LedgersCollection (Sundry Debtors)
        if (body.includes('LedgersCollection')) {
          const ledgersXml = mockTallyState.customers.map((c) => {
            const esc = c.replace(/&/g, '&amp;');
            return `<LEDGER NAME="${esc}"><NAME>${esc}</NAME><PARENT>Sundry Debtors</PARENT></LEDGER>`;
          }).join('');
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>${ledgersXml}</COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        // 4. LedgerDetailCollection
        if (body.includes('LedgerDetailCollection')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION><LEDGER NAME="Valid Customer Ltd"><NAME>Valid Customer Ltd</NAME><STATENAME>Maharashtra</STATENAME><PINCODE>416234</PINCODE></LEDGER></COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        // 5. GodownsCollection
        if (body.includes('GodownsCollection')) {
          const gXml = mockTallyState.godowns.map((g) => `<GODOWN NAME="${g}"><NAME>${g}</NAME></GODOWN>`).join('');
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>${gXml}</COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        // 6. ItemInfo (batch query)
        if (body.includes('ItemInfo')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION><STOCKITEM NAME="Laser Sensor"><BATCHALLOCATIONS.LIST><BATCHNAME>01890098</BATCHNAME></BATCHALLOCATIONS.LIST></STOCKITEM></COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        // 7. MatchedVouchers / DayBookVouchers / VouchersByBatchCollection
        if (body.includes('MatchedVouchers')) {
          const last = mockTallyState.vouchersPosted[mockTallyState.vouchersPosted.length - 1];
          const vNum = last ? last.voucherNumber : `VCH-${mockTallyState.voucherCounter}`;
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION><VOUCHER><VOUCHERNUMBER>${vNum}</VOUCHERNUMBER><INVENTORYENTRIESIN.LIST><BATCHALLOCATIONS.LIST><BATCHNAME>${mockTallyState.nextGeneratedBarcode}</BATCHNAME></BATCHALLOCATIONS.LIST></INVENTORYENTRIESIN.LIST></VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        if (body.includes('DayBookVouchers') || body.includes('VouchersByBatchCollection')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        // 8. Import AllMasters (Godown creation)
        if (body.includes('<ID>AllMasters</ID>')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>1</CREATED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
          return;
        }

        // 9. Import Vouchers (Godown Transfer, Autofill Stock Journal, Delivery Note)
        if (body.includes('<ID>Vouchers</ID>')) {
          if (mockTallyState.mode === 'lineError') {
            res.writeHead(200, { 'Content-Type': 'application/xml' });
            res.end(`<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Stock item not found in Tally</LINEERROR></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
            return;
          }
          if (mockTallyState.mode === 'createdZero') {
            res.writeHead(200, { 'Content-Type': 'application/xml' });
            res.end(`<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
            return;
          }
          const vchTypeMatch = body.match(/VCHTYPE="([^"]+)"/);
          const narrMatch = body.match(/<NARRATION>([\s\S]*?)<\/NARRATION>/);
          mockTallyState.voucherCounter += 1;
          const vNum = `VCH-${mockTallyState.voucherCounter}`;
          mockTallyState.vouchersPosted.push({
            voucherNumber: vNum,
            vchType: vchTypeMatch ? vchTypeMatch[1] : 'Unknown',
            narration: narrMatch ? narrMatch[1] : '',
            xml: body,
          });
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DESC><CMPINFOEX><IDINFO><LASTCREATEDVCHID>${vNum}</LASTCREATEDVCHID></IDINFO></CMPINFOEX></DESC><DATA><IMPORTRESULT><CREATED>1</CREATED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS><VCHNUMBER>${vNum}</VCHNUMBER></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(`<ENVELOPE><BODY><DATA></DATA></BODY></ENVELOPE>`);
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

// ─── Test Harness ────────────────────────────────────────────────────────────
let mongod;
let tallyServer;
let app;
let companyA, companyB;
let deptSales, deptOps, deptStore;
let users = {};
let tokens = {};

const signToken = (userDoc) =>
  jwt.sign(
    { id: userDoc._id.toString(), companyId: userDoc.companyId?.toString(), tokenVersion: 0 },
    process.env.JWT_SECRET,
    { expiresIn: '2h' }
  );

const auth = (key) => ({ Authorization: `Bearer ${tokens[key]}` });

test.before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'material_movement_audit_test' });

  const tally = await startMockTallyServer();
  tallyServer = tally.server;
  process.env.TALLY_LIVE_URL = tally.url;
  process.env.TALLY_COMPANY_NAME = 'TCSL TEST CO';

  await seedAllPermissions();

  // Create Companies
  companyA = await Company.create({ name: 'TCSL TEST CO', code: 'TCSL', status: 'ACTIVE' });
  companyB = await Company.create({ name: 'Other Corp', code: 'OTHR', status: 'ACTIVE' });

  // Create Departments
  deptSales = await Department.create({ companyId: companyA._id, name: 'Sales', prefix: 'SL', status: 'active' });
  deptOps = await Department.create({ companyId: companyA._id, name: 'Operations', prefix: 'OP', status: 'active' });
  deptStore = await Department.create({ companyId: companyA._id, name: 'Store', prefix: 'ST', status: 'active' });

  // Create Users
  const mkUser = async (key, fields) => {
    const idx = Object.keys(users).length + 1;
    const doc = await User.create({
      companyId: companyA._id,
      name: fields.fullName || fields.name,
      fullName: fields.fullName || fields.name,
      email: `${key}@test.com`,
      mobile: `9000000${String(idx).padStart(3, '0')}`,
      employeeId: `EMP${String(idx).padStart(3, '0')}`,
      employeeIdCode: `EMP${String(idx).padStart(3, '0')}`,
      password: 'Password123!',
      status: 'active',
      ...fields,
    });
    users[key] = doc;
    tokens[key] = signToken(doc);
    return doc;
  };

  await mkUser('tl1', { name: 'Sales TL', role: 'team_lead', department: deptSales._id, isTeamLead: true });
  await mkUser('tlOther', { name: 'Ops TL', role: 'team_lead', department: deptOps._id, isTeamLead: true });
  await mkUser('mgt1', { name: 'Management Approver', role: 'management', department: deptSales._id });
  await mkUser('storeTL', { name: 'Store Team Lead', role: 'team_lead', department: deptStore._id });
  await mkUser('storeEmp', { name: 'Store Staff', role: 'employee', department: deptStore._id });
  await mkUser('handler1', { name: 'Delivery Handler', role: 'employee', department: deptOps._id });
  await mkUser('accounts1', { name: 'Accounts Officer', role: 'accounts', department: deptOps._id });
  await mkUser('admin', { name: 'Company Admin', role: 'company_admin', department: deptOps._id });
  await mkUser('emp1', { name: 'Employee One', role: 'employee', department: deptSales._id, reportsTo: users.tl1._id });
  await mkUser('emp2', { name: 'Employee Two', role: 'employee', department: deptSales._id, reportsTo: users.tl1._id });
  await mkUser('empOtherDept', { name: 'Ops Employee', role: 'employee', department: deptOps._id, reportsTo: users.tlOther._id });
  await mkUser('outsider', { name: 'Other Co User', role: 'employee', companyId: companyB._id });

  await StoreConfiguration.create({
    companyId: companyA._id,
    department: deptStore._id,
    teamLead: users.storeTL._id,
    employees: [users.storeEmp._id],
    escalationAllowed: [users.storeEmp._id],
    dispatchChecklist: ['Material verified', 'Barcodes verified', 'Packaging checked'],
    returnChecklist: ['Condition inspected', 'Barcode verified'],
  });

  await TallyConfiguration.create({
    companyId: companyA._id,
    tallyUrl: tally.url,
    companyName: 'TCSL TEST CO',
    tallyGodownName: 'MAIN STORE',
    isActive: true,
  });

  await Promise.all([syncPermissionsFromDB(), syncDepartmentsFromDB(), syncLevelsFromDB()]);

  // Build Express app mirroring backend/server.js
  app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', protect, tenantContext, sanitizeTenantPayload);
  app.use('/api/store-config', require('../../../routes/storeConfig.routes'));
  app.use('/api/material', require('../routes'));
  app.use('/api/transactions', require('../routes/transaction.routes'));
  app.use('/api/barcodes', require('../routes/barcode.routes'));
  app.use('/api/tally', require('../routes/tally.routes'));
  app.use((err, req, res, next) => {
    res.status(err.statusCode || 500).json({ success: false, message: err.message || 'Server error' });
  });
});

test.after(async () => {
  if (tallyServer) await new Promise((r) => tallyServer.close(r));
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

// Helper: seed an Active delivered transaction + barcode(s) for Part B/C tests
let seqCounter = 100000;
async function seedActiveTransactionWithBarcodes(ownerKey = 'emp1', barcodeCount = 1, materialName = 'Laser Sensor') {
  const owner = users[ownerKey];
  const txnId = `RDC-2026-${++seqCounter}`;
  const codes = [];
  for (let i = 0; i < barcodeCount; i++) {
    codes.push(String(29000000 + (++seqCounter)));
  }
  const txn = await Transaction.create({
    companyId: companyA._id,
    transactionId: txnId,
    requester: owner._id,
    department: owner.department,
    teamLead: users.tl1._id,
    managementApprover: users.mgt1._id,
    store: users.storeTL._id,
    status: 'active',
    documentType: 'RDC',
    dueDate: new Date(Date.now() + 86400000 * 5),
    materials: [{
      name: materialName,
      quantity: barcodeCount,
      unit: 'Nos',
      price: 1500,
      barcodes: codes.map((c) => ({ barcode: c, status: 'Active', owner: owner._id })),
    }],
    totalItems: barcodeCount,
    activeItems: barcodeCount,
  });

  const bcDocs = [];
  for (const code of codes) {
    const bc = await Barcode.create({
      companyId: companyA._id,
      barcode: code,
      transactionId: txnId,
      transaction: txn._id,
      materialName,
      status: 'Active',
      owner: owner._id,
      ownerDepartment: owner.department,
    });
    bcDocs.push(bc);
  }
  return { txn, barcodes: codes, bcDocs };
}

// ============================================================================
// PART A — MAIN MATERIAL REQUEST, APPROVALS, STORE, CHECKLIST, RECEIVING
// ============================================================================

test('G01: Live Tally inventory retrieval returns mapped stock items', async () => {
  mockTallyState.reset();
  const res = await request(app).get('/api/tally/inventory').set(auth('emp1'));
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.ok(Array.isArray(res.body.materials) && res.body.materials.length >= 2);
  const laser = res.body.materials.find((m) => m.name === 'Laser Sensor');
  assert.ok(laser);
  assert.equal(laser.stock, 5);
  assert.equal(laser.unit, 'Nos');
  assert.equal(laser.price, 1500);
});

test('G02: Valid material request submits with status submitted and correct requester/TL/store', async () => {
  mockTallyState.reset();
  const res = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-15',
    purpose: 'Testing',
    description: 'Need laser sensor for site test',
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 2, unit: 'Nos', price: 1500 }],
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.transaction.status, 'submitted');
  assert.ok(res.body.transaction.transactionId);
  assert.equal(String(res.body.transaction.requester._id || res.body.transaction.requester), String(users.emp1._id));
});

test('G03: Request with invalid quantity (0 or negative or NaN) is rejected', async () => {
  const res = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-15',
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 0, unit: 'Nos' }],
  });
  assert.equal(res.status, 400);
});

test('G04: Request with unavailable/out-of-stock Tally inventory is rejected', async () => {
  mockTallyState.reset();
  const res = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-15',
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Out Of Stock Valve', quantity: 2, unit: 'Nos' }],
  });
  assert.equal(res.status, 400, `Expected 400 for out-of-stock item, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test('G05: Requester cannot bypass approvals via isBypassed: true in request body', async () => {
  const res = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    isBypassed: true,
    dueDate: '2026-12-15',
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  assert.notEqual(res.body?.transaction?.status, 'mgt_approved', 'Employee bypassed approval chain via isBypassed:true!');
});

test('G06: Unauthorized employee cannot approve or reject a material request', async () => {
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-15',
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  const txnId = createRes.body.transaction._id;

  // emp2 (regular employee) tries to approve
  const appRes = await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('emp2')).send({ remarks: 'hack' });
  assert.equal(appRes.status, 403);

  // emp2 (regular employee) tries to reject
  const rejRes = await request(app).put(`/api/transactions/${txnId}/reject`).set(auth('emp2')).send({ reason: 'unauthorized reject' });
  assert.equal(rejRes.status, 403, `Unauthorized employee was able to reject! status=${rejRes.status}`);

  // tlOther (wrong department TL) tries to approve
  const wrongTlRes = await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tlOther')).send({ remarks: 'wrong dept' });
  assert.equal(wrongTlRes.status, 403, `Wrong department TL was able to approve! status=${wrongTlRes.status}`);
});

test('G07: Approval in wrong sequence (Management before TL) & Store acceptance before approval are blocked', async () => {
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-15',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  const txnId = createRes.body.transaction._id;

  // Management tries to approve before TL
  const earlyMgt = await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'skip TL' });
  assert.equal(earlyMgt.status, 403, `Management bypassed TL approval! status=${earlyMgt.status}`);

  // Store tries to accept before approval
  const earlyStore = await request(app).put(`/api/transactions/${txnId}/store-accept`).set(auth('storeTL'));
  assert.equal(earlyStore.status, 400, `Store accepted unapproved transaction! status=${earlyStore.status}`);

  // Proper sequence: TL -> Management
  const tlOk = await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tl1')).send({ remarks: 'TL OK' });
  assert.equal(tlOk.status, 200);
  assert.equal(tlOk.body.transaction.status, 'tl_approved');

  const mgtOk = await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'Mgt OK' });
  assert.equal(mgtOk.status, 200);
  assert.equal(mgtOk.body.transaction.status, 'mgt_approved');
});

test('G08: Full Store -> Final Checklist -> Tally Failure blocks dispatch -> Recovery succeeds once -> Duplicate approval blocked', async () => {
  mockTallyState.reset();
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-15',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500 }],
  });
  const txnId = createRes.body.transaction._id;
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });

  // Store config template loads
  const cfgRes = await request(app).get('/api/store-config').set(auth('storeTL'));
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.body.data.dispatchChecklist.length, 3);

  // Escalate Store Task to Store Employee
  const escRes = await request(app).post('/api/material/store-tasks/escalate').set(auth('storeTL')).send({
    transactionId: txnId,
    taskType: 'DISPATCH',
    assignedTo: users.storeEmp._id.toString(),
  });
  assert.equal(escRes.status, 200);
  const taskId = escRes.body.data._id;

  // Dispatch without required barcodes/checklist data is blocked
  const emptySub = await request(app).post(`/api/material/store-tasks/${taskId}/submit`).set(auth('storeEmp')).send({
    checklistData: { dispatchMethod: 'direct', materials: [] },
  });
  assert.equal(emptySub.status, 400, `Empty checklist submission should be blocked, got ${emptySub.status}`);

  // Submit valid dispatch checklist
  const bcDispatch = String(31000000 + (++seqCounter));
  const subRes = await request(app).post(`/api/material/store-tasks/${taskId}/submit`).set(auth('storeEmp')).send({
    checklistData: {
      dispatchMethod: 'direct',
      receiver: users.emp1._id.toString(),
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: [bcDispatch] }],
      photos: [{ url: 'https://cdn.test/gatepass.jpg' }],
    },
  });
  assert.equal(subRes.status, 200);
  const txnAfterSub = await Transaction.findById(txnId);
  assert.equal(txnAfterSub.status, 'ready_for_dispatch_checklist');

  // Final checklist approval with Tally rejection error -> must NOT mark dispatched!
  mockTallyState.mode = 'lineError';
  const failApp = await request(app).post(`/api/material/store-tasks/${taskId}/approve`).set(auth('storeTL'));
  assert.ok(failApp.status >= 400, `Tally failure should block dispatch approval! Got ${failApp.status}`);
  const txnAfterFail = await Transaction.findById(txnId);
  assert.notEqual(txnAfterFail.status, 'dispatched', 'Transaction falsely marked dispatched despite Tally failure!');

  // Restore Tally and approve -> succeeds and creates exactly 1 voucher
  mockTallyState.reset();
  const okApp = await request(app).post(`/api/material/store-tasks/${taskId}/approve`).set(auth('storeTL'));
  assert.equal(okApp.status, 200);
  assert.equal(mockTallyState.vouchersPosted.length, 1);
  const txnAfterOk = await Transaction.findById(txnId);
  assert.equal(txnAfterOk.status, 'dispatched');

  // Duplicate dispatch approval -> blocked, NO duplicate Tally voucher!
  const dupApp = await request(app).post(`/api/material/store-tasks/${taskId}/approve`).set(auth('storeTL'));
  assert.ok(dupApp.status >= 400, `Duplicate dispatch approval should be blocked, got ${dupApp.status}`);
  assert.equal(mockTallyState.vouchersPosted.length, 1, 'Duplicate Tally voucher was posted!');

  // Unauthorized employee tries to receive emp1's dispatched material -> rejected
  const badReceive = await request(app).patch(`/api/transactions/${txnId}/receive`).set(auth('emp2')).send({
    receiverGeo: { lat: 16.7, lng: 74.2, address: 'Kolhapur' },
    materialCondition: 'good',
    photo: 'https://cdn.test/recv.jpg',
  });
  assert.equal(badReceive.status, 403, `Unauthorized user received someone else's transaction! status=${badReceive.status}`);

  // Invalid receipt (missing GPS/photo) -> rejected
  const invalidReceive = await request(app).patch(`/api/transactions/${txnId}/receive`).set(auth('emp1')).send({
    materialCondition: 'good',
  });
  assert.equal(invalidReceive.status, 400, `Receipt without GPS/photo should be rejected, got ${invalidReceive.status}`);

  // Valid receipt by requester -> barcode becomes Active under requester
  const goodReceive = await request(app).patch(`/api/transactions/${txnId}/receive`).set(auth('emp1')).send({
    receiverGeo: { lat: 16.705, lng: 74.243, accuracy: 12, address: 'Kolhapur Site' },
    materialCondition: 'good',
    remarks: 'Received intact',
    photo: 'https://cdn.test/recv.jpg',
  });
  assert.equal(goodReceive.status, 200);
  const bcDoc = await Barcode.findOne({ barcode: bcDispatch });
  assert.equal(bcDoc.status, 'Active');
  assert.equal(String(bcDoc.owner), String(users.emp1._id));
});

// ============================================================================
// PART B — BARCODE LOCKING & CONCURRENCY
// ============================================================================

test('G09: Two simultaneous actions on one barcode -> ONLY ONE succeeds', async () => {
  mockTallyState.reset();
  const { barcodes } = await seedActiveTransactionWithBarcodes('emp1', 1);
  const bc = barcodes[0];

  const [r1, r2] = await Promise.all([
    request(app).post('/api/barcodes/transfer').set(auth('emp1')).send({
      barcode: bc,
      toUserId: users.emp2._id.toString(),
      remarks: 'Concurrent transfer',
      gps: { lat: 16.7, lng: 74.2 },
    }),
    request(app).post('/api/barcodes/return').set(auth('emp1')).send({
      barcode: bc,
      reason: 'Concurrent return',
      condition: 'good',
      gps: { lat: 16.7, lng: 74.2 },
      photos: [{ url: 'https://cdn.test/ret.jpg' }],
    }),
  ]);

  const statuses = [r1.status, r2.status];
  const successCount = statuses.filter((s) => s >= 200 && s < 300).length;
  assert.equal(successCount, 1, `Expected exactly 1 concurrent action to succeed, got statuses ${JSON.stringify(statuses)}`);
});

// ============================================================================
// PART C — WORKFLOW 1: TRANSFER
// ============================================================================

test('G10: Transfer accepted shifts custodian & posts Tally; Transfer rejected retains original custodian', async () => {
  mockTallyState.reset();
  const { barcodes } = await seedActiveTransactionWithBarcodes('emp1', 2);
  const [bcAccept, bcReject] = barcodes;

  // Transfer 1 -> Accept
  const t1 = await request(app).post('/api/barcodes/transfer').set(auth('emp1')).send({
    barcode: bcAccept,
    toUserId: users.emp2._id.toString(),
    remarks: 'Handover to emp2',
    gps: { lat: 16.7, lng: 74.2 },
  });
  assert.equal(t1.status, 200);
  const transferId1 = t1.body.transfer._id;

  // Tally rejection error on transfer acceptance must NOT transfer custody in MongoDB!
  mockTallyState.mode = 'lineError';
  const failAccept = await request(app).post('/api/barcodes/handle-transfer').set(auth('emp2')).send({
    transferId: transferId1,
    action: 'accept',
    gps: { lat: 16.7, lng: 74.2 },
  });
  assert.ok(failAccept.status >= 400, `Transfer accept succeeded despite Tally failure! status=${failAccept.status}`);
  const bcAfterFail = await Barcode.findOne({ barcode: bcAccept });
  assert.equal(String(bcAfterFail.owner), String(users.emp1._id), 'Owner changed in DB despite Tally failure!');

  // Retry after Tally comes back online -> succeeds
  mockTallyState.reset();
  const okAccept = await request(app).post('/api/barcodes/handle-transfer').set(auth('emp2')).send({
    transferId: transferId1,
    action: 'accept',
    gps: { lat: 16.7, lng: 74.2 },
  });
  assert.equal(okAccept.status, 200);
  const bcAfterOk = await Barcode.findOne({ barcode: bcAccept });
  assert.equal(String(bcAfterOk.owner), String(users.emp2._id));
  assert.equal(bcAfterOk.status, 'Active');
  assert.equal(mockTallyState.vouchersPosted.length, 1);

  // Transfer 2 -> Reject
  const t2 = await request(app).post('/api/barcodes/transfer').set(auth('emp1')).send({
    barcode: bcReject,
    toUserId: users.emp2._id.toString(),
    remarks: 'Handover 2',
    gps: { lat: 16.7, lng: 74.2 },
  });
  assert.equal(t2.status, 200);
  const rejRes = await request(app).post('/api/barcodes/handle-transfer').set(auth('emp2')).send({
    transferId: t2.body.transfer._id,
    action: 'reject',
    reason: 'Not needed',
  });
  assert.equal(rejRes.status, 200);
  const bcAfterRej = await Barcode.findOne({ barcode: bcReject });
  assert.equal(String(bcAfterRej.owner), String(users.emp1._id));
  assert.equal(bcAfterRej.status, 'Active');
});

// ============================================================================
// PART C — WORKFLOW 2: RETURN (SINGLE, HANDLER, BULK, TALLY-FIRST)
// ============================================================================

test('G11: Return without handler -> Store; Return with handler -> handler flow; Tally failure blocks return', async () => {
  mockTallyState.reset();
  const { barcodes } = await seedActiveTransactionWithBarcodes('emp1', 2);
  const [bcDirect, bcHandler] = barcodes;

  // Non-owner cannot return emp1's barcode
  const hijackRet = await request(app).post('/api/barcodes/return').set(auth('emp2')).send({
    barcode: bcDirect,
    reason: 'Hijack',
    condition: 'good',
  });
  assert.equal(hijackRet.status, 403, `Non-owner was able to return barcode! status=${hijackRet.status}`);

  // Direct return (no handler) -> status 'pending'
  const rDirect = await request(app).post('/api/barcodes/return').set(auth('emp1')).send({
    barcode: bcDirect,
    reason: 'Project done',
    condition: 'good',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/p1.jpg' }],
  });
  assert.equal(rDirect.status, 200);
  assert.equal(rDirect.body.return.status, 'pending');
  const directReturnId = rDirect.body.return._id;

  // Unauthorized employee cannot accept return
  const unauthAccept = await request(app).put(`/api/barcodes/return/${directReturnId}/accept`).set(auth('emp2')).send({});
  assert.equal(unauthAccept.status, 403, `Unauthorized employee accepted return! status=${unauthAccept.status}`);

  // Store Staff submits return for Final Checklist (0 Tally vouchers posted prematurely)
  mockTallyState.mode = 'lineError';
  const submitRet = await request(app).put(`/api/barcodes/return/${directReturnId}/accept`).set(auth('storeTL')).send({});
  assert.equal(submitRet.status, 200);
  const directRetTaskId = submitRet.body.storeTaskId;
  assert.ok(directRetTaskId, 'Return submit must create StoreTask for Final Checklist');
  // Tally rejection error blocks Store TL Final Checklist Approval
  const failRet = await request(app).post(`/api/material/store-tasks/${directRetTaskId}/approve`).set(auth('storeTL')).send({});
  assert.equal(failRet.status, 400);
  const bcStillLocked = await Barcode.findOne({ barcode: bcDirect });
  assert.notEqual(bcStillLocked.status, 'Returned');

  // Return with handler -> status 'handler_assigned' -> collect -> deliver
  mockTallyState.reset();
  const rWithHandler = await request(app).post('/api/barcodes/return').set(auth('emp1')).send({
    barcode: bcHandler,
    reason: 'Pickup required',
    condition: 'good',
    returnHandler: users.handler1._id.toString(),
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/p2.jpg' }],
  });
  assert.equal(rWithHandler.status, 200);
  assert.equal(rWithHandler.body.return.status, 'handler_assigned');
  const hReturnId = rWithHandler.body.return._id;

  // Unassigned employee cannot perform handler action
  const badHandler = await request(app).put(`/api/barcodes/return/${hReturnId}/handler-action`).set(auth('emp2')).send({
    actionType: 'collect',
  });
  assert.equal(badHandler.status, 403, `Unassigned employee performed return handler action! status=${badHandler.status}`);

  // Assigned handler collects & delivers
  const colRes = await request(app).put(`/api/barcodes/return/${hReturnId}/handler-action`).set(auth('handler1')).send({
    actionType: 'collect',
  });
  assert.equal(colRes.status, 200);
  assert.equal(colRes.body.return.status, 'collected');

  const delRes = await request(app).put(`/api/barcodes/return/${hReturnId}/handler-action`).set(auth('handler1')).send({
    actionType: 'deliver',
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.body.return.status, 'store_received');
});

test('G12: Bulk return with one invalid barcode fails safely without partial inconsistent returns', async () => {
  const { txn, barcodes } = await seedActiveTransactionWithBarcodes('emp1', 1);
  const res = await request(app).post('/api/barcodes/return-multiple').set(auth('emp1')).send({
    transactionId: txn.transactionId,
    barcodesToReturn: [barcodes[0], '99999999_INVALID'],
    reason: 'Bulk test',
    condition: 'good',
    photos: [{ url: 'https://cdn.test/b.jpg' }],
  });
  assert.equal(res.status, 400, `Bulk return with invalid barcode should fail cleanly with 400, got ${res.status}`);
  const createdReturns = await Return.find({ barcode: barcodes[0] });
  assert.equal(createdReturns.length, 0, 'Partial return record was created despite invalid barcode in batch!');
});

// ============================================================================
// PART C — WORKFLOW 3: SPLIT (TWO-PHASE)
// ============================================================================

test('G13: Split Phase 2 before Phase 1 blocked; Phase 1 Tally failure blocked; Phase 1 -> Phase 2 -> Duplicate new barcode blocked', async () => {
  mockTallyState.reset();
  const { barcodes } = await seedActiveTransactionWithBarcodes('emp1', 2);
  const [bcParent, bcExistingActive] = barcodes;

  const splitCreate = await request(app).post('/api/barcodes/split-request').set(auth('emp1')).send({
    barcode: bcParent,
    requestedMaterialName: 'Laser Sensor Core',
    reason: 'Component extraction',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/split.jpg' }],
  });
  assert.equal(splitCreate.status, 200);
  const splitReqId = splitCreate.body.data._id;

  // Phase 2 before Phase 1 must be BLOCKED!
  const earlyPhase2 = await request(app).post('/api/barcodes/approve-split').set(auth('storeTL')).send({
    requestId: splitReqId,
    action: 'approve',
    phase: 2,
    newBarcode: '01895555',
  });
  assert.equal(earlyPhase2.status, 400, `Split Phase 2 succeeded before Phase 1! status=${earlyPhase2.status}`);

  // Phase 1 with Tally rejection error -> must FAIL (not return fake success!)
  mockTallyState.mode = 'lineError';
  const failPhase1 = await request(app).post(`/api/barcodes/split-requests/${splitReqId}/accept`).set(auth('storeTL')).send({});
  assert.ok(failPhase1.status >= 400, `Split Phase 1 succeeded when Tally was offline! status=${failPhase1.status}`);

  // Phase 1 with Tally online -> creates Stock Journal ONCE
  mockTallyState.reset();
  const okPhase1 = await request(app).post(`/api/barcodes/split-requests/${splitReqId}/accept`).set(auth('storeTL')).send({});
  assert.equal(okPhase1.status, 200);
  assert.equal(mockTallyState.vouchersPosted.length, 1);

  // Rejection after Phase 1 must be BLOCKED
  const rejAfterP1 = await request(app).post('/api/barcodes/approve-split').set(auth('storeTL')).send({
    requestId: splitReqId,
    action: 'reject',
    reason: 'Too late',
  });
  assert.equal(rejAfterP1.status, 400);

  // Duplicate new barcode (already active) must be BLOCKED
  const dupNewBc = await request(app).post('/api/barcodes/approve-split').set(auth('storeTL')).send({
    requestId: splitReqId,
    action: 'approve',
    phase: 2,
    newBarcode: bcExistingActive,
  });
  assert.equal(dupNewBc.status, 400);

  // Valid Phase 2 completion
  const childCode = String(41000000 + (++seqCounter));
  const okPhase2 = await request(app).post('/api/barcodes/approve-split').set(auth('storeTL')).send({
    requestId: splitReqId,
    action: 'approve',
    phase: 2,
    newBarcode: childCode,
  });
  assert.equal(okPhase2.status, 200);
  const childDoc = await Barcode.findOne({ barcode: childCode });
  assert.ok(childDoc);
  assert.equal(childDoc.status, 'Active');
  assert.equal(childDoc.parentBarcode, bcParent);
  assert.equal(String(childDoc.owner), String(users.emp1._id));
});

// ============================================================================
// PART C — WORKFLOW 4: MERGE (EXISTING PARENT & NEW PARENT MODES)
// ============================================================================

test('G14: Merge existing parent keeps parent Active & marks child Merged; Rejection before Phase 1 restores all', async () => {
  mockTallyState.reset();
  const { barcodes } = await seedActiveTransactionWithBarcodes('emp1', 4);
  const [b1, b2, b3, b4] = barcodes;

  // Mode A: Existing parent
  const m1 = await request(app).post('/api/barcodes/merge-request').set(auth('emp1')).send({
    mergeBarcodes: [b1, b2],
    parentBarcodeMode: 'existing',
    selectedParentBarcode: b1,
    reason: 'Combine into assembly',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/m1.jpg' }],
  });
  assert.equal(m1.status, 200);

  const appM1 = await request(app).post('/api/barcodes/approve-merge').set(auth('storeTL')).send({
    requestId: m1.body.data._id,
    action: 'approve',
  });
  assert.equal(appM1.status, 200);
  assert.equal((await Barcode.findOne({ barcode: b1 })).status, 'Active');
  assert.equal((await Barcode.findOne({ barcode: b2 })).status, 'Merged');
  assert.equal(mockTallyState.vouchersPosted.length, 1);

  // Rejection before Phase 1 restores all selected barcodes to Active
  const m2 = await request(app).post('/api/barcodes/merge-request').set(auth('emp1')).send({
    mergeBarcodes: [b3, b4],
    parentBarcodeMode: 'new',
    requestedMaterialName: 'New Assembly',
    reason: 'Will be rejected',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/m2.jpg' }],
  });
  assert.equal(m2.status, 200);
  assert.equal((await Barcode.findOne({ barcode: b3 })).status, 'Merge Pending');

  const rejM2 = await request(app).post('/api/barcodes/approve-merge').set(auth('storeTL')).send({
    requestId: m2.body.data._id,
    action: 'reject',
    reason: 'Invalid pairing',
  });
  assert.equal(rejM2.status, 200);
  assert.equal((await Barcode.findOne({ barcode: b3 })).status, 'Active');
  assert.equal((await Barcode.findOne({ barcode: b4 })).status, 'Active');
});

test('G15: Merge new parent Phase 1 -> Rejection after Phase 1 blocked -> Phase 2 activates new parent & merges old', async () => {
  mockTallyState.reset();
  const { barcodes } = await seedActiveTransactionWithBarcodes('emp1', 2);
  const [b1, b2] = barcodes;

  const mReq = await request(app).post('/api/barcodes/merge-request').set(auth('emp1')).send({
    mergeBarcodes: [b1, b2],
    parentBarcodeMode: 'new',
    requestedMaterialName: 'Merged Kit',
    reason: 'New master barcode',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/m3.jpg' }],
  });
  assert.equal(mReq.status, 200);
  const reqId = mReq.body.data._id;

  // Phase 1
  const p1 = await request(app).post(`/api/barcodes/merge-requests/${reqId}/accept`).set(auth('storeTL')).send({});
  assert.equal(p1.status, 200);
  assert.equal(mockTallyState.vouchersPosted.length, 1);

  // Rejection after Phase 1 MUST BE BLOCKED!
  const rejAfterP1 = await request(app).post('/api/barcodes/approve-merge').set(auth('storeTL')).send({
    requestId: reqId,
    action: 'reject',
    reason: 'Should not allow',
  });
  assert.equal(rejAfterP1.status, 400, `Merge rejection was allowed AFTER Phase 1 Tally posting! status=${rejAfterP1.status}`);

  // Phase 2
  const newMaster = String(51000000 + (++seqCounter));
  const p2 = await request(app).post('/api/barcodes/approve-merge').set(auth('storeTL')).send({
    requestId: reqId,
    action: 'approve',
    phase: 2,
    newBarcode: newMaster,
  });
  assert.equal(p2.status, 200);
  assert.equal((await Barcode.findOne({ barcode: b1 })).status, 'Merged');
  assert.equal((await Barcode.findOne({ barcode: b2 })).status, 'Merged');
  const masterDoc = await Barcode.findOne({ barcode: newMaster });
  assert.ok(masterDoc);
  assert.equal(masterDoc.status, 'Active');
});

// ============================================================================
// PART C — WORKFLOW 5: EXCHANGE / WARRANTY (TWO-PHASE)
// ============================================================================

test('G16: Exchange Phase 1 & Phase 2, rejection before Phase 1 restores old barcode, old Exchanged barcode cannot be re-used', async () => {
  mockTallyState.reset();
  const { barcodes } = await seedActiveTransactionWithBarcodes('emp1', 2);
  const [bcExch, bcRej] = barcodes;

  // Exchange 1 -> Phase 1 -> Phase 2
  const ex1 = await request(app).post('/api/barcodes/exchange-request').set(auth('emp1')).send({
    oldBarcode: bcExch,
    warrantyReason: 'Defective PCB',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/ex1.jpg' }],
  });
  assert.equal(ex1.status, 200);
  const exId1 = ex1.body.data._id;

  // Phase 1 Tally rejection error must block!
  mockTallyState.mode = 'lineError';
  const failExP1 = await request(app).post(`/api/barcodes/exchange-requests/${exId1}/accept`).set(auth('storeTL')).send({});
  assert.ok(failExP1.status >= 400, `Exchange Phase 1 succeeded when Tally offline! status=${failExP1.status}`);

  // Phase 1 online
  mockTallyState.reset();
  const okExP1 = await request(app).post(`/api/barcodes/exchange-requests/${exId1}/accept`).set(auth('storeTL')).send({});
  assert.equal(okExP1.status, 200);
  assert.equal(mockTallyState.vouchersPosted.length, 1);

  // Phase 2 complete
  const replCode = String(61000000 + (++seqCounter));
  const okExP2 = await request(app).post(`/api/barcodes/exchange-requests/${exId1}/respond`).set(auth('storeTL')).send({
    action: 'accept',
    phase: 2,
    newBarcode: replCode,
  });
  assert.equal(okExP2.status, 200);
  assert.equal((await Barcode.findOne({ barcode: bcExch })).status, 'Exchanged');
  const replDoc = await Barcode.findOne({ barcode: replCode });
  assert.ok(replDoc);
  assert.equal(replDoc.status, 'Active');
  assert.equal(replDoc.isExchangeChild, true, 'isExchangeChild was stripped by Barcode schema!');
  assert.equal(String(replDoc.owner), String(users.emp1._id));

  // Old Exchanged barcode MUST NOT be eligible for transfer/return/exchange again!
  const reuseOld = await request(app).post('/api/barcodes/transfer').set(auth('emp1')).send({
    barcode: bcExch,
    toUserId: users.emp2._id.toString(),
    remarks: 'Should fail on Exchanged barcode',
  });
  assert.equal(reuseOld.status, 400, `Closed/Exchanged barcode was allowed to start a new transfer! status=${reuseOld.status}`);

  // Exchange 2 -> Reject before Phase 1 -> restored to Active
  const ex2 = await request(app).post('/api/barcodes/exchange-request').set(auth('emp1')).send({
    oldBarcode: bcRej,
    warrantyReason: 'Physical damage',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/ex2.jpg' }],
  });
  assert.equal(ex2.status, 200);
  const rejEx2 = await request(app).post(`/api/barcodes/exchange-requests/${ex2.body.data._id}/respond`).set(auth('storeTL')).send({
    action: 'reject',
    reason: 'Out of warranty',
  });
  assert.equal(rejEx2.status, 200);
  assert.equal((await Barcode.findOne({ barcode: bcRej })).status, 'Active');
});

// ============================================================================
// PART C — WORKFLOW 6: CONVERT / CLOSE REQUEST + PARENT TXN AUTO-CLOSE
// ============================================================================

test('G17: DC Internal (TL -> Store), DC FOC (Mgt -> Accounts -> Store), Invoice invalid customer rejected, Parent auto-close rules', async () => {
  mockTallyState.reset();
  const { txn, barcodes } = await seedActiveTransactionWithBarcodes('emp1', 2);
  const [bc1, bc2] = barcodes;

  // Invalid customer for Invoice must be REJECTED
  const badCust = await request(app).post('/api/barcodes/close-request').set(auth('emp1')).send({
    barcode: bc1,
    documentType: 'Invoice',
    customerName: 'NonExistent Fake Corp',
    managementApprover: users.mgt1._id.toString(),
    remarks: 'Invalid customer test',
  });
  assert.equal(badCust.status, 400, `Invoice with invalid customer was accepted! status=${badCust.status}`);

  // DC Internal: emp1 -> TL -> StoreTL
  const dcInt = await request(app).post('/api/barcodes/close-request').set(auth('emp1')).send({
    barcode: bc1,
    documentType: 'DC Internal',
    remarks: 'Internal consumption',
  });
  assert.equal(dcInt.status, 200);
  assert.equal(dcInt.body.data.status, 'pending');
  const dcIntId = dcInt.body.data._id;

  // TL approves -> pending_store_acceptance
  const tlApproveDc = await request(app).post(`/api/barcodes/close-requests/${dcIntId}/respond`).set(auth('tl1')).send({
    action: 'approve',
  });
  assert.equal(tlApproveDc.status, 200);
  assert.equal(tlApproveDc.body.data.status, 'pending_store_acceptance');

  // Store TL approves -> bc1 becomes Closed; bc2 is STILL Active so parent txn MUST NOT auto-close!
  const storeApproveDc = await request(app).post(`/api/barcodes/close-requests/${dcIntId}/respond`).set(auth('storeTL')).send({
    action: 'approve',
    storeRemark: 'Verified internal DC',
  });
  assert.equal(storeApproveDc.status, 200, `Configured Store TL could not approve DC Internal! status=${storeApproveDc.status} ${JSON.stringify(storeApproveDc.body)}`);
  assert.equal((await Barcode.findOne({ barcode: bc1 })).status, 'Closed');
  assert.notEqual((await Transaction.findById(txn._id)).status, 'closed', 'Parent transaction closed while active barcode bc2 still exists!');

  // DC FOC on bc2 -> Reject first (returns to Active), then re-submit & approve (Mgt -> Accounts -> StoreTL)
  const dcFocRej = await request(app).post('/api/barcodes/close-request').set(auth('emp1')).send({
    barcode: bc2,
    documentType: 'DC FOC',
    customerName: 'Valid Customer Ltd',
    managementApprover: users.mgt1._id.toString(),
    remarks: 'FOC demo unit',
  });
  assert.equal(dcFocRej.status, 200);
  const rejFoc = await request(app).post(`/api/barcodes/close-requests/${dcFocRej.body.data._id}/respond`).set(auth('mgt1')).send({
    action: 'reject',
    rejectionReason: 'Need PO',
  });
  assert.equal(rejFoc.status, 200);
  assert.equal((await Barcode.findOne({ barcode: bc2 })).status, 'Active');

  // Re-submit DC FOC -> Mgt -> Accounts -> StoreTL -> Parent transaction AUTO-CLOSES!
  const dcFoc2 = await request(app).post('/api/barcodes/close-request').set(auth('emp1')).send({
    barcode: bc2,
    documentType: 'DC FOC',
    customerName: 'Valid Customer Ltd',
    managementApprover: users.mgt1._id.toString(),
    remarks: 'FOC approved',
  });
  assert.equal(dcFoc2.status, 200);
  const focId = dcFoc2.body.data._id;

  const mgtFoc = await request(app).post(`/api/barcodes/close-requests/${focId}/respond`).set(auth('mgt1')).send({ action: 'approve' });
  assert.equal(mgtFoc.status, 200);
  assert.equal(mgtFoc.body.data.status, 'pending_accounts_approval');

  const accFoc = await request(app).post(`/api/barcodes/close-requests/${focId}/respond`).set(auth('accounts1')).send({ action: 'approve' });
  assert.equal(accFoc.status, 200);
  assert.equal(accFoc.body.data.status, 'pending_store_acceptance');

  const storeFoc = await request(app).post(`/api/barcodes/close-requests/${focId}/respond`).set(auth('storeTL')).send({ action: 'approve' });
  assert.equal(storeFoc.status, 200, `DC FOC Store approval failed: ${JSON.stringify(storeFoc.body)}`);
  assert.equal((await Barcode.findOne({ barcode: bc2 })).status, 'Closed');
  assert.equal((await Transaction.findById(txn._id)).status, 'closed', 'Parent transaction did NOT auto-close after all barcodes closed!');
});

// ============================================================================
// PART H — SECURITY, TENANT ISOLATION & DIRECT TALLY ROUTES
// ============================================================================

test('G18: Security — unauthenticated blocked, cross-tenant blocked, direct Tally voucher routes restricted', async () => {
  // Unauthenticated request blocked
  const noAuth = await request(app).get('/api/transactions');
  assert.equal(noAuth.status, 401);

  // Regular employee cannot call direct Tally posting routes (/api/tally/exchange, /api/tally/merge, /api/tally/dc-internal)
  const directTally = await request(app).post('/api/tally/exchange').set(auth('emp1')).send({
    oldBarcode: '12345',
    newBarcode: '67890',
  });
  assert.equal(directTally.status, 403, `Regular employee posted directly to /api/tally/exchange! status=${directTally.status}`);

  // Cross-tenant outsider cannot delete Company A transaction
  const { txn } = await seedActiveTransactionWithBarcodes('emp1', 1);
  txn.status = 'submitted';
  await txn.save();
  const crossDel = await request(app).delete(`/api/transactions/${txn._id}`).set(auth('outsider'));
  assert.ok([403, 404].includes(crossDel.status), `Cross-tenant delete not blocked: ${crossDel.status}`);
});

// ============================================================================
// EXTENDED VERIFICATION — IDEMPOTENCY, SEND-BACK, HANDLER, RECOVERY, UPLOADS
// ============================================================================

test('G19: Idempotent material request retry prevents duplicates & duplicate material rows are rejected', async () => {
  mockTallyState.reset();
  const idemKey = `req-idem-${Date.now()}`;
  const body = {
    isSimplified: true,
    dueDate: '2026-12-20',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500 }],
  };

  const first = await request(app).post('/api/transactions').set({ ...auth('emp1'), 'Idempotency-Key': idemKey }).send(body);
  assert.equal(first.status, 201);
  const second = await request(app).post('/api/transactions').set({ ...auth('emp1'), 'Idempotency-Key': idemKey }).send(body);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);
  assert.equal(second.body.transaction.transactionId, first.body.transaction.transactionId);

  // Duplicate material entries in same request must be rejected
  const dupMat = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-20',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [
      { name: 'Laser Sensor', quantity: 1, unit: 'Nos' },
      { name: 'laser sensor', quantity: 2, unit: 'Nos' },
    ],
  });
  assert.equal(dupMat.status, 400);
});

test('G20: Direct store-dispatch enforces Store role, approval precondition, requested quantity cap & reject-receipt cancels barcodes', async () => {
  mockTallyState.reset();
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-20',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500 }],
  });
  const txnId = createRes.body.transaction._id;

  // Non-store user blocked (403)
  const unauthDispatch = await request(app).post(`/api/transactions/${txnId}/store-dispatch`).set(auth('emp2')).send({
    dispatchMethod: 'direct',
    materials: [{ name: 'Laser Sensor', quantity: 1, barcodes: ['91000001'] }],
  });
  assert.equal(unauthDispatch.status, 403);

  // Store dispatch before approval blocked (400)
  const earlyDispatch = await request(app).post(`/api/transactions/${txnId}/store-dispatch`).set(auth('storeTL')).send({
    dispatchMethod: 'direct',
    materials: [{ name: 'Laser Sensor', quantity: 1, barcodes: ['91000001'] }],
  });
  assert.equal(earlyDispatch.status, 400);

  // Approve TL -> Management
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });

  // Over-quantity dispatch blocked (requested 1, attempting 2)
  const overQty = await request(app).post(`/api/transactions/${txnId}/store-dispatch`).set(auth('storeTL')).send({
    dispatchMethod: 'direct',
    materials: [{ name: 'Laser Sensor', quantity: 2, barcodes: ['91000001', '91000002'] }],
  });
  assert.equal(overQty.status, 400);

  // Valid direct dispatch
  const okDispatch = await request(app).post(`/api/transactions/${txnId}/store-dispatch`).set(auth('storeTL')).send({
    dispatchMethod: 'direct',
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['91000001'] }],
  });
  assert.equal(okDispatch.status, 200);
  assert.equal(okDispatch.body.transaction.status, 'dispatched');

  // Requester rejects receipt -> barcode becomes Cancelled (NOT Active)
  const rejRec = await request(app).patch(`/api/transactions/${txnId}/reject-receipt`).set(auth('emp1')).send({
    reason: 'Damaged seal on arrival',
  });
  assert.equal(rejRec.status, 200);
  const bcDoc = await Barcode.findOne({ barcode: '91000001' });
  assert.equal(bcDoc.status, 'Cancelled');
});

test('G21: Final checklist send-back enforces Store TL role & mandatory reason, reverts status, allows resubmit & approval', async () => {
  mockTallyState.reset();
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-20',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500 }],
  });
  const txnId = createRes.body.transaction._id;
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });

  const escRes = await request(app).post('/api/material/store-tasks/escalate').set(auth('storeTL')).send({
    transactionId: txnId,
    taskType: 'DISPATCH',
    assignedTo: users.storeEmp._id.toString(),
  });
  assert.equal(escRes.status, 200);
  const taskId = escRes.body.data._id;

  const sub1 = await request(app).post(`/api/material/store-tasks/${taskId}/submit`).set(auth('storeEmp')).send({
    checklistData: {
      dispatchMethod: 'direct',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['92000001'] }],
    },
  });
  assert.equal(sub1.status, 200);

  // Non-store Sales TL cannot send back store checklist (403)
  const unauthSb = await request(app).post(`/api/material/store-tasks/${taskId}/send-back`).set(auth('tl1')).send({
    reason: 'Unauthorized send back',
  });
  assert.equal(unauthSb.status, 403);

  // Empty reason rejected (400)
  const noReasonSb = await request(app).post(`/api/material/store-tasks/${taskId}/send-back`).set(auth('storeTL')).send({
    reason: '   ',
  });
  assert.equal(noReasonSb.status, 400);

  // Valid send-back by Store TL -> reverts txn to mgt_approved & task to ESCALATED
  const okSb = await request(app).post(`/api/material/store-tasks/${taskId}/send-back`).set(auth('storeTL')).send({
    reason: 'Please re-scan barcode sticker clearly',
  });
  assert.equal(okSb.status, 200);
  assert.equal((await Transaction.findById(txnId)).status, 'mgt_approved');

  // Store employee corrects and resubmits -> Store TL approves with checklistResponses
  const sub2 = await request(app).post(`/api/material/store-tasks/${taskId}/submit`).set(auth('storeEmp')).send({
    checklistData: {
      dispatchMethod: 'direct',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['92000002'] }],
    },
  });
  assert.equal(sub2.status, 200);

  const okApprove = await request(app).post(`/api/material/store-tasks/${taskId}/approve`).set(auth('storeTL')).send({
    checklistResponses: [{ label: 'Barcodes verified', checked: true }],
  });
  assert.equal(okApprove.status, 200);
  assert.equal(mockTallyState.vouchersPosted.length, 1);
});

test('G22: Handler dispatch lifecycle enforces assigned handler, state transitions & mandatory receiving GPS/condition/photo', async () => {
  mockTallyState.reset();
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-20',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500 }],
  });
  const txnId = createRes.body.transaction._id;
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });

  const dispatchRes = await request(app).post(`/api/transactions/${txnId}/store-dispatch`).set(auth('storeTL')).send({
    dispatchMethod: 'handler',
    handlerId: users.handler1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['93000001'] }],
  });
  assert.equal(dispatchRes.status, 200);
  assert.equal(dispatchRes.body.transaction.status, 'handler_assigned');

  // Unassigned employee cannot perform handler action (403)
  const unauthHandler = await request(app).patch(`/api/transactions/${txnId}/handler-action`).set(auth('emp2')).send({
    actionType: 'collect',
  });
  assert.equal(unauthHandler.status, 403);

  // Assigned handler collects & dispatches
  const collectRes = await request(app).patch(`/api/transactions/${txnId}/handler-action`).set(auth('handler1')).send({
    actionType: 'collect',
    remarks: 'Picked up at store gate',
  });
  assert.equal(collectRes.status, 200);

  const deliverRes = await request(app).patch(`/api/transactions/${txnId}/handler-action`).set(auth('handler1')).send({
    actionType: 'dispatch',
    remarks: 'Delivered to requester',
  });
  assert.equal(deliverRes.status, 200);
  assert.equal(deliverRes.body.transaction.status, 'dispatched');

  // Non-requester cannot receive (403)
  const unauthRec = await request(app).patch(`/api/transactions/${txnId}/receive`).set(auth('emp2')).send({
    receiverGeo: { lat: 16.7, lng: 74.2, address: 'Site A' },
    materialCondition: 'good',
    photo: 'https://cdn.test/rec.jpg',
  });
  assert.equal(unauthRec.status, 403);

  // Missing GPS / photo rejected (400)
  const noGps = await request(app).patch(`/api/transactions/${txnId}/receive`).set(auth('emp1')).send({
    materialCondition: 'good',
    photo: 'https://cdn.test/rec.jpg',
  });
  assert.equal(noGps.status, 400);

  const noPhoto = await request(app).patch(`/api/transactions/${txnId}/receive`).set(auth('emp1')).send({
    receiverGeo: { lat: 16.7, lng: 74.2 },
    materialCondition: 'good',
  });
  assert.equal(noPhoto.status, 400);

  // Valid receipt activates barcode in requester custody
  const okRec = await request(app).patch(`/api/transactions/${txnId}/receive`).set(auth('emp1')).send({
    receiverGeo: { lat: 16.7, lng: 74.2, address: 'Kolhapur Plant' },
    materialCondition: 'good',
    photo: 'https://cdn.test/rec.jpg',
    remarks: 'All intact',
  });
  assert.equal(okRec.status, 200);
  const bc = await Barcode.findOne({ barcode: '93000001' });
  assert.equal(bc.status, 'Active');
  assert.equal(String(bc.owner), String(users.emp1._id));
});

test('G23: Crash recovery (pre-persisted Tally voucher) creates 0 duplicate vouchers & concurrent approveTask creates strictly 1 voucher', async () => {
  mockTallyState.reset();
  // Case 1: Crash recovery (Tally succeeded earlier & saved tallyVoucherNumber, DB update interrupted)
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-20',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500 }],
  });
  const txnId = createRes.body.transaction._id;
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });

  const escRes = await request(app).post('/api/material/store-tasks/escalate').set(auth('storeTL')).send({
    transactionId: txnId,
    taskType: 'DISPATCH',
    assignedTo: users.storeEmp._id.toString(),
  });
  const taskId = escRes.body.data._id;
  await request(app).post(`/api/material/store-tasks/${taskId}/submit`).set(auth('storeEmp')).send({
    checklistData: {
      dispatchMethod: 'direct',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['94000001'] }],
    },
  });

  // Simulate state right after Tally succeeded and voucher persisted before a crash
  await StoreTask.updateOne(
    { _id: taskId },
    { $set: { tallyVoucherNumber: 'VCH-RECOVERED-777', tallyOperationState: 'posted' } }
  );

  const recoverRes = await request(app).post(`/api/material/store-tasks/${taskId}/approve`).set(auth('storeTL')).send({});
  assert.equal(recoverRes.status, 200);
  assert.equal(recoverRes.body.tallyVoucherNumber, 'VCH-RECOVERED-777');
  assert.equal(mockTallyState.vouchersPosted.length, 0, 'Crash recovery re-posted duplicate Tally voucher!');

  // Case 2: Two concurrent approveTask calls -> strictly 1 succeeds and 1 Tally voucher posted
  const createRes2 = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-20',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500 }],
  });
  const txnId2 = createRes2.body.transaction._id;
  await request(app).put(`/api/transactions/${txnId2}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txnId2}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });
  const esc2 = await request(app).post('/api/material/store-tasks/escalate').set(auth('storeTL')).send({
    transactionId: txnId2,
    taskType: 'DISPATCH',
    assignedTo: users.storeEmp._id.toString(),
  });
  const taskId2 = esc2.body.data._id;
  await request(app).post(`/api/material/store-tasks/${taskId2}/submit`).set(auth('storeEmp')).send({
    checklistData: {
      dispatchMethod: 'direct',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['94000002'] }],
    },
  });

  const [a1, a2] = await Promise.all([
    request(app).post(`/api/material/store-tasks/${taskId2}/approve`).set(auth('storeTL')).send({}),
    request(app).post(`/api/material/store-tasks/${taskId2}/approve`).set(auth('storeTL')).send({}),
  ]);
  const statuses = [a1.status, a2.status].sort();
  assert.equal(statuses[0], 200);
  assert.ok(statuses[1] >= 400, `Both concurrent approvals succeeded: ${statuses}`);
  assert.equal(mockTallyState.vouchersPosted.length, 1, `Concurrent approvals created ${mockTallyState.vouchersPosted.length} Tally vouchers!`);
});

test('G24: Self-approval blocked & cross-department TL blocked from approving other department request', async () => {
  mockTallyState.reset();
  // Sales employee creates request assigned to Sales TL
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-20',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  const txnId = createRes.body.transaction._id;

  // Ops TL (wrong department) tries to approve Sales request -> 403
  const wrongDeptTL = await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tlOther')).send({ remarks: 'wrong dept' });
  assert.equal(wrongDeptTL.status, 403);

  // Management user creates own request and attempts self-approval -> 403
  const mgtReq = await request(app).post('/api/transactions').set(auth('mgt1')).send({
    isSimplified: true,
    dueDate: '2026-12-20',
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(mgtReq.status, 201);
  const selfApprove = await request(app).put(`/api/transactions/${mgtReq.body.transaction._id}/approve`).set(auth('mgt1')).send({ remarks: 'self' });
  assert.equal(selfApprove.status, 403);
});

test('G25: Upload security rejects executable/HTML/SVG files', async () => {
  const exeRes = await request(app)
    .post('/api/material/upload')
    .set(auth('emp1'))
    .attach('file', Buffer.from('MZfake-binary'), { filename: 'malware.exe', contentType: 'application/x-msdownload' });
  assert.equal(exeRes.status, 400);

  const htmlRes = await request(app)
    .post('/api/material/upload')
    .set(auth('emp1'))
    .attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'xss.html', contentType: 'text/html' });
  assert.equal(htmlRes.status, 400);

  const svgRes = await request(app)
    .post('/api/material/upload')
    .set(auth('emp1'))
    .attach('file', Buffer.from('<svg onload="alert(1)"></svg>'), { filename: 'evil.svg', contentType: 'image/svg+xml' });
  assert.equal(svgRes.status, 400);
});

test('G26: Regression — updateTransaction TL bypass blocked, assignHandler status/user guards, access controls & company_admin visibility', async () => {
  mockTallyState.reset();
  const createRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-22',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(createRes.status, 201);
  const txnId = createRes.body.transaction._id;

  // 1. Non-admin requester cannot clear teamLeadId or submit empty materials
  const emptyMatRes = await request(app).put(`/api/transactions/${txnId}`).set(auth('emp1')).send({
    materials: [],
  });
  assert.equal(emptyMatRes.status, 400);

  const tlBypassAttempt = await request(app).put(`/api/transactions/${txnId}`).set(auth('emp1')).send({
    teamLeadId: null,
    remarks: 'attempt tl bypass',
  });
  assert.equal(tlBypassAttempt.status, 200);
  const afterEdit = await Transaction.findById(txnId);
  assert.equal(String(afterEdit.teamLead), users.tl1._id.toString(), 'Non-admin updateTransaction must not clear teamLead');

  // 2. Unrelated employee blocked from assignManagementApprover and getTransaction
  const mgtAssignUnauth = await request(app)
    .put(`/api/transactions/${txnId}/assign-management`)
    .set(auth('emp2'))
    .send({ managementId: users.mgt1._id.toString() });
  assert.equal(mgtAssignUnauth.status, 403);

  const otherEmpView = await request(app).get(`/api/transactions/${txnId}`).set(auth('empOtherDept'));
  assert.equal(otherEmpView.status, 403);

  // 3. company_admin sees the transaction in getTransactions
  const adminList = await request(app).get('/api/transactions').set(auth('admin'));
  assert.equal(adminList.status, 200);
  assert.ok(
    adminList.body.data.some((t) => String(t._id) === String(txnId)),
    'company_admin must see company transactions in getTransactions'
  );

  // 4. assignHandler blocked in submitted status
  const earlyAssign = await request(app)
    .put(`/api/transactions/${txnId}/assign-handler`)
    .set(auth('storeTL'))
    .send({ handlerId: users.handler1._id.toString() });
  assert.equal(earlyAssign.status, 400);

  // Advance to mgt_approved
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });

  // Non-existent handlerId rejected with 404
  const fakeHandlerId = new mongoose.Types.ObjectId().toString();
  const badHandler = await request(app)
    .put(`/api/transactions/${txnId}/assign-handler`)
    .set(auth('storeTL'))
    .send({ handlerId: fakeHandlerId });
  assert.equal(badHandler.status, 404);

  // StoreConfiguration employee can assign handler when status is mgt_approved
  const storeEmpAssign = await request(app)
    .put(`/api/transactions/${txnId}/assign-handler`)
    .set(auth('storeEmp'))
    .send({ handlerId: users.handler1._id.toString() });
  assert.equal(storeEmpAssign.status, 200);
  assert.equal(storeEmpAssign.body.transaction.dispatchMethod, 'handler');
});

test('G27: Regression — case-insensitive HANDLER dispatch, rejectReceipt direct-only guard & TL-bypassed pending approvals', async () => {
  mockTallyState.reset();

  // 1. TL creates a request (TL bypassed -> submitted with teamLead: null); Management sees it in pending-approvals
  const tlReq = await request(app).post('/api/transactions').set(auth('tl1')).send({
    isSimplified: true,
    dueDate: '2026-12-22',
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(tlReq.status, 201);
  const tlTxnId = tlReq.body.transaction._id;

  const pendingMgt = await request(app).get('/api/transactions/pending-approvals').set(auth('mgt1'));
  assert.equal(pendingMgt.status, 200);
  assert.ok(
    pendingMgt.body.data.some((t) => String(t._id) === String(tlTxnId)),
    'Management pending-approvals must include TL-bypassed submitted requests'
  );

  // Approve by management
  const mgtApp = await request(app).put(`/api/transactions/${tlTxnId}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });
  assert.equal(mgtApp.status, 200);

  // 2. Store dispatches with uppercase dispatchMethod: "HANDLER" and documentNumber/dcType
  const dispRes = await request(app)
    .post(`/api/transactions/${tlTxnId}/store-dispatch`)
    .set(auth('storeTL'))
    .send({
      dispatchMethod: 'HANDLER',
      handlerId: users.handler1._id.toString(),
      documentNumber: 'DOC-9001',
      dcType: 'DC-Internal',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', barcodes: ['77110001'] }],
    });
  assert.equal(dispRes.status, 200);
  assert.equal(dispRes.body.transaction.status, 'handler_assigned');
  assert.equal(dispRes.body.transaction.dispatchMethod, 'handler');
  assert.equal(dispRes.body.transaction.documentNumber, 'DOC-9001');
  assert.equal(dispRes.body.transaction.dcType, 'DC-Internal');

  // Handler dispatches -> requester tries direct-only rejectReceipt -> must be blocked (400)
  const hDisp = await request(app)
    .patch(`/api/transactions/${tlTxnId}/handler-action`)
    .set(auth('handler1'))
    .send({ actionType: 'dispatch', remarks: 'On the way' });
  assert.equal(hDisp.status, 200);

  const rejectHandlerDelivery = await request(app)
    .patch(`/api/transactions/${tlTxnId}/reject-receipt`)
    .set(auth('tl1'))
    .send({ reason: 'Should not allow direct reject on handler delivery' });
  assert.equal(rejectHandlerDelivery.status, 400);

  // 3. Direct dispatch -> rejectReceipt sets rejectedDeliveryStatus & blocks updateTransaction resubmission
  const directReq = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-22',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Cable Reel', quantity: 1, unit: 'Nos' }],
  });
  const directTxnId = directReq.body.transaction._id;
  await request(app).put(`/api/transactions/${directTxnId}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${directTxnId}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });
  const directDisp = await request(app)
    .post(`/api/transactions/${directTxnId}/store-dispatch`)
    .set(auth('storeTL'))
    .send({
      dispatchMethod: 'DIRECT',
      materials: [{ name: 'Cable Reel', quantity: 1, unit: 'Nos', barcodes: ['77110002'] }],
    });
  assert.equal(directDisp.status, 200);

  const rejDirect = await request(app)
    .patch(`/api/transactions/${directTxnId}/reject-receipt`)
    .set(auth('emp1'))
    .send({ reason: 'Damaged on arrival' });
  assert.equal(rejDirect.status, 200);
  assert.equal(rejDirect.body.data.rejectedDeliveryStatus, 'rejected_by_requester');

  const resubmitDeliveryRejected = await request(app)
    .put(`/api/transactions/${directTxnId}`)
    .set(auth('emp1'))
    .send({ remarks: 'Trying to resurrect delivery-rejected txn' });
  assert.equal(resubmitDeliveryRejected.status, 400);
});

test('G28: Returned barcode re-dispatched to a new employee opens cleanly as Active without old Return/Close leak while preserving Admin audit history', async () => {
  mockTallyState.reset();
  const reusedCode = '029123';

  // 1. Employee 1 requests, receives, and returns barcode 029123 to Store
  const req1 = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-22',
    customerName: 'Old Customer Pvt Ltd',
    purpose: 'Demo',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(req1.status, 201);
  const txn1Id = req1.body.transaction._id;
  await request(app).put(`/api/transactions/${txn1Id}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txn1Id}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });
  const disp1 = await request(app)
    .post(`/api/transactions/${txn1Id}/store-dispatch`)
    .set(auth('storeTL'))
    .send({
      dispatchMethod: 'direct',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', barcodes: [reusedCode] }],
    });
  assert.equal(disp1.status, 200);
  const rec1 = await request(app)
    .patch(`/api/transactions/${txn1Id}/receive`)
    .set(auth('emp1'))
    .send({
      receiverGeo: { lat: 16.7, lng: 74.2, address: 'Site A' },
      materialCondition: 'good',
      remarks: 'Received by emp1',
      photo: 'https://cdn.test/emp1-rec.jpg',
    });
  assert.equal(rec1.status, 200);

  // Employee 1 returns barcode 029123 directly to Store
  const ret1 = await request(app).post('/api/barcodes/return').set(auth('emp1')).send({
    barcode: reusedCode,
    reason: 'Job done',
    condition: 'good',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/emp1-ret.jpg' }],
  });
  assert.equal(ret1.status, 200);
  const returnId = ret1.body.return._id;

  const accRet = await request(app).put(`/api/barcodes/return/${returnId}/accept`).set(auth('storeTL')).send({
    remarks: 'Received at store',
    condition: 'good',
  });
  assert.equal(accRet.status, 200);
  const retTaskId = accRet.body.storeTaskId;
  assert.ok(retTaskId, 'Return acceptance must create/return a StoreTask');

  const appRetTask = await request(app).post(`/api/material/store-tasks/${retTaskId}/approve`).set(auth('storeTL')).send({});
  assert.equal(appRetTask.status, 200);

  const bcAfterReturn = await Barcode.findOne({ barcode: reusedCode });
  assert.equal(bcAfterReturn.status, 'Returned');

  // 2. Employee 2 requests & gets the EXACT SAME barcode 029123 from Store
  const req2 = await request(app).post('/api/transactions').set(auth('emp2')).send({
    isSimplified: true,
    dueDate: '2026-12-25',
    customerName: 'New Customer Corp',
    purpose: 'Testing',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(req2.status, 201);
  const txn2 = req2.body.transaction;
  await request(app).put(`/api/transactions/${txn2._id}/approve`).set(auth('tl1')).send({ remarks: 'OK' });
  await request(app).put(`/api/transactions/${txn2._id}/approve`).set(auth('mgt1')).send({ remarks: 'OK' });

  const disp2 = await request(app)
    .post(`/api/transactions/${txn2._id}/store-dispatch`)
    .set(auth('storeTL'))
    .send({
      dispatchMethod: 'direct',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', barcodes: [reusedCode] }],
    });
  assert.equal(disp2.status, 200);

  const rec2 = await request(app)
    .patch(`/api/transactions/${txn2._id}/receive`)
    .set(auth('emp2'))
    .send({
      receiverGeo: { lat: 18.5, lng: 73.8, address: 'Site B' },
      materialCondition: 'good',
      remarks: 'Received by emp2',
      photo: 'https://cdn.test/emp2-rec.jpg',
    });
  assert.equal(rec2.status, 200);

  // 3. Employee 2 views barcode 029123 -> must be freshly Active, NO old returns/closeRequests/old customerName
  const emp2View = await request(app).get(`/api/barcodes/${reusedCode}`).set(auth('emp2'));
  assert.equal(emp2View.status, 200);
  assert.equal(emp2View.body.barcode.status, 'Active');
  assert.equal(emp2View.body.barcode.transactionId, txn2.transactionId);
  assert.equal(emp2View.body.barcode.customerName, 'New Customer Corp');
  assert.equal(emp2View.body.barcode.purpose, 'Testing');
  assert.equal(emp2View.body.barcode.returnCondition, '');
  assert.equal(emp2View.body.returns.length, 0, 'New employee must not see previous employee completed return');
  assert.equal(emp2View.body.closeRequests.length, 0);
  assert.ok(
    !emp2View.body.barcode.history.some((h) => String(h.action || '').toLowerCase().includes('returned to store')),
    'New employee history must start fresh from current Store dispatch'
  );

  // 4. Company/Super Admin still sees full multi-transaction audit history including previous return
  const adminView = await request(app).get(`/api/barcodes/${reusedCode}`).set(auth('admin'));
  assert.equal(adminView.status, 200);
  assert.equal(adminView.body.barcode.status, 'Active');
  assert.equal(adminView.body.returns.length, 1, 'Admin audit view must preserve historical return record');
  assert.ok(
    adminView.body.barcode.history.some((h) => String(h.action || '').toLowerCase().includes('returned to store')),
    'Admin audit view must preserve full cross-transaction barcode history'
  );
});

test('G29: Strict stage-based backend visibility — Management/Store blocked before their stage, cross-dept transfer hidden from recipient until Mgt approves, close-requests isolated', async () => {
  mockTallyState.reset();

  // 1. Employee submits a Material Request (status: submitted, teamLead: tl1, managementApprover: mgt1)
  const reqRes = await request(app).post('/api/transactions').set(auth('emp1')).send({
    isSimplified: true,
    dueDate: '2026-12-26',
    teamLeadId: users.tl1._id.toString(),
    managementApproverId: users.mgt1._id.toString(),
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(reqRes.status, 201);
  const txnId = reqRes.body.transaction._id;

  // Before TL approves: Management & Store TL MUST NOT see it in list OR direct detail
  const mgtListSub = await request(app).get('/api/transactions').set(auth('mgt1'));
  assert.equal(mgtListSub.status, 200);
  assert.ok(!mgtListSub.body.data.some((t) => String(t._id) === String(txnId)), 'Management must not see submitted txn in list before TL approves');

  const mgtDetailSub = await request(app).get(`/api/transactions/${txnId}`).set(auth('mgt1'));
  assert.equal(mgtDetailSub.status, 403, 'Management must not access submitted txn detail before TL approves');

  const storeListSub = await request(app).get('/api/transactions').set(auth('storeTL'));
  assert.equal(storeListSub.status, 200);
  assert.ok(!storeListSub.body.data.some((t) => String(t._id) === String(txnId)), 'Store TL must not see submitted txn in list before Mgt approves');

  const storeDetailSub = await request(app).get(`/api/transactions/${txnId}`).set(auth('storeTL'));
  assert.equal(storeDetailSub.status, 403, 'Store TL must not access submitted txn detail before Mgt approves');

  // Assigned TL CAN see and approve it
  const tlListSub = await request(app).get('/api/transactions').set(auth('tl1'));
  assert.ok(tlListSub.body.data.some((t) => String(t._id) === String(txnId)), 'Assigned TL must see submitted txn');
  const tlApp = await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('tl1')).send({ remarks: 'TL OK' });
  assert.equal(tlApp.status, 200);

  // After TL approves (tl_approved): Management CAN see it, Store TL STILL MUST NOT see it
  const mgtDetailTl = await request(app).get(`/api/transactions/${txnId}`).set(auth('mgt1'));
  assert.equal(mgtDetailTl.status, 200, 'Assigned Management must access tl_approved txn detail');

  const storeListTl = await request(app).get('/api/transactions').set(auth('storeTL'));
  assert.ok(!storeListTl.body.data.some((t) => String(t._id) === String(txnId)), 'Store TL must not see tl_approved txn before Mgt approves');

  const storeDetailTl = await request(app).get(`/api/transactions/${txnId}`).set(auth('storeTL'));
  assert.equal(storeDetailTl.status, 403, 'Store TL must not access tl_approved txn detail before Mgt approves');

  // After Management approves (mgt_approved): Store TL CAN see it
  const mgtApp = await request(app).put(`/api/transactions/${txnId}/approve`).set(auth('mgt1')).send({ remarks: 'Mgt OK' });
  assert.equal(mgtApp.status, 200);

  const storeListMgt = await request(app).get('/api/transactions').set(auth('storeTL'));
  assert.ok(storeListMgt.body.data.some((t) => String(t._id) === String(txnId)), 'Store TL must see mgt_approved txn');

  const storeDetailMgt = await request(app).get(`/api/transactions/${txnId}`).set(auth('storeTL'));
  assert.equal(storeDetailMgt.status, 200, 'Store TL must access mgt_approved txn detail');

  // 2. Dispatch & receive so emp1 holds an Active barcode for transfer & close visibility checks
  const visBc = '029988';
  const disp = await request(app).post(`/api/transactions/${txnId}/store-dispatch`).set(auth('storeTL')).send({
    dispatchMethod: 'direct',
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', barcodes: [visBc] }],
  });
  assert.equal(disp.status, 200);
  const rec = await request(app).patch(`/api/transactions/${txnId}/receive`).set(auth('emp1')).send({
    receiverGeo: { lat: 16.7, lng: 74.2, address: 'Site' },
    materialCondition: 'good',
    remarks: 'Received',
    photo: 'https://cdn.test/vis.jpg',
  });
  assert.equal(rec.status, 200);

  // Cross-department transfer (pending Mgt approval) -> hidden from recipient & unrelated employees
  const xfer = await request(app).post('/api/barcodes/transfer').set(auth('emp1')).send({
    barcode: visBc,
    toUserId: users.empOtherDept._id.toString(),
    requiresApproval: true,
    managementApprover: users.mgt1._id.toString(),
    remarks: 'Cross-dept test',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/x.jpg' }],
  });
  assert.equal(xfer.status, 200);
  const xferId = xfer.body.transfer._id;

  const recipPending = await request(app).get('/api/barcodes/pending/transfers').set(auth('empOtherDept'));
  assert.equal(recipPending.status, 200);
  assert.ok(!recipPending.body.data.some((t) => String(t._id) === String(xferId)), 'Recipient must not see pending cross-dept transfer before Mgt approves');

  const mgtPendingXfer = await request(app).get('/api/barcodes/pending/transfers').set(auth('mgt1'));
  assert.ok(mgtPendingXfer.body.data.some((t) => String(t._id) === String(xferId)), 'Assigned Management must see pending cross-dept transfer');

  const emp2AllXfer = await request(app).get('/api/barcodes/list/transfers').set(auth('emp2'));
  assert.ok(!emp2AllXfer.body.data.some((t) => String(t._id) === String(xferId)), 'Unrelated employee must not see another employee transfer');

  // Reject transfer so barcode unlocks for DC FOC close visibility test
  const rejXfer = await request(app).post('/api/barcodes/handle-transfer').set(auth('mgt1')).send({
    transferId: xferId,
    action: 'reject',
    reason: 'Reset',
  });
  assert.equal(rejXfer.status, 200);

  const focReq = await request(app).post('/api/barcodes/close-request').set(auth('emp1')).send({
    barcode: visBc,
    documentType: 'DC FOC',
    customerName: 'Valid Customer Ltd',
    managementApprover: users.mgt1._id.toString(),
    remarks: 'FOC visibility test',
    gps: { lat: 16.7, lng: 74.2 },
    photos: [{ url: 'https://cdn.test/foc.jpg' }],
  });
  assert.equal(focReq.status, 200);
  const focId = (focReq.body.data || focReq.body.closeRequest)._id;

  const tlCloseList = await request(app).get('/api/barcodes/list/close-requests').set(auth('tl1'));
  assert.ok(!tlCloseList.body.data.some((c) => String(c._id) === String(focId)), 'TL must not see pending DC FOC close request');

  const storeCloseList = await request(app).get('/api/barcodes/list/close-requests').set(auth('storeTL'));
  assert.ok(!storeCloseList.body.data.some((c) => String(c._id) === String(focId)), 'Store TL must not see DC FOC close request before Mgt+Accounts approve');
});
