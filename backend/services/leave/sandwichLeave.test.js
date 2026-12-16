const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateSandwichLeaveDays } = require('./daysService');

const ctx = {
  weeklyOffs: ['Sunday'],
  holidayDates: new Set(['2026-12-16']), // Wed 16 Dec = Public Holiday (for holiday test)
};

test('Pravin Khot case: Paid CL (Sat) does NOT sandwich with Unpaid UL (Mon-Fri) across Sunday', () => {
  const res = calculateSandwichLeaveDays({
    startDate: '2026-12-12', // Sat
    endDate: '2026-12-12',
    duration: 'Full Day',
    context: ctx,
    sandwichEnabled: true,
    isPaid: true,
    existingLeaves: [
      {
        leaveType: 'Un-paid Leave',
        isPaid: false,
        startDate: '2026-12-14', // Mon
        endDate: '2026-12-18',   // Fri
        status: 'Approved',
      },
    ],
  });
  assert.deepEqual(res, { workingDays: 1, sandwichedDays: 0, sandwichedDates: [], totalDays: 1 });
});

test('Reverse order: Unpaid UL (Mon-Fri) does NOT sandwich with Paid CL (Sat) across Sunday', () => {
  const res = calculateSandwichLeaveDays({
    startDate: '2026-12-14',
    endDate: '2026-12-18',
    duration: 'Multiple Days',
    context: { weeklyOffs: ['Sunday'], holidayDates: new Set() },
    sandwichEnabled: true,
    isPaid: false,
    existingLeaves: [
      {
        leaveType: 'Casual Leave',
        isPaid: true,
        startDate: '2026-12-12',
        endDate: '2026-12-12',
        status: 'Approved',
      },
    ],
  });
  assert.deepEqual(res, { workingDays: 5, sandwichedDays: 0, sandwichedDates: [], totalDays: 5 });
});

test('Paid CL (Sat) + Paid CL/SL (Mon) across Sunday DOES sandwich Sunday', () => {
  const res = calculateSandwichLeaveDays({
    startDate: '2026-12-12',
    endDate: '2026-12-12',
    duration: 'Full Day',
    context: { weeklyOffs: ['Sunday'], holidayDates: new Set() },
    sandwichEnabled: true,
    isPaid: true,
    existingLeaves: [
      {
        leaveType: 'Casual Leave',
        isPaid: true,
        startDate: '2026-12-14',
        endDate: '2026-12-14',
        status: 'Approved',
      },
    ],
  });
  assert.deepEqual(res, { workingDays: 1, sandwichedDays: 1, sandwichedDates: ['2026-12-13'], totalDays: 2 });
});

test('Single Paid leave spanning Sunday (Sat-Mon) sandwiches Sunday when enabled, skips when disabled', () => {
  const base = {
    startDate: '2026-12-12',
    endDate: '2026-12-14',
    duration: 'Multiple Days',
    context: { weeklyOffs: ['Sunday'], holidayDates: new Set() },
    isPaid: true,
    existingLeaves: [],
  };
  assert.deepEqual(calculateSandwichLeaveDays({ ...base, sandwichEnabled: true }), {
    workingDays: 2,
    sandwichedDays: 1,
    sandwichedDates: ['2026-12-13'],
    totalDays: 3,
  });
  assert.deepEqual(calculateSandwichLeaveDays({ ...base, sandwichEnabled: false }), {
    workingDays: 2,
    sandwichedDays: 0,
    sandwichedDates: [],
    totalDays: 2,
  });
});

test('Paid leave (Mon) next to Unpaid leave (Tue) before Holiday (Wed) does NOT bridge into sandwich', () => {
  const res = calculateSandwichLeaveDays({
    startDate: '2026-12-14', // Mon (Sun 13 is off)
    endDate: '2026-12-14',
    duration: 'Full Day',
    context: ctx, // Wed 16 is Holiday
    sandwichEnabled: true,
    isPaid: true,
    existingLeaves: [
      {
        leaveType: 'Un-paid Leave',
        isPaid: false,
        startDate: '2026-12-15', // Tue
        endDate: '2026-12-15',
        status: 'Approved',
      },
    ],
  });
  assert.deepEqual(res, { workingDays: 1, sandwichedDays: 0, sandwichedDates: [], totalDays: 1 });
});

test('Paid leave trapped between Weekly Off (Sun) and Public Holiday (Tue) sandwiches both off-days', () => {
  const res = calculateSandwichLeaveDays({
    startDate: '2026-12-14', // Mon
    endDate: '2026-12-14',
    duration: 'Full Day',
    context: { weeklyOffs: ['Sunday'], holidayDates: new Set(['2026-12-15']) }, // Tue Holiday
    sandwichEnabled: true,
    isPaid: true,
    existingLeaves: [],
  });
  assert.deepEqual(res, {
    workingDays: 1,
    sandwichedDays: 2,
    sandwichedDates: ['2026-12-13', '2026-12-15'],
    totalDays: 3,
  });
});

test('Cancelled/Rejected paid leave across Sunday does NOT trigger sandwich', () => {
  const res = calculateSandwichLeaveDays({
    startDate: '2026-12-12',
    endDate: '2026-12-12',
    duration: 'Full Day',
    context: { weeklyOffs: ['Sunday'], holidayDates: new Set() },
    sandwichEnabled: true,
    isPaid: true,
    existingLeaves: [
      { leaveType: 'Casual Leave', isPaid: true, startDate: '2026-12-14', endDate: '2026-12-14', status: 'Cancelled' },
      { leaveType: 'Casual Leave', isPaid: true, startDate: '2026-12-14', endDate: '2026-12-14', status: 'Rejected' },
    ],
  });
  assert.deepEqual(res, { workingDays: 1, sandwichedDays: 0, sandwichedDates: [], totalDays: 1 });
});
