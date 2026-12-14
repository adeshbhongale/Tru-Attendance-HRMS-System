const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const express = require('express');
const request = require('supertest');
const ExcelJS = require('exceljs');

let MongoMemoryReplSet;
try { ({ MongoMemoryReplSet } = require('mongodb-memory-server')); } catch (_) {}

const ExpenseClaim = require('../models/ExpenseClaim');
const { PettyCashWallet, PettyCashTransaction } = require('../models/PettyCash');
const User = require('../../../../models/User');

const companyId = new mongoose.Types.ObjectId();
const U = {
  emp1: { _id: new mongoose.Types.ObjectId(), name: 'Paramshivam J', role: 'employee', department: 'Service', designation: 'Engineer', companyId },
  emp2: { _id: new mongoose.Types.ObjectId(), name: 'Sita Employee', role: 'employee', department: 'Sales', designation: 'Executive', companyId },
  accounts: { _id: new mongoose.Types.ObjectId(), name: 'Asha Accounts', role: 'accounts', companyId },
};

let replSet;
let app;
let skipReason = null;

const as = (who) => ({ 'x-test-user': who });
const binaryParser = (res, cb) => {
  res.setEncoding('binary');
  let data = '';
  res.on('data', (chunk) => { data += chunk; });
  res.on('end', () => cb(null, Buffer.from(data, 'binary')));
};

test.before(async () => {
  if (!MongoMemoryReplSet) { skipReason = 'mongodb-memory-server not installed'; return; }
  try {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  } catch (err) {
    skipReason = `could not start in-memory MongoDB: ${err.message}`;
    return;
  }
  await mongoose.connect(replSet.getUri(), { dbName: 'pettycash_excel_test' });
  await Promise.all([ExpenseClaim.init(), PettyCashWallet.init(), PettyCashTransaction.init()]);
  await User.collection.insertMany(
    Object.values(U).map((u, idx) => ({
      ...u,
      employeeIdCode: `EMP-00${idx + 1}`,
      mobile: `987654321${idx}`,
      email: `${u._id}@t.io`,
      status: 'active',
    }))
  );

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
});

test.after(async () => {
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

const it = (name, fn) => test(name, async (t) => { if (skipReason) return t.skip(skipReason); await fn(t); });

it('1. Dashboard Excel downloads cleanly and omits Allocations & Returns columns', async () => {
  await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.emp1._id}/enable`).set(as('accounts')).send({ enabled: true });
  const t1 = await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.emp1._id}/topup`).set(as('accounts'))
    .send({ amount: 5000, reason: 'Initial allocation', idempotencyKey: `k-${new mongoose.Types.ObjectId()}` });
  assert.equal(t1.status, 201, JSON.stringify(t1.body));

  await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.emp2._id}/enable`).set(as('accounts')).send({ enabled: true });
  const t2 = await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.emp2._id}/topup`).set(as('accounts'))
    .send({ amount: 3000, reason: 'Initial allocation', idempotencyKey: `k-${new mongoose.Types.ObjectId()}` });
  assert.equal(t2.status, 201, JSON.stringify(t2.body));

  const res = await request(app)
    .get('/api/expense/petty-cash/admin/wallets/export-excel')
    .set(as('accounts'))
    .buffer(true)
    .parse(binaryParser);

  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /spreadsheetml/);
  assert.match(res.headers['content-disposition'], /petty-cash-dashboard-/);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.body);
  const ws = wb.getWorksheet('Petty Cash Dashboard');
  assert.ok(ws, 'Petty Cash Dashboard worksheet should exist');

  const headerVals = [];
  for (let c = 1; c <= 8; c += 1) headerVals.push(ws.getRow(6).getCell(c).value);
  assert.deepEqual(headerVals, [
    'Sr No',
    'Employee Name',
    'Employee ID',
    'Department',
    'Designation',
    'Wallet Status',
    'Base Limit (₹)',
    'Petty Cash Balance (₹)',
  ]);
  assert.equal(headerVals.some((h) => /allocation|return/i.test(String(h))), false);

  // Two employee rows (rows 7 and 8) + Total row (row 9)
  assert.equal(ws.getRow(7).getCell(2).value, 'Paramshivam J');
  assert.equal(ws.getRow(7).getCell(7).value, 5000);
  assert.equal(ws.getRow(7).getCell(8).value, 5000);
  assert.equal(ws.getRow(8).getCell(2).value, 'Sita Employee');
  assert.equal(ws.getRow(9).getCell(2).value, 'TOTAL');
  assert.equal(ws.getRow(9).getCell(7).value.result, 8000);
  assert.equal(ws.getRow(9).getCell(8).value.result, 8000);
});

