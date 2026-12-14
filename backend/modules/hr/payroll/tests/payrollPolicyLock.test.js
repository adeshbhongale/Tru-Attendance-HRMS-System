/**
 * End-to-end tests for:
 * 1. Previous-month payroll policy isolation (new policy never retroactively changes previous months)
 * 2. Policy settings updates (POST /api/payroll/settings) apply from current month onward only
 * 3. Locking & snapshotting verified previous-month salaries (including existing verified rows without snapshot)
 * 4. 409 lock guard requiring HR Admin confirmation (confirmLockedEdit: true) before changing any field
 * 5. Preserving current-month normal editing flow without breakage
 *
 * Run: node --test modules/hr/payroll/tests/payrollPolicyLock.test.js
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Employee = require('../../../../models/Employee');
const User = require('../../../../models/User');
const Attendance = require('../../../../models/Attendance');
const Leave = require('../../../../models/Leave');
const LeaveType = require('../../../../models/LeaveType');
const Holiday = require('../../../../models/Holiday');
const HolidayPolicy = require('../../../../models/HolidayPolicy');
const CompanySetting = require('../../../../models/CompanySetting');
const PayrollEntry = require('../models/PayrollEntry');
const payrollRoutes = require('../routes');
const { getCurrentISTYearMonth } = require('../services/payrollService');
const { istMidnight, getDaysInMonth, isSundayIST } = require('../services/calendarService');

let mongod;
let app;
let companyId;
let hrUserId;
let empVerified;
let empUnverified;
let userVerified;
let userUnverified;

const curYM = getCurrentISTYearMonth(new Date());
const prevYM = curYM.month === 1
  ? { year: curYM.year - 1, month: 12 }
  : { year: curYM.year, month: curYM.month - 1 };

function findDaysInMonth(year, month) {
  const total = getDaysInMonth(year, month);
  const workdays = [];
  const sundays = [];
  for (let d = 1; d <= total; d += 1) {
    const dt = istMidnight(year, month, d);
    if (isSundayIST(dt)) sundays.push(d);
    else workdays.push(d);
  }
  return { workdays, sundays };
}

function makeISTDate(year, month, day, hh = 9, mm = 30) {
  return new Date(
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`
  );
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  companyId = new mongoose.Types.ObjectId();
  hrUserId = new mongoose.Types.ObjectId();

  userVerified = await User.create({
    companyId,
    name: 'Verified Staff',
    email: 'verified.staff@example.com',
    mobile: '9876543210',
    password: 'Password@123',
    role: 'employee',
    employeeIdCode: 'EMP101',
    employmentStatus: 'Probation',
    gender: 'Male',
    joiningDate: new Date('2025-01-01T00:00:00+05:30'),
    payrollEnabled: true,
    status: 'active',
  });

  userUnverified = await User.create({
    companyId,
    name: 'Review Staff',
    email: 'review.staff@example.com',
    mobile: '9876543211',
    password: 'Password@123',
    role: 'employee',
    employeeIdCode: 'EMP102',
    employmentStatus: 'Permanent',
    gender: 'Male',
    joiningDate: new Date('2025-01-01T00:00:00+05:30'),
    payrollEnabled: true,
    status: 'active',
  });

  empVerified = await Employee.create({
    companyId,
    userId: userVerified._id,
    employeeId: 'EMP101',
    name: 'Verified Staff',
    email: 'verified.staff@example.com',
    joiningDate: new Date('2025-01-01T00:00:00+05:30'),
    employmentStatus: 'Probation',
    gender: 'Male',
    basicPay: 26000,
    payPerDay: 1000,
    status: 'ACTIVE',
    payrollEnabled: true,
  });

  empUnverified = await Employee.create({
    companyId,
    userId: userUnverified._id,
    employeeId: 'EMP102',
    name: 'Review Staff',
    email: 'review.staff@example.com',
    joiningDate: new Date('2025-01-01T00:00:00+05:30'),
    employmentStatus: 'Permanent',
    gender: 'Male',
    basicPay: 26000,
    payPerDay: 1000,
    status: 'ACTIVE',
    payrollEnabled: true,
  });

  // Seed identical Attendance & Leave data in BOTH prevYM and curYM for EMP101:
  // - 2 Late marks
  // - 1 Sunday worked (9 hrs -> +1 day pay under NEW policy only)
  // - 180 min total monthly breaks (60 min excess -> break deduction under NEW policy only)
  // - 1 Approved unpaid same-day leave with payrollDeductionMultiplier: 1.25 (1.25x under NEW policy, 1x under PREVIOUS rules)
  for (const ym of [prevYM, curYM]) {
    const { workdays, sundays } = findDaysInMonth(ym.year, ym.month);
    const late1 = workdays[0];
    const late2 = workdays[1];
    const breakDay = workdays[2];
    const leaveDay = workdays[3];
    const sunDay = sundays[0];

    const attDocs = [];
    for (const wd of workdays) {
      if (wd === leaveDay) continue;
      if (wd === late1 || wd === late2) {
        attDocs.push({
          companyId,
          user: userVerified._id,
          date: makeISTDate(ym.year, ym.month, wd, 9, 45),
          punchIn: { time: makeISTDate(ym.year, ym.month, wd, 9, 45) },
          status: 'Late',
          isLate: true,
        });
      } else if (wd === breakDay) {
        attDocs.push({
          companyId,
          user: userVerified._id,
          date: makeISTDate(ym.year, ym.month, wd, 9, 15),
          punchIn: { time: makeISTDate(ym.year, ym.month, wd, 9, 15) },
          status: 'Present',
          breaks: [{ duration: 180, status: 'APPROVED', endTime: makeISTDate(ym.year, ym.month, wd, 15, 0) }],
        });
      } else {
        attDocs.push({
          companyId,
          user: userVerified._id,
          date: makeISTDate(ym.year, ym.month, wd, 9, 15),
          punchIn: { time: makeISTDate(ym.year, ym.month, wd, 9, 15) },
          status: 'Present',
        });
      }
    }
    // Sunday worked 9 hrs
    attDocs.push({
      companyId,
      user: userVerified._id,
      date: makeISTDate(ym.year, ym.month, sunDay, 9, 0),
      punchIn: { time: makeISTDate(ym.year, ym.month, sunDay, 9, 0) },
      punchOut: { time: makeISTDate(ym.year, ym.month, sunDay, 18, 0) },
      workingHours: 9,
      status: 'Present',
    });

    // Also add 2 Late marks for EMP102 in prevYM and curYM
    for (const wd of workdays) {
      attDocs.push({
        companyId,
        user: userUnverified._id,
        date: makeISTDate(ym.year, ym.month, wd, wd === late1 || wd === late2 ? 9 : 9, wd === late1 || wd === late2 ? 45 : 15),
        punchIn: { time: makeISTDate(ym.year, ym.month, wd, 9, wd === late1 || wd === late2 ? 45 : 15) },
        status: wd === late1 || wd === late2 ? 'Late' : 'Present',
        isLate: wd === late1 || wd === late2,
      });
    }

    await Attendance.insertMany(attDocs);

    await Leave.create({
      companyId,
      user: userVerified._id,
      leaveType: 'Casual Leave',
      startDate: makeISTDate(ym.year, ym.month, leaveDay, 0, 0),
      endDate: makeISTDate(ym.year, ym.month, leaveDay, 0, 0),
      duration: 'Full Day',
      reason: 'Same-day leave test',
      status: 'Approved',
      payrollDeductionMultiplier: 1.25,
    });
  }

  // Simulate an ALREADY-VERIFIED entry from previous month (like the 36/41 verified in production DB!)
  await PayrollEntry.create({
    companyId,
    employee: empVerified._id,
    month: prevYM.month,
    year: prevYM.year,
    verified: true,
    // lockedSnapshot intentionally null to verify automatic backfill & lock on first load
  });

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const roleHeader = req.headers['x-test-role'] || 'hr_admin';
    req.user = {
      _id: hrUserId,
      role: roleHeader,
      ...(roleHeader === 'superadmin' ? { scope: 'GLOBAL' } : {}),
      companyId,
    };
    req.tenant = { companyId };
    req.companyId = companyId;
    next();
  });
  app.use('/api/payroll', payrollRoutes);
});

after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

describe('Payroll Previous-Month Policy Isolation & Verified Salary Locking', () => {
  it('1. Previous month uses previous rules (no 2 free late marks, no Sunday pay, no break deduction, no 1.25x), while current month uses new policy', async () => {
    const [prevRes, curRes] = await Promise.all([
      request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`),
      request(app).get(`/api/payroll?month=${curYM.month}&year=${curYM.year}`),
    ]);

    assert.equal(prevRes.status, 200);
    assert.equal(curRes.status, 200);

    // Previous month metadata & settings
    assert.equal(prevRes.body.data.isPreviousMonth, true);
    assert.equal(prevRes.body.data.policyInfo.isPreviousRules, true);
    assert.equal(prevRes.body.data.settings.allowedLateMarks, 0);
    assert.equal(prevRes.body.data.settings.enableSundayWorkPay, false);
    assert.equal(prevRes.body.data.settings.enableBreakDeduction, false);
    assert.equal(prevRes.body.data.settings.enableSameDayLeavePenalty, false);

    // Current month metadata & settings
    assert.equal(curRes.body.data.isPreviousMonth, false);
    assert.equal(curRes.body.data.settings.allowedLateMarks, 2);
    assert.equal(curRes.body.data.settings.enableSundayWorkPay, true);
    assert.equal(curRes.body.data.settings.enableBreakDeduction, true);
    assert.equal(curRes.body.data.settings.enableSameDayLeavePenalty, true);

    // EMP101 in PREVIOUS month: previous rules applied!
    const prevEmp1 = prevRes.body.data.rows.find((r) => r.employeeId === 'EMP101');
    assert.equal(prevEmp1.lateDeduction, 600, 'Previous month must charge all 2 late marks (2 * ₹300 = ₹600)');
    assert.equal(prevEmp1.sundayPayDays, 0, 'Previous month must NOT add Sunday work pay');
    assert.equal(prevEmp1.sundayWorkPay, 0);
    assert.equal(prevEmp1.breakDeduction, 0, 'Previous month must NOT deduct break excess');
    assert.equal(prevEmp1.leaveDeduction, 1000, 'Previous month must use 1x leave deduction (₹1,000), not 1.25x (₹1,250)');
    assert.equal(prevEmp1.verified, true);
    assert.equal(prevEmp1.locked, true, 'Already-verified previous-month row must be locked');

    // EMP102 (unverified) in PREVIOUS month: also uses previous rules, NOT locked yet
    const prevEmp2 = prevRes.body.data.rows.find((r) => r.employeeId === 'EMP102');
    assert.equal(prevEmp2.lateDeduction, 600, 'Unverified previous-month employee also follows previous rules');
    assert.equal(prevEmp2.verified, false);
    assert.equal(prevEmp2.locked, false);

    // EMP101 in CURRENT month: new policy applied!
    const curEmp1 = curRes.body.data.rows.find((r) => r.employeeId === 'EMP101');
    assert.equal(curEmp1.lateDeduction, 0, 'Current month gives 2 free late marks -> ₹0 deduction');
    assert.equal(curEmp1.sundayPayDays, 1, 'Current month awards +1 day Sunday work pay');
    assert.equal(curEmp1.sundayWorkPay, 1000);
    assert.ok(curEmp1.breakDeduction > 0, 'Current month deducts >2hr break excess');
    assert.equal(curEmp1.leaveDeduction, 1250, 'Current month applies 1.25x same-day unpaid leave deduction');
    assert.equal(curEmp1.locked, false);

    // Verify snapshot was backfilled for the already-verified previous-month entry
    const entryDoc = await PayrollEntry.findOne({
      companyId,
      employee: empVerified._id,
      month: prevYM.month,
      year: prevYM.year,
    }).lean();
    assert.equal(entryDoc.locked, true);
    assert.ok(entryDoc.lockedSnapshot, 'lockedSnapshot must be persisted for verified previous-month row');
    assert.equal(entryDoc.lockedSnapshot.bankPay, prevEmp1.bankPay);
  });

  it('2. Updating payroll settings (new policy) affects current month onward ONLY — previous month stays unchanged', async () => {
    const saveRes = await request(app)
      .post('/api/payroll/settings')
      .send({ lateFlatAmount: 500, allowedLateMarks: 1 });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.body.data.lateFlatAmount, 500);
    assert.equal(saveRes.body.data.allowedLateMarks, 1);

    const [prevRes, curRes] = await Promise.all([
      request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`),
      request(app).get(`/api/payroll?month=${curYM.month}&year=${curYM.year}`),
    ]);

    // Previous month STILL uses ₹300 and 0 free late marks for BOTH verified & unverified employees!
    assert.equal(prevRes.body.data.settings.lateFlatAmount, 300);
    assert.equal(prevRes.body.data.settings.allowedLateMarks, 0);
    const prevEmp2 = prevRes.body.data.rows.find((r) => r.employeeId === 'EMP102');
    assert.equal(prevEmp2.lateDeduction, 600, 'Previous month must remain ₹600 (2 * ₹300), unaffected by ₹500 new policy');

    // Current month uses the newly updated rules (1 free -> 1 chargeable * ₹500 = ₹500)
    assert.equal(curRes.body.data.settings.lateFlatAmount, 500);
    assert.equal(curRes.body.data.settings.allowedLateMarks, 1);
    const curEmp2 = curRes.body.data.rows.find((r) => r.employeeId === 'EMP102');
    assert.equal(curEmp2.lateDeduction, 500, 'Current month must use new policy (1 chargeable * ₹500)');
  });

  it('3. Locked verified previous-month salary is completely immune to later Employee master changes (salary hike & Probation -> Permanent)', async () => {
    const beforePrev = await request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`);
    const beforeEmp1 = beforePrev.body.data.rows.find((r) => r.employeeId === 'EMP101');

    // Simulate next-month increment & confirmation to Permanent
    await Employee.updateOne(
      { _id: empVerified._id },
      { $set: { basicPay: 52000, payPerDay: 2000, employmentStatus: 'Permanent' } }
    );
    await User.updateOne(
      { _id: userVerified._id },
      { $set: { employmentStatus: 'Permanent' } }
    );

    const afterPrev = await request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`);
    const afterEmp1 = afterPrev.body.data.rows.find((r) => r.employeeId === 'EMP101');

    assert.equal(afterEmp1.basicPay, beforeEmp1.basicPay, 'Locked previous-month basicPay must not change');
    assert.equal(afterEmp1.employmentStatus, 'Probation', 'Locked previous-month employmentStatus must stay Probation');
    assert.equal(afterEmp1.retention, beforeEmp1.retention, 'Locked previous-month retention must not change');
    assert.equal(afterEmp1.bankPay, beforeEmp1.bankPay, 'Locked previous-month bankPay must not change');
  });

  it('4. Locked previous-month row blocks any edit without HR confirmation (409) and allows edit after confirmation (confirmLockedEdit: true)', async () => {
    const beforeRes = await request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`);
    const beforeEmp1 = beforeRes.body.data.rows.find((r) => r.employeeId === 'EMP101');

    // Attempt edit WITHOUT confirmation -> must be blocked with 409 PAYROLL_ROW_LOCKED
    const blockedRes = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empVerified._id),
        month: prevYM.month,
        year: prevYM.year,
        advance: 1500,
      });
    assert.equal(blockedRes.status, 409);
    assert.equal(blockedRes.body.code, 'PAYROLL_ROW_LOCKED');
    assert.equal(blockedRes.body.requiresConfirmation, true);

    // Verify nothing changed in DB
    const checkAfterBlock = await request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`);
    const emp1StillSame = checkAfterBlock.body.data.rows.find((r) => r.employeeId === 'EMP101');
    assert.equal(emp1StillSame.advance, 0);
    assert.equal(emp1StillSame.bankPay, beforeEmp1.bankPay);

    // Retry WITH HR Admin confirmation (confirmLockedEdit: true) -> succeeds!
    const confirmedRes = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empVerified._id),
        month: prevYM.month,
        year: prevYM.year,
        advance: 1500,
        confirmLockedEdit: true,
      });
    assert.equal(confirmedRes.status, 200);
    assert.equal(confirmedRes.body.data.advance, 1500);
    assert.equal(confirmedRes.body.data.bankPay, beforeEmp1.bankPay - 1500);
    assert.equal(confirmedRes.body.data.employmentStatus, 'Probation', 'Historical Probation status must be preserved during confirmed edit');
    assert.equal(confirmedRes.body.data.locked, true, 'Row remains verified & locked with refreshed snapshot');

    // Editing basicPay on previous month (with confirmation) must NOT overwrite current Employee master basicPay (52000)
    const editBasicPrev = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empVerified._id),
        month: prevYM.month,
        year: prevYM.year,
        basicPay: 28000,
        confirmLockedEdit: true,
      });
    assert.equal(editBasicPrev.status, 200);
    assert.equal(editBasicPrev.body.data.basicPay, 28000);
    const masterEmp = await Employee.findById(empVerified._id).lean();
    assert.equal(masterEmp.basicPay, 52000, 'Editing previous-month basicPay must NOT overwrite current Employee master basicPay');
  });

  it('5. Unverified previous-month row can be edited freely and locks immediately once HR marks it verified; current-month flow stays unrestricted', async () => {
    // Unverified EMP102 in previous month edits freely without confirmLockedEdit
    const editUnverified = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empUnverified._id),
        month: prevYM.month,
        year: prevYM.year,
        loan: 1000,
      });
    assert.equal(editUnverified.status, 200);
    assert.equal(editUnverified.body.data.loan, 1000);
    assert.equal(editUnverified.body.data.locked, false);

    // Now HR marks EMP102 as verified -> immediately locks!
    const verifyRes = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empUnverified._id),
        month: prevYM.month,
        year: prevYM.year,
        verified: true,
      });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.data.verified, true);
    assert.equal(verifyRes.body.data.locked, true);

    // Subsequent unconfirmed edit on EMP102 is now blocked (409)
    const blockedNow = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empUnverified._id),
        month: prevYM.month,
        year: prevYM.year,
        loan: 2000,
      });
    assert.equal(blockedNow.status, 409);

    // Current month: verify EMP102 -> stays unlocked for normal current-month edits (does not break flow)
    const curVerify = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empUnverified._id),
        month: curYM.month,
        year: curYM.year,
        verified: true,
      });
    assert.equal(curVerify.status, 200);
    assert.equal(curVerify.body.data.verified, true);
    assert.equal(curVerify.body.data.locked, false);

    const curEditAfterVerify = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empUnverified._id),
        month: curYM.month,
        year: curYM.year,
        advance: 500,
      });
    assert.equal(curEditAfterVerify.status, 200);
    assert.equal(curEditAfterVerify.body.data.advance, 500);
  });

  it('6. Flipping Casual Leave LeaveType.isPaid=true later does NOT turn previous-month Casual Leave paid, old "Paid Leave" stays paid, and frozen Leave.isPaid protects current month', async () => {
    // Flip Casual Leave to isPaid=true in LeaveType (simulating new leave policy setup)
    const clType = await LeaveType.create({
      companyId,
      name: 'Casual Leave',
      code: 'CL',
      isPaid: true,
    });

    // Clear EMP102's previous-month lock so we can verify live recalculation under previous rules
    await PayrollEntry.deleteOne({ companyId, employee: empUnverified._id, month: prevYM.month, year: prevYM.year });
    const { workdays: prevWorkdays } = findDaysInMonth(prevYM.year, prevYM.month);
    const clDay = prevWorkdays[5];
    const plDay = prevWorkdays[6];

    await Leave.create([
      {
        companyId,
        user: userUnverified._id,
        leaveType: 'Casual Leave',
        leaveTypeRef: clType._id,
        startDate: makeISTDate(prevYM.year, prevYM.month, clDay, 0, 0),
        endDate: makeISTDate(prevYM.year, prevYM.month, clDay, 0, 0),
        duration: 'Full Day',
        reason: 'Old Casual Leave when CL was unpaid',
        status: 'Approved',
      },
      {
        companyId,
        user: userUnverified._id,
        leaveType: 'Paid Leave',
        startDate: makeISTDate(prevYM.year, prevYM.month, plDay, 0, 0),
        endDate: makeISTDate(prevYM.year, prevYM.month, plDay, 0, 0),
        duration: 'Full Day',
        reason: 'Old Paid Leave (no longer in LeaveType)',
        status: 'Approved',
      },
    ]);

    const prevRes = await request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`);
    const prevEmp2 = prevRes.body.data.rows.find((r) => r.employeeId === 'EMP102');
    assert.equal(prevEmp2.leaveBreakdown.approvedLeaveDays, 1, 'Previous-month Casual Leave must stay UNPAID (1 day deduction) even after LeaveType.isPaid flipped true');
    assert.equal(prevEmp2.leaveBreakdown.paidLeaveDays, 1, 'Previous-month "Paid Leave" must stay PAID (0 deduction)');

    // In current month, a leave with frozen isPaid: false stays unpaid even though LeaveType.isPaid is true
    const { workdays: curWorkdays } = findDaysInMonth(curYM.year, curYM.month);
    await Leave.create({
      companyId,
      user: userUnverified._id,
      leaveType: 'Casual Leave',
      leaveTypeRef: clType._id,
      isPaid: false,
      startDate: makeISTDate(curYM.year, curYM.month, curWorkdays[5], 0, 0),
      endDate: makeISTDate(curYM.year, curYM.month, curWorkdays[5], 0, 0),
      duration: 'Full Day',
      reason: 'Leave created while unpaid (frozen isPaid: false)',
      status: 'Approved',
    });
    const curRes = await request(app).get(`/api/payroll?month=${curYM.month}&year=${curYM.year}`);
    const curEmp2 = curRes.body.data.rows.find((r) => r.employeeId === 'EMP102');
    assert.equal(curEmp2.leaveBreakdown.approvedLeaveDays, 1, 'Frozen Leave.isPaid=false must take priority over live LeaveType.isPaid=true');
  });

  it('7. Assigning a custom HolidayPolicy later does NOT drop legacy company holidays in previous month', async () => {
    const defaultHp = await HolidayPolicy.create({ companyId, name: 'Office Default', isDefault: true, status: 'active' });
    const customHp = await HolidayPolicy.create({ companyId, name: 'Site Staff Policy', isDefault: false, status: 'active' });

    const { workdays: prevWorkdays } = findDaysInMonth(prevYM.year, prevYM.month);
    const holDay = prevWorkdays[8];

    // Remove EMP102's attendance on holDay (nobody punches in on a company holiday!)
    const holStart = istMidnight(prevYM.year, prevYM.month, holDay);
    const holEnd = new Date(holStart.getTime() + 24 * 60 * 60 * 1000);
    await Attendance.deleteMany({ companyId, user: userUnverified._id, date: { $gte: holStart, $lt: holEnd } });

    // Legacy company-wide holiday in previous month (no holidayPolicyId)
    await Holiday.create({
      companyId,
      holiday_name: 'Legacy Company Holiday',
      holiday_date: makeISTDate(prevYM.year, prevYM.month, holDay, 0, 0),
      status: 'active',
    });

    // Assign EMP102 to the custom (non-default) HolidayPolicy today
    await User.updateOne({ _id: userUnverified._id }, { $set: { holidayPolicyId: customHp._id } });
    assert.ok(defaultHp._id);

    const prevRes = await request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`);
    const prevEmp2 = prevRes.body.data.rows.find((r) => r.employeeId === 'EMP102');
    assert.equal(prevEmp2.leaveBreakdown.uninformedAbsentDays, 0, 'Previous-month legacy holiday must NOT be turned into Uninformed Absent by new HolidayPolicy');
  });

  it('8. Unverifying a locked previous-month row (with confirmLockedEdit) preserves historical basicPay & Probation status instead of jumping to current Employee master', async () => {
    // EMP101 currently has Employee master basicPay=52000, employmentStatus='Permanent',
    // while previous-month lockedSnapshot has basicPay=28000, employmentStatus='Probation'
    const unverifyRes = await request(app)
      .post('/api/payroll/entry')
      .send({
        employeeObjectId: String(empVerified._id),
        month: prevYM.month,
        year: prevYM.year,
        verified: false,
        confirmLockedEdit: true,
      });
    assert.equal(unverifyRes.status, 200);
    assert.equal(unverifyRes.body.data.verified, false);
    assert.equal(unverifyRes.body.data.locked, false);
    assert.equal(unverifyRes.body.data.basicPay, 28000, 'Unverifying must preserve historical basicPay (₹28,000), NOT jump to current ₹52,000');
    assert.equal(unverifyRes.body.data.employmentStatus, 'Probation', 'Unverifying must preserve historical Probation status, NOT jump to current Permanent');
    assert.ok(unverifyRes.body.data.retention > 0, 'Probation retention must remain intact after unverifying');
  });

  it('9. Previous-month payroll rules can only be changed by Super Admin or Company Admin, NOT HR Admin, and never alter current month', async () => {
    const curBefore = await request(app).get(`/api/payroll?month=${curYM.month}&year=${curYM.year}`);

    // HR Admin attempting to change previous month's rules -> 403 Forbidden
    const hrRes = await request(app)
      .post('/api/payroll/settings')
      .set('x-test-role', 'hr_admin')
      .send({ month: prevYM.month, year: prevYM.year, lateFlatAmount: 250, allowedLateMarks: 1 });
    assert.equal(hrRes.status, 403);

    // Company Admin changing previous month's Late-mark rule -> 200 OK
    const caRes = await request(app)
      .post('/api/payroll/settings')
      .set('x-test-role', 'company_admin')
      .send({ month: prevYM.month, year: prevYM.year, lateFlatAmount: 250, allowedLateMarks: 1 });
    assert.equal(caRes.status, 200);
    assert.equal(caRes.body.data.lateFlatAmount, 250);
    assert.equal(caRes.body.data.allowedLateMarks, 1);

    // Super Admin changing previous month's Leave rule -> 200 OK
    const saRes = await request(app)
      .post('/api/payroll/settings')
      .set('x-test-role', 'superadmin')
      .send({ month: prevYM.month, year: prevYM.year, approvedLeaveMultiplier: 1, uninformedAbsentMultiplier: 2, rejectedLeaveAbsentMultiplier: 2.5 });
    assert.equal(saRes.status, 200);
    assert.equal(saRes.body.data.uninformedAbsentMultiplier, 2);

    const [prevAfter, curAfter] = await Promise.all([
      request(app).get(`/api/payroll?month=${prevYM.month}&year=${prevYM.year}`),
      request(app).get(`/api/payroll?month=${curYM.month}&year=${curYM.year}`),
    ]);
    assert.equal(prevAfter.body.data.settings.lateFlatAmount, 250);
    assert.equal(prevAfter.body.data.settings.allowedLateMarks, 1);
    assert.equal(prevAfter.body.data.settings.uninformedAbsentMultiplier, 2);
    assert.equal(prevAfter.body.data.settings.enableSundayWorkPay, false, 'Previous-month legacy flags stay preserved');
    assert.equal(curAfter.body.data.settings.lateFlatAmount, curBefore.body.data.settings.lateFlatAmount, 'Current month rules stay untouched');
    assert.equal(curAfter.body.data.settings.allowedLateMarks, curBefore.body.data.settings.allowedLateMarks, 'Current month rules stay untouched');
  });
});
