/**
 * Real-World Business Scenario E2E Test:
 * "Imran Sir builds 1 PIJ Printer for Prince Pipe Hyderabad"
 *
 * Flow tested end-to-end against real Express routes, controllers, MongoDB (in-memory),
 * and a local Mock Tally Prime HTTP server:
 *   1. Sanket Karande requests 1 Stainless Steel + 1 Random Material from Store (RDC #1)
 *      -> TL -> MG -> Store Dispatch + Final Checklist -> Sanket confirms receipt.
 *   2. Sanket fabricates 2 parts from those raw materials:
 *      -> Merges Stainless Steel + Random Material into Fabrication Lot -> Splits into
 *         1 Printer Stand + 1 Printer Body (Phase 1 Tally + Phase 2 Barcode Scan).
 *   3. Sanket transfers 1 Printer Stand + 1 Printer Body to Imran Sir (MG approval -> Imran accepts).
 *   4. Devraj Pawar requests 1 UXIO Board + 1 Negative Pressure Monitor from Store (RDC #2)
 *      -> TL -> MG -> Store Dispatch + Final Checklist -> Devraj confirms receipt.
 *   5. Devraj transfers 1 UXIO Board + 1 Negative Pressure Monitor to Imran Sir (MG approval -> Imran accepts).
 *   6. Imran Sir requests 6 materials for Prince Pipe Hyderabad from Store (RDC #3):
 *      1 C2, 1 HIB, 1 Print Head, 1 Liter Red Ink, 1 Liter Black Ink, 1 Liter Makeup
 *      -> TL -> MG -> Store Dispatch + Final Checklist -> Imran confirms receipt.
 *   7. Imran Sir merges ALL 10 active barcodes (6 own + 2 from Sanket + 2 from Devraj)
 *      into 1 new PIJ Printer master barcode (Phase 1 Tally + Phase 2 Barcode Scan).
 *   8. Imran Sir converts that 1 PIJ Printer barcode into an Invoice for Prince Pipe Hyderabad
 *      (MG -> Accounts Admin with Invoice # + PDF -> Store TL).
 *   9. Final Check: Verify all 10 component barcodes are Merged, PIJ Printer barcode is Closed,
 *      and ALL 3 RDCs (Sanket RDC #1, Devraj RDC #2, Imran RDC #3) are Closed.
 *
 * Run (from backend/):
 *   node --test modules/material/tests/pijPrinterScenario.e2e.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-pij-scenario-secret';

const Company = require('../../../models/Company');
const Customer = require('../../../models/Customer');
const Department = require('../../../models/Department');
const User = require('../../../models/User');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const TallyConfiguration = require('../../../models/TallyConfiguration');
const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');
const Transfer = require('../models/Transfer');
const SplitRequest = require('../models/SplitRequest');
const MergeRequest = require('../models/MergeRequest');
const CloseRequest = require('../models/CloseRequest');
const { protect } = require('../../../middleware/auth');
const { tenantContext, sanitizeTenantPayload } = require('../../../middleware/tenantMiddleware');
const materialRoutes = require('../routes');
const tallyConfigService = require('../services/tallyConfig.service');

let mongod;
let app;
let mockTallyServer;
let mockTallyPort;
let tallyVoucherCounter = 1;
const capturedTallyPosts = [];
const ctx = {};

function signToken(user) {
  return jwt.sign(
    { id: String(user._id), tokenVersion: user.tokenVersion || 0 },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

const apiGet = (url, user) => request(app).get(url).set('Authorization', `Bearer ${signToken(user)}`);
const apiPost = (url, user, body) => request(app).post(url).set('Authorization', `Bearer ${signToken(user)}`).send(body);
const apiPut = (url, user, body = {}) => request(app).put(url).set('Authorization', `Bearer ${signToken(user)}`).send(body);
const apiPatch = (url, user, body = {}) => request(app).patch(url).set('Authorization', `Bearer ${signToken(user)}`).send(body);

function startMockTallyServer() {
  return new Promise((resolve) => {
    mockTallyServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        if (body.includes('<ID>ActiveCompanies</ID>')) {
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end('<ENVELOPE><BODY><DATA><COLLECTION><COMPANY NAME="Trucode PIJ Test Tally"><NAME>Trucode PIJ Test Tally</NAME></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>');
          return;
        }
        if (body.includes('<REPORTNAME>List of Accounts</REPORTNAME>') || (body.includes('<TYPE>Collection</TYPE>') && !body.includes('<VOUCHER'))) {
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>
            <GODOWN NAME="GOKUL SHIRGAON"><NAME>GOKUL SHIRGAON</NAME></GODOWN>
            <GODOWN NAME="Main Store"><NAME>Main Store</NAME></GODOWN>
            <GODOWN NAME="Imran Sir"><NAME>Imran Sir</NAME></GODOWN>
            <GODOWN NAME="Sanket Karande"><NAME>Sanket Karande</NAME></GODOWN>
            <GODOWN NAME="Devraj Pawar"><NAME>Devraj Pawar</NAME></GODOWN>
            <LEDGER NAME="Prince Pipe Hyderabad"><NAME>Prince Pipe Hyderabad</NAME></LEDGER>
          </COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }
        const vNo = `TC/PIJ/${String(tallyVoucherCounter++).padStart(3, '0')}`;
        capturedTallyPosts.push({ vNo, xml: body });
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        res.end(`<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>1</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS><VCHNUMBER>${vNo}</VCHNUMBER><LASTVCHID>${90000 + tallyVoucherCounter}</LASTVCHID></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
      });
    });
    mockTallyServer.listen(0, '127.0.0.1', () => {
      mockTallyPort = mockTallyServer.address().port;
      resolve();
    });
  });
}

async function createAndDeliverRDC({ requester, customerName, materialsWithBarcodes }) {
  // 1. Create Material Request
  const createRes = await apiPost('/api/material/transactions', requester, {
    isSimplified: true,
    purpose: 'Demo',
    customerName: customerName || 'Internal Fabrication',
    department: requester.department,
    teamLeadId: String(ctx.teamLead._id),
    managementApproverId: String(ctx.mgApprover._id),
    dueDate: new Date(Date.now() + 7 * 86400000).toISOString(),
    remarks: `PIJ Scenario request by ${requester.name}`,
    materials: materialsWithBarcodes.map((m) => ({
      name: m.name,
      quantity: 1,
      unit: m.unit || 'Nos',
      price: m.price || 1000,
      units: [{ customerName: customerName || 'Internal Fabrication' }],
    })),
  });
  assert.ok([200, 201].includes(createRes.status), `Create RDC failed: ${JSON.stringify(createRes.body)}`);
  const txn = createRes.body.transaction || createRes.body.data || createRes.body;

  // 2. TL Approves -> MG Approves
  const tlRes = await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.teamLead, { remarks: 'TL OK' });
  assert.equal(tlRes.status, 200, `TL approve failed: ${JSON.stringify(tlRes.body)}`);

  const mgRes = await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.mgApprover, { remarks: 'MG OK' });
  assert.equal(mgRes.status, 200, `MG approve failed: ${JSON.stringify(mgRes.body)}`);

  // 3. Store TL escalates -> Store Staff submits barcodes (direct dispatch) -> Store TL approves Final Checklist
  const escRes = await apiPost('/api/material/store-tasks/escalate', ctx.storeTL, {
    transactionId: String(txn._id),
    assignedTo: String(ctx.storeStaff._id),
    taskType: 'DISPATCH',
  });
  assert.equal(escRes.status, 200, `Store escalate failed: ${JSON.stringify(escRes.body)}`);
  const task = escRes.body.data || escRes.body.task || escRes.body;

  const submitRes = await apiPost(`/api/material/store-tasks/${task._id}/submit`, ctx.storeStaff, {
    checklistData: {
      receiver: String(requester._id),
      dispatchMethod: 'direct',
      materials: materialsWithBarcodes.map((m) => ({
        name: m.name,
        quantity: 1,
        unit: m.unit || 'Nos',
        price: m.price || 1000,
        units: [{ customerName: customerName || 'Internal Fabrication' }],
        barcodes: [{ barcode: m.barcode, customerName: customerName || 'Internal Fabrication' }],
      })),
    },
  });
  assert.equal(submitRes.status, 200, `Store submit failed: ${JSON.stringify(submitRes.body)}`);

  const finalRes = await apiPost(`/api/material/store-tasks/${task._id}/approve`, ctx.storeTL, { remarks: 'Dispatched OK' });
  assert.equal(finalRes.status, 200, `Final checklist failed: ${JSON.stringify(finalRes.body)}`);

  // 4. Requester confirms receipt -> status becomes 'active' and barcodes become Active
  const recRes = await apiPatch(`/api/material/transactions/${txn._id}/receive`, requester, {
    remarks: 'Received all materials OK',
    receiverGeo: { lat: 16.705, lng: 74.243, address: 'Kolhapur Plant' },
    materialCondition: 'Good',
    photo: 'https://res.cloudinary.com/demo/pij-receipt.jpg',
  });
  assert.equal(recRes.status, 200, `Confirm receipt failed: ${JSON.stringify(recRes.body)}`);

  return Transaction.findById(txn._id).lean();
}

async function transferBarcode({ fromUser, toUser, barcode, crossDept = true }) {
  const initRes = await apiPost('/api/material/barcodes/transfer', fromUser, {
    barcode,
    toUserId: String(toUser._id),
    requiresApproval: crossDept,
    ...(crossDept ? { managementApprover: String(ctx.mgApprover._id) } : {}),
    remarks: `Transfer ${barcode} from ${fromUser.name} to ${toUser.name} for PIJ Printer`,
  });
  assert.ok([200, 201].includes(initRes.status), `Init transfer ${barcode} failed: ${JSON.stringify(initRes.body)}`);
  const tr = initRes.body.data || initRes.body.transfer || initRes.body;

  if (crossDept) {
    const rmRes = await apiPost('/api/material/barcodes/handle-transfer', ctx.teamLead, {
      transferId: String(tr._id),
      action: 'accept',
      remarks: 'Reporting Manager approved for PIJ Printer',
    });
    assert.equal(rmRes.status, 200, `Reporting Manager transfer approve ${barcode} failed: ${JSON.stringify(rmRes.body)}`);
  }

  const accRes = await apiPost('/api/material/barcodes/handle-transfer', toUser, {
    transferId: String(tr._id),
    action: 'accept',
    remarks: 'Received for PIJ assembly',
  });
  assert.equal(accRes.status, 200, `Recipient accept ${barcode} failed: ${JSON.stringify(accRes.body)}`);
}

test.before(async () => {
  await startMockTallyServer();
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/material', protect, tenantContext, sanitizeTenantPayload, materialRoutes);

  ctx.company = await Company.create({
    name: 'Trucode Coding Systems (PIJ Scenario Test)',
    code: 'TC-PIJ-TEST',
    email: 'pij-test@trucode.test',
    isActive: true,
  });

  ctx.deptPIJ = await Department.create({ name: 'PIJ Assembly', prefix: 'PJ', companyId: ctx.company._id });
  ctx.deptFab = await Department.create({ name: 'Fabrication', prefix: 'FB', companyId: ctx.company._id });
  ctx.deptElec = await Department.create({ name: 'Electronics', prefix: 'EL', companyId: ctx.company._id });
  ctx.deptStore = await Department.create({ name: 'Store', prefix: 'ST', companyId: ctx.company._id });
  ctx.deptAccounts = await Department.create({ name: 'Accounts', prefix: 'AC', companyId: ctx.company._id });

  let mobSeq = 9000000001;
  const mkUser = (fields) => User.create({
    companyId: ctx.company._id,
    company: ctx.company._id,
    password: 'Password@123',
    mobile: String(mobSeq++),
    status: 'active',
    isActive: true,
    ...fields,
  });

  ctx.teamLead = await mkUser({ name: 'Team Lead', fullName: 'Team Lead', email: 'tl@pijtest.com', employeeIdCode: 'PIJ_TL', role: 'team_lead', roleCode: 'TCTL1', department: 'PIJ Assembly' });
  ctx.mgApprover = await mkUser({ name: 'Management Approver', fullName: 'Management Approver', email: 'mg@pijtest.com', employeeIdCode: 'PIJ_MG', role: 'admin', roleCode: 'TCMN1A', roleLevel: 1, designation: 'Management', department: 'PIJ Assembly' });
  ctx.storeTL = await mkUser({ name: 'Store TL', fullName: 'Store TL', email: 'storetl@pijtest.com', employeeIdCode: 'PIJ_STL', role: 'team_lead', roleCode: 'TCST7A', department: 'Store' });
  ctx.storeStaff = await mkUser({ name: 'Store Staff', fullName: 'Store Staff', email: 'storestaff@pijtest.com', employeeIdCode: 'PIJ_SST', role: 'employee', roleCode: 'TCST10A', roleLevel: 10, department: 'Store' });
  ctx.accountsAdmin = await mkUser({ name: 'Accounts Admin', fullName: 'Accounts Admin', email: 'accounts@pijtest.com', employeeIdCode: 'PIJ_ACC', role: 'accounts_admin', roleCode: 'ACCOUNTS_ADMIN', department: 'Accounts' });

  ctx.imran = await mkUser({ name: 'Imran Sir', fullName: 'Imran Sir', email: 'imran@pijtest.com', employeeIdCode: 'PIJ_IMRAN', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'PIJ Assembly', reportsTo: ctx.teamLead._id });
  ctx.sanket = await mkUser({ name: 'Sanket Karande', fullName: 'Sanket Karande', email: 'sanket@pijtest.com', employeeIdCode: 'PIJ_SANKET', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Fabrication', reportsTo: ctx.teamLead._id });
  ctx.devraj = await mkUser({ name: 'Devraj Pawar', fullName: 'Devraj Pawar', email: 'devraj@pijtest.com', employeeIdCode: 'PIJ_DEVRAJ', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Electronics', reportsTo: ctx.teamLead._id });

  await StoreConfiguration.create({
    companyId: ctx.company._id,
    department: ctx.deptStore._id,
    teamLead: ctx.storeTL._id,
    employees: [ctx.storeStaff._id],
    managementApprovers: [ctx.mgApprover._id],
    tallyUrl: `http://127.0.0.1:${mockTallyPort}`,
    tallyCompanyName: 'Trucode PIJ Test Tally',
    tallyGodownName: 'GOKUL SHIRGAON',
    tallyCgstLedgerName: 'CGST',
    tallySgstLedgerName: 'SGST',
    printerTypes: ['PIJ Printer', 'TIJ Printer', 'CIJ Printer'],
  });

  await TallyConfiguration.create({
    companyId: ctx.company._id,
    tallyUrl: `http://127.0.0.1:${mockTallyPort}`,
    companyName: 'Trucode PIJ Test Tally',
    tallyGodownName: 'GOKUL SHIRGAON',
    tallyCgstLedgerName: 'CGST',
    tallySgstLedgerName: 'SGST',
  });

  await Customer.create({
    companyId: ctx.company._id,
    customerCode: 'CUST-PPH-001',
    customerName: 'Prince Pipe Hyderabad',
    email: 'procurement@princepipehyd.com',
    phone: '9876543210',
  });
  if (typeof tallyConfigService.invalidateTallyConfigCache === 'function') {
    tallyConfigService.invalidateTallyConfigCache(ctx.company._id);
  }
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
  if (mockTallyServer) await new Promise((r) => mockTallyServer.close(r));
});

test('Step 1 [Sanket RDC #1]: Sanket Karande requests 1 Stainless Steel + 1 Random Material from Store and receives both Active barcodes', async () => {
  ctx.rdcSanket = await createAndDeliverRDC({
    requester: ctx.sanket,
    customerName: 'Prince Pipe Hyderabad',
    materialsWithBarcodes: [
      { name: 'Stainless Steel', barcode: '100001', unit: 'Nos', price: 2500 },
      { name: 'Random Fabrication Material', barcode: '100002', unit: 'Nos', price: 1500 },
    ],
  });

  assert.equal(ctx.rdcSanket.status, 'active');
  const bcs = await Barcode.find({ barcode: { $in: ['100001', '100002'] } }).lean();
  assert.equal(bcs.length, 2);
  assert.ok(bcs.every((b) => b.status === 'Active' && String(b.owner) === String(ctx.sanket._id)));
});

test('Step 2 [Sanket Fabrication]: Sanket merges raw materials (100001 + 100002) -> fabrication lot (100010) -> splits into 1 Printer Stand (100011) + 1 Printer Body (100012)', async () => {
  // 2a. Merge Stainless Steel + Random Material (same RDC #1) into 1 fabrication lot (100010)
  const mReq = await apiPost('/api/material/barcodes/merge-request', ctx.sanket, {
    mergeBarcodes: ['100001', '100002'],
    parentBarcodeMode: 'new',
    requestedMaterialName: 'Fabricated Printer Frame Lot',
    reason: 'Combine stainless steel & random hardware to fabricate stand and body',
  });
  assert.ok([200, 201].includes(mReq.status), `Sanket merge create failed: ${JSON.stringify(mReq.body)}`);
  const mergeDoc = mReq.body.data || mReq.body.mergeRequest || mReq.body;

  const mP1 = await apiPost(`/api/material/barcodes/merge-requests/${mergeDoc._id}/accept`, ctx.storeTL, { storeRemark: 'Tally OK' });
  assert.equal(mP1.status, 200, `Sanket merge P1 failed: ${JSON.stringify(mP1.body)}`);

  const mP2 = await apiPost('/api/material/barcodes/approve-merge', ctx.storeTL, {
    requestId: String(mergeDoc._id),
    action: 'approve',
    newBarcode: '100010',
    materialName: 'Fabricated Printer Frame Lot',
  });
  assert.equal(mP2.status, 200, `Sanket merge P2 failed: ${JSON.stringify(mP2.body)}`);

  // 2b. Split fabrication lot (100010) into 2 child items: Printer Stand (100011) + Printer Body (100012)
  const sReq = await apiPost('/api/material/barcodes/split-request', ctx.sanket, {
    barcode: '100010',
    reason: 'Fabricated into 1 Printer Stand and 1 Printer Body for Imran Sir',
    requestedMaterialName: 'Printer Stand + Printer Body',
    childItems: [
      { materialName: 'Printer Stand', quantity: 1, unit: 'Nos', price: 2000 },
      { materialName: 'Printer Body', quantity: 1, unit: 'Nos', price: 2000 },
    ],
  });
  assert.ok([200, 201].includes(sReq.status), `Sanket split create failed: ${JSON.stringify(sReq.body)}`);
  const splitDoc = sReq.body.data || sReq.body.splitRequest || sReq.body;

  const sP1 = await apiPost(`/api/material/barcodes/split-requests/${splitDoc._id}/accept`, ctx.storeTL, { storeRemark: 'Split P1 OK' });
  assert.equal(sP1.status, 200, `Sanket split P1 failed: ${JSON.stringify(sP1.body)}`);

  const sP2 = await apiPost('/api/material/barcodes/approve-split', ctx.storeTL, {
    requestId: String(splitDoc._id),
    action: 'approve',
    childItems: [
      { materialName: 'Printer Stand', barcode: '100011', quantity: 1, unit: 'Nos', price: 2000 },
      { materialName: 'Printer Body', barcode: '100012', quantity: 1, unit: 'Nos', price: 2000 },
    ],
  });
  assert.equal(sP2.status, 200, `Sanket split P2 failed: ${JSON.stringify(sP2.body)}`);

  const standBc = await Barcode.findOne({ barcode: '100011' }).lean();
  const bodyBc = await Barcode.findOne({ barcode: '100012' }).lean();
  assert.equal(standBc.status, 'Active');
  assert.equal(bodyBc.status, 'Active');
  assert.equal(standBc.materialName, 'Printer Stand');
  assert.equal(bodyBc.materialName, 'Printer Body');

  // 2c. Close consumed raw-material fabrication lot (100010) via DC Internal (since Split keeps parent lot Active for any leftover scrap)
  const closeRaw = await apiPost('/api/material/barcodes/close-request', ctx.sanket, {
    barcode: '100010',
    documentType: 'DC Internal',
    teamLead: String(ctx.teamLead._id),
    remarks: 'Raw steel & hardware fully consumed into Printer Stand + Printer Body',
  });
  assert.ok([200, 201].includes(closeRaw.status), `Close consumed raw lot 100010 failed: ${JSON.stringify(closeRaw.body)}`);
  const rawCr = closeRaw.body.data || closeRaw.body.closeRequest || closeRaw.body;
  assert.equal((await apiPost(`/api/material/barcodes/close-requests/${rawCr._id}/respond`, ctx.teamLead, { action: 'approve' })).status, 200);
  assert.equal((await apiPost(`/api/material/barcodes/close-requests/${rawCr._id}/respond`, ctx.storeTL, { action: 'approve' })).status, 200);
});

test('Step 3 [Sanket -> Imran Transfer]: Sanket transfers Printer Stand (100011) & Printer Body (100012) to Imran Sir', async () => {
  await transferBarcode({ fromUser: ctx.sanket, toUser: ctx.imran, barcode: '100011', crossDept: true });
  await transferBarcode({ fromUser: ctx.sanket, toUser: ctx.imran, barcode: '100012', crossDept: true });

  const bcs = await Barcode.find({ barcode: { $in: ['100011', '100012'] } }).lean();
  assert.ok(bcs.every((b) => b.status === 'Active' && String(b.owner) === String(ctx.imran._id)));
});

test('Step 4 [Devraj RDC #2]: Devraj Pawar requests 1 UXIO Board (200001) + 1 Negative Pressure Monitor (200002) from Store', async () => {
  ctx.rdcDevraj = await createAndDeliverRDC({
    requester: ctx.devraj,
    customerName: 'Prince Pipe Hyderabad',
    materialsWithBarcodes: [
      { name: 'UXIO Board', barcode: '200001', unit: 'Nos', price: 8000 },
      { name: 'Negative Pressure Monitor', barcode: '200002', unit: 'Nos', price: 6500 },
    ],
  });

  assert.equal(ctx.rdcDevraj.status, 'active');
  const bcs = await Barcode.find({ barcode: { $in: ['200001', '200002'] } }).lean();
  assert.ok(bcs.every((b) => b.status === 'Active' && String(b.owner) === String(ctx.devraj._id)));
});

test('Step 5 [Devraj -> Imran Transfer]: Devraj transfers UXIO Board (200001) & Negative Pressure Monitor (200002) to Imran Sir', async () => {
  await transferBarcode({ fromUser: ctx.devraj, toUser: ctx.imran, barcode: '200001', crossDept: true });
  await transferBarcode({ fromUser: ctx.devraj, toUser: ctx.imran, barcode: '200002', crossDept: true });

  const bcs = await Barcode.find({ barcode: { $in: ['200001', '200002'] } }).lean();
  assert.ok(bcs.every((b) => b.status === 'Active' && String(b.owner) === String(ctx.imran._id)));
});

test('Step 6 [Imran RDC #3]: Imran Sir requests 6 materials for Prince Pipe Hyderabad (C2, HIB, Print Head, Red Ink, Black Ink, Makeup)', async () => {
  ctx.rdcImran = await createAndDeliverRDC({
    requester: ctx.imran,
    customerName: 'Prince Pipe Hyderabad',
    materialsWithBarcodes: [
      { name: 'C2', barcode: '300001', unit: 'Nos', price: 12000 },
      { name: 'HIB', barcode: '300002', unit: 'Nos', price: 9000 },
      { name: 'Print Head', barcode: '300003', unit: 'Nos', price: 25000 },
      { name: '1 Liter Red Ink', barcode: '300004', unit: 'Ltr', price: 3200 },
      { name: '1 Liter Black Ink', barcode: '300005', unit: 'Ltr', price: 3000 },
      { name: '1 Liter Makeup', barcode: '300006', unit: 'Ltr', price: 1800 },
    ],
  });

  assert.equal(ctx.rdcImran.status, 'active');

  // Verify Imran Sir now holds ALL 10 Active barcodes across all 3 RDCs!
  const myActiveRes = await apiGet('/api/material/barcodes/my-active', ctx.imran);
  assert.equal(myActiveRes.status, 200);
  const myActive = myActiveRes.body.data || myActiveRes.body.barcodes || myActiveRes.body;
  const held = new Set(myActive.map((b) => b.barcode));
  const expectedAll10 = ['100011', '100012', '200001', '200002', '300001', '300002', '300003', '300004', '300005', '300006'];
  for (const code of expectedAll10) {
    assert.ok(held.has(code), `Imran Sir missing active barcode ${code}`);
  }
  assert.equal(myActive.length, 10, `Expected Imran Sir to hold exactly 10 active barcodes, got ${myActive.length}`);
});

test('Step 7 [Imran Cross-RDC Merge -> 1 PIJ Printer]: Imran Sir merges ALL 10 barcodes (from Sanket RDC #1, Devraj RDC #2, Imran RDC #3) into 1 PIJ Printer (900001)', async () => {
  const all10 = ['300001', '300002', '300003', '300004', '300005', '300006', '100011', '100012', '200001', '200002'];
  const mReq = await apiPost('/api/material/barcodes/merge-request', ctx.imran, {
    mergeBarcodes: all10,
    parentBarcodeMode: 'new',
    requestedMaterialName: 'PIJ Printer',
    targetTransactionId: ctx.rdcImran.transactionId,
    reason: 'Assemble complete PIJ Printer for Prince Pipe Hyderabad',
  });
  assert.ok([200, 201].includes(mReq.status), `Cross-RDC Merge Create FAILED (status ${mReq.status}): ${JSON.stringify(mReq.body)}`);
  const mergeDoc = mReq.body.data || mReq.body.mergeRequest || mReq.body;

  const p1 = await apiPost(`/api/material/barcodes/merge-requests/${mergeDoc._id}/accept`, ctx.storeTL, { storeRemark: 'PIJ Tally P1 OK' });
  assert.equal(p1.status, 200, `PIJ Merge P1 failed: ${JSON.stringify(p1.body)}`);

  const p2 = await apiPost('/api/material/barcodes/approve-merge', ctx.storeTL, {
    requestId: String(mergeDoc._id),
    action: 'approve',
    newBarcode: '900001',
    materialName: 'PIJ Printer',
    storeRemark: 'PIJ Printer assembled & stickered',
  });
  assert.equal(p2.status, 200, `PIJ Merge P2 failed: ${JSON.stringify(p2.body)}`);

  const masterBc = await Barcode.findOne({ barcode: '900001' }).lean();
  assert.ok(masterBc, 'PIJ Printer master barcode 900001 must exist');
  assert.equal(masterBc.status, 'Active');
  assert.equal(masterBc.materialName, 'PIJ Printer');
  assert.equal(masterBc.transactionId, ctx.rdcImran.transactionId, 'New PIJ Printer barcode must attach to Imran current RDC');
  assert.equal(String(masterBc.owner), String(ctx.imran._id));

  const compBcs = await Barcode.find({ barcode: { $in: all10 } }).lean();
  assert.ok(compBcs.every((b) => b.status === 'Merged'), 'All 10 component barcodes must be Merged');

  // Option 1 check: Sanket RDC #1 and Devraj RDC #2 auto-close immediately on merge; Imran RDC #3 stays active until Invoice
  const r1AfterMerge = await Transaction.findById(ctx.rdcSanket._id).lean();
  const r2AfterMerge = await Transaction.findById(ctx.rdcDevraj._id).lean();
  const r3AfterMerge = await Transaction.findById(ctx.rdcImran._id).lean();
  assert.equal(r1AfterMerge.status, 'closed', `Sanket RDC should auto-close after merge, got ${r1AfterMerge.status}`);
  assert.equal(r2AfterMerge.status, 'closed', `Devraj RDC should auto-close after merge, got ${r2AfterMerge.status}`);
  assert.equal(r3AfterMerge.status, 'active', `Imran RDC should stay active until Invoice, got ${r3AfterMerge.status}`);
});

test('Step 8 [Convert PIJ Printer to Invoice]: Imran Sir converts 900001 to Invoice for Prince Pipe Hyderabad (MG -> Accounts -> Store TL)', async () => {
  const cReq = await apiPost('/api/material/barcodes/close-request', ctx.imran, {
    barcode: '900001',
    documentType: 'Invoice',
    customerName: 'Prince Pipe Hyderabad',
    managementApprover: String(ctx.mgApprover._id),
    remarks: 'PIJ Printer dispatched & billed to Prince Pipe Hyderabad',
  });
  assert.ok([200, 201].includes(cReq.status), `Close Invoice create failed: ${JSON.stringify(cReq.body)}`);
  const cr = cReq.body.data || cReq.body.closeRequest || cReq.body;

  const s1 = await apiPost(`/api/material/barcodes/close-requests/${cr._id}/respond`, ctx.mgApprover, { action: 'approve', remarks: 'MG Approved' });
  assert.equal(s1.status, 200, `MG Invoice approve failed: ${JSON.stringify(s1.body)}`);

  const s2 = await apiPost(`/api/material/barcodes/close-requests/${cr._id}/respond`, ctx.accountsAdmin, {
    action: 'approve',
    invoiceNumber: 'INV-HYD-PIJ-2026-001',
    invoiceUrl: 'https://res.cloudinary.com/demo/inv-hyd-pij-001.pdf',
    invoiceFiles: [{ name: 'inv-hyd-pij-001.pdf', url: 'https://res.cloudinary.com/demo/inv-hyd-pij-001.pdf', type: 'application/pdf' }],
  });
  assert.equal(s2.status, 200, `Accounts Invoice approve failed: ${JSON.stringify(s2.body)}`);

  const s3 = await apiPost(`/api/material/barcodes/close-requests/${cr._id}/respond`, ctx.storeTL, { action: 'approve', storeRemark: 'Closed against invoice' });
  assert.equal(s3.status, 200, `Store TL Invoice approve failed: ${JSON.stringify(s3.body)}`);

  const masterBc = await Barcode.findOne({ barcode: '900001' }).lean();
  assert.equal(masterBc.status, 'Closed');
});

test('Step 9 [Final Audit - ALL 3 RDCs Closed]: Sanket RDC #1, Devraj RDC #2, and Imran RDC #3 must ALL be closed', async () => {
  const r1 = await Transaction.findById(ctx.rdcSanket._id).lean();
  const r2 = await Transaction.findById(ctx.rdcDevraj._id).lean();
  const r3 = await Transaction.findById(ctx.rdcImran._id).lean();

  console.log('\n=== FINAL PIJ PRINTER SCENARIO AUDIT ===');
  console.log(`RDC #1 (Sanket Karande - ${r1.transactionId}): status = ${r1.status}, activeItems = ${r1.activeItems}`);
  console.log(`RDC #2 (Devraj Pawar   - ${r2.transactionId}): status = ${r2.status}, activeItems = ${r2.activeItems}`);
  console.log(`RDC #3 (Imran Sir      - ${r3.transactionId}): status = ${r3.status}, activeItems = ${r3.activeItems}`);
  console.log(`Total Tally Vouchers Posted to Mock Tally: ${capturedTallyPosts.length}`);

  assert.equal(r1.status, 'closed', `Expected Sanket RDC (${r1.transactionId}) to be closed, got ${r1.status}`);
  assert.equal(r2.status, 'closed', `Expected Devraj RDC (${r2.transactionId}) to be closed, got ${r2.status}`);
  assert.equal(r3.status, 'closed', `Expected Imran RDC (${r3.transactionId}) to be closed, got ${r3.status}`);

  // Verify Barcode Timeline on both master PIJ Printer (900001) and merged child (100011) displays source RDC numbers
  const masterDetail = await apiGet('/api/material/barcodes/900001', ctx.storeTL);
  assert.equal(masterDetail.status, 200);
  const masterHist = (masterDetail.body.barcode?.history || []).map((h) => h.remarks || '').join(' | ');
  assert.match(masterHist, new RegExp(`100011 \\(${r1.transactionId}\\)`), `Master timeline missing Sanket RDC: ${masterHist}`);
  assert.match(masterHist, new RegExp(`200001 \\(${r2.transactionId}\\)`), `Master timeline missing Devraj RDC: ${masterHist}`);
  assert.match(masterHist, new RegExp(`300001 \\(${r3.transactionId}\\)`), `Master timeline missing Imran RDC: ${masterHist}`);

  const childDetail = await apiGet('/api/material/barcodes/100011', ctx.storeTL);
  assert.equal(childDetail.status, 200);
  const childHist = (childDetail.body.barcode?.history || []).map((h) => h.remarks || '').join(' | ');
  assert.match(childHist, new RegExp(r1.transactionId), `Child timeline missing source RDC: ${childHist}`);
  assert.match(childHist, new RegExp(r3.transactionId), `Child timeline missing target RDC: ${childHist}`);
});
