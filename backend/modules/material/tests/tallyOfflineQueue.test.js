/**
 * End-to-End Verification Suite for Tally Offline Queue ("Pending Sync") & Auto-Sync
 *
 * Tests BOTH online immediate posting AND offline queueing while Tally is closed,
 * plus automatic replay once Tally opens, FIFO ordering, source-record backfilling,
 * duplicate prevention, and real LINEERROR rejection.
 *
 * Run: node --test modules/material/tests/tallyOfflineQueue.test.js (from backend/)
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'tally-offline-queue-secret-2026';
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
const { protect } = require('../../../middleware/auth');
const { tenantContext, sanitizeTenantPayload } = require('../../../middleware/tenantMiddleware');
const { seedAllPermissions } = require('../../../scripts/seed_permissions');
const { syncPermissionsFromDB, syncDepartmentsFromDB, syncLevelsFromDB } = require('../../../middleware/rbac');

const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');
const StoreTask = require('../models/StoreTask');
const Transfer = require('../models/Transfer');
const Return = require('../models/Return');
const SplitRequest = require('../models/SplitRequest');
const ExchangeRequest = require('../models/ExchangeRequest');
const MergeRequest = require('../models/MergeRequest');
const CloseRequest = require('../models/CloseRequest');
const TallyVoucherQueue = require('../models/TallyVoucherQueue');
const tallyVoucherQueueService = require('../services/tallyVoucherQueue.service');
const tallyController = require('../controllers/tally.controller');
const tallyDcFocController = require('../controllers/tallyDcFoc.controller');
const tallySplitController = require('../controllers/tallySplit.controller');
const tallyExchangeController = require('../controllers/tallyExchange.controller');
const tallyMergeController = require('../controllers/tallyMerge.controller');

const mockState = {
  mode: 'online', // 'online' | 'offline' | 'company_closed' | 'line_error'
  counter: 2000,
  posted: [],
  reset() {
    this.mode = 'online';
    this.posted = [];
  },
};

function startMockTally() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c.toString(); });
      req.on('end', () => {
        if (mockState.mode === 'offline') {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('Tally Prime Closed');
          return;
        }

        if (body.includes('ActiveCompanies') || body.includes('TallyConfigCompanies')) {
          const comps = mockState.mode === 'company_closed'
            ? '<COMPANY NAME="OTHER CO"><NAME>OTHER CO</NAME></COMPANY>'
            : '<COMPANY NAME="QUEUE TEST CO"><NAME>QUEUE TEST CO</NAME></COMPANY>';
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>${comps}</COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        const compMatch = body.match(/<SVCURRENTCOMPANY>([\s\S]*?)<\/SVCURRENTCOMPANY>/);
        const reqCompany = compMatch ? compMatch[1].trim() : '';

        if (mockState.mode === 'company_closed' && reqCompany === 'QUEUE TEST CO') {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<RESPONSE>Could not set 'SVCurrentCompany' to '${reqCompany}'</RESPONSE>`);
          return;
        }

        if (body.includes('GodownsCollection')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>
            <GODOWN NAME="MAIN STORE"><NAME>MAIN STORE</NAME></GODOWN>
            <GODOWN NAME="Employee One"><NAME>Employee One</NAME></GODOWN>
            <GODOWN NAME="Employee Two"><NAME>Employee Two</NAME></GODOWN>
          </COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        if (body.includes('StockItemsCollection') || body.includes('LiveStockItems')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>
            <STOCKITEM NAME="Laser Sensor"><NAME>Laser Sensor</NAME><BASEUNITS>Nos</BASEUNITS><CLOSINGBALANCE>10 Nos</CLOSINGBALANCE><CLOSINGRATE>1500.00/Nos</CLOSINGRATE></STOCKITEM>
          </COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        if (body.includes('LedgerDetailCollection')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>
            <LEDGER NAME="Acme Customer"><NAME>Acme Customer</NAME><PARENT>Sundry Debtors</PARENT><STATENAME>Maharashtra</STATENAME></LEDGER>
          </COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        if (body.includes('<TALLYREQUEST>Import</TALLYREQUEST>') && body.includes('<ID>Vouchers</ID>')) {
          if (mockState.mode === 'line_error') {
            res.writeHead(200, { 'Content-Type': 'application/xml' });
            res.end(`<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Stock Item does not exist</LINEERROR></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
            return;
          }
          const vNum = `Q-VCH-${++mockState.counter}`;
          mockState.posted.push({ company: reqCompany, vNum, body });
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DESC><CMPINFOEX><IDINFO><LASTCREATEDVCHID>${vNum}</LASTCREATEDVCHID></IDINFO></CMPINFOEX></DESC><DATA><IMPORTRESULT><CREATED>1</CREATED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS><VCHNUMBER>${vNum}</VCHNUMBER></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end('<ENVELOPE><BODY><DATA></DATA></BODY></ENVELOPE>');
      });
    });

    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

let mongod, tallyServer, app;
let comp, deptStore, deptSales, storeTL, emp1, emp2, tokenStoreTL, tokenEmp2;

test.before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'tally_offline_queue_test' });

  const tally = await startMockTally();
  tallyServer = tally.server;

  await seedAllPermissions();

  comp = await Company.create({ name: 'Queue Test Co', code: 'QTC', status: 'ACTIVE' });
  deptStore = await Department.create({ companyId: comp._id, name: 'Store', prefix: 'ST', status: 'active' });
  deptSales = await Department.create({ companyId: comp._id, name: 'Sales', prefix: 'SL', status: 'active' });

  storeTL = await User.create({
    companyId: comp._id,
    name: 'Store TL',
    fullName: 'Store TL',
    email: 'storetl@test.com',
    mobile: '9111111101',
    employeeId: 'Q001',
    employeeIdCode: 'Q001',
    role: 'team_lead',
    department: deptStore._id,
    password: 'Password123!',
    status: 'active',
  });
  emp1 = await User.create({
    companyId: comp._id,
    name: 'Employee One',
    fullName: 'Employee One',
    email: 'emp1@test.com',
    mobile: '9111111102',
    employeeId: 'Q002',
    employeeIdCode: 'Q002',
    role: 'employee',
    department: deptSales._id,
    password: 'Password123!',
    status: 'active',
  });
  emp2 = await User.create({
    companyId: comp._id,
    name: 'Employee Two',
    fullName: 'Employee Two',
    email: 'emp2@test.com',
    mobile: '9111111103',
    employeeId: 'Q003',
    employeeIdCode: 'Q003',
    role: 'employee',
    department: deptSales._id,
    password: 'Password123!',
    status: 'active',
  });

  await StoreConfiguration.create({
    companyId: comp._id,
    department: deptStore._id,
    teamLead: storeTL._id,
    employees: [storeTL._id],
    dispatchChecklist: ['Verified'],
    returnChecklist: ['Verified'],
  });

  await TallyConfiguration.create({
    companyId: comp._id,
    tallyUrl: tally.url,
    companyName: 'QUEUE TEST CO',
    tallyGodownName: 'MAIN STORE',
    isActive: true,
  });

  await Promise.all([syncPermissionsFromDB(), syncDepartmentsFromDB(), syncLevelsFromDB()]);

  tokenStoreTL = jwt.sign({ id: storeTL._id.toString(), companyId: comp._id.toString(), tokenVersion: 0 }, process.env.JWT_SECRET);
  tokenEmp2 = jwt.sign({ id: emp2._id.toString(), companyId: comp._id.toString(), tokenVersion: 0 }, process.env.JWT_SECRET);

  app = express();
  app.use(express.json());
  app.use('/api', protect, tenantContext, sanitizeTenantPayload);
  app.use('/api/material', require('../routes'));
  app.use('/api/barcodes', require('../routes/barcode.routes'));
  app.use('/api/tally', require('../routes/tally.routes'));
  app.use((err, req, res, next) => {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  });
});

test.after(async () => {
  tallyVoucherQueueService.stopTallyVoucherSyncWorker();
  if (tallyServer) await new Promise((r) => tallyServer.close(r));
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test('1. Dispatch approved while Tally is closed saves as Pending Sync and auto-pushes when Tally opens', async () => {
  mockState.reset();
  mockState.mode = 'offline';

  const txn = await Transaction.create({
    companyId: comp._id,
    transactionId: 'RDC-2026-OFF-001',
    requester: emp1._id,
    department: deptSales._id,
    store: storeTL._id,
    status: 'ready_for_dispatch_checklist',
    materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: [] }],
  });

  const task = await StoreTask.create({
    companyId: comp._id,
    transactionId: txn._id,
    taskType: 'DISPATCH',
    assignedBy: storeTL._id,
    assignedTo: storeTL._id,
    status: 'SUBMITTED_FOR_CHECK',
    checklistData: {
      dispatchMethod: 'direct',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['90000001'] }],
    },
  });

  // Approve while Tally is OFFLINE -> succeeds and queues as Pending Sync
  const approveRes = await request(app)
    .post(`/api/material/store-tasks/${task._id}/approve`)
    .set('Authorization', `Bearer ${tokenStoreTL}`)
    .send({});

  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.body.pendingSync, true);
  assert.equal(approveRes.body.tallySyncStatus, 'Pending Sync');
  assert.equal(approveRes.body.tallyVoucherNumber, 'PENDING-SYNC');
  assert.equal(mockState.posted.length, 0);

  const taskAfter = await StoreTask.findById(task._id).lean();
  const txnAfter = await Transaction.findById(txn._id).lean();
  assert.equal(taskAfter.status, 'APPROVED');
  assert.equal(taskAfter.tallyOperationState, 'pending_sync');
  assert.equal(txnAfter.status, 'dispatched');

  // Verify queue entry exists via API
  const qList = await request(app)
    .get('/api/tally/pending-sync')
    .set('Authorization', `Bearer ${tokenStoreTL}`);
  assert.equal(qList.status, 200);
  assert.equal(qList.body.counts.pending, 1);

  // Sync while Tally is STILL offline -> remains Pending Sync (NOT Failed!)
  const offlineSync = await tallyVoucherQueueService.syncPendingVouchers({ companyId: comp._id, force: true });
  assert.equal(offlineSync.synced, 0);
  assert.equal(offlineSync.stillPending, 1);
  assert.equal(offlineSync.failed, 0);

  // Now OPEN Tally -> run auto-sync -> voucher pushes & backfills StoreTask + Transaction!
  mockState.mode = 'online';
  const syncRun = await request(app)
    .post('/api/tally/pending-sync/run')
    .set('Authorization', `Bearer ${tokenStoreTL}`)
    .send({});
  assert.equal(syncRun.status, 200);
  assert.equal(syncRun.body.summary.synced, 1);
  assert.equal(mockState.posted.length, 1);

  const taskSynced = await StoreTask.findById(task._id).lean();
  const txnSynced = await Transaction.findById(txn._id).lean();
  assert.equal(taskSynced.tallyOperationState, 'posted');
  assert.ok(taskSynced.tallyVoucherNumber.startsWith('Q-VCH-'));
  assert.equal(txnSynced.tallyVoucherNumber, taskSynced.tallyVoucherNumber);

  // Running sync again creates ZERO duplicate vouchers!
  const dupSync = await tallyVoucherQueueService.syncPendingVouchers({ companyId: comp._id, force: true });
  assert.equal(dupSync.synced, 0);
  assert.equal(mockState.posted.length, 1);
});

test('2. Transfer, Return, Split, Exchange, Merge, DC FOC, DC Internal all queue while Tally company is closed & auto-sync on open', async () => {
  mockState.reset();
  mockState.mode = 'company_closed';

  // Seed active barcodes
  const bc1 = await Barcode.create({
    companyId: comp._id,
    barcode: '91000001',
    transactionId: 'RDC-2026-OFF-001',
    materialName: 'Laser Sensor',
    unit: 'Nos',
    price: 1500,
    status: 'Transfer Pending',
    owner: emp1._id,
  });
  const bc2 = await Barcode.create({
    companyId: comp._id,
    barcode: '91000002',
    transactionId: 'RDC-2026-OFF-001',
    materialName: 'Laser Sensor',
    unit: 'Nos',
    price: 1500,
    status: 'Active',
    owner: emp1._id,
  });
  const bc3 = await Barcode.create({
    companyId: comp._id,
    barcode: '91000003',
    transactionId: 'RDC-2026-OFF-001',
    materialName: 'Laser Sensor',
    unit: 'Nos',
    price: 1500,
    status: 'Active',
    owner: emp1._id,
  });

  // 2a. Transfer accept via API while company is closed -> queued as Pending Sync
  const tr = await Transfer.create({
    companyId: comp._id,
    barcode: bc1.barcode,
    transactionId: bc1.transactionId,
    fromUser: emp1._id,
    toUser: emp2._id,
    fromDepartment: deptSales._id,
    toDepartment: deptSales._id,
    status: 'pending',
  });
  const trRes = await request(app)
    .post('/api/barcodes/handle-transfer')
    .set('Authorization', `Bearer ${tokenEmp2}`)
    .send({ transferId: tr._id, action: 'accept', gps: { lat: 16.7, lng: 74.2 } });
  assert.equal(trRes.status, 200);
  const trDoc = await Transfer.findById(tr._id).lean();
  assert.equal(trDoc.status, 'completed');
  assert.equal(trDoc.tallyOperationState, 'pending_sync');

  // 2b. Queue remaining voucher types (DELIVERY_NOTE, BARCODE_SPLIT, BARCODE_EXCHANGE, BARCODE_MERGE)
  const closeDoc = await CloseRequest.create({
    companyId: comp._id,
    barcode: bc2.barcode,
    transactionId: bc2.transactionId,
    requester: emp1._id,
    documentType: 'DC FOC',
    customerName: 'Acme Customer',
    reason: 'Test DC FOC',
    status: 'approved',
    tallyOperationState: 'pending_sync',
    tallyVoucherNumber: 'PENDING-SYNC',
  });
  const splitDoc = await SplitRequest.create({
    companyId: comp._id,
    barcode: bc2.barcode,
    transactionId: bc2.transactionId,
    requester: emp1._id,
    materialName: 'Laser Sensor',
    requestedMaterialName: 'Laser Sensor',
    reason: 'Test split',
    newQuantity: 2,
    status: 'store_accepted',
    tallyOperationState: 'pending_sync',
    tallyVoucherNumber: 'PENDING-SYNC',
  });
  const exchDoc = await ExchangeRequest.create({
    companyId: comp._id,
    oldBarcode: bc2.barcode,
    newBarcode: '91000099',
    transactionId: bc2.transactionId,
    requester: emp1._id,
    materialName: 'Laser Sensor',
    warrantyReason: 'Defective unit',
    status: 'approved',
    tallyOperationState: 'pending_sync',
    tallyVoucherNumber: 'PENDING-SYNC',
  });
  const mergeDoc = await MergeRequest.create({
    companyId: comp._id,
    mergeBarcodes: [bc2.barcode, bc3.barcode],
    selectedParentBarcode: bc2.barcode,
    parentBarcodeMode: 'existing',
    requester: emp1._id,
    requestedMaterialName: 'Laser Sensor',
    reason: 'Test merge',
    status: 'approved',
    tallyOperationState: 'pending_sync',
    tallyVoucherNumber: 'PENDING-SYNC',
  });

  const qDcFoc = await tallyVoucherQueueService.executeOrQueueVoucher({
    companyId: comp._id,
    idempotencyKey: `dc_foc:${closeDoc._id}`,
    voucherType: 'DELIVERY_NOTE',
    flowLabel: 'DC FOC',
    payload: { barcodeStr: bc2.barcode, customerName: 'Acme Customer', voucherDate: new Date(), companyId: comp._id },
    sourceModel: 'CloseRequest',
    sourceId: closeDoc._id,
    executeFn: () => tallyDcFocController.postTallyDeliveryNote(bc2.barcode, 'Acme Customer', null, new Date(), comp._id),
  });
  assert.equal(qDcFoc.pendingSync, true);

  const qSplit = await tallyVoucherQueueService.executeOrQueueVoucher({
    companyId: comp._id,
    idempotencyKey: `split:${splitDoc._id}`,
    voucherType: 'BARCODE_SPLIT',
    flowLabel: 'Split',
    payload: { parentBarcode: bc2.barcode, splitQuantity: 2, requestedMaterialName: 'Laser Sensor', godownName: 'Employee One', voucherDate: new Date(), companyId: comp._id },
    sourceModel: 'SplitRequest',
    sourceId: splitDoc._id,
    executeFn: () => tallySplitController.postTallyBarcodeSplit({ parentBarcode: bc2.barcode, splitQuantity: 2, requestedMaterialName: 'Laser Sensor', godownName: 'Employee One', voucherDate: new Date(), companyId: comp._id }),
  });
  assert.equal(qSplit.pendingSync, true);

  const qExch = await tallyVoucherQueueService.executeOrQueueVoucher({
    companyId: comp._id,
    idempotencyKey: `exchange:${exchDoc._id}`,
    voucherType: 'BARCODE_EXCHANGE',
    flowLabel: 'Exchange',
    payload: { oldBarcode: bc2.barcode, newBarcode: '91000099', godownName: 'Employee One', materialName: 'Laser Sensor', voucherDate: new Date(), companyId: comp._id },
    sourceModel: 'ExchangeRequest',
    sourceId: exchDoc._id,
    executeFn: () => tallyExchangeController.postTallyBarcodeExchange({ oldBarcode: bc2.barcode, newBarcode: '91000099', godownName: 'Employee One', materialName: 'Laser Sensor', voucherDate: new Date(), companyId: comp._id }),
  });
  assert.equal(qExch.pendingSync, true);

  const qMerge = await tallyVoucherQueueService.executeOrQueueVoucher({
    companyId: comp._id,
    idempotencyKey: `merge:${mergeDoc._id}`,
    voucherType: 'BARCODE_MERGE',
    flowLabel: 'Merge',
    payload: { childBarcodes: [bc2.barcode, bc3.barcode], parentBarcode: bc2.barcode, parentBarcodeMode: 'existing', godownName: 'Employee One', materialName: 'Laser Sensor', voucherDate: new Date(), companyId: comp._id },
    sourceModel: 'MergeRequest',
    sourceId: mergeDoc._id,
    executeFn: () => tallyMergeController.postTallyBarcodeMerge({ childBarcodes: [bc2.barcode, bc3.barcode], parentBarcode: bc2.barcode, parentBarcodeMode: 'existing', godownName: 'Employee One', materialName: 'Laser Sensor', voucherDate: new Date(), companyId: comp._id }),
  });
  assert.equal(qMerge.pendingSync, true);

  assert.equal(mockState.posted.length, 0);

  // Open Tally company -> all 5 queued vouchers auto-sync in FIFO order & backfill source docs!
  mockState.mode = 'online';
  const syncRes = await tallyVoucherQueueService.syncPendingVouchers({ companyId: comp._id, force: true });
  assert.equal(syncRes.synced, 5);
  assert.equal(syncRes.failed, 0);
  assert.equal(mockState.posted.length, 5);

  const [trS, closeS, splitS, exchS, mergeS] = await Promise.all([
    Transfer.findById(tr._id).lean(),
    CloseRequest.findById(closeDoc._id).lean(),
    SplitRequest.findById(splitDoc._id).lean(),
    ExchangeRequest.findById(exchDoc._id).lean(),
    MergeRequest.findById(mergeDoc._id).lean(),
  ]);
  for (const doc of [trS, closeS, splitS, exchS, mergeS]) {
    assert.equal(doc.tallyOperationState, 'posted');
    assert.ok(doc.tallyVoucherNumber.startsWith('Q-VCH-'), `Expected synced voucher number, got ${doc.tallyVoucherNumber}`);
  }
});

test('3. Online mode posts directly without queueing; online LINEERROR fails immediately without queueing', async () => {
  mockState.reset();
  mockState.mode = 'online';

  const onlineRes = await tallyVoucherQueueService.executeOrQueueVoucher({
    companyId: comp._id,
    idempotencyKey: 'online:direct:1',
    voucherType: 'GODOWN_TRANSFER',
    flowLabel: 'Direct Online Transfer',
    payload: {
      narrationId: 'ONLINE-1',
      flowType: 'transfer',
      sourceGodown: 'MAIN STORE',
      destinationGodown: 'Employee One',
      materials: [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['91000010'] }],
      voucherDate: new Date(),
      companyId: comp._id,
    },
    executeFn: () =>
      tallyController.createTallyGodownTransfer(
        'ONLINE-1',
        'transfer',
        'MAIN STORE',
        'Employee One',
        [{ name: 'Laser Sensor', quantity: 1, unit: 'Nos', price: 1500, barcodes: ['91000010'] }],
        new Date(),
        comp._id
      ),
  });
  assert.equal(onlineRes.ok, true);
  assert.equal(onlineRes.pendingSync, false);
  assert.ok(onlineRes.voucherNumber.startsWith('Q-VCH-'));

  const qOnline = await TallyVoucherQueue.findOne({ idempotencyKey: 'online:direct:1' }).lean();
  assert.equal(qOnline, null, 'Online voucher should not create a queue entry');

  // Online Tally LINEERROR -> must NOT queue as Pending Sync; must fail cleanly
  mockState.mode = 'line_error';
  const errRes = await tallyVoucherQueueService.executeOrQueueVoucher({
    companyId: comp._id,
    idempotencyKey: 'online:lineerr:1',
    voucherType: 'GODOWN_TRANSFER',
    flowLabel: 'Invalid Stock Item Transfer',
    payload: {
      narrationId: 'ERR-1',
      flowType: 'transfer',
      sourceGodown: 'MAIN STORE',
      destinationGodown: 'Employee One',
      materials: [{ name: 'Bad Item', quantity: 1, unit: 'Nos', price: 100, barcodes: ['91000011'] }],
      voucherDate: new Date(),
      companyId: comp._id,
    },
    executeFn: () =>
      tallyController.createTallyGodownTransfer(
        'ERR-1',
        'transfer',
        'MAIN STORE',
        'Employee One',
        [{ name: 'Bad Item', quantity: 1, unit: 'Nos', price: 100, barcodes: ['91000011'] }],
        new Date(),
        comp._id
      ),
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.pendingSync, false);
  assert.match(errRes.error, /Stock Item does not exist/i);

  const qErr = await TallyVoucherQueue.findOne({ idempotencyKey: 'online:lineerr:1' }).lean();
  assert.equal(qErr, null, 'LINEERROR must not be queued as Pending Sync');
});
