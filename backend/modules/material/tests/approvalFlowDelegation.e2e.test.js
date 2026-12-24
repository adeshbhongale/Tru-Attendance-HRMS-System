/**
 * E2E Test Suite: New Material Movement Approval Flow
 *  1. Separate Material Request MG pool vs DC FOC/Invoice MG pool in StoreConfiguration
 *  2. Per-Management Optional/Alternate User + Default Management Approver fallback
 *  3. Hierarchy auto-resolution (no manual MG dropdown) via GET /my-approvers & create endpoints
 *  4. Either-one-wins approval & Optional User actioned-request History visibility
 *  5. Cross-department transfer auto-routing to sender's Reporting Manager (reportsTo)
 *
 * Run (from backend/):
 *   node --test modules/material/tests/approvalFlowDelegation.e2e.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-approval-flow-delegation-secret';

const Company = require('../../../models/Company');
const Customer = require('../../../models/Customer');
const Department = require('../../../models/Department');
const User = require('../../../models/User');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const TallyConfiguration = require('../../../models/TallyConfiguration');
const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');
const Transfer = require('../models/Transfer');
const CloseRequest = require('../models/CloseRequest');
const { protect } = require('../../../middleware/auth');
const { tenantContext, sanitizeTenantPayload } = require('../../../middleware/tenantMiddleware');
const materialRoutes = require('../routes');
const storeConfigRoutes = require('../../../routes/storeConfig.routes');

let mongod;
let app;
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

test.before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/store-config', protect, tenantContext, sanitizeTenantPayload, storeConfigRoutes);
  app.use('/api/material', protect, tenantContext, sanitizeTenantPayload, materialRoutes);

  ctx.company = await Company.create({ name: 'Trucode Approval Flow Test', code: 'TCAF', status: 'ACTIVE' });
  ctx.deptSoft = await Department.create({ companyId: ctx.company._id, name: 'Software', prefix: 'SF', status: 'active' });
  ctx.deptSales = await Department.create({ companyId: ctx.company._id, name: 'Sales', prefix: 'SL', status: 'active' });
  ctx.deptStore = await Department.create({ companyId: ctx.company._id, name: 'Store', prefix: 'ST', status: 'active' });

  let m = 9800000001;
  const mkUser = (fields) => User.create({
    companyId: ctx.company._id,
    company: ctx.company._id,
    status: 'active',
    mobile: String(m++),
    ...fields,
  });

  ctx.companyAdmin = await mkUser({ name: 'Company Admin', fullName: 'Company Admin', email: 'ca@af.com', role: 'company_admin', roleCode: 'TCCA1', department: 'Software', employeeIdCode: 'AF_CA' });
  ctx.storeTL = await mkUser({ name: 'Store TL', fullName: 'Store TL', email: 'stl@af.com', role: 'team_lead', roleCode: 'TCST7A', department: 'Store', employeeIdCode: 'AF_STL' });

  // Management pools & optional delegates
  ctx.mgDc = await mkUser({ name: 'Vikram DC MG', fullName: 'Vikram DC MG', email: 'mgdc@af.com', role: 'admin', roleCode: 'TCMN1A', roleLevel: 1, designation: 'Management', department: 'Software', employeeIdCode: 'AF_MGDC' });
  ctx.optDc = await mkUser({ name: 'Neha DC Opt', fullName: 'Neha DC Opt', email: 'optdc@af.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'AF_OPTDC' });

  ctx.mgMat = await mkUser({ name: 'Aditya Mat MG', fullName: 'Aditya Mat MG', email: 'mgmat@af.com', role: 'admin', roleCode: 'TCMN2A', roleLevel: 1, designation: 'Management', department: 'Software', employeeIdCode: 'AF_MGMAT', reportsTo: ctx.mgDc._id });
  ctx.optMat = await mkUser({ name: 'Rajesh Mat Opt', fullName: 'Rajesh Mat Opt', email: 'optmat@af.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'AF_OPTMAT' });

  ctx.defMatMg = await mkUser({ name: 'Default Mat MG', fullName: 'Default Mat MG', email: 'defmat@af.com', role: 'admin', roleCode: 'TCMN3A', roleLevel: 1, designation: 'Management', department: 'Software', employeeIdCode: 'AF_DEFMAT' });
  ctx.optDefMat = await mkUser({ name: 'Default Mat Opt', fullName: 'Default Mat Opt', email: 'optdefmat@af.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'AF_OPTDEFMAT' });

  ctx.defDcMg = await mkUser({ name: 'Default DC MG', fullName: 'Default DC MG', email: 'defdc@af.com', role: 'admin', roleCode: 'TCMN4A', roleLevel: 1, designation: 'Management', department: 'Software', employeeIdCode: 'AF_DEFDC' });

  // Reporting chain: empA -> tlA -> mgMat -> mgDc
  ctx.tlA = await mkUser({ name: 'Prathamesh TL', fullName: 'Prathamesh TL', email: 'tla@af.com', role: 'team_lead', roleCode: 'TCTL1', department: 'Software', employeeIdCode: 'AF_TLA', reportsTo: ctx.mgMat._id });
  ctx.empA = await mkUser({ name: 'Adesh Emp', fullName: 'Adesh Emp', email: 'empa@af.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'AF_EMPA', reportsTo: ctx.tlA._id });
  ctx.orphanEmp = await mkUser({ name: 'Orphan Emp', fullName: 'Orphan Emp', email: 'orphan@af.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'AF_ORPH' });
  ctx.empSales = await mkUser({ name: 'Sales Emp', fullName: 'Sales Emp', email: 'sales@af.com', role: 'employee', roleCode: 'TCSL11A', roleLevel: 11, department: 'Sales', employeeIdCode: 'AF_SALES' });
  ctx.unrelatedEmp = await mkUser({ name: 'Unrelated Emp', fullName: 'Unrelated Emp', email: 'unrel@af.com', role: 'employee', roleCode: 'TCSF11A', roleLevel: 11, department: 'Software', employeeIdCode: 'AF_UNREL' });

  await TallyConfiguration.create({
    companyId: ctx.company._id,
    tallyUrl: 'http://127.0.0.1:19999',
    companyName: 'Test Tally',
    tallyGodownName: 'GOKUL SHIRGAON',
  });
  await Customer.create({
    companyId: ctx.company._id,
    customerCode: 'CUST-AF-01',
    customerName: 'Prince Pipe Hyderabad',
  });
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test('01 [StoreConfig] Saves & populates separate Material Request MG pool, DC FOC/Invoice MG pool, optional delegates, and default MG fallbacks', async () => {
  const res = await apiPost('/api/store-config', ctx.companyAdmin, {
    department: String(ctx.deptStore._id),
    teamLead: String(ctx.storeTL._id),
    employees: [],
    managementApprovers: [String(ctx.mgMat._id), String(ctx.defMatMg._id)],
    managementApproverDelegates: [
      { managementUser: String(ctx.mgMat._id), optionalUser: String(ctx.optMat._id) },
      { managementUser: String(ctx.defMatMg._id), optionalUser: String(ctx.optDefMat._id) },
    ],
    defaultManagementApprover: String(ctx.defMatMg._id),
    dcFocInvoiceManagementApprovers: [String(ctx.mgDc._id), String(ctx.defDcMg._id)],
    dcFocInvoiceManagementDelegates: [
      { managementUser: String(ctx.mgDc._id), optionalUser: String(ctx.optDc._id) },
    ],
    defaultDcFocInvoiceManagementApprover: String(ctx.defDcMg._id),
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const cfg = res.body.data;
  assert.equal(cfg.managementApproverDelegates.length, 2);
  assert.equal(String(cfg.defaultManagementApprover._id), String(ctx.defMatMg._id));
  assert.equal(cfg.dcFocInvoiceManagementApprovers.length, 2);
  assert.equal(String(cfg.dcFocInvoiceManagementDelegates[0].optionalUser._id), String(ctx.optDc._id));
  assert.equal(String(cfg.defaultDcFocInvoiceManagementApprover._id), String(ctx.defDcMg._id));
});

test('02 [Hierarchy API] GET /my-approvers resolves different MG + Optional users for Material Request vs DC FOC/Invoice, and uses Default MG for orphan employee', async () => {
  const r1 = await apiGet('/api/material/my-approvers', ctx.empA);
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(String(r1.body.data.reportingManager._id), String(ctx.tlA._id));
  assert.equal(String(r1.body.data.materialRequestMgmt.primary._id), String(ctx.mgMat._id));
  assert.equal(String(r1.body.data.materialRequestMgmt.optional._id), String(ctx.optMat._id));
  assert.equal(r1.body.data.materialRequestMgmt.usedDefault, false);
  assert.equal(String(r1.body.data.dcFocInvoiceMgmt.primary._id), String(ctx.mgDc._id));
  assert.equal(String(r1.body.data.dcFocInvoiceMgmt.optional._id), String(ctx.optDc._id));
  assert.equal(r1.body.data.dcFocInvoiceMgmt.usedDefault, false);

  const r2 = await apiGet('/api/material/my-approvers', ctx.orphanEmp);
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.data.reportingManager, null);
  assert.equal(String(r2.body.data.materialRequestMgmt.primary._id), String(ctx.defMatMg._id));
  assert.equal(String(r2.body.data.materialRequestMgmt.optional._id), String(ctx.optDefMat._id));
  assert.equal(r2.body.data.materialRequestMgmt.usedDefault, true);
  assert.equal(String(r2.body.data.dcFocInvoiceMgmt.primary._id), String(ctx.defDcMg._id));
  assert.equal(r2.body.data.dcFocInvoiceMgmt.usedDefault, true);
});

test('03 [Material Request] Auto-assigns hierarchy MG + Optional User; Optional User approves first -> advances immediately, blocks double approval, shows in Optional User History', async () => {
  const cRes = await apiPost('/api/material/transactions', ctx.empA, {
    isSimplified: true,
    purpose: 'Demo',
    department: 'Software',
    teamLeadId: String(ctx.tlA._id),
    dueDate: new Date(Date.now() + 86400000).toISOString(),
    materials: [{ name: 'TIJ Printhead', quantity: 1, unit: 'Nos' }],
  });
  assert.equal(cRes.status, 201, JSON.stringify(cRes.body));
  const txn = cRes.body.transaction;
  assert.equal(String(txn.managementApprover._id), String(ctx.mgMat._id));
  assert.equal(String(txn.optionalManagementApprover._id), String(ctx.optMat._id));

  // TL approves -> tl_approved
  const tlRes = await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.tlA, { remarks: 'TL OK' });
  assert.equal(tlRes.status, 200);

  // Both mgMat and optMat see it; ALL OTHER users (other MG defMatMg, other optional optDc, unrelatedEmp) do NOT see it & CANNOT approve or reject it
  const mgList = (await apiGet('/api/material/transactions', ctx.mgMat)).body.transactions;
  const optList = (await apiGet('/api/material/transactions', ctx.optMat)).body.transactions;
  const otherMgList = (await apiGet('/api/material/transactions', ctx.defMatMg)).body.transactions;
  const otherOptList = (await apiGet('/api/material/transactions', ctx.optDc)).body.transactions;
  const unrelList = (await apiGet('/api/material/transactions', ctx.unrelatedEmp)).body.transactions;
  assert.ok(mgList.some((t) => String(t._id) === String(txn._id)));
  assert.ok(optList.some((t) => String(t._id) === String(txn._id)));
  assert.ok(!otherMgList.some((t) => String(t._id) === String(txn._id)), 'Unassigned MG defMatMg must NOT see mgMat request');
  assert.ok(!otherOptList.some((t) => String(t._id) === String(txn._id)), 'Unassigned Optional optDc must NOT see mgMat request');
  assert.ok(!unrelList.some((t) => String(t._id) === String(txn._id)), 'Unrelated employee must NOT see mgMat request');
  assert.equal((await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.defMatMg, {})).status, 403, 'Unassigned MG must NOT approve');
  assert.equal((await apiPut(`/api/material/transactions/${txn._id}/reject`, ctx.defMatMg, { reason: 'No access' })).status, 403, 'Unassigned MG must NOT reject');
  assert.equal((await apiPut(`/api/material/transactions/${txn._id}/reject`, ctx.optDc, { reason: 'No access' })).status, 403, 'Unassigned Optional user must NOT reject');

  // Optional User approves first -> immediately mgt_approved
  const optApp = await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.optMat, { remarks: 'Approved by Optional User' });
  assert.equal(optApp.status, 200, JSON.stringify(optApp.body));
  assert.equal(optApp.body.transaction.status, 'mgt_approved');

  // Primary MG trying to approve again is blocked (not both required)
  const secondApp = await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.mgMat, { remarks: 'Duplicate' });
  assert.equal(secondApp.status, 403);

  // Optional User sees their actioned request in API (for History tab)
  const optAfter = (await apiGet('/api/material/transactions', ctx.optMat)).body.transactions;
  assert.ok(optAfter.some((t) => String(t._id) === String(txn._id)), 'Optional User must retain visibility of actioned request for History');
});

test('04 [Material Request] Primary MG approves first -> Optional User does NOT get un-actioned clutter and cannot double-approve', async () => {
  const cRes = await apiPost('/api/material/transactions', ctx.empA, {
    isSimplified: true,
    purpose: 'Demo',
    department: 'Software',
    teamLeadId: String(ctx.tlA._id),
    dueDate: new Date(Date.now() + 86400000).toISOString(),
    materials: [{ name: 'Solvent', quantity: 1, unit: 'Nos' }],
  });
  const txn = cRes.body.transaction;
  assert.equal((await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.tlA, {})).status, 200);
  assert.equal((await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.mgMat, {})).status, 200);

  // Optional User cannot approve again
  assert.equal((await apiPut(`/api/material/transactions/${txn._id}/approve`, ctx.optMat, {})).status, 403);
  // Optional User did not act on this request, so it leaves their view cleanly
  const optAfter = (await apiGet('/api/material/transactions', ctx.optMat)).body.transactions;
  assert.ok(!optAfter.some((t) => String(t._id) === String(txn._id)));
});

test('05 [DC FOC / Invoice] Uses separate DC FOC/Invoice MG pool + Optional User (either-one-wins + rejection history)', async () => {
  const bc1 = await Barcode.create({
    companyId: ctx.company._id,
    barcode: 'BC-AF-FOC-1',
    transactionId: 'RDC-2026-9001',
    materialName: 'Print Head',
    unit: 'Nos',
    price: 5000,
    status: 'Active',
    owner: ctx.empA._id,
  });
  const cRes = await apiPost('/api/material/barcodes/close-request', ctx.empA, {
    barcode: bc1.barcode,
    documentType: 'DC FOC',
    customerName: 'Prince Pipe Hyderabad',
    remarks: 'FOC demo',
  });
  assert.equal(cRes.status, 200, JSON.stringify(cRes.body));
  const cr = cRes.body.data;
  // Must resolve to Vikram (mgDc) + Neha (optDc), NOT Aditya (mgMat)!
  assert.equal(String(cr.managementApprover), String(ctx.mgDc._id));
  assert.equal(String(cr.optionalManagementApprover), String(ctx.optDc._id));

  // mgMat (Material Request MG) is blocked (403) from approving DC FOC
  const wrongMg = await apiPost(`/api/material/barcodes/close-requests/${cr._id}/respond`, ctx.mgMat, { action: 'approve' });
  assert.equal(wrongMg.status, 403);

  // optDc sees it in list and approves Stage 1 -> pending_accounts_approval
  const optList = (await apiGet('/api/material/barcodes/list/close-requests', ctx.optDc)).body.data;
  assert.ok(optList.some((x) => String(x._id) === String(cr._id)));

  const optApp = await apiPost(`/api/material/barcodes/close-requests/${cr._id}/respond`, ctx.optDc, { action: 'approve' });
  assert.equal(optApp.status, 200, JSON.stringify(optApp.body));
  const crUpdated = await CloseRequest.findById(cr._id).lean();
  assert.equal(crUpdated.status, 'pending_accounts_approval');
  assert.equal(String(crUpdated.approvedBy), String(ctx.optDc._id));

  // Optional User still sees their actioned request in close-requests (for History tab)
  const optHistList = (await apiGet('/api/material/barcodes/list/close-requests', ctx.optDc)).body.data;
  assert.ok(optHistList.some((x) => String(x._id) === String(cr._id)));

  // Second DC FOC: Optional User rejects -> rejectedBy saved & visible in Optional User History
  const bc2 = await Barcode.create({
    companyId: ctx.company._id,
    barcode: 'BC-AF-FOC-2',
    transactionId: 'RDC-2026-9002',
    materialName: 'Ink Bottle',
    unit: 'Nos',
    price: 1000,
    status: 'Active',
    owner: ctx.empA._id,
  });
  const cRes2 = await apiPost('/api/material/barcodes/close-request', ctx.empA, {
    barcode: bc2.barcode,
    documentType: 'Invoice',
    customerName: 'Prince Pipe Hyderabad',
    remarks: 'Bill customer',
  });
  const cr2 = cRes2.body.data;
  const optRej = await apiPost(`/api/material/barcodes/close-requests/${cr2._id}/respond`, ctx.optDc, {
    action: 'reject',
    rejectionReason: 'Wrong customer PO',
  });
  assert.equal(optRej.status, 200, JSON.stringify(optRej.body));
  const cr2Doc = await CloseRequest.findById(cr2._id).lean();
  assert.equal(cr2Doc.status, 'rejected');
  assert.equal(String(cr2Doc.rejectedBy), String(ctx.optDc._id));
  const optRejList = (await apiGet('/api/material/barcodes/list/close-requests', ctx.optDc)).body.data;
  assert.ok(optRejList.some((x) => String(x._id) === String(cr2._id)));
});

test('06 [Cross-Dept Transfer] Auto-routes to sender Reporting Manager (reportsTo = tlA), NOT Management user -> tlA approves -> Sales recipient accepts', async () => {
  const bc = await Barcode.create({
    companyId: ctx.company._id,
    barcode: 'BC-AF-TR-1',
    transactionId: 'RDC-2026-9003',
    materialName: 'Sensor Kit',
    unit: 'Nos',
    price: 2000,
    status: 'Active',
    owner: ctx.empA._id,
  });

  // Even if client sends mgMat or nothing, backend enforces sender's Reporting Manager (tlA)
  const trRes = await apiPost('/api/material/barcodes/transfer', ctx.empA, {
    barcode: bc.barcode,
    toUserId: String(ctx.empSales._id),
    managementApprover: String(ctx.mgMat._id),
    remarks: 'Cross dept handover',
  });
  assert.equal(trRes.status, 200, JSON.stringify(trRes.body));
  const tr = trRes.body.transfer;
  assert.equal(tr.type, 'cross_department');
  assert.equal(tr.status, 'pending');
  assert.equal(String(tr.managementApprover), String(ctx.tlA._id), 'Cross-dept transfer MUST route to sender reportsTo (tlA)');

  // Management user mgMat is blocked (403)
  const blockedMg = await apiPost('/api/material/barcodes/handle-transfer', ctx.mgMat, { transferId: String(tr._id), action: 'accept' });
  assert.equal(blockedMg.status, 403);

  // Reporting Manager tlA sees transfer in list and approves -> approved
  const tlTransfers = (await apiGet('/api/material/barcodes/list/transfers', ctx.tlA)).body.transfers;
  assert.ok(tlTransfers.some((x) => String(x._id) === String(tr._id)));
  const tlApprove = await apiPost('/api/material/barcodes/handle-transfer', ctx.tlA, { transferId: String(tr._id), action: 'accept' });
  assert.equal(tlApprove.status, 200, JSON.stringify(tlApprove.body));
  assert.equal((await Transfer.findById(tr._id).lean()).status, 'approved');

  // Recipient empSales accepts -> completed & owner becomes empSales
  const recAccept = await apiPost('/api/material/barcodes/handle-transfer', ctx.empSales, { transferId: String(tr._id), action: 'accept' });
  assert.equal(recAccept.status, 200, JSON.stringify(recAccept.body));
  const bcAfter = await Barcode.findOne({ barcode: bc.barcode }).lean();
  assert.equal(bcAfter.status, 'Active');
  assert.equal(String(bcAfter.owner), String(ctx.empSales._id));
});
