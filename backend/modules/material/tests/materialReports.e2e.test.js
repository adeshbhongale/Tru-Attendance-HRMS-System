/**
 * E2E Test Suite: Unified Material Movement Reports (Admin + Mobile Employee Scope)
 *  1. Strict employee-only isolation (scope=mine + non-admin trying scope=all / other employeeId)
 *  2. Invoice number privacy (hidden for regular employees, visible for Company/Store/Accounts Admin)
 *  3. Whole RDC mode (rdc_only), Detailed DC/Invoice mode (with_dc_invoice), Employee Summary mode
 *  4. Filters: date range, employeeId, department, status, barcodeStatus, documentType, customer, printerType, search
 *  5. Styled Excel (.xlsx) workbook parsing & verification via ExcelJS (multi-sheet for with_dc_invoice)
 *  6. Styled PDF (.pdf) stream verification (%PDF- header, %%EOF trailer) across all 3 modes
 *
 * Run (from backend/):
 *   node --test modules/material/tests/materialReports.e2e.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const ExcelJS = require('exceljs');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-material-reports-secret';

const Company = require('../../../models/Company');
const Department = require('../../../models/Department');
const User = require('../../../models/User');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');
const CloseRequest = require('../models/CloseRequest');
const ReturnModel = require('../models/Return');
const { protect } = require('../../../middleware/auth');
const { tenantContext, sanitizeTenantPayload } = require('../../../middleware/tenantMiddleware');
const materialRoutes = require('../routes');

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

const apiGet = (url, user) =>
  request(app).get(url).set('Authorization', `Bearer ${signToken(user)}`);

const apiGetBinary = (url, user) =>
  request(app)
    .get(url)
    .set('Authorization', `Bearer ${signToken(user)}`)
    .buffer(true)
    .parse((res, callback) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => callback(null, Buffer.concat(chunks)));
    });

test.before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 30000 } });
  await mongoose.connect(mongod.getUri());

  app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/material', protect, tenantContext, sanitizeTenantPayload, materialRoutes);

  ctx.company = await Company.create({ name: 'Trucode Reports Test Co', code: 'TCRT', status: 'ACTIVE' });
  ctx.deptProd = await Department.create({ companyId: ctx.company._id, name: 'Production', prefix: 'PR', status: 'active' });
  ctx.deptServ = await Department.create({ companyId: ctx.company._id, name: 'Service', prefix: 'SV', status: 'active' });
  ctx.deptStore = await Department.create({ companyId: ctx.company._id, name: 'Store', prefix: 'ST', status: 'active' });

  let mobileNum = 9700000001;
  const mkUser = (fields) =>
    User.create({
      companyId: ctx.company._id,
      company: ctx.company._id,
      status: 'active',
      password: 'Password@123',
      name: fields.fullName,
      mobile: String(mobileNum++),
      ...fields,
    });

  ctx.admin = await mkUser({
    fullName: 'Company Admin',
    email: 'admin@tcrt.com',
    role: 'company_admin',
    roleCode: 'TCCA1',
    department: ctx.deptStore._id,
    employeeIdCode: 'EMP-ADM',
  });

  ctx.storeAdmin = await mkUser({
    fullName: 'Store Admin',
    email: 'store@tcrt.com',
    role: 'store_admin',
    roleCode: 'STORE_ADMIN',
    department: ctx.deptStore._id,
    employeeIdCode: 'EMP-STR',
  });

  ctx.empA = await mkUser({
    fullName: 'Imran Khan',
    email: 'imran@tcrt.com',
    role: 'employee',
    department: ctx.deptProd._id,
    employeeIdCode: 'EMP-001',
  });

  ctx.empB = await mkUser({
    fullName: 'Rahul Sharma',
    email: 'rahul@tcrt.com',
    role: 'employee',
    department: ctx.deptServ._id,
    employeeIdCode: 'EMP-002',
  });

  await StoreConfiguration.create({
    companyId: ctx.company._id,
    department: ctx.deptStore._id,
    teamLead: ctx.storeAdmin._id,
    printerTypes: ['CIJ Printer', 'TIJ Printer', 'PIJ Printer'],
  });

  // Transaction 1: Employee A — Partially Returned (1 Invoice, 1 Returned, 1 Active)
  ctx.txnA = await Transaction.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0101',
    requester: ctx.empA._id,
    department: ctx.deptProd._id,
    status: 'partially_returned',
    documentType: 'RDC',
    purpose: 'Demo',
    customerName: 'Prince Pipe Hyderabad',
    tallyVoucherNumber: 'TC/RDC/101/DT',
    dueDate: new Date('2026-12-20T00:00:00Z'),
    createdAt: new Date('2026-12-10T10:00:00Z'),
    materials: [
      { name: 'C2 Controller', quantity: 1, unit: 'Nos', price: 15000 },
      { name: 'Red Ink 1L', quantity: 1, unit: 'Ltr', price: 2500 },
      { name: 'Print Head', quantity: 1, unit: 'Nos', price: 22000 },
    ],
  });

  await Barcode.create([
    {
      companyId: ctx.company._id,
      barcode: 'BC-A-001',
      transactionId: 'RDC-2026-0101',
      transaction: ctx.txnA._id,
      materialName: 'C2 Controller',
      customerName: 'Prince Pipe Hyderabad',
      printerInfo: { printerType: 'PIJ Printer', serialNumber: 'SN-PIJ-01' },
      status: 'Closed',
      owner: ctx.empA._id,
      ownerDepartment: ctx.deptProd._id,
    },
    {
      companyId: ctx.company._id,
      barcode: 'BC-A-002',
      transactionId: 'RDC-2026-0101',
      transaction: ctx.txnA._id,
      materialName: 'Red Ink 1L',
      customerName: 'Prince Pipe Hyderabad',
      printerInfo: { printerType: 'PIJ Printer', serialNumber: 'SN-PIJ-01' },
      status: 'Returned',
      owner: ctx.empA._id,
      ownerDepartment: ctx.deptProd._id,
    },
    {
      companyId: ctx.company._id,
      barcode: 'BC-A-003',
      transactionId: 'RDC-2026-0101',
      transaction: ctx.txnA._id,
      materialName: 'Print Head',
      customerName: 'Prince Pipe Hyderabad',
      printerInfo: { printerType: 'PIJ Printer', serialNumber: 'SN-PIJ-01' },
      status: 'Active',
      owner: ctx.empA._id,
      ownerDepartment: ctx.deptProd._id,
    },
  ]);

  await CloseRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0101',
    barcode: 'BC-A-001',
    documentType: 'Invoice',
    customerName: 'Prince Pipe Hyderabad',
    requester: ctx.empA._id,
    status: 'approved',
    invoiceNumber: 'INV-SECRET-9001',
    tallyVoucherNumber: 'TC/SAL/9001',
    approvedBy: ctx.admin._id,
    approvedAt: new Date('2026-12-15T12:00:00Z'),
  });

  await ReturnModel.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0101',
    barcode: 'BC-A-002',
    fromUser: ctx.empA._id,
    status: 'completed',
    tallyVoucherNumber: 'TC/RET/501',
    receivedAt: new Date('2026-12-14T11:00:00Z'),
  });

  // Transaction 2: Employee B — Closed via DC FOC (different dept, customer, printer, date)
  ctx.txnB = await Transaction.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0202',
    requester: ctx.empB._id,
    department: ctx.deptServ._id,
    status: 'closed',
    documentType: 'RDC',
    purpose: 'Warranty Replacement',
    customerName: 'Indumati Water',
    tallyVoucherNumber: 'TC/RDC/202/DT',
    createdAt: new Date('2026-12-22T10:00:00Z'),
    materials: [{ name: 'TIJ Sensor', quantity: 1, unit: 'Nos', price: 4500 }],
  });

  await Barcode.create({
    companyId: ctx.company._id,
    barcode: 'BC-B-001',
    transactionId: 'RDC-2026-0202',
    transaction: ctx.txnB._id,
    materialName: 'TIJ Sensor',
    customerName: 'Indumati Water',
    printerInfo: { printerType: 'TIJ Printer', serialNumber: 'SN-TIJ-99' },
    status: 'Closed',
    owner: ctx.empB._id,
    ownerDepartment: ctx.deptServ._id,
  });

  await CloseRequest.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0202',
    barcode: 'BC-B-001',
    documentType: 'DC FOC',
    customerName: 'Indumati Water',
    requester: ctx.empB._id,
    status: 'approved',
    tallyVoucherNumber: 'TC/DN/777',
    approvedBy: ctx.storeAdmin._id,
    approvedAt: new Date('2026-12-23T12:00:00Z'),
  });
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test('01 [Employee Strict Isolation] Employee A only sees own RDC & barcodes even if requesting scope=all or empB', async () => {
  const resRdc = await apiGet(
    `/api/material/reports/unified?mode=rdc_only&scope=all&employeeId=${ctx.empB._id}`,
    ctx.empA
  );
  assert.equal(resRdc.status, 200);
  assert.equal(resRdc.body.scope, 'mine');
  assert.equal(resRdc.body.canViewInvoice, false);
  assert.equal(resRdc.body.data.length, 1);
  assert.equal(resRdc.body.data[0].transactionId, 'RDC-2026-0101');
  assert.equal(resRdc.body.data[0].activeBarcodes, 1);
  assert.equal(resRdc.body.data[0].returnedBarcodes, 1);
  assert.equal(resRdc.body.data[0].convertedBarcodes, 1);

  // Detailed view: must NEVER expose Employee B's barcode OR restricted uploaded invoiceNumber
  const resDet = await apiGet('/api/material/reports/unified?mode=with_dc_invoice&scope=all', ctx.empA);
  assert.equal(resDet.status, 200);
  assert.equal(resDet.body.data.length, 3);
  assert.ok(resDet.body.data.every((r) => r.transactionId === 'RDC-2026-0101'));
  const invRow = resDet.body.data.find((r) => r.barcode === 'BC-A-001');
  assert.ok(invRow);
  assert.equal(invRow.conversionType, 'Invoice');
  assert.equal(invRow.invoiceNumber, '');
  assert.notEqual(invRow.documentNumber, 'INV-SECRET-9001');
});

test('02 [Admin Whole RDC & Detailed DC/Invoice & Employee Summary] Company Admin sees all company data + invoice numbers + filter options', async () => {
  const resRdc = await apiGet('/api/material/reports/unified?mode=rdc_only&scope=all&includeOptions=true', ctx.admin);
  assert.equal(resRdc.status, 200);
  assert.equal(resRdc.body.scope, 'all');
  assert.equal(resRdc.body.canViewInvoice, true);
  assert.equal(resRdc.body.data.length, 2);
  assert.equal(resRdc.body.summary.totalRDCs, 2);
  assert.equal(resRdc.body.summary.totalBarcodes, 4);
  assert.equal(resRdc.body.summary.activeBarcodes, 1);
  assert.equal(resRdc.body.summary.returnedBarcodes, 1);
  assert.equal(resRdc.body.summary.invoiceCount, 1);
  assert.equal(resRdc.body.summary.dcFocCount, 1);
  assert.ok(resRdc.body.filterOptions.employees.length >= 4);
  assert.ok(resRdc.body.filterOptions.departments.length >= 3);
  assert.ok(resRdc.body.filterOptions.customers.includes('Prince Pipe Hyderabad'));
  assert.ok(resRdc.body.filterOptions.printerTypes.includes('PIJ Printer'));

  // Detailed view includes restricted invoiceNumber for Company Admin
  const resDet = await apiGet('/api/material/reports/unified?mode=with_dc_invoice&scope=all', ctx.admin);
  assert.equal(resDet.status, 200);
  assert.equal(resDet.body.data.length, 4);
  const invRow = resDet.body.data.find((r) => r.barcode === 'BC-A-001');
  assert.equal(invRow.documentNumber, 'INV-SECRET-9001');
  assert.equal(invRow.currentOwnerName, 'Prince Pipe Hyderabad');
  const focRow = resDet.body.data.find((r) => r.barcode === 'BC-B-001');
  assert.equal(focRow.conversionType, 'DC FOC');
  assert.equal(focRow.currentOwnerName, 'Indumati Water');
  assert.equal(focRow.tallyConversionVoucher, 'TC/DN/777');
  // Active item still shows employee owner
  const activeRow = resDet.body.data.find((r) => r.barcode === 'BC-A-003');
  assert.equal(activeRow.currentOwnerName, 'Imran Khan');

  // Employee Summary mode
  const resEmp = await apiGet('/api/material/reports/unified?mode=employee_summary&scope=all', ctx.admin);
  assert.equal(resEmp.status, 200);
  assert.equal(resEmp.body.data.length, 2);
  const empASum = resEmp.body.data.find((e) => e.employeeName === 'Imran Khan');
  assert.equal(empASum.totalRDCs, 1);
  assert.equal(empASum.totalBarcodes, 3);
  assert.equal(empASum.invoiceCount, 1);
  assert.equal(empASum.returnedBarcodes, 1);
});

test('03 [Admin Filters] Date range, employee, department, documentType, customer, printerType, and search filter accurately', async () => {
  const byDate = await apiGet('/api/material/reports/unified?mode=rdc_only&startDate=2026-12-20&endDate=2026-12-25', ctx.admin);
  assert.equal(byDate.body.data.length, 1);
  assert.equal(byDate.body.data[0].transactionId, 'RDC-2026-0202');

  const byDoc = await apiGet('/api/material/reports/unified?mode=with_dc_invoice&documentType=Invoice', ctx.admin);
  assert.equal(byDoc.body.data.length, 1);
  assert.equal(byDoc.body.data[0].barcode, 'BC-A-001');

  const byCustomer = await apiGet('/api/material/reports/unified?mode=with_dc_invoice&customer=Indumati', ctx.admin);
  assert.equal(byCustomer.body.data.length, 1);
  assert.equal(byCustomer.body.data[0].barcode, 'BC-B-001');

  const byPrinter = await apiGet('/api/material/reports/unified?mode=with_dc_invoice&printerType=TIJ', ctx.admin);
  assert.equal(byPrinter.body.data.length, 1);
  assert.equal(byPrinter.body.data[0].barcode, 'BC-B-001');

  const byDept = await apiGet(`/api/material/reports/unified?mode=rdc_only&department=${ctx.deptProd._id}`, ctx.admin);
  assert.equal(byDept.body.data.length, 1);
  assert.equal(byDept.body.data[0].transactionId, 'RDC-2026-0101');

  const bySearch = await apiGet('/api/material/reports/unified?mode=with_dc_invoice&search=TC/RET/501', ctx.admin);
  assert.equal(bySearch.body.data.length, 1);
  assert.equal(bySearch.body.data[0].barcode, 'BC-A-002');
});

test('04 [Excel Exports] Valid .xlsx workbooks generated for all 3 modes (2 sheets for with_dc_invoice) + employee privacy enforced', async () => {
  // Admin: with_dc_invoice -> 2 worksheets ('DC & Invoice Details' + 'RDC Summary')
  const adminRes = await apiGetBinary('/api/material/reports/unified/export-excel?mode=with_dc_invoice&scope=all', ctx.admin);
  assert.equal(adminRes.status, 200);
  assert.ok(adminRes.headers['content-type'].includes('spreadsheetml'));
  const wbAdmin = new ExcelJS.Workbook();
  await wbAdmin.xlsx.load(adminRes.body);
  assert.deepEqual(wbAdmin.worksheets.map((w) => w.name), ['DC & Invoice Details', 'RDC Summary']);
  const detailSheet = wbAdmin.getWorksheet('DC & Invoice Details');
  // 5 header/banner rows + 4 barcode rows = 9 rows
  assert.equal(detailSheet.rowCount, 9);
  const allCellsText = [];
  detailSheet.eachRow((row) => allCellsText.push(row.values.join(' ')));
  assert.ok(allCellsText.join('\n').includes('INV-SECRET-9001'));

  // Employee A: strictly own records, NO Employee B, NO INV-SECRET-9001
  const empRes = await apiGetBinary('/api/material/reports/unified/export-excel?mode=with_dc_invoice&scope=all', ctx.empA);
  assert.equal(empRes.status, 200);
  const wbEmp = new ExcelJS.Workbook();
  await wbEmp.xlsx.load(empRes.body);
  const empDetailSheet = wbEmp.getWorksheet('DC & Invoice Details');
  assert.equal(empDetailSheet.rowCount, 8); // 5 header rows + 3 own barcodes
  const empText = [];
  empDetailSheet.eachRow((row) => empText.push(row.values.join(' ')));
  const joinedEmp = empText.join('\n');
  assert.ok(joinedEmp.includes('BC-A-001'));
  assert.ok(!joinedEmp.includes('BC-B-001'));
  assert.ok(!joinedEmp.includes('INV-SECRET-9001'));

  // Admin: rdc_only & employee_summary
  const rdcRes = await apiGetBinary('/api/material/reports/unified/export-excel?mode=rdc_only&scope=all', ctx.storeAdmin);
  assert.equal(rdcRes.status, 200);
  const wbRdc = new ExcelJS.Workbook();
  await wbRdc.xlsx.load(rdcRes.body);
  assert.deepEqual(wbRdc.worksheets.map((w) => w.name), ['Whole RDC Transactions']);

  const empSumRes = await apiGetBinary('/api/material/reports/unified/export-excel?mode=employee_summary&scope=all', ctx.admin);
  assert.equal(empSumRes.status, 200);
  const wbEmpSum = new ExcelJS.Workbook();
  await wbEmpSum.xlsx.load(empSumRes.body);
  assert.deepEqual(wbEmpSum.worksheets.map((w) => w.name), ['Employee Summary']);
});

test('05 [PDF Exports] Valid styled landscape PDFs generated across all 3 modes (Admin + Mobile Employee)', async () => {
  for (const [mode, user] of [
    ['rdc_only', ctx.admin],
    ['with_dc_invoice', ctx.admin],
    ['employee_summary', ctx.admin],
    ['rdc_only', ctx.empA],
    ['with_dc_invoice', ctx.empA],
  ]) {
    const res = await apiGetBinary(`/api/material/reports/unified/export-pdf?mode=${mode}`, user);
    assert.equal(res.status, 200, `PDF failed for mode=${mode}`);
    assert.ok(res.headers['content-type'].includes('application/pdf'));
    const header = res.body.subarray(0, 5).toString('ascii');
    const tail = res.body.subarray(Math.max(0, res.body.length - 64)).toString('ascii');
    assert.equal(header, '%PDF-', `Invalid PDF header for mode=${mode}`);
    assert.ok(tail.includes('%%EOF'), `Missing %%EOF for mode=${mode}`);
    assert.ok(res.body.length > 1500, `PDF unexpectedly tiny for mode=${mode}`);
  }
});

test('06 [String Department CastError Regression] Legacy plain-string department ("Software and Systems") does not crash JSON, Excel, or PDF', async () => {
  const deptSoft = await Department.create({
    companyId: ctx.company._id,
    name: 'Software and Systems',
    prefix: 'SS',
    status: 'active',
  });
  const legacyTxn = await Transaction.create({
    companyId: ctx.company._id,
    transactionId: 'RDC-2026-0303',
    requester: ctx.empB._id,
    department: 'Software and Systems', // plain string instead of ObjectId
    status: 'active',
    documentType: 'RDC',
    purpose: 'Testing',
    customerName: 'Legacy Client',
    createdAt: new Date('2026-12-24T08:00:00Z'),
    materials: [{ name: 'Support Plate', quantity: 1, unit: 'Nos', price: 100 }],
  });
  await Barcode.create({
    companyId: ctx.company._id,
    barcode: 'BC-STR-001',
    transactionId: 'RDC-2026-0303',
    transaction: legacyTxn._id,
    materialName: 'Support Plate',
    customerName: 'Legacy Client',
    status: 'Active',
    owner: ctx.empB._id,
    ownerDepartment: 'Software and Systems', // plain string instead of ObjectId
  });

  // Filter by Department ObjectId must still match the string-department transaction
  const resJson = await apiGet(`/api/material/reports/unified?mode=with_dc_invoice&department=${deptSoft._id}`, ctx.admin);
  assert.equal(resJson.status, 200);
  assert.equal(resJson.body.data.length, 1);
  assert.equal(resJson.body.data[0].barcode, 'BC-STR-001');
  assert.equal(resJson.body.data[0].departmentName, 'Software and Systems');

  const resXlsx = await apiGetBinary(`/api/material/reports/unified/export-excel?mode=with_dc_invoice&department=${deptSoft._id}`, ctx.admin);
  assert.equal(resXlsx.status, 200);

  const resPdf = await apiGetBinary(`/api/material/reports/unified/export-pdf?mode=with_dc_invoice&department=${deptSoft._id}`, ctx.admin);
  assert.equal(resPdf.status, 200);
  assert.equal(resPdf.body.subarray(0, 5).toString('ascii'), '%PDF-');
});

test('07 [Single Barcode Excel & PDF Export] Barcode with plain-string ownerDepartment ("Software and Systems") exports cleanly to Excel & PDF', async () => {
  const xlRes = await apiGetBinary('/api/material/barcodes/BC-STR-001/export/excel', ctx.admin);
  assert.equal(xlRes.status, 200);
  assert.ok(xlRes.headers['content-type'].includes('spreadsheetml'));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlRes.body);
  const sheet = wb.getWorksheet('Barcode_BC-STR-001');
  assert.ok(sheet);
  const rowsText = [];
  sheet.eachRow((r) => rowsText.push(r.values.join(' ')));
  assert.ok(rowsText.join('\n').includes('Software and Systems'));

  const pdfRes = await apiGetBinary('/api/material/barcodes/BC-STR-001/export/pdf', ctx.admin);
  assert.equal(pdfRes.status, 200);
  assert.ok(pdfRes.headers['content-type'].includes('application/pdf'));
  assert.equal(pdfRes.body.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(pdfRes.body.subarray(Math.max(0, pdfRes.body.length - 64)).toString('ascii').includes('%%EOF'));

  // DC FOC barcode export must show Customer Name as Current Owner (not employee/store)
  const focXlRes = await apiGetBinary('/api/material/barcodes/BC-B-001/export/excel', ctx.admin);
  assert.equal(focXlRes.status, 200);
  const wbFoc = new ExcelJS.Workbook();
  await wbFoc.xlsx.load(focXlRes.body);
  const focSheet = wbFoc.getWorksheet('Barcode_BC-B-001');
  let ownerRowVal = '';
  focSheet.eachRow((r) => {
    if (String(r.getCell(1).value || '') === 'Current Owner') ownerRowVal = String(r.getCell(2).value || '');
  });
  assert.equal(ownerRowVal, 'Indumati Water');
});
