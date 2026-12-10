// Run: node --test services/leave/quarterlyPeriod.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const periodService = require('./periodService');
const leaveBalanceService = require('../leaveBalanceService');

test('inPeriod excludes old Monthly/Yearly casual leaves when switched to Quarterly', () => {
  const q3 = periodService.getPeriodWindow('QUARTERLY', new Date('2026-12-10T00:00:00Z'), 'APRIL_MARCH');
  assert.equal(q3.periodKey, '2026-QUARTERLY-3');
  assert.equal(q3.periodType, 'QUARTERLY');

  // Old Monthly and Yearly leaves whose dates fall inside Oct-Dec 2026 must NOT be counted
  const oldOctMonthly = { startDate: new Date('2026-10-10T00:00:00Z'), periodKey: '2026-MONTHLY-10', policySnapshot: { periodType: 'MONTHLY' } };
  const oldNovMonthly = { startDate: new Date('2026-11-28T00:00:00Z'), periodKey: '2026-MONTHLY-11', policySnapshot: { periodType: 'MONTHLY' } };
  const oldDecMonthly = { startDate: new Date('2026-12-05T00:00:00Z'), periodKey: '2026-MONTHLY-12', policySnapshot: { periodType: 'MONTHLY' } };
  const oldYearly = { startDate: new Date('2026-11-21T00:00:00Z'), periodKey: '2026-YEARLY', policySnapshot: { periodType: 'YEARLY' } };
  const legacySnapMonthly = { startDate: new Date('2026-11-15T00:00:00Z'), periodKey: null, policySnapshot: { periodType: 'MONTHLY' } };

  assert.equal(leaveBalanceService.inPeriod(oldOctMonthly, q3), false);
  assert.equal(leaveBalanceService.inPeriod(oldNovMonthly, q3), false);
  assert.equal(leaveBalanceService.inPeriod(oldDecMonthly, q3), false);
  assert.equal(leaveBalanceService.inPeriod(oldYearly, q3), false);
  assert.equal(leaveBalanceService.inPeriod(legacySnapMonthly, q3), false);

  // New Quarterly leave applied in Q3 MUST be counted in Q3 and NOT in Q4
  const newQ3Leave = { startDate: new Date('2026-12-15T00:00:00Z'), periodKey: '2026-QUARTERLY-3', policySnapshot: { periodType: 'QUARTERLY' } };
  const q4 = periodService.getPeriodWindow('QUARTERLY', new Date('2027-01-10T00:00:00Z'), 'APRIL_MARCH');
  assert.equal(q4.periodKey, '2026-QUARTERLY-4');

  assert.equal(leaveBalanceService.inPeriod(newQ3Leave, q3), true);
  assert.equal(leaveBalanceService.inPeriod(newQ3Leave, q4), false);

  // Legacy leave with no periodKey and no snapshot still falls back to date range
  const legacyNoKey = { startDate: new Date('2026-12-10T00:00:00Z'), periodKey: null };
  assert.equal(leaveBalanceService.inPeriod(legacyNoKey, q3), true);
  assert.equal(leaveBalanceService.inPeriod(legacyNoKey, q4), false);
});

test('periodTypeFromLimitType and limitTypeFromPeriodType preserve Quarterly and Half-Quarter', () => {
  assert.equal(periodService.periodTypeFromLimitType('Quarterly', 'CL'), 'QUARTERLY');
  assert.equal(periodService.periodTypeFromLimitType('Half-Quarter', 'CL'), 'HALF_YEARLY');
  assert.equal(periodService.periodTypeFromLimitType('Monthly', 'CL'), 'MONTHLY');
  assert.equal(periodService.periodTypeFromLimitType('Yearly', 'CL'), 'YEARLY');
  assert.equal(periodService.periodTypeFromLimitType('', 'CL'), 'MONTHLY');
  assert.equal(periodService.periodTypeFromLimitType('', 'SL'), 'YEARLY');

  assert.equal(periodService.limitTypeFromPeriodType('QUARTERLY'), 'Quarterly');
  assert.equal(periodService.limitTypeFromPeriodType('HALF_YEARLY'), 'Half-Quarter');
  assert.equal(periodService.limitTypeFromPeriodType('MONTHLY'), 'Monthly');
  assert.equal(periodService.limitTypeFromPeriodType('FISCAL_YEAR'), 'Yearly');
  assert.equal(periodService.periodLabelFromPeriodType('FISCAL_YEAR'), 'Fiscal Year');
});

test('1x / 1.25x payroll deduction multiplier applies ONLY to unpaid leaves, never paid leaves', () => {
  const { resolvePayrollDeductionMultiplier } = require('../../controllers/leaves');
  const { summarizeApprovedLeavesDetailed } = require('../../modules/hr/payroll/services/leavePayrollService');

  // Paid leave: always null even if 1 or 1.25 is passed
  assert.equal(resolvePayrollDeductionMultiplier(1, true), null);
  assert.equal(resolvePayrollDeductionMultiplier(1.25, true), null);
  assert.equal(resolvePayrollDeductionMultiplier(null, true), null);

  // Unpaid leave: accepts 1 or 1.25, ignores invalid values
  assert.equal(resolvePayrollDeductionMultiplier(1, false), 1);
  assert.equal(resolvePayrollDeductionMultiplier(1.25, false), 1.25);
  assert.equal(resolvePayrollDeductionMultiplier(2, false), undefined);
  assert.equal(resolvePayrollDeductionMultiplier(null, false), undefined);

  // Payroll aggregation: paid leave never incurs 1x or 1.25x deduction even if stale multiplier exists
  const periodStart = new Date('2026-12-01T00:00:00+05:30');
  const periodEnd = new Date('2026-12-31T23:59:59+05:30');
  const paidRes = summarizeApprovedLeavesDetailed([
    {
      status: 'Approved',
      leaveType: 'Casual Leave',
      leaveTypeRef: { name: 'Casual Leave', code: 'CL', isPaid: true },
      startDate: '2026-12-10T00:00:00.000Z',
      endDate: '2026-12-10T00:00:00.000Z',
      duration: 'Full Day',
      payrollDeductionMultiplier: 1.25,
    },
  ], { periodStart, periodEnd });
  assert.equal(paidRes.totalLeaves, 0);
  assert.equal(paidRes.leaveBreakdown.paidLeaveDays, 1);
  assert.equal(paidRes.leaveBreakdown.sameDay125LeaveDays, 0);

  // Unpaid leave with 1.25x deducts 1.25 days; with 1x deducts 1 day
  const unpaidRes = summarizeApprovedLeavesDetailed([
    {
      status: 'Approved',
      leaveType: 'Un-paid Leave',
      leaveTypeRef: { name: 'Un-paid Leave', code: 'UL', isPaid: false },
      startDate: '2026-12-10T00:00:00.000Z',
      endDate: '2026-12-10T00:00:00.000Z',
      duration: 'Full Day',
      payrollDeductionMultiplier: 1.25,
    },
    {
      status: 'Approved',
      leaveType: 'Un-paid Leave',
      leaveTypeRef: { name: 'Un-paid Leave', code: 'UL', isPaid: false },
      startDate: '2026-12-11T00:00:00.000Z',
      endDate: '2026-12-11T00:00:00.000Z',
      duration: 'Full Day',
      payrollDeductionMultiplier: 1,
    },
  ], { periodStart, periodEnd });
  assert.equal(unpaidRes.totalLeaves, 2.25);
  assert.equal(unpaidRes.leaveBreakdown.sameDay125LeaveDays, 1);
  assert.equal(unpaidRes.leaveBreakdown.approvedLeaveDays, 1);
});
