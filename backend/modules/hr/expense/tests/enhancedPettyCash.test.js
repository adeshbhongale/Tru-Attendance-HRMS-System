/**
 * Enhanced Petty Cash Return, Defer Approval & Daily 10% Penalty integration tests
 * (real in-memory MongoDB replica set via mongodb-memory-server).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const express = require('express');
const request = require('supertest');

let MongoMemoryReplSet;
try { ({ MongoMemoryReplSet } = require('mongodb-memory-server')); } catch (_) {}

const ExpenseClaim = require('../models/ExpenseClaim');
const ExpensePolicy = require('../models/ExpensePolicy');
const { PettyCashWallet, PettyCashTransaction, PettyCashRequest, PettyCashReturnRequest } = require('../models/PettyCash');
const {
  EnhancedPettyCashCredit,
  EnhancedPettyCashDeferRequest,
  EnhancedPettyCashPenalty,
} = require('../models/EnhancedPettyCash');
const enhancedSvc = require('../services/enhancedPettyCashService');
const User = require('../../../../models/User');

const companyId = new mongoose.Types.ObjectId();
const U = {
  rm: { _id: new mongoose.Types.ObjectId(), name: 'Vikram Manager', role: 'manager', department: 'Service', companyId },
  ceo: { _id: new mongoose.Types.ObjectId(), name: 'Minal CEO', role: 'ceo', designation: 'CEO', department: 'Management', companyId },
  vp: { _id: new mongoose.Types.ObjectId(), name: 'Meera DeptVP', role: 'vp', department: 'Service', companyId },
  vp2: { _id: new mongoose.Types.ObjectId(), name: 'Rohan SalesVP', role: 'vp', department: 'Sales', companyId },
  vp3: { _id: new mongoose.Types.ObjectId(), name: 'Kavita OpsVP', role: 'vp', department: 'Operations', companyId },
  emp: { _id: new mongoose.Types.ObjectId(), name: 'Ravi Engineer', role: 'employee', department: 'Service', companyId },
  emp2: { _id: new mongoose.Types.ObjectId(), name: 'Sita Engineer', role: 'employee', department: 'Service', companyId },
  empSame: { _id: new mongoose.Types.ObjectId(), name: 'Kiran DirectToVP', role: 'employee', department: 'Service', companyId },
  accounts: { _id: new mongoose.Types.ObjectId(), name: 'Asha Accounts', role: 'accounts', companyId },
  hrAdmin: { _id: new mongoose.Types.ObjectId(), name: 'Priya HR Admin', role: 'hr_admin', roleCode: 'HR_ADMIN', companyId },
  admin: { _id: new mongoose.Types.ObjectId(), name: 'Super Admin', role: 'company_admin', companyId },
};
U.emp.reportsTo = U.rm._id;
U.emp2.reportsTo = U.rm._id;
U.empSame.reportsTo = U.vp._id; // Reporting Manager AND Dept. VP are the SAME user (U.vp)!

let replSet;
let app;
let skipReason = null;

const as = (who) => ({ 'x-test-user': who });
const key = () => `k-${new mongoose.Types.ObjectId()}`;
const walletOf = (user = U.emp) => PettyCashWallet.findOne({ companyId, employeeId: user._id }).lean();

async function createLegacyDraft(user, { claimMode = 'LODGING', claimType = 'LODGING', amount = 1000 } = {}) {
  return ExpenseClaim.create({
    companyId,
    company: companyId,
    submittedBy: user._id,
    submittedByName: user.name,
    claimMode,
    claimType,
    status: 'DRAFT',
    paymentStatus: 'PENDING',
    employeeClaims: [
      { employee: { employeeId: user._id, name: user.name }, items: [{ expenseType: claimType }], requestedTotal: amount, allowedTotal: amount },
    ],
    employeeCount: 1,
    grandRequested: amount,
    grandAllowed: amount,
    grandExcess: 0,
    payableAmount: amount,
  });
}

async function grantEnhancedPettyCash(userKey, amountRupees, reason = 'Site tour extra funds') {
  const createRes = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as(userKey))
    .send({ amount: amountRupees, reason, providerType: 'COMPANY' });
  assert.equal(createRes.status, 201, `create request failed: ${JSON.stringify(createRes.body)}`);
  const reqId = createRes.body.data._id;
  let curStatus = createRes.body.data.status;

  // Clear Step 1 (Reporting Manager) if required
  if (curStatus === 'PENDING_RM_APPROVAL') {
    const rmKey = createRes.body.data.sameRmAndVp ? 'vp' : 'rm';
    const rmApp = await request(app)
      .post(`/api/expense/petty-cash/enhancement-approvals/${reqId}/approve`)
      .set(as(rmKey))
      .send({ remarks: 'RM approved' });
    assert.equal(rmApp.status, 200, `RM approval failed: ${JSON.stringify(rmApp.body)}`);
    curStatus = rmApp.body.nextStatus;
  }

  // Clear Step 2 (Departmental VP) if required
  if (curStatus === 'PENDING_VP_APPROVAL') {
    const vpApp = await request(app)
      .post(`/api/expense/petty-cash/enhancement-approvals/${reqId}/approve`)
      .set(as('vp'))
      .send({ remarks: 'Dept VP approved' });
    assert.equal(vpApp.status, 200, `VP approval failed: ${JSON.stringify(vpApp.body)}`);
    curStatus = vpApp.body.nextStatus;
  }

  assert.equal(curStatus, 'PENDING', 'Must reach Accounts Admin PENDING after RM & Dept VP approvals');

  const approveRes = await request(app)
    .post(`/api/expense/petty-cash/admin/requests/${reqId}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: amountRupees, remarks: 'Approved for tour' });
  assert.equal(approveRes.status, 200, `approve request failed: ${JSON.stringify(approveRes.body)}`);

  const credit = await EnhancedPettyCashCredit.findOne({ companyId, requestId: reqId }).lean();
  assert.ok(credit, 'EnhancedPettyCashCredit must be created on enhancement fulfillment');
  return credit;
}

async function markClaimPaid(claimId, amount) {
  const appRes = await request(app)
    .post(`/api/expense/claims/${claimId}/accounts-approve`)
    .set(as('accounts'))
    .send({ remarks: 'Verified OK' });
  assert.equal(appRes.status, 200, `accounts-approve failed: ${JSON.stringify(appRes.body)}`);

  const payRes = await request(app)
    .post(`/api/expense/claims/${claimId}/payment`)
    .set(as('accounts'))
    .send({
      paidAmount: amount,
      paymentDate: new Date().toISOString().slice(0, 10),
      paymentMethod: 'Bank Transfer',
      paymentReference: `UTR-${Date.now()}`,
      remarks: 'Paid via bank transfer',
      paymentProofs: [{ url: 'https://example.com/pay-proof.jpg', name: 'pay-proof.jpg', type: 'image/jpeg' }],
    });
  assert.equal(payRes.status, 200, `payment failed: ${JSON.stringify(payRes.body)}`);
  return payRes.body.data;
}

test.before(async () => {
  if (!MongoMemoryReplSet) { skipReason = 'mongodb-memory-server not installed'; return; }
  try {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  } catch (err) {
    skipReason = `could not start in-memory MongoDB: ${err.message}`;
    return;
  }
  await mongoose.connect(replSet.getUri(), { dbName: 'enhanced_pettycash_test' });
  await Promise.all([
    ExpenseClaim.init(),
    PettyCashWallet.init(),
    PettyCashTransaction.init(),
    PettyCashRequest.init(),
    PettyCashReturnRequest.init(),
    EnhancedPettyCashCredit.init(),
    EnhancedPettyCashDeferRequest.init(),
    EnhancedPettyCashPenalty.init(),
  ]);
  await User.collection.insertMany(Object.values(U).map((u, idx) => ({
    ...u,
    employeeIdCode: `EMP-E0${idx + 1}`,
    mobile: `987650000${idx}`,
    email: `${u._id}@test.io`,
    status: 'active',
  })));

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
  const adminConsoleCtrl = require('../../../../controllers/adminConsoleController');
  app.get('/api/admin/console/leadership', adminConsoleCtrl.getCompanyLeadership);
  app.put('/api/admin/console/leadership', adminConsoleCtrl.updateCompanyLeadership);

  // Setup initial normal petty cash wallets (₹5,000 Base Limit & Balance) for emp, emp2, empSame
  for (const user of [U.emp, U.emp2, U.empSame]) {
    await request(app).post(`/api/expense/petty-cash/admin/wallets/${user._id}/enable`).set(as('accounts')).send({ enabled: true });
    await request(app).post(`/api/expense/petty-cash/admin/wallets/${user._id}/topup`).set(as('accounts')).send({
      amount: 5000, reason: 'Initial normal petty cash', idempotencyKey: key(),
    });
  }
});

test.after(async () => {
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

const it = (name, fn) => test(name, async (t) => { if (skipReason) return t.skip(skipReason); await fn(t); });

it('1. Enhanced Petty Cash credit tracked separately; Normal Claim NEVER prompts popup; Lodging Claim enforces mandatory Return/Defer on backend', async () => {
  const credit = await grantEnhancedPettyCash('emp', 3000);
  assert.equal(credit.creditedAmountPaise, 300000);
  assert.equal(credit.outstandingAmountPaise, 300000);
  assert.equal(credit.status, 'AWAITING_LODGING_DECISION');

  const w = await walletOf(U.emp);
  assert.equal(w.baseLimitPaise, 500000, 'Normal allowable petty cash limit stays ₹5,000');
  assert.equal(w.balancePaise, 800000, 'Wallet balance is ₹5,000 + ₹3,000 = ₹8,000');

  // Normal Claim submits WITHOUT any enhanced petty cash decision popup/payload
  const normalDraft = await createLegacyDraft(U.emp, { claimMode: 'NORMAL', claimType: 'FOOD', amount: 400 });
  const normalSub = await request(app).post(`/api/expense/claims/${normalDraft._id}/submit`).set(as('emp')).send({});
  assert.equal(normalSub.status, 200, 'Normal claim form must never require Enhanced Petty Cash decision');

  // Lodging Claim WITHOUT decision MUST be blocked by backend with 422
  const lodgingDraft = await createLegacyDraft(U.emp, { claimMode: 'LODGING', claimType: 'LODGING', amount: 1000 });
  const blocked = await request(app).post(`/api/expense/claims/${lodgingDraft._id}/submit`).set(as('emp')).send({});
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.code, 'ENHANCED_PETTY_CASH_DECISION_REQUIRED');
  assert.equal(blocked.body.pendingEnhancedCredits.length, 1);

  // Employee selects Option A: RETURN on Lodging Claim
  const submitted = await request(app)
    .post(`/api/expense/claims/${lodgingDraft._id}/submit`)
    .set(as('emp'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  assert.equal(submitted.status, 200);

  // Do NOT deduct enhanced amount immediately on submit (only normal claim ₹1,000 debited; ₹400 normal claim also debited)
  const wAfterSub = await walletOf(U.emp);
  assert.equal(wAfterSub.balancePaise, 800000 - 40000 - 100000, 'Enhanced ₹3,000 must NOT be deducted on claim submit');

  const creditAfterSub = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(creditAfterSub.status, 'RETURN_AWAITING_CLAIM_PAYMENT');
  assert.equal(creditAfterSub.returnDeadlineAt, null, 'Deadline must not start before Lodging Claim is Paid');

  // Mark Lodging Claim PAID -> 2-day countdown starts from exact paid timestamp
  await markClaimPaid(lodgingDraft._id, 1000);
  const creditAfterPaid = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(creditAfterPaid.status, 'RETURN_DUE');
  assert.equal(creditAfterPaid.deadlineTrigger, 'CLAIM_PAID');
  assert.ok(creditAfterPaid.returnDeadlineAt, 'Exact 2-day deadline must be set upon claim payment');
  const diffMs = new Date(creditAfterPaid.returnDeadlineAt).getTime() - new Date(creditAfterPaid.deadlineTriggeredAt).getTime();
  assert.equal(diffMs, 2 * 24 * 60 * 60 * 1000, 'Return window must be exactly 2 days (48h)');

  // Employee returns complete enhanced amount WITHIN 2 days
  const retRes = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp'))
    .send({
      amount: 3000,
      remarks: 'Returning complete enhanced petty cash via UPI',
      attachments: ['https://example.com/upi-proof.jpg'],
      enhancedCreditId: String(credit._id),
    });
  assert.equal(retRes.status, 201);

  // Accounts confirms receipt -> balance reduced ONCE by ₹3,000, Base Limit unchanged (₹5,000), 0 penalty
  const confirmRes = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${retRes.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ remarks: 'Received in bank account' });
  assert.equal(confirmRes.status, 200);

  const creditDone = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(creditDone.status, 'RETURNED');
  assert.equal(creditDone.outstandingAmountPaise, 0);
  assert.equal(creditDone.returnedAmountPaise, 300000);
  assert.equal(creditDone.totalPenaltyPaise, 0);

  const wFinal = await walletOf(U.emp);
  assert.equal(wFinal.baseLimitPaise, 500000, 'Normal allowable petty cash limit must remain untouched');
  // ₹5,000 initial + ₹3,000 enhanced - ₹400 pending food - ₹1,000 lodging + ₹1,000 lodging paid - ₹3,000 enhanced returned = ₹4,600
  assert.equal(wFinal.balancePaise, 460000);

  // Attempting to confirm again must fail with 409 and never deduct twice
  const dupConfirm = await request(app)
    .post(`/api/expense/petty-cash/admin/enhanced/${credit._id}/confirm-return`)
    .set(as('accounts'))
    .send({ remarks: 'Duplicate attempt' });
  assert.equal(dupConfirm.status, 409);
  assert.equal((await walletOf(U.emp)).balancePaise, 460000, 'Wallet balance must never be deducted twice');
});

it('2. Option A overdue -> 0 penalty before deadline, 10% daily penalty after 2 days, no duplicate same-date penalty, stops when returned', async () => {
  const credit = await grantEnhancedPettyCash('emp', 2000, 'Overdue test');
  const draft = await createLegacyDraft(U.emp, { claimMode: 'LODGING', claimType: 'LODGING', amount: 800 });
  const sub = await request(app)
    .post(`/api/expense/claims/${draft._id}/submit`)
    .set(as('emp'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  assert.equal(sub.status, 200);

  await markClaimPaid(draft._id, 800);
  const dueCredit = await EnhancedPettyCashCredit.findById(credit._id).lean();
  const deadline = new Date(dueCredit.returnDeadlineAt);

  // 12 hours BEFORE deadline -> 0 penalty (approaching reminder sent)
  const beforeRes = await enhancedSvc.runDailyPenaltyCycle({ now: new Date(deadline.getTime() - 12 * 3600 * 1000), companyId });
  assert.equal(beforeRes.penaltiesApplied, 0);
  assert.equal(beforeRes.approachingNotified, 1);

  // 1 hour AFTER deadline (Day 1 overdue) -> 10% of ₹2,000 = ₹200
  const day1 = new Date(deadline.getTime() + 1 * 3600 * 1000);
  const d1Res = await enhancedSvc.runDailyPenaltyCycle({ now: day1, companyId });
  assert.equal(d1Res.penaltiesApplied, 1);

  // Running again 2 hours later on SAME date -> 0 duplicate penalty!
  const sameDayRes = await enhancedSvc.runDailyPenaltyCycle({ now: new Date(day1.getTime() + 60 * 1000), companyId });
  assert.equal(sameDayRes.penaltiesApplied, 0);
  assert.equal(sameDayRes.skippedDuplicateDate, 1);

  // Next day (+24h) -> another 10% (₹200) -> total ₹400
  const day2 = new Date(day1.getTime() + 24 * 3600 * 1000);
  const d2Res = await enhancedSvc.runDailyPenaltyCycle({ now: day2, companyId });
  assert.equal(d2Res.penaltiesApplied, 1);

  const afterPen = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(afterPen.totalPenaltyPaise, 40000, '2 overdue days × 10% of ₹2,000 = ₹400');
  const penRows = await EnhancedPettyCashPenalty.find({ enhancedCreditId: credit._id }).lean();
  assert.equal(penRows.length, 2);

  // Confirm return via Accounts -> penalties MUST stop completely
  const confirm = await request(app)
    .post(`/api/expense/petty-cash/admin/enhanced/${credit._id}/confirm-return`)
    .set(as('accounts'))
    .send({ remarks: 'Confirmed full cash return' });
  assert.equal(confirm.status, 200);

  const day3 = new Date(day2.getTime() + 24 * 3600 * 1000);
  const d3Res = await enhancedSvc.runDailyPenaltyCycle({ now: day3, companyId });
  assert.equal(d3Res.penaltiesApplied, 0, 'No further penalties after complete return');
  assert.equal((await EnhancedPettyCashCredit.findById(credit._id).lean()).totalPenaltyPaise, 40000);
});

it('3. Option B Defer -> Reporting Manager approves in Other Approvals (stays outstanding, next Lodging Claim prompts again), then RM rejects -> 2-day deadline & penalty', async () => {
  const credit = await grantEnhancedPettyCash('emp', 4000, 'Defer flow test');
  const draft1 = await createLegacyDraft(U.emp, { claimMode: 'LODGING', claimType: 'LODGING', amount: 900 });

  // Employee selects DEFER on Lodging Claim #1
  const sub1 = await request(app)
    .post(`/api/expense/claims/${draft1._id}/submit`)
    .set(as('emp'))
    .send({ enhancedPettyCashDecision: { action: 'DEFER', reason: 'Still on client route' } });
  assert.equal(sub1.status, 200);

  // Reporting Manager sees it in Other Approvals queue + /approvals count
  const rmQueue = await request(app).get('/api/expense/petty-cash/defer-requests/approvals?status=PENDING').set(as('rm'));
  assert.equal(rmQueue.status, 200);
  assert.equal(rmQueue.body.pendingCount, 1);
  const deferId1 = rmQueue.body.data[0]._id;

  const myApprovals = await request(app).get('/api/expense/approvals?status=PENDING').set(as('rm'));
  assert.equal(myApprovals.status, 200);
  assert.equal(myApprovals.body.enhancedDeferPendingCount, 1);
  assert.equal(myApprovals.body.isApprover, true);

  // Reporting Manager APPROVES defer request
  const approveRes = await request(app)
    .post(`/api/expense/petty-cash/defer-requests/${deferId1}/approve`)
    .set(as('rm'))
    .send({ remarks: 'Approved for ongoing trip' });
  assert.equal(approveRes.status, 200);

  const afterApprove = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(afterApprove.status, 'DEFERRED');
  assert.equal(afterApprove.outstandingAmountPaise, 400000, 'Defer approval must NOT treat enhanced amount as returned');

  // Admin Accounts overview shows approved defer
  const adminEnh = await request(app).get('/api/expense/petty-cash/admin/enhanced').set(as('accounts'));
  assert.equal(adminEnh.status, 200);
  assert.ok(adminEnh.body.approvedDefers.some((d) => String(d._id) === String(deferId1)));

  // Employee submits Lodging Claim #2 -> MUST prompt mandatory Return/Defer popup AGAIN!
  const draft2 = await createLegacyDraft(U.emp, { claimMode: 'LODGING', claimType: 'LODGING', amount: 700 });
  const blocked2 = await request(app).post(`/api/expense/claims/${draft2._id}/submit`).set(as('emp')).send({});
  assert.equal(blocked2.status, 422);
  assert.equal(blocked2.body.code, 'ENHANCED_PETTY_CASH_DECISION_REQUIRED');

  // Employee selects DEFER again -> Reporting Manager REJECTS -> 2-day deadline starts!
  const sub2 = await request(app)
    .post(`/api/expense/claims/${draft2._id}/submit`)
    .set(as('emp'))
    .send({ enhancedPettyCashDecision: { action: 'DEFER', reason: 'Need more days' } });
  assert.equal(sub2.status, 200);

  const rmQueue2 = await request(app).get('/api/expense/petty-cash/defer-requests/approvals?status=PENDING').set(as('rm'));
  const deferId2 = rmQueue2.body.data[0]._id;

  const rejRes = await request(app)
    .post(`/api/expense/petty-cash/defer-requests/${deferId2}/reject`)
    .set(as('rm'))
    .send({ remarks: 'Tour completed, return immediately' });
  assert.equal(rejRes.status, 200);

  const afterReject = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(afterReject.status, 'RETURN_DUE');
  assert.equal(afterReject.deadlineTrigger, 'DEFER_REJECTED');
  assert.equal(afterReject.outstandingAmountPaise, 400000, 'Rejected defer must require returning the full enhanced amount (₹4,000)');
  assert.ok(afterReject.returnDeadlineAt);

  // Fail to return within 2 days after rejection -> 10% daily penalty on full enhanced amount (10% of ₹4,000 = ₹400)
  const after2Days = new Date(new Date(afterReject.returnDeadlineAt).getTime() + 2 * 3600 * 1000);
  const penRes = await enhancedSvc.runDailyPenaltyCycle({ now: after2Days, companyId });
  assert.equal(penRes.penaltiesApplied, 1);
  assert.equal((await EnhancedPettyCashCredit.findById(credit._id).lean()).totalPenaltyPaise, 40000);

  // Clean up by returning this credit (₹4,000 enhanced + ₹400 penalty = ₹4,400)
  // Note: Test 2 also returned ₹2,000 + ₹400 penalty = ₹2,400, so balance before this confirm is ₹6,600 -> ₹6,600 - ₹4,400 = ₹2,200
  await request(app)
    .post(`/api/expense/petty-cash/admin/enhanced/${credit._id}/confirm-return`)
    .set(as('accounts'))
    .send({ remarks: 'Returned after rejection' });
  assert.equal((await walletOf(U.emp)).balancePaise, 220000);
  const closed3 = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(closed3.status, 'RETURNED');
  assert.equal(closed3.outstandingAmountPaise, 0);
  assert.equal(closed3.penaltyPaidPaise, 40000);
});

it('4. CRITICAL EXCEPTION: Return request pending with Accounts > 2 days applies ZERO penalty during Accounts pending period', async () => {
  const credit = await grantEnhancedPettyCash('emp2', 2500, 'Accounts delay test');
  const draft = await createLegacyDraft(U.emp2, { claimMode: 'LODGING', claimType: 'LODGING', amount: 500 });
  await request(app)
    .post(`/api/expense/claims/${draft._id}/submit`)
    .set(as('emp2'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  await markClaimPaid(draft._id, 500);

  const dueCredit = await EnhancedPettyCashCredit.findById(credit._id).lean();
  const deadline = new Date(dueCredit.returnDeadlineAt);

  // Employee submits complete return request BEFORE deadline; Accounts leaves it PENDING for 5 days!
  const retRes = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({
      amount: 2500,
      remarks: 'Transferred ₹2500 to company account',
      attachments: ['https://example.com/receipt.jpg'],
      enhancedCreditId: String(credit._id),
    });
  assert.equal(retRes.status, 201);

  const pendingCredit = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(pendingCredit.status, 'RETURN_REQUEST_PENDING_ACCOUNTS');
  assert.ok(pendingCredit.pendingAccountsSince);

  // Simulate Accounts keeping it pending for 5 days PAST the original 2-day deadline
  for (let dayOffset = 1; dayOffset <= 5; dayOffset++) {
    const simDate = new Date(deadline.getTime() + dayOffset * 24 * 3600 * 1000);
    const res = await enhancedSvc.runDailyPenaltyCycle({ now: simDate, companyId });
    assert.equal(res.penaltiesApplied, 0, `Day +${dayOffset}: ZERO penalty while pending with Accounts`);
  }

  assert.equal((await EnhancedPettyCashCredit.findById(credit._id).lean()).totalPenaltyPaise, 0);
  assert.equal(await EnhancedPettyCashPenalty.countDocuments({ enhancedCreditId: credit._id }), 0);

  // Accounts confirms on Day 6 via admin confirm-return endpoint -> approves the SAME pending return request & deducts ONCE
  const balBefore = (await walletOf(U.emp2)).balancePaise;
  const confirm = await request(app)
    .post(`/api/expense/petty-cash/admin/enhanced/${credit._id}/confirm-return`)
    .set(as('accounts'))
    .send({ remarks: 'Verified bank credit after delay' });
  assert.equal(confirm.status, 200);

  const balAfter = (await walletOf(U.emp2)).balancePaise;
  assert.equal(balBefore - balAfter, 250000, 'Wallet balance reduced exactly once by ₹2,500');
  const updatedRetReq = await PettyCashReturnRequest.findById(retRes.body.data._id).lean();
  assert.equal(updatedRetReq.status, 'APPROVED', 'Existing pending return request marked APPROVED');
  assert.equal((await EnhancedPettyCashCredit.findById(credit._id).lean()).totalPenaltyPaise, 0);
});

it('5. Multiple Enhanced Petty Cash credits tracked independently — returning one never closes another', async () => {
  const c1 = await grantEnhancedPettyCash('emp2', 1500, 'Trip 1 enhancement');
  const c2 = await grantEnhancedPettyCash('emp2', 2200, 'Trip 2 enhancement');

  const summaryBefore = await request(app).get('/api/expense/petty-cash/enhanced').set(as('emp2'));
  assert.equal(summaryBefore.status, 200);
  assert.equal(summaryBefore.body.data.requiresDecisionCredits.length, 2);
  assert.equal(summaryBefore.body.data.enhancedOutstanding, 3700);

  // Return ONLY c1 (₹1,500)
  const balBefore = (await walletOf(U.emp2)).balancePaise;
  const r1 = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({
      amount: 1500,
      remarks: 'Returning Trip 1 enhancement only',
      attachments: ['https://example.com/r1.jpg'],
      enhancedCreditId: String(c1._id),
    });
  assert.equal(r1.status, 201);

  const approve1 = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${r1.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ remarks: 'Confirmed Trip 1 return' });
  assert.equal(approve1.status, 200);

  const c1After = await EnhancedPettyCashCredit.findById(c1._id).lean();
  const c2After = await EnhancedPettyCashCredit.findById(c2._id).lean();
  assert.equal(c1After.status, 'RETURNED');
  assert.equal(c1After.outstandingAmountPaise, 0);
  assert.equal(c2After.status, 'AWAITING_LODGING_DECISION', 'Credit #2 must remain open and untouched');
  assert.equal(c2After.outstandingAmountPaise, 220000, 'Credit #2 full ₹2,200 must remain outstanding');

  const balAfter = (await walletOf(U.emp2)).balancePaise;
  assert.equal(balBefore - balAfter, 150000, 'Balance reduced strictly once by ₹1,500');
  assert.equal((await walletOf(U.emp2)).baseLimitPaise, 500000, 'Base Limit untouched at ₹5,000');
});

it('6. Accounts rejects a pending enhanced return request -> employee can resubmit; 0 penalty within 2-day concession, penalty charged once 2-day concession is crossed', async () => {
  // Use the still-open c2 (₹2,200) on emp2
  const openCredit = await EnhancedPettyCashCredit.findOne({ companyId, employeeId: U.emp2._id, status: 'AWAITING_LODGING_DECISION' }).lean();
  assert.ok(openCredit, 'Expected open enhanced credit c2');

  const draft = await createLegacyDraft(U.emp2, { claimMode: 'LODGING', claimType: 'LODGING', amount: 600 });
  await request(app)
    .post(`/api/expense/claims/${draft._id}/submit`)
    .set(as('emp2'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  await markClaimPaid(draft._id, 600);

  const dueBefore = await EnhancedPettyCashCredit.findById(openCredit._id).lean();
  const origDeadline = new Date(dueBefore.returnDeadlineAt);

  // 1) Employee submits return request within 2-day concession; Accounts rejects within 2-day concession -> 0 penalty, deadline NOT extended, employee can resubmit
  const rRes1 = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({
      amount: 2200,
      remarks: 'Returning ₹2200 enhancement (attempt 1)',
      attachments: ['https://example.com/blurry1.jpg'],
      enhancedCreditId: String(openCredit._id),
    });
  assert.equal(rRes1.status, 201);

  const rej1 = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${rRes1.body.data._id}/reject`)
    .set(as('accounts'))
    .send({ remarks: 'Proof photo unclear, please re-upload' });
  assert.equal(rej1.status, 200);

  const afterRej1 = await EnhancedPettyCashCredit.findById(openCredit._id).lean();
  assert.equal(afterRej1.status, 'RETURN_DUE');
  assert.equal(new Date(afterRej1.returnDeadlineAt).getTime(), origDeadline.getTime(), 'Deadline must NOT be extended on rejection');
  assert.equal(afterRej1.totalPenaltyPaise, 0, '0 penalty while still within 2-day concession limit');

  // 2) Employee resubmits return request; simulate Accounts rejecting it AFTER the 2-day concession limit has already been crossed
  const rRes2 = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({
      amount: 2200,
      remarks: 'Resubmitting ₹2200 enhancement (attempt 2)',
      attachments: ['https://example.com/blurry2.jpg'],
      enhancedCreditId: String(openCredit._id),
    });
  assert.equal(rRes2.status, 201);

  // Move returnDeadlineAt to 1 day ago so 2-day concession is now crossed at rejection time
  const pastDeadline = new Date(Date.now() - 24 * 3600 * 1000);
  await EnhancedPettyCashCredit.updateOne(
    { _id: openCredit._id },
    { $set: { returnDeadlineAt: pastDeadline, pendingAccountsSince: new Date(Date.now() - 3 * 24 * 3600 * 1000) } }
  );

  const rej2 = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${rRes2.body.data._id}/reject`)
    .set(as('accounts'))
    .send({ remarks: 'Still invalid proof after deadline' });
  assert.equal(rej2.status, 200);

  const afterRej2 = await EnhancedPettyCashCredit.findById(openCredit._id).lean();
  assert.equal(afterRej2.status, 'RETURN_DUE');
  assert.equal(new Date(afterRej2.returnDeadlineAt).getTime(), pastDeadline.getTime(), 'Deadline must NOT be pushed forward');
  assert.equal(afterRej2.totalPenaltyPaise, 22000, '10% daily penalty (₹220) MUST be charged once 2-day concession limit is crossed');

  // 3) Employee submitting only principal (₹2,200) without the ₹220 penalty is rejected (422);
  //    submitting combined enhanced + penalty (₹2,420) succeeds immediately after rejection
  const rRes3OnlyPrincipal = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({
      amount: 2200,
      remarks: 'Attempt principal only without penalty',
      attachments: ['https://example.com/clear.jpg'],
      enhancedCreditId: String(openCredit._id),
    });
  assert.equal(rRes3OnlyPrincipal.status, 422, 'Principal-only return must be rejected when penalty is unpaid');

  const rRes3 = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({
      amount: 2420,
      remarks: 'Resubmitting valid proof for enhanced + penalty (attempt 3)',
      attachments: ['https://example.com/clear.jpg'],
      enhancedCreditId: String(openCredit._id),
    });
  assert.equal(rRes3.status, 201, 'Employee must be able to resubmit combined enhanced + penalty return request after Accounts rejection');
  assert.equal(rRes3.body.data.enhancedPrincipal, 2200);
  assert.equal(rRes3.body.data.penaltyAmount, 220);

  // Clean up by approving the valid resubmitted return (₹2,420)
  const app3 = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${rRes3.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 2420, remarks: 'Verified clear proof' });
  assert.equal(app3.status, 200);
  const closedOpen = await EnhancedPettyCashCredit.findById(openCredit._id).lean();
  assert.equal(closedOpen.status, 'RETURNED');
  assert.equal(closedOpen.outstandingAmountPaise, 0);
  assert.equal(closedOpen.penaltyPaidPaise, 22000);
});

it('7. Company Enhancement 2-Level Approval: 1. Reporting Manager -> 2. Dept. VP -> Accounts Admin (Accounts blocked until both approve; rejection stops flow)', async () => {
  // Employee creates Company enhancement request
  const createRes = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('emp'))
    .send({ amount: 1800, reason: 'Two-level approval test', providerType: 'COMPANY' });
  assert.equal(createRes.status, 201);
  const reqId = createRes.body.data._id;
  assert.equal(createRes.body.data.status, 'PENDING_RM_APPROVAL');
  assert.equal(createRes.body.data.sameRmAndVp, false);
  assert.equal(createRes.body.data.rmApproval.status, 'PENDING');
  assert.equal(createRes.body.data.vpApproval.status, 'PENDING');

  // Accounts Admin CANNOT approve yet (409)
  const accEarly = await request(app)
    .post(`/api/expense/petty-cash/admin/requests/${reqId}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 1800, remarks: 'Premature attempt' });
  assert.equal(accEarly.status, 409);

  // Dept. VP CANNOT see it in pending queue or approve before RM approves
  const vpEarlyQ = await request(app).get('/api/expense/petty-cash/enhancement-approvals?status=PENDING').set(as('vp'));
  assert.equal(vpEarlyQ.status, 200);
  assert.equal(vpEarlyQ.body.data.some((r) => String(r._id) === String(reqId)), false);

  const vpEarlyApp = await request(app)
    .post(`/api/expense/petty-cash/enhancement-approvals/${reqId}/approve`)
    .set(as('vp'))
    .send({ remarks: 'Too early' });
  assert.equal(vpEarlyApp.status, 403);

  // RM sees it in Other Approvals & approves Step 1 -> moves to PENDING_VP_APPROVAL
  const rmQ = await request(app).get('/api/expense/petty-cash/enhancement-approvals?status=PENDING').set(as('rm'));
  assert.equal(rmQ.status, 200);
  assert.ok(rmQ.body.data.some((r) => String(r._id) === String(reqId) && r.myApprovalStage === 'RM'));

  const rmApp = await request(app)
    .post(`/api/expense/petty-cash/enhancement-approvals/${reqId}/approve`)
    .set(as('rm'))
    .send({ remarks: 'Approved by RM' });
  assert.equal(rmApp.status, 200);
  assert.equal(rmApp.body.nextStatus, 'PENDING_VP_APPROVAL');

  // Accounts Admin STILL cannot approve while awaiting Dept. VP (409)
  const accMid = await request(app)
    .post(`/api/expense/petty-cash/admin/requests/${reqId}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 1800, remarks: 'Still premature' });
  assert.equal(accMid.status, 409);

  // Dept. VP now sees it in Other Approvals & approves Step 2 -> moves to PENDING (Accounts Admin)
  const vpQ = await request(app).get('/api/expense/petty-cash/enhancement-approvals?status=PENDING').set(as('vp'));
  assert.equal(vpQ.status, 200);
  assert.ok(vpQ.body.data.some((r) => String(r._id) === String(reqId) && r.myApprovalStage === 'VP'));

  const vpApp = await request(app)
    .post(`/api/expense/petty-cash/enhancement-approvals/${reqId}/approve`)
    .set(as('vp'))
    .send({ remarks: 'Approved by Dept VP' });
  assert.equal(vpApp.status, 200);
  assert.equal(vpApp.body.nextStatus, 'PENDING');

  // Now Accounts Admin can approve & credit!
  const accOk = await request(app)
    .post(`/api/expense/petty-cash/admin/requests/${reqId}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 1800, remarks: 'Credited after RM + VP approvals' });
  assert.equal(accOk.status, 200);
  assert.equal(accOk.body.data.status, 'FULFILLED');

  // Also test RM Rejection stops the flow before Dept. VP & Accounts
  const createRej = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('emp'))
    .send({ amount: 900, reason: 'Will be rejected by RM', providerType: 'COMPANY' });
  assert.equal(createRej.status, 201);
  const rejId = createRej.body.data._id;

  const rmRej = await request(app)
    .post(`/api/expense/petty-cash/enhancement-approvals/${rejId}/reject`)
    .set(as('rm'))
    .send({ remarks: 'Not required for this trip' });
  assert.equal(rmRej.status, 200);
  assert.equal(rmRej.body.nextStatus, 'REJECTED');
  assert.equal((await PettyCashRequest.findById(rejId).lean()).status, 'REJECTED');
});

it('8. When Reporting Manager and Dept. VP are the SAME user -> ONLY ONE approval request is shown and one approval sends it directly to Accounts Admin', async () => {
  // empSame has reportsTo = U.vp, AND U.vp is also the Dept. VP!
  const createRes = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('empSame'))
    .send({ amount: 1600, reason: 'Same RM and VP test', providerType: 'COMPANY' });
  assert.equal(createRes.status, 201);
  const reqId = createRes.body.data._id;
  assert.equal(createRes.body.data.status, 'PENDING_RM_APPROVAL');
  assert.equal(createRes.body.data.sameRmAndVp, true, 'Must detect Reporting Manager === Dept. VP');
  assert.equal(createRes.body.data.rmApproval.status, 'PENDING');
  assert.equal(createRes.body.data.vpApproval.status, 'NOT_REQUIRED', 'Must NOT create a duplicate 2nd pending approval for the same user');

  // U.vp sees STRICTLY ONE approval request in Other Approvals (with stage RM_AND_VP)
  const vpQ = await request(app).get('/api/expense/petty-cash/enhancement-approvals?status=PENDING').set(as('vp'));
  assert.equal(vpQ.status, 200);
  const matches = vpQ.body.data.filter((r) => String(r._id) === String(reqId));
  assert.equal(matches.length, 1, 'Same RM & Dept. VP must see strictly ONE request');
  assert.equal(matches[0].myApprovalStage, 'RM_AND_VP');

  // Approving ONCE clears both RM & VP and moves directly to PENDING (Accounts Admin)
  const approveOnce = await request(app)
    .post(`/api/expense/petty-cash/enhancement-approvals/${reqId}/approve`)
    .set(as('vp'))
    .send({ remarks: 'Approved once as RM & Dept. VP' });
  assert.equal(approveOnce.status, 200);
  assert.equal(approveOnce.body.nextStatus, 'PENDING', 'Must go straight to Accounts Admin after single approval');
  assert.equal(approveOnce.body.data.rmApproval.status, 'APPROVED');
  assert.equal(approveOnce.body.data.vpApproval.status, 'APPROVED');

  // Accounts Admin can now immediately credit it
  const accOk = await request(app)
    .post(`/api/expense/petty-cash/admin/requests/${reqId}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 1600, remarks: 'Credited after combined RM/VP approval' });
  assert.equal(accOk.status, 200);
  assert.equal(accOk.body.data.status, 'FULFILLED');
});

it('9. Team Lead advances are NOT enhanced petty cash, cannot be edited/deleted by employee, TL can accept/reject anytime, and returns (Company & TL) never ask for RM/VP approval', async () => {
  // Designate U.rm as an Advance Provider (Team Lead) and give them balance
  await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.rm._id}/enable`).set(as('accounts')).send({ enabled: true });
  await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.rm._id}/topup`).set(as('accounts'))
    .send({ amount: 10000, reason: 'TL base allocation', idempotencyKey: `tl-init-${new mongoose.Types.ObjectId()}` });
  const setProv = await request(app)
    .post(`/api/expense/petty-cash/admin/wallets/${U.rm._id}/advance-provider`)
    .set(as('accounts'))
    .send({ isAdvanceProvider: true });
  assert.equal(setProv.status, 200);

  // Fresh employee wallet for empSame (clear any prior enhanced credits for clean check)
  await EnhancedPettyCashCredit.deleteMany({ companyId, employeeId: U.empSame._id });
  await request(app).post(`/api/expense/petty-cash/admin/wallets/${U.empSame._id}/enable`).set(as('accounts')).send({ enabled: true });

  // 1) Employee sends enhancement request to Team Lead (U.rm) -> goes straight to PENDING (NO RM/VP approval!)
  const tlReq = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('empSame'))
    .send({ amount: 1500, reason: 'Urgent tour advance from Team Lead', providerType: 'TEAM_LEAD', providerEmployeeId: String(U.rm._id) });
  assert.equal(tlReq.status, 201, JSON.stringify(tlReq.body));
  assert.equal(tlReq.body.data.status, 'PENDING');
  const tlReqId = tlReq.body.data._id;

  // 2) Employee CANNOT edit or delete a Team Lead request (409)
  const editTry = await request(app)
    .put(`/api/expense/petty-cash/requests/${tlReqId}`)
    .set(as('empSame'))
    .send({ amount: 1700, reason: 'Try edit TL request', providerType: 'TEAM_LEAD', providerEmployeeId: String(U.rm._id) });
  assert.equal(editTry.status, 409);

  const delTry = await request(app)
    .delete(`/api/expense/petty-cash/requests/${tlReqId}`)
    .set(as('empSame'));
  assert.equal(delTry.status, 409);

  // 3) Team Lead submits advance & Employee accepts -> transfers balance, ZERO EnhancedPettyCashCredit created
  const tlSub = await request(app)
    .post(`/api/expense/petty-cash/team-lead/requests/${tlReqId}/submit`)
    .set(as('rm'))
    .send({ amount: 1500, proofs: ['https://example.com/tl-proof.jpg'], remarks: 'Sent via UPI' });
  assert.equal(tlSub.status, 200, JSON.stringify(tlSub.body));

  const empAcc = await request(app)
    .post(`/api/expense/petty-cash/requests/${tlReqId}/accept`)
    .set(as('empSame'));
  assert.equal(empAcc.status, 200, JSON.stringify(empAcc.body));

  const enhCountAfterTl = await EnhancedPettyCashCredit.countDocuments({ companyId, employeeId: U.empSame._id });
  assert.equal(enhCountAfterTl, 0, 'Team Lead advance MUST NOT create an EnhancedPettyCashCredit');

  // Submitting a Lodging Claim after Team Lead advance MUST NOT prompt/require Return/Defer decision
  const lodgingAfterTl = await createLegacyDraft(U.empSame, { claimMode: 'LODGING', claimType: 'LODGING', amount: 400 });
  const subLodging = await request(app)
    .post(`/api/expense/claims/${lodgingAfterTl._id}/submit`)
    .set(as('empSame'))
    .send({});
  assert.equal(subLodging.status, 200, JSON.stringify(subLodging.body));

  // 4) Another Team Lead request -> Team Lead can reject at any time
  const tlReq2 = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('empSame'))
    .send({ amount: 500, reason: 'Second TL advance test', providerType: 'TEAM_LEAD', providerEmployeeId: String(U.rm._id) });
  assert.equal(tlReq2.status, 201);
  const tlRej = await request(app)
    .post(`/api/expense/petty-cash/team-lead/requests/${tlReq2.body.data._id}/reject`)
    .set(as('rm'))
    .send({ remarks: 'Not needed right now' });
  assert.equal(tlRej.status, 200);
  assert.equal(tlRej.body.data.status, 'REJECTED');

  // 5) Return Requests (BOTH Company and Team Lead) go straight to PENDING — NEVER ask for RM / Dept. VP approval
  const retComp = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('empSame'))
    .send({ amount: 500, remarks: 'Returning excess to Company', attachments: ['https://example.com/rc.jpg'], recipientType: 'COMPANY' });
  assert.equal(retComp.status, 201, JSON.stringify(retComp.body));
  assert.equal(retComp.body.data.status, 'PENDING');

  const retTl = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('empSame'))
    .send({ amount: 500, remarks: 'Returning excess to Team Lead', attachments: ['https://example.com/rt.jpg'], recipientType: 'TEAM_LEAD', recipientEmployeeId: String(U.rm._id) });
  assert.equal(retTl.status, 201, JSON.stringify(retTl.body));
  assert.equal(retTl.body.data.status, 'PENDING');

  // Verify neither return request appeared in RM/VP enhancement-approvals queue
  const vpQueue = await request(app).get('/api/expense/petty-cash/enhancement-approvals?status=PENDING').set(as('vp'));
  assert.equal(vpQueue.status, 200);
  assert.equal(vpQueue.body.data.length, 0);
});

it('10. Dynamic Petty Cash Rules: ONLY Super Admin / Company Admin can view & edit rules (Accounts & HR get 403); toggles, penalty %, and concession days work dynamically', async () => {
  // Accounts Admin & HR Admin are strictly blocked (403) from viewing or editing rules
  assert.equal((await request(app).get('/api/expense/petty-cash/admin/settings').set(as('accounts'))).status, 403);
  assert.equal((await request(app).put('/api/expense/petty-cash/admin/settings').set(as('accounts')).send({ penaltyRatePercent: 5 })).status, 403);
  assert.equal((await request(app).get('/api/expense/petty-cash/admin/settings').set(as('hrAdmin'))).status, 403);
  assert.equal((await request(app).put('/api/expense/petty-cash/admin/settings').set(as('hrAdmin')).send({ penaltyRatePercent: 5 })).status, 403);
  assert.equal((await request(app).get('/api/expense/petty-cash/admin/summary').set(as('accounts'))).body.data.canConfigureRules, false);
  assert.equal((await request(app).get('/api/expense/petty-cash/admin/summary').set(as('admin'))).body.data.canConfigureRules, true);

  // Default settings: RM=ON, VP=ON, penalty=10%, grace=2 days (Company Admin)
  const getDef = await request(app).get('/api/expense/petty-cash/admin/settings').set(as('admin'));
  assert.equal(getDef.status, 200);
  assert.equal(getDef.body.data.requireRmApproval, true);
  assert.equal(getDef.body.data.requireVpApproval, true);
  assert.equal(getDef.body.data.penaltyRatePercent, 10);
  assert.equal(getDef.body.data.gracePeriodDays, 2);

  // A. Only RM ON (VP OFF) -> RM approve goes straight to PENDING (Accounts)
  let up = await request(app).put('/api/expense/petty-cash/admin/settings').set(as('admin'))
    .send({ requireRmApproval: true, requireVpApproval: false });
  assert.equal(up.status, 200);
  let cr = await request(app).post('/api/expense/petty-cash/requests').set(as('emp'))
    .send({ amount: 500, reason: 'RM only dynamic test', providerType: 'COMPANY' });
  assert.equal(cr.status, 201);
  assert.equal(cr.body.data.status, 'PENDING_RM_APPROVAL');
  assert.equal(cr.body.data.vpApproval.status, 'NOT_REQUIRED');
  const rmOk = await request(app).post(`/api/expense/petty-cash/enhancement-approvals/${cr.body.data._id}/approve`).set(as('rm'))
    .send({ remarks: 'Approved RM only' });
  assert.equal(rmOk.status, 200);
  assert.equal(rmOk.body.nextStatus, 'PENDING');
  await request(app).post(`/api/expense/petty-cash/admin/requests/${cr.body.data._id}/reject`).set(as('accounts')).send({ remarks: 'Cleanup' });

  // B. Only Dept. VP ON (RM OFF) -> starts directly at PENDING_VP_APPROVAL
  up = await request(app).put('/api/expense/petty-cash/admin/settings').set(as('admin'))
    .send({ requireRmApproval: false, requireVpApproval: true });
  assert.equal(up.status, 200);
  cr = await request(app).post('/api/expense/petty-cash/requests').set(as('emp'))
    .send({ amount: 500, reason: 'VP only dynamic test', providerType: 'COMPANY' });
  assert.equal(cr.status, 201);
  assert.equal(cr.body.data.status, 'PENDING_VP_APPROVAL');
  assert.equal(cr.body.data.rmApproval.status, 'NOT_REQUIRED');
  const vpOk = await request(app).post(`/api/expense/petty-cash/enhancement-approvals/${cr.body.data._id}/approve`).set(as('vp'))
    .send({ remarks: 'Approved VP only' });
  assert.equal(vpOk.status, 200);
  assert.equal(vpOk.body.nextStatus, 'PENDING');
  await request(app).post(`/api/expense/petty-cash/admin/requests/${cr.body.data._id}/reject`).set(as('accounts')).send({ remarks: 'Cleanup' });

  // C. Both OFF -> starts directly at PENDING (Accounts) + dynamic 5% penalty & 4-day concession!
  up = await request(app).put('/api/expense/petty-cash/admin/settings').set(as('admin'))
    .send({ requireRmApproval: false, requireVpApproval: false, penaltyRatePercent: 5, gracePeriodDays: 4 });
  assert.equal(up.status, 200);
  assert.equal(up.body.data.penaltyRatePercent, 5);
  assert.equal(up.body.data.gracePeriodDays, 4);

  await EnhancedPettyCashCredit.deleteMany({ companyId, employeeId: U.empSame._id });
  const directReq = await request(app).post('/api/expense/petty-cash/requests').set(as('empSame'))
    .send({ amount: 2000, reason: 'Direct to Accounts dynamic test', providerType: 'COMPANY' });
  assert.equal(directReq.status, 201);
  assert.equal(directReq.body.data.status, 'PENDING');

  const directAcc = await request(app).post(`/api/expense/petty-cash/admin/requests/${directReq.body.data._id}/approve`).set(as('accounts'))
    .send({ approvedAmount: 2000, remarks: 'Direct credit' });
  assert.equal(directAcc.status, 200);

  const lClaim = await createLegacyDraft(U.empSame, { claimMode: 'LODGING', claimType: 'LODGING', amount: 300 });
  const sub = await request(app).post(`/api/expense/claims/${lClaim._id}/submit`).set(as('empSame'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  assert.equal(sub.status, 200);
  await markClaimPaid(lClaim._id, 300);
  const credit = await EnhancedPettyCashCredit.findOne({ companyId, employeeId: U.empSame._id, status: 'RETURN_DUE' }).lean();
  assert.ok(credit, 'Credit should be RETURN_DUE after Lodging Claim Paid');
  const diffDays = Math.round((new Date(credit.returnDeadlineAt).getTime() - new Date(credit.deadlineTriggeredAt).getTime()) / (24 * 3600 * 1000));
  assert.equal(diffDays, 4, 'Concession deadline must dynamically use 4 days');

  // At trigger + 3 days (within 4-day concession): 0 penalty
  const withinConcession = await enhancedSvc.runDailyPenaltyCycle({
    now: new Date(new Date(credit.deadlineTriggeredAt).getTime() + 3 * 24 * 3600 * 1000),
    companyId,
  });
  assert.equal(withinConcession.penaltiesApplied, 0);

  // At trigger + 4 days + 2 hours: 5% penalty on ₹2,000 = ₹100!
  const afterConcession = await enhancedSvc.runDailyPenaltyCycle({
    now: new Date(new Date(credit.deadlineTriggeredAt).getTime() + (4 * 24 + 2) * 3600 * 1000),
    companyId,
  });
  assert.equal(afterConcession.penaltiesApplied, 1);
  const penDoc = await EnhancedPettyCashPenalty.findOne({ enhancedCreditId: credit._id }).lean();
  assert.equal(penDoc.ratePercent, 5);
  assert.equal(penDoc.penaltyAmountPaise, 10000); // 5% of ₹2,000 = ₹100

  // Restore defaults
  await request(app).put('/api/expense/petty-cash/admin/settings').set(as('admin'))
    .send({ requireRmApproval: true, requireVpApproval: true, penaltyRatePercent: 10, gracePeriodDays: 2 });
});

it('11. HR Admin can view & export all Petty Cash data (read-only), but gets 403 on approve, reject, adjust, base-limit, and settings', async () => {
  // All READ & EXPORT endpoints return 200 for HR Admin
  const sumRes = await request(app).get('/api/expense/petty-cash/admin/summary').set(as('hrAdmin'));
  assert.equal(sumRes.status, 200);
  assert.equal(sumRes.body.data.canManage, false, 'HR Admin must be marked read-only (canManage: false)');
  assert.equal(sumRes.body.data.canConfigureRules, false, 'HR Admin cannot view/edit petty cash rules');

  for (const url of [
    '/api/expense/petty-cash/admin/wallets',
    `/api/expense/petty-cash/admin/wallets/${U.emp._id}`,
    '/api/expense/petty-cash/admin/requests',
    '/api/expense/petty-cash/admin/return-requests',
    '/api/expense/petty-cash/admin/enhanced',
    `/api/expense/petty-cash/admin/enhanced/${U.emp._id}/history`,
    '/api/expense/petty-cash/admin/reports',
    '/api/expense/petty-cash/admin/wallets/export-excel',
    '/api/expense/petty-cash/admin/ledgers/export-excel',
  ]) {
    const r = await request(app).get(url).set(as('hrAdmin'));
    assert.equal(r.status, 200, `Expected HR Admin GET ${url} to succeed, got ${r.status}`);
  }

  // All WRITE / MUTATION endpoints return 403 for HR Admin
  const dummyId = new mongoose.Types.ObjectId();
  for (const [method, url, body] of [
    ['post', `/api/expense/petty-cash/admin/wallets/${U.emp._id}/enable`, { enabled: true }],
    ['post', `/api/expense/petty-cash/admin/wallets/${U.emp._id}/base-limit`, { baseLimit: 9000, reason: 'HR attempt' }],
    ['post', `/api/expense/petty-cash/admin/wallets/${U.emp._id}/adjust`, { direction: 'CR', amount: 100, reason: 'HR attempt', idempotencyKey: key() }],
    ['post', `/api/expense/petty-cash/admin/wallets/${U.emp._id}/topup`, { amount: 100, reason: 'HR attempt', idempotencyKey: key() }],
    ['post', `/api/expense/petty-cash/admin/wallets/${U.emp._id}/advance-provider`, { isAdvanceProvider: true }],
    ['post', `/api/expense/petty-cash/admin/requests/${dummyId}/approve`, { approvedAmount: 100 }],
    ['post', `/api/expense/petty-cash/admin/requests/${dummyId}/reject`, { remarks: 'HR reject' }],
    ['post', `/api/expense/petty-cash/admin/return-requests/${dummyId}/approve`, { remarks: 'HR approve' }],
    ['post', `/api/expense/petty-cash/admin/return-requests/${dummyId}/reject`, { remarks: 'HR reject' }],
    ['post', `/api/expense/petty-cash/admin/enhanced/${dummyId}/confirm-return`, { remarks: 'HR confirm' }],
    ['post', '/api/expense/petty-cash/admin/enhanced/run-penalties', {}],
    ['put', '/api/expense/petty-cash/admin/settings', { penaltyRatePercent: 20 }],
  ]) {
    const r = await request(app)[method](url).set(as('hrAdmin')).send(body);
    assert.equal(r.status, 403, `Expected HR Admin ${method.toUpperCase()} ${url} to be 403, got ${r.status}`);
  }
});

it('12. Visibility & Admin Override: AWAITING RM / AWAITING DEPT. VP / TEAM_LEAD requests are hidden from Accounts & HR Admins, visible ONLY to Super/Company Admin who can act on them', async () => {
  // Ensure default 2-level rules (RM=ON, VP=ON)
  await request(app).put('/api/expense/petty-cash/admin/settings').set(as('admin'))
    .send({ requireRmApproval: true, requireVpApproval: true });

  // Create 1) Company request waiting for RM (PENDING_RM_APPROVAL)
  const compReqRes = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('emp'))
    .send({ amount: 1500, reason: 'Visibility check company RM', providerType: 'COMPANY' });
  assert.equal(compReqRes.status, 201, JSON.stringify(compReqRes.body));
  const compReqId = compReqRes.body.data._id;
  assert.equal(compReqRes.body.data.status, 'PENDING_RM_APPROVAL');

  // Create 2) Team Lead request (PENDING, providerType TEAM_LEAD)
  const tlReqRes = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('emp'))
    .send({ amount: 700, reason: 'Visibility check TL', providerType: 'TEAM_LEAD', providerEmployeeId: String(U.rm._id) });
  assert.equal(tlReqRes.status, 201, JSON.stringify(tlReqRes.body));
  const tlReqId = tlReqRes.body.data._id;
  assert.equal(tlReqRes.body.data.status, 'PENDING');
  assert.equal(tlReqRes.body.data.providerType, 'TEAM_LEAD');

  // Accounts Admin MUST NOT see either request (even when filtering explicitly)
  for (const roleKey of ['accounts', 'hrAdmin']) {
    const allList = await request(app).get('/api/expense/petty-cash/admin/requests?limit=200').set(as(roleKey));
    assert.equal(allList.status, 200);
    const ids = (allList.body.data || []).map((x) => String(x._id));
    assert.ok(!ids.includes(String(compReqId)), `${roleKey} must NOT see PENDING_RM_APPROVAL request`);
    assert.ok(!ids.includes(String(tlReqId)), `${roleKey} must NOT see TEAM_LEAD request`);

    const rmFiltered = await request(app).get('/api/expense/petty-cash/admin/requests?status=PENDING_RM_APPROVAL').set(as(roleKey));
    assert.equal(rmFiltered.status, 200);
    assert.equal((rmFiltered.body.data || []).length, 0, `${roleKey} querying PENDING_RM_APPROVAL must get 0 rows`);

    const tlFiltered = await request(app).get('/api/expense/petty-cash/admin/requests?providerType=TEAM_LEAD').set(as(roleKey));
    assert.equal(tlFiltered.status, 200);
    assert.equal((tlFiltered.body.data || []).length, 0, `${roleKey} querying TEAM_LEAD must get 0 rows`);
  }

  // Company Admin MUST see BOTH requests
  const adminList = await request(app).get('/api/expense/petty-cash/admin/requests?limit=200').set(as('admin'));
  assert.equal(adminList.status, 200);
  const adminIds = (adminList.body.data || []).map((x) => String(x._id));
  assert.ok(adminIds.includes(String(compReqId)), 'Company Admin must see PENDING_RM_APPROVAL request');
  assert.ok(adminIds.includes(String(tlReqId)), 'Company Admin must see TEAM_LEAD request');

  // Company Admin can approve RM step -> advances to PENDING_VP_APPROVAL (still hidden from Accounts & HR!)
  const adminApproveRm = await request(app)
    .post(`/api/expense/petty-cash/enhancement-approvals/${compReqId}/approve`)
    .set(as('admin'))
    .send({ remarks: 'Admin approved RM step' });
  assert.equal(adminApproveRm.status, 200, JSON.stringify(adminApproveRm.body));
  assert.equal(adminApproveRm.body.nextStatus, 'PENDING_VP_APPROVAL');

  const accAfterRm = await request(app).get('/api/expense/petty-cash/admin/requests?limit=200').set(as('accounts'));
  assert.ok(!(accAfterRm.body.data || []).some((x) => String(x._id) === String(compReqId)), 'Accounts still must NOT see PENDING_VP_APPROVAL');

  // Company Admin approves VP step -> reaches PENDING (Accounts) -> NOW visible to Accounts & HR!
  const adminApproveVp = await request(app)
    .post(`/api/expense/petty-cash/enhancement-approvals/${compReqId}/approve`)
    .set(as('admin'))
    .send({ remarks: 'Admin approved VP step' });
  assert.equal(adminApproveVp.status, 200, JSON.stringify(adminApproveVp.body));
  assert.equal(adminApproveVp.body.nextStatus, 'PENDING');

  const accAfterVp = await request(app).get('/api/expense/petty-cash/admin/requests?limit=200').set(as('accounts'));
  assert.ok((accAfterVp.body.data || []).some((x) => String(x._id) === String(compReqId)), 'Accounts MUST see request once it reaches PENDING');

  // Accounts Admin cannot act on Team Lead request (403)
  const accTlFail = await request(app)
    .post(`/api/expense/petty-cash/team-lead/requests/${tlReqId}/reject`)
    .set(as('accounts'))
    .send({ remarks: 'Accounts trying TL reject' });
  assert.equal(accTlFail.status, 403);

  // Company Admin CAN act on Team Lead request (approve/submit without proof override, or reject)
  const adminTlApprove = await request(app)
    .post(`/api/expense/petty-cash/team-lead/requests/${tlReqId}/submit`)
    .set(as('admin'))
    .send({ approvedAmount: 700, remarks: 'Company Admin approved TL advance' });
  assert.equal(adminTlApprove.status, 200, JSON.stringify(adminTlApprove.body));
  assert.equal(adminTlApprove.body.data.status, 'AWAITING_EMPLOYEE_ACCEPTANCE');

  // Create one more TL request to verify Company Admin can reject it too
  const tlReq2 = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('emp'))
    .send({ amount: 400, reason: 'Admin TL reject test', providerType: 'TEAM_LEAD', providerEmployeeId: String(U.rm._id) });
  assert.equal(tlReq2.status, 201);
  const adminTlRej = await request(app)
    .post(`/api/expense/petty-cash/team-lead/requests/${tlReq2.body.data._id}/reject`)
    .set(as('admin'))
    .send({ remarks: 'Admin rejected TL request' });
  assert.equal(adminTlRej.status, 200, JSON.stringify(adminTlRej.body));
  assert.equal(adminTlRej.body.data.status, 'REJECTED');
});

it('13. Defer Rejected by RM: employee returns ONLY enhanced amount (NOT extra above Base Limit) and can submit return even with NEGATIVE petty cash balance', async () => {
  // Ensure clean defaults (10% penalty, 2-day concession) and clean enhanced credits for emp2
  await request(app).put('/api/expense/petty-cash/admin/settings').set(as('admin'))
    .send({ requireRmApproval: true, requireVpApproval: true, penaltyRatePercent: 10, gracePeriodDays: 2 });
  await EnhancedPettyCashCredit.deleteMany({ companyId, employeeId: U.emp2._id });
  await PettyCashReturnRequest.deleteMany({ companyId, employeeId: U.emp2._id, status: 'PENDING' });

  // Bring emp2 to exact Base Limit (₹5,000) first if needed
  const wInit = await walletOf(U.emp2);
  if (wInit.balancePaise !== wInit.baseLimitPaise) {
    const diff = wInit.baseLimitPaise - wInit.balancePaise;
    await request(app)
      .post(`/api/expense/petty-cash/admin/wallets/${U.emp2._id}/adjust`)
      .set(as('accounts'))
      .send({
        direction: diff > 0 ? 'CR' : 'DR',
        amount: Math.abs(diff) / 100,
        reason: 'Reset balance to base limit for Test 13',
        idempotencyKey: key(),
      });
  }

  // Grant ₹5,000 enhanced -> Balance = ₹10,000, Base Limit = ₹5,000
  const credit = await grantEnhancedPettyCash('emp2', 5000, 'Defer reject enhanced amount test');
  // Submit Lodging Claim of ₹3,600 choosing DEFER -> Balance = ₹6,400 (extra above base would be ₹1,400, but enhanced is ₹5,000)
  const lodg = await createLegacyDraft(U.emp2, { claimMode: 'LODGING', claimType: 'LODGING', amount: 3600 });
  const sub = await request(app)
    .post(`/api/expense/claims/${lodg._id}/submit`)
    .set(as('emp2'))
    .send({ enhancedPettyCashDecision: { action: 'DEFER', reason: 'Still on field assignment' } });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.equal((await walletOf(U.emp2)).balancePaise, 640000);

  // RM rejects defer request -> outstanding MUST remain full enhanced amount (₹5,000), NOT ₹1,400
  const rmQueue = await request(app).get('/api/expense/petty-cash/defer-requests/approvals?status=PENDING').set(as('rm'));
  assert.equal(rmQueue.status, 200);
  const deferRow = (rmQueue.body.data || []).find((d) => String(d.enhancedCreditId) === String(credit._id));
  assert.ok(deferRow, 'Defer request should be in RM queue');

  const rej = await request(app)
    .post(`/api/expense/petty-cash/defer-requests/${deferRow._id}/reject`)
    .set(as('rm'))
    .send({ remarks: 'Please return enhanced petty cash' });
  assert.equal(rej.status, 200, JSON.stringify(rej.body));

  const credAfterRej = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(credAfterRej.status, 'RETURN_DUE');
  assert.equal(credAfterRej.deadlineTrigger, 'DEFER_REJECTED');
  assert.equal(credAfterRej.outstandingAmountPaise, 500000, 'Outstanding must equal full enhanced amount (₹5,000), NOT extra above Base Limit');

  // Attempting to submit return request with ₹1,400 (extra above base limit) MUST be blocked (422)
  const wrongExtra = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({ amount: 1400, remarks: 'Wrong extra above base amount', attachments: ['https://example.com/p1.jpg'], enhancedCreditId: String(credit._id) });
  assert.equal(wrongExtra.status, 422);

  // Penalty after 2-day deadline applies 10% on full enhanced amount (₹5,000 -> ₹500/day)
  const overdueDay1 = new Date(new Date(credAfterRej.returnDeadlineAt).getTime() + 2 * 3600 * 1000);
  const penRes = await enhancedSvc.runDailyPenaltyCycle({ now: overdueDay1, companyId });
  assert.equal(penRes.penaltiesApplied, 1);
  const penDoc = await EnhancedPettyCashPenalty.findOne({ enhancedCreditId: credit._id }).lean();
  assert.equal(penDoc.outstandingAmountPaise, 500000);
  assert.equal(penDoc.penaltyAmountPaise, 50000, '10% daily penalty on ₹5,000 = ₹500');

  // Principal-only return (₹5,000) without the ₹500 penalty MUST be rejected (422)
  const principalOnly = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({ amount: 5000, remarks: 'Principal only without penalty', attachments: ['https://example.com/p2.jpg'], enhancedCreditId: String(credit._id) });
  assert.equal(principalOnly.status, 422);

  // Submitting return request with combined enhanced + penalty (₹5,000 + ₹500 = ₹5,500) succeeds and pauses penalty
  const exactRet = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({ amount: 5500, remarks: 'Returning full enhanced petty cash + penalty', attachments: ['https://example.com/p3.jpg'], enhancedCreditId: String(credit._id) });
  assert.equal(exactRet.status, 201, JSON.stringify(exactRet.body));
  assert.equal(exactRet.body.data.requestedAmount, 5500);
  assert.equal(exactRet.body.data.enhancedPrincipal, 5000);
  assert.equal(exactRet.body.data.penaltyAmount, 500);

  // While pending with Accounts, next day penalty MUST be paused (0 applied)
  const overdueDay2 = new Date(overdueDay1.getTime() + 24 * 3600 * 1000);
  const pausedPen = await enhancedSvc.runDailyPenaltyCycle({ now: overdueDay2, companyId });
  assert.equal(pausedPen.penaltiesApplied, 0);

  // Accounts approves the ₹5,500 combined return -> wallet balance = ₹6,400 - ₹5,500 = ₹900, credit closes as RETURNED
  const accApprove = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${exactRet.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 5500, remarks: 'Confirmed enhanced + penalty return' });
  assert.equal(accApprove.status, 200, JSON.stringify(accApprove.body));
  assert.equal((await walletOf(U.emp2)).balancePaise, 90000);
  const credDone = await EnhancedPettyCashCredit.findById(credit._id).lean();
  assert.equal(credDone.status, 'RETURNED');
  assert.equal(credDone.outstandingAmountPaise, 0);
  assert.equal(credDone.penaltyPaidPaise, 50000);

  // Negative petty cash balance test: employee CAN STILL return enhanced amount even when wallet balance is NEGATIVE!
  const credit2 = await grantEnhancedPettyCash('emp2', 2000, 'Negative balance enhanced return test'); // balance ₹3,400
  const lodg2 = await createLegacyDraft(U.emp2, { claimMode: 'LODGING', claimType: 'LODGING', amount: 5000 }); // balance = -₹1,600 (NEGATIVE!)
  const sub2 = await request(app)
    .post(`/api/expense/claims/${lodg2._id}/submit`)
    .set(as('emp2'))
    .send({ enhancedPettyCashDecision: { action: 'DEFER', reason: 'Spent beyond wallet balance' } });
  assert.equal(sub2.status, 200);
  assert.ok((await walletOf(U.emp2)).balancePaise < 0, 'Wallet balance must be negative (-₹1,600)');

  const rmQueue2 = await request(app).get('/api/expense/petty-cash/defer-requests/approvals?status=PENDING').set(as('rm'));
  const deferRow2 = (rmQueue2.body.data || []).find((d) => String(d.enhancedCreditId) === String(credit2._id));
  const rej2 = await request(app)
    .post(`/api/expense/petty-cash/defer-requests/${deferRow2._id}/reject`)
    .set(as('rm'))
    .send({ remarks: 'Rejecting defer even when wallet is negative' });
  assert.equal(rej2.status, 200);
  const cred2After = await EnhancedPettyCashCredit.findById(credit2._id).lean();
  assert.equal(cred2After.status, 'RETURN_DUE', 'Credit must stay RETURN_DUE for full ₹2,000 even when balance is negative');
  assert.equal(cred2After.outstandingAmountPaise, 200000);

  // Employee submits return request for full ₹2,000 while balance is NEGATIVE (-₹1,600) -> MUST succeed (201)!
  const negRet = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('emp2'))
    .send({ amount: 2000, remarks: 'Returning enhanced amount while wallet is negative', attachments: ['https://example.com/neg.jpg'], enhancedCreditId: String(credit2._id) });
  assert.equal(negRet.status, 201, JSON.stringify(negRet.body));
  assert.equal(negRet.body.data.requestedAmount, 2000);

  // Accounts approves it cleanly even with negative balance
  const negApprove = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${negRet.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 2000, remarks: 'Confirmed negative-balance enhanced return' });
  assert.equal(negApprove.status, 200, JSON.stringify(negApprove.body));
  const cred2Done = await EnhancedPettyCashCredit.findById(credit2._id).lean();
  assert.equal(cred2Done.status, 'RETURNED');
  assert.equal(cred2Done.outstandingAmountPaise, 0);
});

it('14. Accounts Payment Confirmation: user can edit submitted claim until RM/Dept. VP approves OR Accounts confirms; Accounts can bulk/single confirm & revert confirmation for a particular confirmed claim only', async () => {
  const policy = await ExpensePolicy.create({
    companyId,
    name: 'Direct Pay Confirm Policy Test',
    code: `DIRECT_PAY_CONF_${Date.now()}`,
    status: 'active',
    effectiveFrom: new Date(Date.now() - 24 * 3600 * 1000),
    claimRules: { accountsApprovalRequired: false },
  });

  try {
    // 1) Two SUBMITTED claims at Accounts (not yet confirmed)
    const claimA = await ExpenseClaim.create({
      companyId,
      claimNumber: `CLM-CONF-A-${Date.now()}`,
      claimMode: 'NORMAL',
      claimType: 'FOOD',
      submittedBy: U.emp._id,
      submittedByName: U.emp.name,
      employeeCount: 1,
      employeeClaims: [{ employee: { employeeId: U.emp._id, name: U.emp.name }, items: [{ expenseType: 'FOOD', requestedAmount: 250, allowedAmount: 250 }], requestedTotal: 250, allowedTotal: 250 }],
      grandRequested: 250,
      grandAllowed: 250,
      grandExcess: 0,
      status: 'SUBMITTED',
      submittedAt: new Date(),
      calcVersion: 2,
    });
    const claimB = await ExpenseClaim.create({
      companyId,
      claimNumber: `CLM-CONF-B-${Date.now()}`,
      claimMode: 'NORMAL',
      claimType: 'FOOD',
      submittedBy: U.emp._id,
      submittedByName: U.emp.name,
      employeeCount: 1,
      employeeClaims: [{ employee: { employeeId: U.emp._id, name: U.emp.name }, items: [{ expenseType: 'FOOD', requestedAmount: 300, allowedAmount: 300 }], requestedTotal: 300, allowedTotal: 300 }],
      grandRequested: 300,
      grandAllowed: 300,
      grandExcess: 0,
      status: 'SUBMITTED',
      submittedAt: new Date(),
      calcVersion: 2,
    });

    // 2) Claim already approved by RM (first approval done) -> NEVER editable even if unconfirmed!
    const rmApprovedClaim = await ExpenseClaim.create({
      companyId,
      claimNumber: `CLM-RM-APP-${Date.now()}`,
      claimMode: 'NORMAL',
      claimType: 'OTHER',
      submittedBy: U.emp._id,
      submittedByName: U.emp.name,
      employeeCount: 1,
      employeeClaims: [{ employee: { employeeId: U.emp._id, name: U.emp.name }, items: [{ expenseType: 'OTHER', requestedAmount: 400, allowedAmount: 400 }], requestedTotal: 400, allowedTotal: 400 }],
      grandRequested: 400,
      grandAllowed: 400,
      grandExcess: 0,
      status: 'SUBMITTED',
      submittedAt: new Date(),
      managerApproval: { kind: 'OTHER_EXPENSE', status: 'APPROVED', approver: U.rm._id, approverName: U.rm.name, decidedAt: new Date() },
      calcVersion: 2,
    });

    // Before Accounts confirmation: SUBMITTED claims ARE editable, but CANNOT be deleted until REJECTED
    const getBeforeA = await request(app).get(`/api/expense/claims/${claimA._id}`).set(as('emp'));
    assert.equal(getBeforeA.status, 200);
    assert.equal(getBeforeA.body.data.permissions.canEdit, true, 'Submitted claim is editable before RM/VP approval or Accounts confirm');
    assert.equal(getBeforeA.body.data.permissions.canDelete, false, 'Submitted claim cannot be deleted until rejected');
    assert.equal(getBeforeA.body.data.permissions.isAccountsConfirmed, false);

    const delBeforeA = await request(app).delete(`/api/expense/claims/${claimA._id}`).set(as('emp'));
    assert.equal(delBeforeA.status, 409, 'DELETE on submitted unconfirmed claim must fail until rejected');

    // RM-approved claim is NOT editable even before Accounts confirm
    const getRmApp = await request(app).get(`/api/expense/claims/${rmApprovedClaim._id}`).set(as('emp'));
    assert.equal(getRmApp.status, 200);
    assert.equal(getRmApp.body.data.permissions.canEdit, false, 'RM-approved claim cannot be edited by employee');

    // Unconfirming an UNCONFIRMED claim strictly fails (409) — works ONLY for confirmed claims!
    const unconfUnconfirmed = await request(app).post(`/api/expense/claims/${claimA._id}/accounts-unconfirm`).set(as('accounts'));
    assert.equal(unconfUnconfirmed.status, 409, 'Cannot unconfirm an unconfirmed claim');

    // Accounts Admin bulk-confirms claimA & claimB
    const bulkRes = await request(app)
      .post('/api/expense/claims/accounts-confirm-bulk')
      .set(as('accounts'))
      .send({ claimIds: [String(claimA._id), String(claimB._id)] });
    assert.equal(bulkRes.status, 200, JSON.stringify(bulkRes.body));
    assert.equal(bulkRes.body.confirmedCount, 2);

    // Now BOTH claimA and claimB are confirmed -> employee CANNOT edit or delete either
    const getAfterA = await request(app).get(`/api/expense/claims/${claimA._id}`).set(as('emp'));
    assert.equal(getAfterA.body.data.accountsConfirmation.confirmed, true);
    assert.equal(getAfterA.body.data.permissions.isAccountsConfirmed, true);
    assert.equal(getAfterA.body.data.permissions.canEdit, false, 'Confirmed claim cannot be edited');
    assert.equal(getAfterA.body.data.permissions.canDelete, false, 'Confirmed claim cannot be deleted');

    const putA = await request(app).put(`/api/expense/claims/${claimA._id}`).set(as('emp')).send({ claimMode: 'NORMAL', remarks: 'Trying to edit confirmed claim' });
    assert.equal(putA.status, 409, 'PUT on confirmed claim must fail with 409');
    assert.match(putA.body.message, /confirmed for payment/i);

    const delA = await request(app).delete(`/api/expense/claims/${claimA._id}`).set(as('emp'));
    assert.equal(delA.status, 409, 'DELETE on confirmed claim must fail with 409');

    // Accounts Admin removes/reverts confirmation on claimA ONLY -> claimA becomes editable again, claimB stays confirmed & locked!
    const unconfA = await request(app).post(`/api/expense/claims/${claimA._id}/accounts-unconfirm`).set(as('accounts'));
    assert.equal(unconfA.status, 200, JSON.stringify(unconfA.body));
    assert.equal(unconfA.body.data.accountsConfirmation.confirmed, false);

    const getRevertedA = await request(app).get(`/api/expense/claims/${claimA._id}`).set(as('emp'));
    assert.equal(getRevertedA.body.data.permissions.isAccountsConfirmed, false);
    assert.equal(getRevertedA.body.data.permissions.canEdit, true, 'Reverted claimA is editable by employee again');

    const getStillLockedB = await request(app).get(`/api/expense/claims/${claimB._id}`).set(as('emp'));
    assert.equal(getStillLockedB.body.data.permissions.isAccountsConfirmed, true);
    assert.equal(getStillLockedB.body.data.permissions.canEdit, false, 'Other confirmed claimB stays locked');

    // Single confirm works again on claimA after revert (still cannot delete)
    const reConfA = await request(app).post(`/api/expense/claims/${claimA._id}/accounts-confirm`).set(as('accounts'));
    assert.equal(reConfA.status, 200, JSON.stringify(reConfA.body));
    assert.equal(reConfA.body.data.accountsConfirmation.confirmed, true);

    // Once Accounts REJECTS claimA -> employee CAN edit AND delete it!
    const rejA = await request(app).post(`/api/expense/claims/${claimA._id}/reject`).set(as('accounts')).send({ reason: 'Invalid receipt' });
    assert.equal(rejA.status, 200, JSON.stringify(rejA.body));
    const getRejA = await request(app).get(`/api/expense/claims/${claimA._id}`).set(as('emp'));
    assert.equal(getRejA.body.data.permissions.canEdit, true, 'Rejected claim is editable');
    assert.equal(getRejA.body.data.permissions.canDelete, true, 'Rejected claim is deletable');
    const delRejA = await request(app).delete(`/api/expense/claims/${claimA._id}`).set(as('emp'));
    assert.equal(delRejA.status, 200, 'Employee CAN delete a rejected claim');

    // If Accounts confirms rmApprovedClaim and later reverts confirmation, employee CAN edit rmApprovedClaim again!
    const confRm = await request(app).post(`/api/expense/claims/${rmApprovedClaim._id}/accounts-confirm`).set(as('accounts'));
    assert.equal(confRm.status, 200);
    const getRmConfirmed = await request(app).get(`/api/expense/claims/${rmApprovedClaim._id}`).set(as('emp'));
    assert.equal(getRmConfirmed.body.data.permissions.canEdit, false, 'Confirmed claim cannot be edited');
    const unconfRm = await request(app).post(`/api/expense/claims/${rmApprovedClaim._id}/accounts-unconfirm`).set(as('accounts'));
    assert.equal(unconfRm.status, 200);
    const getRmAfter = await request(app).get(`/api/expense/claims/${rmApprovedClaim._id}`).set(as('emp'));
    assert.equal(getRmAfter.body.data.permissions.isAccountsConfirmationReverted, true);
    assert.equal(getRmAfter.body.data.permissions.canEdit, true, 'Reverted confirmed claim becomes editable by employee again');
    assert.equal(getRmAfter.body.data.permissions.canDelete, false, 'Reverted claim still cannot be deleted until rejected');

    // Paid confirmed claim CANNOT be unconfirmed (409)
    const payRes = await request(app)
      .post(`/api/expense/claims/${claimB._id}/payment`)
      .set(as('accounts'))
      .send({
        paymentDate: new Date().toISOString().slice(0, 10),
        paidAmount: 300,
        paymentMethod: 'Bank Transfer',
        paymentReference: 'UTR-CONF-TEST',
        remarks: 'Paid confirmed claim directly',
        paymentProofs: [{ url: 'https://example.com/pay-proof.jpg', name: 'proof.jpg' }],
      });
    assert.equal(payRes.status, 200, JSON.stringify(payRes.body));
    const unconfPaid = await request(app).post(`/api/expense/claims/${claimB._id}/accounts-unconfirm`).set(as('accounts'));
    assert.equal(unconfPaid.status, 409, 'Paid claim cannot be unconfirmed');
  } finally {
    await ExpensePolicy.deleteOne({ _id: policy._id });
  }
});

it('15. Expired Normal Draft (> normalClaimMaxPastDays) is strictly blocked on submit (v2, legacy, and draft with stale submittedAt), while recent drafts still submit', async () => {
  const policy = await ExpensePolicy.create({
    companyId,
    name: 'Past-Days Draft Guard Policy',
    code: `PAST_DRAFT_${Date.now()}`,
    status: 'active',
    effectiveFrom: new Date(Date.now() - 30 * 24 * 3600 * 1000),
    claimRules: { normalClaimMaxPastDays: 2, accountsApprovalRequired: true },
  });

  try {
    const today = new Date();
    const fiveDaysAgo = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 5));
    const fiveDaysAgoIso = fiveDaysAgo.toISOString().slice(0, 10);
    const yesterday = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 1));

    // 1) v2 Normal Draft saved 5 days ago (beyond 2-day limit), even with stale submittedAt set
    const oldDraftV2 = await ExpenseClaim.create({
      companyId,
      claimNumber: `CLM-OLD-DRAFT-V2-${Date.now()}`,
      claimMode: 'NORMAL',
      claimType: 'FOOD',
      claimDate: fiveDaysAgo,
      submittedBy: U.emp._id,
      submittedByName: U.emp.name,
      employeeCount: 1,
      employeeClaims: [{ employee: { employeeId: U.emp._id, name: U.emp.name }, items: [{ expenseType: 'FOOD', requestedAmount: 200, allowedAmount: 200 }], requestedTotal: 200, allowedTotal: 200 }],
      grandRequested: 200,
      grandAllowed: 200,
      grandExcess: 0,
      trip: { customerName: 'Acme Corp', destination: 'Pune', purpose: 'Client visit meal' },
      receipts: [{ name: 'r.jpg', url: 'https://example.com/r.jpg' }],
      status: 'DRAFT',
      submittedAt: fiveDaysAgo, // stale submittedAt must NEVER bypass past-date limit for a DRAFT!
      calcVersion: 2,
    });

    // GET /claims/:id flags draftDateExpired = true and canSubmit = false
    const getOld = await request(app).get(`/api/expense/claims/${oldDraftV2._id}`).set(as('emp'));
    assert.equal(getOld.status, 200);
    assert.equal(getOld.body.data.permissions.draftDateExpired, true);
    assert.equal(getOld.body.data.permissions.canSubmit, false);

    // POST /claims/:id/submit MUST reject with 422 PAST_DATE_LIMIT_EXCEEDED
    const subOld = await request(app).post(`/api/expense/claims/${oldDraftV2._id}/submit`).set(as('emp')).send({});
    assert.equal(subOld.status, 422, `Expected 422 for expired draft submit, got ${subOld.status}: ${JSON.stringify(subOld.body)}`);
    assert.ok((subOld.body.errors || []).some((e) => e.code === 'PAST_DATE_LIMIT_EXCEEDED'));

    // PUT /claims/:id with submit: true MUST also reject with 422 PAST_DATE_LIMIT_EXCEEDED
    const putOld = await request(app)
      .put(`/api/expense/claims/${oldDraftV2._id}`)
      .set(as('emp'))
      .send({
        claimMode: 'NORMAL',
        claimDate: fiveDaysAgoIso,
        expenseType: 'FOOD',
        customerName: 'Acme Corp',
        destinationCity: 'Pune',
        requestedAmount: 200,
        remark: 'Client visit meal',
        receipts: [{ name: 'r.jpg', url: 'https://example.com/r.jpg' }],
        submit: true,
      });
    assert.equal(putOld.status, 422, `Expected 422 for PUT submit on expired draft, got ${putOld.status}: ${JSON.stringify(putOld.body)}`);
    assert.ok((putOld.body.errors || []).some((e) => e.code === 'PAST_DATE_LIMIT_EXCEEDED'));

    // 2) Legacy Draft (calcVersion: 1, claimDate: null, created 5 days ago) MUST ALSO be blocked on submit!
    const oldLegacyDraft = await ExpenseClaim.create({
      companyId,
      claimNumber: `CLM-OLD-LEGACY-${Date.now()}`,
      claimMode: 'NORMAL',
      claimType: 'CONVEYANCE',
      submittedBy: U.emp._id,
      submittedByName: U.emp.name,
      employeeCount: 1,
      employeeClaims: [{ employee: { employeeId: U.emp._id, name: U.emp.name }, items: [{ expenseType: 'CONVEYANCE', expenseDate: fiveDaysAgo, requestedAmount: 150, allowedAmount: 150 }], requestedTotal: 150, allowedTotal: 150 }],
      grandRequested: 150,
      grandAllowed: 150,
      grandExcess: 0,
      status: 'DRAFT',
      calcVersion: 1,
      createdAt: fiveDaysAgo,
    });
    const subLegacy = await request(app).post(`/api/expense/claims/${oldLegacyDraft._id}/submit`).set(as('emp')).send({});
    assert.equal(subLegacy.status, 422, `Expected 422 for expired legacy draft submit, got ${subLegacy.status}`);
    assert.ok((subLegacy.body.errors || []).some((e) => e.code === 'PAST_DATE_LIMIT_EXCEEDED'));

    // 3) Recent Draft (yesterday, within 2-day limit) has draftDateExpired = false & canSubmit = true
    const freshDraft = await ExpenseClaim.create({
      companyId,
      claimNumber: `CLM-FRESH-DRAFT-${Date.now()}`,
      claimMode: 'NORMAL',
      claimType: 'FOOD',
      claimDate: yesterday,
      submittedBy: U.emp._id,
      submittedByName: U.emp.name,
      employeeCount: 1,
      employeeClaims: [{ employee: { employeeId: U.emp._id, name: U.emp.name }, items: [{ expenseType: 'FOOD', requestedAmount: 200, allowedAmount: 200 }], requestedTotal: 200, allowedTotal: 200 }],
      grandRequested: 200,
      grandAllowed: 200,
      grandExcess: 0,
      status: 'DRAFT',
      calcVersion: 2,
    });
    const getFresh = await request(app).get(`/api/expense/claims/${freshDraft._id}`).set(as('emp'));
    assert.equal(getFresh.status, 200);
    assert.equal(getFresh.body.data.permissions.draftDateExpired, false);
    assert.equal(getFresh.body.data.permissions.canSubmit, true);
  } finally {
    await ExpensePolicy.deleteOne({ _id: policy._id });
  }
});

it('16. Pending Approvals pagination (15/page), exact counts for Sidebar, and History tab date-filtered pagination', async () => {
  await ExpenseClaim.deleteMany({ companyId });

  const makeClaim = (idx, overrides = {}) => ({
    companyId,
    claimNumber: `CLM-PAG-${idx}-${Date.now()}`,
    claimMode: 'NORMAL',
    claimType: 'FOOD',
    claimDate: new Date(Date.UTC(2026, 10, 1 + (idx % 20))),
    submittedBy: U.emp._id,
    submittedByName: U.emp.name,
    employeeCount: 1,
    employeeClaims: [{ employee: { employeeId: U.emp._id, name: U.emp.name }, items: [{ expenseType: 'FOOD', requestedAmount: 100, allowedAmount: 100 }], requestedTotal: 100, allowedTotal: 100 }],
    grandRequested: 100,
    grandAllowed: 100,
    grandExcess: 0,
    status: 'SUBMITTED',
    submittedAt: new Date(Date.UTC(2026, 10, 1, 10, idx)),
    calcVersion: 2,
    ...overrides,
  });

  // Seed 18 SUBMITTED + 2 ACCOUNTS_APPROVED + 17 RM_PENDING + 18 PAID/REJECTED history claims (10 in Nov 2026, 8 in Oct 2026)
  const docs = [];
  for (let i = 0; i < 18; i++) docs.push(makeClaim(i, { status: 'SUBMITTED' }));
  for (let i = 0; i < 2; i++) docs.push(makeClaim(100 + i, { status: 'ACCOUNTS_APPROVED', accountsApproval: { status: 'APPROVED' } }));
  for (let i = 0; i < 17; i++) docs.push(makeClaim(200 + i, { status: 'APPROVAL_PENDING', managerApproval: { status: 'PENDING', approver: U.rm._id, approverName: U.rm.name } }));
  for (let i = 0; i < 10; i++) docs.push(makeClaim(300 + i, { status: i % 2 === 0 ? 'PAID' : 'REJECTED', claimDate: new Date(Date.UTC(2026, 10, 5 + i)) }));
  for (let i = 0; i < 8; i++) docs.push(makeClaim(400 + i, { status: 'PAID', claimDate: new Date(Date.UTC(2026, 9, 5 + i)) }));
  await ExpenseClaim.insertMany(docs);

  // 1) Sidebar countOnly=true returns exact total (18 + 2 = 20)
  const cntRes = await request(app).get('/api/expense/accounts/pending?countOnly=true').set(as('accounts'));
  assert.equal(cntRes.status, 200);
  assert.equal(cntRes.body.count, 20);

  // 2) Accounts pending stage=PENDING_APPROVAL -> page 1 (15) & page 2 (3) + exact counts (including historyCount!)
  const p1 = await request(app).get('/api/expense/accounts/pending?stage=PENDING_APPROVAL&page=1&limit=15').set(as('accounts'));
  assert.equal(p1.status, 200);
  assert.equal(p1.body.data.length, 15);
  assert.equal(p1.body.pendingApprovalCount, 18);
  assert.equal(p1.body.approvedPendingCount, 2);
  assert.equal(p1.body.historyCount, 18, 'historyCount must be returned on page 1 so Expense History badge is exact on any tab');
  assert.equal(p1.body.totalCount, 20);
  assert.equal(p1.body.hasMore, true);
  assert.equal(p1.body.data[0].submittedBy?.name, U.emp.name);

  const p2 = await request(app).get('/api/expense/accounts/pending?stage=PENDING_APPROVAL&page=2&offset=15&limit=15&skipCounts=true').set(as('accounts'));
  assert.equal(p2.status, 200);
  assert.equal(p2.body.data.length, 3);
  assert.equal(p2.body.hasMore, false);
  assert.equal(p2.body.data[0].submittedBy?.name, U.emp.name);

  // Offset after removing items on page 1 (e.g. 5 acted on -> 10 remain -> offset=10 catches shifted items without skipping)
  const pOffset = await request(app).get('/api/expense/accounts/pending?stage=PENDING_APPROVAL&offset=10&limit=15&skipCounts=true').set(as('accounts'));
  assert.equal(pOffset.status, 200);
  assert.equal(pOffset.body.data.length, 8);
  assert.equal(pOffset.body.hasMore, false);

  // 3) stage=APPROVED -> returns the 2 ACCOUNTS_APPROVED claims + historyCount
  const appStage = await request(app).get('/api/expense/accounts/pending?stage=APPROVED&page=1&limit=15').set(as('accounts'));
  assert.equal(appStage.status, 200);
  assert.equal(appStage.body.data.length, 2);
  assert.equal(appStage.body.total, 2);
  assert.equal(appStage.body.historyCount, 18);
  assert.equal(appStage.body.hasMore, false);

  // 4) RM Pending pagination (17 total -> 15 on page 1, 2 on page 2 with skipCounts=true)
  const rm1 = await request(app).get('/api/expense/approvals/reporting-manager-pending?page=1&limit=15').set(as('admin'));
  assert.equal(rm1.status, 200);
  assert.equal(rm1.body.data.length, 15);
  assert.equal(rm1.body.total, 17);
  assert.equal(rm1.body.hasMore, true);
  assert.equal(rm1.body.data[0].managerApproval?.approver?.name, U.rm.name);

  const rm2 = await request(app).get('/api/expense/approvals/reporting-manager-pending?page=2&limit=15&skipCounts=true').set(as('admin'));
  assert.equal(rm2.status, 200);
  assert.equal(rm2.body.data.length, 2);
  assert.equal(rm2.body.hasMore, false);

  // 5) Expense History pagination (18 total -> 15 on page 1, 3 on page 2 with lite+skipCounts) + Date filter (Nov 2026 -> 10 only)
  const hist1 = await request(app).get('/api/expense/claims?status=HISTORY&historyOnly=true&lite=true&page=1&limit=15').set(as('accounts'));
  assert.equal(hist1.status, 200);
  assert.equal(hist1.body.data.length, 15);
  assert.equal(hist1.body.total, 18);
  assert.equal(hist1.body.hasMore, true);
  assert.equal(hist1.body.data[0].submittedBy?.name, U.emp.name);

  const hist2 = await request(app).get('/api/expense/claims?status=HISTORY&historyOnly=true&lite=true&skipCounts=true&page=2&limit=15').set(as('accounts'));
  assert.equal(hist2.status, 200);
  assert.equal(hist2.body.data.length, 3);
  assert.equal(hist2.body.hasMore, false);

  const histNov = await request(app).get('/api/expense/claims?status=HISTORY&historyOnly=true&lite=true&dateFrom=2026-11-01&dateTo=2026-11-30&page=1&limit=15').set(as('accounts'));
  assert.equal(histNov.status, 200);
  assert.equal(histNov.body.data.length, 10);
  assert.equal(histNov.body.total, 10);
  assert.equal(histNov.body.hasMore, false);

  // 6) Server-side filtering ALWAYS returns a full 15-item page (never truncated to 4 out of first 15!)
  // Seed 20 APPROVED claims in Pune + 20 APPROVED claims in Mumbai (interleaved by submittedAt)
  const filterDocs = [];
  for (let i = 0; i < 20; i++) {
    filterDocs.push(makeClaim(500 + i, {
      status: 'ACCOUNTS_APPROVED',
      accountsApproval: { status: 'APPROVED' },
      trip: { destination: 'Mumbai' },
      submittedAt: new Date(Date.UTC(2026, 11, 2, 12, i)),
    }));
    filterDocs.push(makeClaim(600 + i, {
      status: 'ACCOUNTS_APPROVED',
      accountsApproval: { status: 'APPROVED' },
      trip: { destination: 'Pune' },
      submittedAt: new Date(Date.UTC(2026, 11, 1, 12, i)),
    }));
  }
  await ExpenseClaim.insertMany(filterDocs);

  // Filter APPROVED tab by city=Pune -> even though all 20 Mumbai claims are newer, Pune MUST return 15 on page 1 and 5 on page 2!
  const pune1 = await request(app)
    .get('/api/expense/accounts/pending?stage=APPROVED&city=Pune&page=1&limit=15')
    .set(as('accounts'));
  assert.equal(pune1.status, 200);
  assert.equal(pune1.body.data.length, 15, 'Filtered query must return full 15 matching items on page 1');
  assert.equal(pune1.body.filteredTotal, 20);
  assert.equal(pune1.body.hasMore, true);

  const pune2 = await request(app)
    .get('/api/expense/accounts/pending?stage=APPROVED&city=Pune&page=2&offset=15&limit=15&skipCounts=true')
    .set(as('accounts'));
  assert.equal(pune2.status, 200);
  assert.equal(pune2.body.data.length, 5, 'Load More on filtered query returns remaining 5 items');
  assert.equal(pune2.body.hasMore, false);
});

it('17. Cross-VP Multi-VP Co-Approval: VP/CEO self-claims (even normal Food/Lodging) require ALL selected Cross-VPs (never self); regular employees still only need their own Dept. VP', async () => {
  const CompanyExecutiveConfig = require('../../../../models/CompanyExecutiveConfig');
  const approverSvc = require('../services/approverService');

  // Enable wallets for vp & ceo so they can also file claims / enhancements
  for (const user of [U.vp, U.ceo]) {
    await request(app).post(`/api/expense/petty-cash/admin/wallets/${user._id}/enable`).set(as('accounts')).send({ enabled: true });
    await request(app).post(`/api/expense/petty-cash/admin/wallets/${user._id}/topup`).set(as('accounts')).send({
      amount: 5000, reason: 'VP/CEO initial wallet', idempotencyKey: key(),
    });
  }

  // 1) Admin configures Departmental VPs (including CEO in Management) and Cross-VP mapping:
  //    - vp -> [vp2, vp3] (self-loop vp->vp stripped)
  //    - ceo -> [vp, vp2]
  const saveCfg = await request(app)
    .put('/api/admin/console/leadership')
    .set(as('admin'))
    .send({
      ceoId: String(U.ceo._id),
      departmentalVps: [
        { departmentName: 'Service', vp: String(U.vp._id) },
        { departmentName: 'Sales', vp: String(U.vp2._id) },
        { departmentName: 'Operations', vp: String(U.vp3._id) },
        { departmentName: 'Management', vp: String(U.ceo._id) },
      ],
      crossVpApprovals: [
        { vp: String(U.vp._id), approverVps: [String(U.vp._id), String(U.vp2._id), String(U.vp3._id)] },
        { vp: String(U.ceo._id), approverVps: [String(U.vp._id), String(U.vp2._id)] },
      ],
    });
  assert.equal(saveCfg.status, 200, `updateCompanyLeadership failed: ${JSON.stringify(saveCfg.body)}`);
  const savedCross = saveCfg.body.data?.crossVpApprovals || [];
  assert.equal(savedCross.length, 2);
  const vpEntry = savedCross.find((r) => String(r.vp._id || r.vp) === String(U.vp._id));
  assert.equal(vpEntry.approverVps.length, 2, 'Self-loop vp->vp must be stripped, keeping vp2 and vp3');

  // 2a) Regular employee in Service -> resolves ONLY their Dept. VP (U.vp), NOT cross-VPs!
  const empVpRes = await approverSvc.resolveDepartmentalVpApprover(U.emp, companyId, [U.emp._id]);
  assert.deepEqual(empVpRes.approvers.map((u) => String(u._id)), [String(U.vp._id)]);

  // 2b) Group claim by employee tagging U.vp -> U.vp is excluded -> falls back to U.vp's Cross-VPs [vp2, vp3]!
  const groupVpRes = await approverSvc.resolveDepartmentalVpApprover(U.emp, companyId, [U.emp._id, U.vp._id]);
  assert.deepEqual(groupVpRes.approvers.map((u) => String(u._id)), [String(U.vp2._id), String(U.vp3._id)]);

  // 2c) VP (U.vp) & CEO (U.ceo) with Cross-VP configured MUST NOT bypass approval!
  assert.equal(await approverSvc.shouldBypassApprovalForUser(U.vp, companyId), false, 'VP with Cross-VPs must NOT bypass approval');
  assert.equal(await approverSvc.shouldBypassApprovalForUser(U.ceo, companyId), false, 'CEO with Cross-VPs must NOT bypass approval');
  assert.equal(await approverSvc.shouldBypassApprovalForUser(U.vp2, companyId), true, 'VP without Cross-VPs keeps normal bypass');

  // 3) VP (U.vp) submits their OWN NORMAL Food claim (NOT Full Payment!) -> MUST go to BOTH vp2 & vp3 (NEVER vp!)
  const vpNormalDraft = await createLegacyDraft(U.vp, { claimMode: 'NORMAL', claimType: 'FOOD', amount: 450 });
  const vpNormalSub = await request(app).post(`/api/expense/claims/${vpNormalDraft._id}/submit`).set(as('vp')).send({});
  assert.equal(vpNormalSub.status, 200, JSON.stringify(vpNormalSub.body));
  assert.equal(vpNormalSub.body.data.status, 'APPROVAL_PENDING', 'VP normal claim must require Cross-VP approval, NOT go straight to Accounts');
  const vpSlots = vpNormalSub.body.data.managerApproval.approvers || [];
  assert.deepEqual(vpSlots.map((s) => String(s.approver?._id || s.approver)), [String(U.vp2._id), String(U.vp3._id)]);

  // VP1 (submitter) does NOT see own claim in Pending and CANNOT approve own claim (403)
  const vpSelfPending = await request(app).get('/api/expense/approvals?status=PENDING').set(as('vp'));
  assert.ok(!(vpSelfPending.body.data || []).some((c) => String(c._id) === String(vpNormalDraft._id)));
  const vpSelfApprove = await request(app).post(`/api/expense/claims/${vpNormalDraft._id}/approve`).set(as('vp')).send({ remarks: 'Self' });
  assert.equal(vpSelfApprove.status, 403);

  // Both vp2 and vp3 see it in Pending; vp2 approves (1/2 -> stays APPROVAL_PENDING, hidden from Accounts)
  for (const vpKey of ['vp2', 'vp3']) {
    const q = await request(app).get('/api/expense/approvals?status=PENDING').set(as(vpKey));
    assert.ok((q.body.data || []).some((c) => String(c._id) === String(vpNormalDraft._id)), `${vpKey} must see VP normal claim`);
  }
  const nVp2 = await request(app).post(`/api/expense/claims/${vpNormalDraft._id}/approve`).set(as('vp2')).send({ remarks: 'VP2 OK' });
  assert.equal(nVp2.status, 200);
  assert.equal(nVp2.body.data.status, 'APPROVAL_PENDING');
  assert.equal(nVp2.body.data.managerApproval.status, 'PENDING');
  // Moves to vp2's Decided tab and leaves vp2's Pending tab
  const vp2Decided = await request(app).get('/api/expense/approvals?status=DECIDED').set(as('vp2'));
  assert.ok((vp2Decided.body.data || []).some((c) => String(c._id) === String(vpNormalDraft._id)));
  // vp3 approves (2/2 -> advances to SUBMITTED / Accounts!)
  const nVp3 = await request(app).post(`/api/expense/claims/${vpNormalDraft._id}/approve`).set(as('vp3')).send({ remarks: 'VP3 OK' });
  assert.equal(nVp3.status, 200);
  assert.equal(nVp3.body.data.status, 'SUBMITTED', 'Claim must advance to Accounts once ALL Cross-VPs approve');
  assert.equal(nVp3.body.data.managerApproval.status, 'APPROVED');

  // 4) CEO (U.ceo) submits their OWN normal claim -> does NOT bypass; requires vp + vp2; ANY rejection immediately rejects!
  const ceoDraft = await createLegacyDraft(U.ceo, { claimMode: 'NORMAL', claimType: 'FOOD', amount: 600 });
  const ceoSub = await request(app).post(`/api/expense/claims/${ceoDraft._id}/submit`).set(as('ceo')).send({});
  assert.equal(ceoSub.status, 200, JSON.stringify(ceoSub.body));
  assert.equal(ceoSub.body.data.status, 'APPROVAL_PENDING', 'CEO with Cross-VPs must NOT bypass approval');
  const ceoVp1 = await request(app).post(`/api/expense/claims/${ceoDraft._id}/approve`).set(as('vp')).send({ remarks: 'VP1 OK' });
  assert.equal(ceoVp1.status, 200);
  assert.equal(ceoVp1.body.data.status, 'APPROVAL_PENDING');
  const ceoVp2Rej = await request(app).post(`/api/expense/claims/${ceoDraft._id}/approval-reject`).set(as('vp2')).send({ reason: 'Missing receipt' });
  assert.equal(ceoVp2Rej.status, 200);
  assert.equal(ceoVp2Rej.body.data.status, 'REJECTED', 'Any Cross-VP rejecting must immediately reject the claim');

  // 5) Petty Cash Enhancement: VP (U.vp) requests enhancement -> goes directly to BOTH Cross-VPs [vp2, vp3] (never self!)
  await request(app).put('/api/expense/petty-cash/admin/settings').set(as('admin'))
    .send({ requireRmApproval: true, requireVpApproval: true });

  const vpPcReq = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('vp'))
    .send({ amount: 2500, reason: 'VP self petty cash enhancement', providerType: 'COMPANY' });
  assert.equal(vpPcReq.status, 201, JSON.stringify(vpPcReq.body));
  const vpPcId = vpPcReq.body.data._id;
  assert.equal(vpPcReq.body.data.status, 'PENDING_VP_APPROVAL');
  assert.deepEqual(
    (vpPcReq.body.data.vpApproval.approvers || []).map((s) => String(s.approver)),
    [String(U.vp2._id), String(U.vp3._id)]
  );
  // vp2 approves -> stays PENDING_VP_APPROVAL (1/2)
  const pcVp2 = await request(app).post(`/api/expense/petty-cash/enhancement-approvals/${vpPcId}/approve`).set(as('vp2')).send({ remarks: 'VP2 OK' });
  assert.equal(pcVp2.status, 200);
  assert.equal(pcVp2.body.nextStatus, 'PENDING_VP_APPROVAL');
  // vp3 approves -> reaches PENDING (Accounts!)
  const pcVp3 = await request(app).post(`/api/expense/petty-cash/enhancement-approvals/${vpPcId}/approve`).set(as('vp3')).send({ remarks: 'VP3 OK' });
  assert.equal(pcVp3.status, 200);
  assert.equal(pcVp3.body.nextStatus, 'PENDING');
  const pcFulfill = await request(app).post(`/api/expense/petty-cash/admin/requests/${vpPcId}/approve`).set(as('accounts')).send({ approvedAmount: 2500, remarks: 'Credited' });
  assert.equal(pcFulfill.status, 200);

  // Regular employee petty cash enhancement -> goes ONLY to U.vp (single VP, not vp2/vp3)
  const empPcReq = await request(app)
    .post('/api/expense/petty-cash/requests')
    .set(as('emp'))
    .send({ amount: 1000, reason: 'Employee single VP enhancement', providerType: 'COMPANY' });
  assert.equal(empPcReq.status, 201);
  assert.equal((empPcReq.body.data.vpApproval.approvers || []).length, 0, 'Employee enhancement must NOT trigger Cross-VPs');
  assert.equal(String(empPcReq.body.data.vpApproval.approver), String(U.vp._id));

  // Cleanup cross-VP config
  await CompanyExecutiveConfig.deleteOne({ companyId });
});

it('18. Combined Enhanced + Penalty Return, visible user Choice (RETURN/DEFER), and unrestricted return below Base Limit / negative balance', async () => {
  // Clean slate for U.empSame: Base Limit ₹3,000, Balance ₹1,000 (already below Base Limit!)
  await EnhancedPettyCashCredit.deleteMany({ companyId, employeeId: U.empSame._id });
  await EnhancedPettyCashPenalty.deleteMany({ companyId, employeeId: U.empSame._id });
  await EnhancedPettyCashDeferRequest.deleteMany({ companyId, employeeId: U.empSame._id });
  await PettyCashReturnRequest.deleteMany({ companyId, employeeId: U.empSame._id });
  await PettyCashWallet.updateOne(
    { companyId, employeeId: U.empSame._id },
    { $set: { baseLimitPaise: 300000, balancePaise: 100000, enabled: true } }
  );

  // 1) Grant ₹2,000 enhanced -> Balance ₹3,000 (equals Base Limit ₹3,000, excess = 0)
  const credit = await grantEnhancedPettyCash('empSame', 2000, 'Return choice + penalty combined test');

  // 2) Employee submits Lodging Claim of ₹2,500 choosing RETURN -> Balance drops to ₹500 (well below Base Limit ₹3,000!)
  const lodg = await createLegacyDraft(U.empSame, { claimMode: 'LODGING', claimType: 'LODGING', amount: 2500 });
  const sub = await request(app)
    .post(`/api/expense/claims/${lodg._id}/submit`)
    .set(as('empSame'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.equal((await walletOf(U.empSame)).balancePaise, 50000);

  // Verify user's choice ("RETURN") and combined returnable fields are exposed in /enhanced/my
  const myEnh1 = await request(app).get('/api/expense/petty-cash/enhanced').set(as('empSame'));
  assert.equal(myEnh1.status, 200);
  const cView1 = myEnh1.body.data.credits.find((c) => String(c._id) === String(credit._id));
  assert.ok(cView1);
  assert.equal(cView1.decision?.lastChoice, 'RETURN', 'User choice RETURN must be visible');
  assert.equal(cView1.totalReturnableAmount, 2000);
  assert.equal(cView1.unpaidPenalty, 0);

  // 3) Immediately after choosing RETURN (before claim is even paid, and while balance ₹500 < Base Limit ₹3,000),
  //    employee CAN return the full ₹2,000 -> wallet goes negative (-₹1,500)!
  const immediateRet = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('empSame'))
    .send({
      amount: 2000,
      remarks: 'Returning immediately after popup Return choice',
      attachments: ['https://example.com/imm-ret.jpg'],
      enhancedCreditId: String(credit._id),
    });
  assert.equal(immediateRet.status, 201, JSON.stringify(immediateRet.body));

  const appImm = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${immediateRet.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 2000, remarks: 'Approved immediate return going negative' });
  assert.equal(appImm.status, 200, JSON.stringify(appImm.body));
  assert.equal((await walletOf(U.empSame)).balancePaise, -150000, 'Wallet balance can go negative (-₹1,500) on enhanced return');
  assert.equal((await walletOf(U.empSame)).baseLimitPaise, 300000, 'Base Limit unchanged');

  // 4) Second enhanced credit ₹2,000 accrues 2 days of 10% penalty (₹200 + ₹200 = ₹400) -> must return ₹2,400 combined
  const credit2 = await grantEnhancedPettyCash('empSame', 2000, 'Multi-day penalty combined return test'); // balance ₹500
  const lodg2 = await createLegacyDraft(U.empSame, { claimMode: 'LODGING', claimType: 'LODGING', amount: 100 });
  await request(app)
    .post(`/api/expense/claims/${lodg2._id}/submit`)
    .set(as('empSame'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  await markClaimPaid(lodg2._id, 100); // balance stays ₹500

  const due2 = await EnhancedPettyCashCredit.findById(credit2._id).lean();
  const d1 = new Date(new Date(due2.returnDeadlineAt).getTime() + 2 * 3600 * 1000);
  const d2 = new Date(d1.getTime() + 24 * 3600 * 1000);
  await enhancedSvc.runDailyPenaltyCycle({ now: d1, companyId });
  await enhancedSvc.runDailyPenaltyCycle({ now: d2, companyId });

  const myEnh2 = await request(app).get('/api/expense/petty-cash/enhanced').set(as('empSame'));
  const cView2 = myEnh2.body.data.credits.find((c) => String(c._id) === String(credit2._id));
  assert.equal(cView2.outstandingAmount, 2000);
  assert.equal(cView2.unpaidPenalty, 400);
  assert.equal(cView2.totalReturnableAmount, 2400);
  assert.equal(myEnh2.body.data.totalReturnableWithPenalty, 2400);

  // Principal-only (₹2,000) is blocked; combined (₹2,400) succeeds even though balance ₹500 -> -₹1,900 (negative!)
  const badPrincipal = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('empSame'))
    .send({ amount: 2000, remarks: 'Principal only', attachments: ['https://example.com/p.jpg'], enhancedCreditId: String(credit2._id) });
  assert.equal(badPrincipal.status, 422);

  const combinedRet = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('empSame'))
    .send({ amount: 2400, remarks: 'Enhanced ₹2000 + Penalty ₹400', attachments: ['https://example.com/p2.jpg'], enhancedCreditId: String(credit2._id) });
  assert.equal(combinedRet.status, 201, JSON.stringify(combinedRet.body));
  assert.equal(combinedRet.body.data.enhancedPrincipal, 2000);
  assert.equal(combinedRet.body.data.penaltyAmount, 400);

  const appComb = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${combinedRet.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 2400, remarks: 'Approved combined enhanced + penalty return' });
  assert.equal(appComb.status, 200, JSON.stringify(appComb.body));
  assert.equal((await walletOf(U.empSame)).balancePaise, -190000, 'Wallet drops from ₹500 by ₹2,400 to -₹1,900');

  const done2 = await EnhancedPettyCashCredit.findById(credit2._id).lean();
  assert.equal(done2.status, 'RETURNED');
  assert.equal(done2.outstandingAmountPaise, 0);
  assert.equal(done2.penaltyPaidPaise, 40000);

  // No further penalty applies after combined return is approved
  const d3 = new Date(d2.getTime() + 24 * 3600 * 1000);
  const noMorePen = await enhancedSvc.runDailyPenaltyCycle({ now: d3, companyId });
  assert.equal(noMorePen.penaltiesApplied, 0);

  // 5) Exact ₹3,000 enhanced + 4-day penalty ₹1,200 = ₹4,200: non-editable on both employee & Accounts approval,
  //    and once the full ₹4,200 is returned, BOTH enhanced & penalty are completely cleared/removed from active views!
  const credit3 = await grantEnhancedPettyCash('empSame', 3000, '3000 + 4-day 1200 penalty test');
  const lodg3 = await createLegacyDraft(U.empSame, { claimMode: 'LODGING', claimType: 'LODGING', amount: 100 });
  await request(app)
    .post(`/api/expense/claims/${lodg3._id}/submit`)
    .set(as('empSame'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  await markClaimPaid(lodg3._id, 100);

  const due3 = await EnhancedPettyCashCredit.findById(credit3._id).lean();
  for (let day = 0; day < 4; day += 1) {
    const dt = new Date(new Date(due3.returnDeadlineAt).getTime() + (2 + day * 24) * 3600 * 1000);
    await enhancedSvc.runDailyPenaltyCycle({ now: dt, companyId });
  }

  const before4200 = await request(app).get('/api/expense/petty-cash/enhanced').set(as('empSame'));
  assert.equal(before4200.status, 200);
  assert.equal(before4200.body.data.enhancedOutstanding, 3000);
  assert.equal(before4200.body.data.totalPenalty, 1200);
  assert.equal(before4200.body.data.totalReturnableWithPenalty, 4200);
  assert.equal(before4200.body.data.activeCredits.length, 1);
  assert.equal(before4200.body.data.penalties.length, 4);

  // Employee submits exact ₹4,200
  const ret4200 = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('empSame'))
    .send({ amount: 4200, remarks: 'Returning ₹3000 enhanced + ₹1200 penalty', attachments: ['https://example.com/4200.jpg'], enhancedCreditId: String(credit3._id) });
  assert.equal(ret4200.status, 201, JSON.stringify(ret4200.body));

  // Accounts Admin CANNOT edit enhanced return amount (e.g. approving ₹3,000 instead of ₹4,200 -> 422)
  const editedAcc = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${ret4200.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 3000, remarks: 'Trying to edit enhanced return amount' });
  assert.equal(editedAcc.status, 422);

  // Accounts Admin approves full ₹4,200
  const ok4200 = await request(app)
    .post(`/api/expense/petty-cash/admin/return-requests/${ret4200.body.data._id}/approve`)
    .set(as('accounts'))
    .send({ approvedAmount: 4200, remarks: 'Approved full ₹4,200 enhanced + penalty return' });
  assert.equal(ok4200.status, 200, JSON.stringify(ok4200.body));

  // After full ₹4,200 return: BOTH enhanced & penalty are removed/cleared from employee summary!
  const after4200 = await request(app).get('/api/expense/petty-cash/enhanced').set(as('empSame'));
  assert.equal(after4200.status, 200);
  assert.equal(after4200.body.data.enhancedOutstanding, 0);
  assert.equal(after4200.body.data.totalPenalty, 0);
  assert.equal(after4200.body.data.unpaidPenalty, 0);
  assert.equal(after4200.body.data.totalReturnableWithPenalty, 0);
  assert.equal(after4200.body.data.activeCredits.length, 0);
  assert.equal(after4200.body.data.penalties.length, 0);

  // 6) Daily penalty on an odd enhanced amount (₹333 at 10% = ₹33.30 -> exact whole ₹33 = 3300 paise)
  //    must NEVER introduce floating-point decimals into penalty or wallet balance.
  const creditOdd = await grantEnhancedPettyCash('empSame', 333, 'Odd amount whole-rupee penalty test');
  const lodgOdd = await createLegacyDraft(U.empSame, { claimMode: 'LODGING', claimType: 'LODGING', amount: 100 });
  await request(app)
    .post(`/api/expense/claims/${lodgOdd._id}/submit`)
    .set(as('empSame'))
    .send({ enhancedPettyCashDecision: { action: 'RETURN' } });
  await markClaimPaid(lodgOdd._id, 100);
  const dueOdd = await EnhancedPettyCashCredit.findById(creditOdd._id).lean();
  const runOdd = new Date(new Date(dueOdd.returnDeadlineAt).getTime() + 2 * 3600 * 1000);
  await enhancedSvc.runDailyPenaltyCycle({ now: runOdd, companyId });

  const oddCreditNow = await EnhancedPettyCashCredit.findById(creditOdd._id).lean();
  assert.equal(oddCreditNow.totalPenaltyPaise, 3300, '10% of ₹333 rounds to whole ₹33 (3300 paise, no decimals)');
  assert.equal(oddCreditNow.totalPenaltyPaise % 100, 0, 'Penalty paise is exact multiple of 100');

  const oddSum = await request(app).get('/api/expense/petty-cash/enhanced').set(as('empSame'));
  assert.equal(oddSum.status, 200);
  assert.equal(oddSum.body.data.unpaidPenalty, 33);
  assert.equal(oddSum.body.data.totalReturnableWithPenalty, 366);
  assert.equal(Number.isInteger(oddSum.body.data.currentPettyCashBalance), true);

  // 7) Enhanced + Penalty return rules apply ONLY to Company (Accounts) returns — NEVER to Team Lead returns!
  //    While ₹333 enhanced + ₹33 penalty = ₹366 is RETURN_DUE:
  //    - Returning an editable custom amount (₹150) to TEAM_LEAD succeeds with NO penalty/enhanced lock
  //      (even if enhancedCreditId was sent), and leaves the Company enhanced credit untouched.
  //    - Returning ₹150 to COMPANY is still rejected (422), requiring the full ₹366.
  const tlRetRes = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('empSame'))
    .send({
      amount: 150,
      remarks: 'Returning ₹150 to Team Lead while Company enhanced penalty exists',
      attachments: ['https://example.com/tl-ret-150.jpg'],
      recipientType: 'TEAM_LEAD',
      recipientEmployeeId: String(U.rm._id),
      enhancedCreditId: String(creditOdd._id), // Must be ignored for TEAM_LEAD returns
    });
  assert.equal(tlRetRes.status, 201, JSON.stringify(tlRetRes.body));
  assert.equal(tlRetRes.body.data.recipientType, 'TEAM_LEAD');
  assert.equal(tlRetRes.body.data.requestedAmount, 150);
  assert.equal(tlRetRes.body.data.isEnhancedReturn, false);
  assert.equal(tlRetRes.body.data.penaltyAmount, 0);

  // Company enhanced credit & penalty remain untouched and still enforce ₹366 for COMPANY returns
  const compBad = await request(app)
    .post('/api/expense/petty-cash/return-requests')
    .set(as('empSame'))
    .send({
      amount: 150,
      remarks: 'Trying partial ₹150 return to Company while ₹366 is due',
      attachments: ['https://example.com/comp-bad-150.jpg'],
      recipientType: 'COMPANY',
    });
  assert.equal(compBad.status, 422, 'COMPANY return still enforces full ₹366 (Enhanced + Penalty)');
});