it('2. Single-employee and All-employees Ledger Excel consider ONLY claims (excluding manual adjustments & top-ups)', async () => {
  // Post manual adjustments (CR & DR) — these MUST NOT appear in the claims-only Ledger Excel
  const adjCr = await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.emp1._id}/adjust`).set(as('accounts'))
    .send({ direction: 'CR', amount: 750, reason: 'Manual opening balance adjustment', idempotencyKey: `k-${new mongoose.Types.ObjectId()}` });
  assert.equal(adjCr.status, 201, JSON.stringify(adjCr.body));
  const adjDr = await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.emp1._id}/adjust`).set(as('accounts'))
    .send({ direction: 'DR', amount: 250, reason: 'Manual reconciliation debit', idempotencyKey: `k-${new mongoose.Types.ObjectId()}` });
  assert.equal(adjDr.status, 201, JSON.stringify(adjDr.body));

  // Claim 1: Maxwell Paints, requested ₹598, allowed ₹598, unpaid
  const c1 = await ExpenseClaim.create({
    companyId,
    company: companyId,
    submittedBy: U.emp1._id,
    submittedByName: U.emp1.name,
    claimType: 'FOOD',
    status: 'DRAFT',
    paymentStatus: 'PENDING',
    trip: { customerName: 'Maxwell Paints' },
    employeeClaims: [{ employee: { employeeId: U.emp1._id, name: U.emp1.name }, items: [{ expenseType: 'FOOD', customerName: 'Maxwell Paints' }], requestedTotal: 598, allowedTotal: 598 }],
    grandRequested: 598,
    grandAllowed: 598,
    grandExcess: 0,
    payableAmount: 598,
  });
  let r = await request(app).post(`/api/expense/claims/${c1._id}/submit`).set(as('emp1'));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await ExpenseClaim.updateOne({ _id: c1._id }, {
    $set: {
      fromDate: new Date('2026-10-06T00:00:00+05:30'),
      toDate: new Date('2026-10-06T00:00:00+05:30'),
      claimDate: new Date('2026-10-06T00:00:00+05:30'),
      submittedAt: new Date('2026-10-16T10:00:00+05:30'),
    },
  });

  // Claim 2: RKCI Ltd, requested ₹2475, allowed ₹2384 (rejection ₹91), paid ₹2384
  const c2 = await ExpenseClaim.create({
    companyId,
    company: companyId,
    submittedBy: U.emp1._id,
    submittedByName: U.emp1.name,
    claimType: 'FOOD',
    status: 'DRAFT',
    paymentStatus: 'PENDING',
    trip: { customerName: 'RKCI Ltd' },
    employeeClaims: [{ employee: { employeeId: U.emp1._id, name: U.emp1.name }, items: [{ expenseType: 'FOOD', customerName: 'RKCI Ltd' }], requestedTotal: 2475, allowedTotal: 2384 }],
    grandRequested: 2475,
    grandAllowed: 2384,
    grandExcess: 91,
    payableAmount: 2384,
  });
  r = await request(app).post(`/api/expense/claims/${c2._id}/submit`).set(as('emp1'));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await ExpenseClaim.updateOne({ _id: c2._id }, {
    $set: {
      fromDate: new Date('2026-10-08T00:00:00+05:30'),
      toDate: new Date('2026-10-08T00:00:00+05:30'),
      claimDate: new Date('2026-10-08T00:00:00+05:30'),
      submittedAt: new Date('2026-10-16T10:00:00+05:30'),
    },
  });
  r = await request(app).post(`/api/expense/claims/${c2._id}/accounts-approve`).set(as('accounts')).send({ remarks: 'Approved' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await request(app).post(`/api/expense/claims/${c2._id}/payment`).set(as('accounts'))
    .send({ paidAmount: 2384, paymentDate: '2026-11-06', remarks: 'Paid via NEFT', paymentProof: { name: 'proof.jpg', url: 'https://res.cloudinary.com/demo/proof.jpg' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  // A. Single-employee ledger Excel (claims only: 2 claim rows + 1 Total row)
  const singleRes = await request(app)
    .get(`/api/expense/petty-cash/admin/ledgers/export-excel?employeeId=${U.emp1._id}`)
    .set(as('accounts'))
    .buffer(true)
    .parse(binaryParser);
  assert.equal(singleRes.status, 200);
  assert.match(singleRes.headers['content-disposition'], /petty-cash-ledger-Paramshivam-J-/);

  const wb1 = new ExcelJS.Workbook();
  await wb1.xlsx.load(singleRes.body);
  assert.equal(wb1.worksheets.length, 1);
  const ws1 = wb1.worksheets[0];
  assert.equal(ws1.name, 'Paramshivam J');
  assert.equal(ws1.getCell('A1').value, 'Paramshivam J (EMP-001)');

  const headers = [];
  for (let c = 1; c <= 14; c += 1) headers.push(ws1.getRow(2).getCell(c).value);
  assert.deepEqual(headers, [
    'Sr No', 'Customer', 'From', 'To', 'No of Days', 'Claim date', 'Within',
    'Claim amt', 'Rejection', 'Approved', 'Paid Amt', 'Diff', 'Pmt Date', 'Balance',
  ]);

  // Row 3: Opening Allocation Balance row (Base Limit = 5000, NOT 0)
  assert.equal(ws1.getRow(3).getCell(2).value, 'Opening Allocation');
  assert.equal(ws1.getRow(3).getCell(14).value, 5000);

  // Row 4: Claim 1 (Maxwell Paints, unpaid ₹598) -> Balance = N3 - L4 = 5000 - 598 = 4402 (NO Manual Adjustments!)
  assert.equal(ws1.getRow(4).getCell(1).value, 1);
  assert.equal(ws1.getRow(4).getCell(2).value, 'Maxwell Paints');
  assert.equal(ws1.getRow(4).getCell(5).value.formula, 'IF(AND(ISNUMBER(C4),ISNUMBER(D4)),MAX(0,D4-C4),0)');
  assert.equal(ws1.getRow(4).getCell(5).value.result ?? 0, 0);
  assert.equal(ws1.getRow(4).getCell(7).value.result, 10);
  assert.equal(ws1.getRow(4).getCell(8).value, 598);
  assert.equal(ws1.getRow(4).getCell(9).value, null);
  assert.equal(ws1.getRow(4).getCell(10).value.result, 598);
  assert.equal(ws1.getRow(4).getCell(11).value, null);
  assert.equal(ws1.getRow(4).getCell(12).value.result, 598);
  assert.equal(ws1.getRow(4).getCell(14).value.formula, 'N3-L4');
  assert.equal(ws1.getRow(4).getCell(14).value.result, 4402);

  // Row 5: Claim 2 (RKCI Ltd, req 2475, rej 91, app 2384, paid 2384) -> Within 8, Diff 0, Balance = N4 - L5 = 4402
  assert.equal(ws1.getRow(5).getCell(1).value, 2);
  assert.equal(ws1.getRow(5).getCell(2).value, 'RKCI Ltd');
  assert.equal(ws1.getRow(5).getCell(7).value.result, 8);
  assert.equal(ws1.getRow(5).getCell(8).value, 2475);
  assert.equal(ws1.getRow(5).getCell(9).value, 91);
  assert.equal(ws1.getRow(5).getCell(10).value.result, 2384);
  assert.equal(ws1.getRow(5).getCell(11).value, 2384);
  assert.equal(ws1.getRow(5).getCell(12).value.formula, 'J5-K5');
  assert.equal(ws1.getRow(5).getCell(12).value.result ?? 0, 0);
  assert.ok(ws1.getRow(5).getCell(13).value instanceof Date);
  assert.equal(ws1.getRow(5).getCell(14).value.formula, 'N4-L5');
  assert.equal(ws1.getRow(5).getCell(14).value.result, 4402);

  // Row 6: Total row (2 claim rows -> manual adjustments excluded, closing balance 4402 matches Base Limit 5000 - unpaid claims 598)
  assert.equal(ws1.getRow(6).getCell(2).value, 'Total');
  assert.equal(ws1.getRow(6).getCell(8).value.result, 3073); // 598 + 2475
  assert.equal(ws1.getRow(6).getCell(9).value.result, 91);
  assert.equal(ws1.getRow(6).getCell(10).value.result, 2982); // 598 + 2384
  assert.equal(ws1.getRow(6).getCell(11).value.result, 2384);
  assert.equal(ws1.getRow(6).getCell(12).value.result, 598);
  assert.equal(ws1.getRow(6).getCell(14).value.formula, 'N5');
  assert.equal(ws1.getRow(6).getCell(14).value.result, 4402);

  // B. All-employees ledger Excel (1 sheet per employee; Sita Employee starts at 3000 allocation, NOT 0)
  const allRes = await request(app)
    .get('/api/expense/petty-cash/admin/ledgers/export-excel')
    .set(as('accounts'))
    .buffer(true)
    .parse(binaryParser);
  assert.equal(allRes.status, 200);
  assert.match(allRes.headers['content-disposition'], /all-employee-petty-cash-ledgers-/);

  const wbAll = new ExcelJS.Workbook();
  await wbAll.xlsx.load(allRes.body);
  assert.equal(wbAll.worksheets.length, 2);
  assert.deepEqual(wbAll.worksheets.map((s) => s.name), ['Paramshivam J', 'Sita Employee']);
  const sitaWs = wbAll.getWorksheet('Sita Employee');
  assert.equal(sitaWs.getRow(3).getCell(2).value, 'Opening Allocation');
  assert.equal(sitaWs.getRow(3).getCell(14).value, 3000);
  assert.equal(sitaWs.getRow(4).getCell(2).value, 'No claim entries yet');
  assert.equal(sitaWs.getRow(4).getCell(14).value.formula, 'N3');
  assert.equal(sitaWs.getRow(4).getCell(14).value.result, 3000);
});
