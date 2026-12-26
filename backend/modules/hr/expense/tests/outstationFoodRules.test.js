const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '..', '.env') });

const outstationService = require('../../../../services/outstationService');
const { createDateFromIST } = require('../../../../utils/timezone');

// =============================================================================
// 1. PURE UNIT TESTS — Outstation Cutoff, Exempt Levels & Date Window Rules
// =============================================================================
test('Unit: cutoff time parsing, IST 2:00 PM check, and exempt levels', () => {
  assert.deepEqual(outstationService.parseCutoffTime('14:00'), { hhmm: '14:00', minutes: 840 });
  assert.deepEqual(outstationService.parseCutoffTime('2:30 PM'), { hhmm: '14:30', minutes: 870 });
  assert.equal(outstationService.formatCutoffTime12h('14:00'), '2:00 PM');

  // 1:59 PM IST -> before cutoff; 2:00 PM & 4:30 PM IST -> at/after cutoff
  const at1359 = createDateFromIST(2026, 4, 10, 13, 59, 0);
  const at1400 = createDateFromIST(2026, 4, 10, 14, 0, 0);
  const at1630 = createDateFromIST(2026, 4, 10, 16, 30, 0);
  assert.equal(outstationService.isAfterCutoffIST(at1359, '14:00'), false);
  assert.equal(outstationService.isAfterCutoffIST(at1400, '14:00'), true);
  assert.equal(outstationService.isAfterCutoffIST(at1630, '14:00'), true);

  // Default exempt levels: VP, CEO, BOD are exempt; AVP and regular Employee are NOT
  assert.equal(outstationService.isUserOutstationExempt({ levelRef: { name: 'VP' } }, {}), true);
  assert.equal(outstationService.isUserOutstationExempt({ levelRef: { name: 'CEO' } }, {}), true);
  assert.equal(outstationService.isUserOutstationExempt({ levelRef: { name: 'BOD' } }, {}), true);
  assert.equal(outstationService.isUserOutstationExempt({ levelRef: { name: 'AVP' } }, {}), false);
  assert.equal(outstationService.isUserOutstationExempt({ levelRef: { name: 'Engineer' } }, {}), false);
});

test('Unit: evaluateEmployeeOutstationDates handles active, after-cutoff Day 1, Day 2+, and 2-day grace expiry', () => {
  const closedSession = {
    status: 'CLOSED',
    startedDateIST: '2026-05-10',
    startedAfterCutoff: true,
    closedDateIST: '2026-05-12',
    claimWindowEndDateIST: '2026-05-14', // 2 days after May 12
  };

  // Within 2-day grace window (today = May 14): trip dates May 10..12 eligible; Day 1 flagged afterCutoff, Day 2 full
  const within = outstationService.evaluateEmployeeOutstationDates({
    sessions: [closedSession],
    dateKeys: ['2026-05-10', '2026-05-11', '2026-05-12'],
    todayIST: '2026-05-14',
    isExempt: false,
    enabled: true,
  });
  assert.equal(within.eligible, true);
  assert.equal(within.afterCutoffDates.has('2026-05-10'), true);
  assert.equal(within.afterCutoffDates.has('2026-05-11'), false);
  assert.equal(within.afterCutoffDates.has('2026-05-12'), false);

  // Non-trip date (May 13 office day) during grace window -> ineligible
  const nonTrip = outstationService.evaluateEmployeeOutstationDates({
    sessions: [closedSession],
    dateKeys: ['2026-05-13'],
    todayIST: '2026-05-14',
    isExempt: false,
    enabled: true,
  });
  assert.equal(nonTrip.eligible, false);
  assert.deepEqual(nonTrip.ineligibleDates, ['2026-05-13']);

  // Expired window (today = May 15 = Day 3 after close) -> ineligible even for trip dates
  const expired = outstationService.evaluateEmployeeOutstationDates({
    sessions: [closedSession],
    dateKeys: ['2026-05-11'],
    todayIST: '2026-05-15',
    isExempt: false,
    enabled: true,
  });
  assert.equal(expired.eligible, false);
  assert.deepEqual(expired.ineligibleDates, ['2026-05-11']);
});

// =============================================================================
// 2. END-TO-END INTEGRATION TESTS (Real MongoDB + Express Expense Routes)
// =============================================================================
let replSet;
let app;
let companyId;
let users = {};
let levels = {};
let workplace;
let ExpensePolicy;
let ExpenseEntitlement;
let CityClassification;
let OutstationSession;
let Attendance;

const as = (key) => ({ 'x-test-user': key });
const receipt = (name) => ({ name, url: `https://res.cloudinary.com/demo/${name}`, type: 'image/jpeg', size: 1000 });

test.before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());

  const Company = require('../../../../models/Company');
  const User = require('../../../../models/User');
  const Level = require('../../../../models/Level');
  const Location = require('../../../../models/Location');
  Attendance = require('../../../../models/Attendance');
  OutstationSession = require('../../../../models/OutstationSession');
  ExpensePolicy = require('../models/ExpensePolicy');
  ExpenseEntitlement = require('../models/ExpenseEntitlement');
  CityClassification = require('../models/CityClassification');

  const company = await Company.create({ name: 'Outstation Test Co', code: 'OSTC' });
  companyId = company._id;

  workplace = await Location.create({
    companyId,
    name: 'Pune HQ',
    latitude: 18.5204,
    longitude: 73.8567,
    radius: 200,
    isMain: true,
    isActive: true,
  });

  levels.eng = await Level.create({ companyId, name: 'Engineer', levelNumber: 8, category: 'STAFF', status: 'active' });
  levels.vp = await Level.create({ companyId, name: 'VP', levelNumber: 2, category: 'DIRECTOR', status: 'active' });
  levels.bod = await Level.create({ companyId, name: 'BOD', levelNumber: 1, category: 'DIRECTOR', status: 'active' });

  let mobileSeq = 9000000001;
  const mkUser = (doc) => User.create({
    companyId,
    password: 'Password@123',
    mobile: String(mobileSeq++),
    status: 'active',
    workingPlace: workplace._id,
    ...doc,
  });

  users.superAdmin = await mkUser({
    name: 'Super Admin',
    email: 'sa@ostc.com',
    employeeId: 'SA01',
    role: 'superadmin',
    roleCode: 'TCSA1',
    isSuperAdmin: true,
  });
  users.manager = await mkUser({
    name: 'Suresh Manager',
    email: 'mgr@ostc.com',
    employeeId: 'MGR01',
    role: 'employee',
    designation: 'Manager',
    levelRef: levels.eng._id,
    levelNumber: 5,
  });
  users.empA = await mkUser({
    name: 'Amit Engineer',
    email: 'amit@ostc.com',
    employeeId: 'ENG01',
    role: 'employee',
    levelRef: levels.eng._id,
    levelNumber: 8,
    reportsTo: users.manager._id,
  });
  users.empB = await mkUser({
    name: 'Priya Engineer',
    email: 'priya@ostc.com',
    employeeId: 'ENG02',
    role: 'employee',
    levelRef: levels.eng._id,
    levelNumber: 8,
  });
  users.vp = await mkUser({
    name: 'Rajesh VP',
    email: 'vp@ostc.com',
    employeeId: 'VP01',
    role: 'vp',
    levelRef: levels.vp._id,
    levelNumber: 2,
  });
  users.bod = await mkUser({
    name: 'Director BOD',
    email: 'bod@ostc.com',
    employeeId: 'BOD01',
    role: 'director',
    designation: 'BOD',
    levelRef: levels.bod._id,
    levelNumber: 1,
  });
  users.companyAdmin = await mkUser({
    name: 'Company Admin',
    email: 'ca@ostc.com',
    employeeId: 'CA01',
    role: 'company_admin',
    roleCode: 'TCCA1',
  });
  users.hrAdmin = await mkUser({
    name: 'HR Admin',
    email: 'hr@ostc.com',
    employeeId: 'HR01',
    role: 'hr_admin',
    roleCode: 'HR_ADMIN',
  });

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const key = req.headers['x-test-user'] || 'empA';
    const u = users[key] || users.empA;
    req.user = {
      _id: u._id,
      id: String(u._id),
      name: u.name,
      role: u.role,
      roleCode: u.roleCode,
      isSuperAdmin: u.isSuperAdmin,
      levelRef: u.levelRef,
      levelNumber: u.levelNumber,
      companyId,
      company: companyId,
    };
    req.tenant = { companyId: String(companyId) };
    next();
  });
  app.use('/api/expense', require('../routes'));
  const attendanceCtrl = require('../../../../controllers/attendance');
  app.get('/api/attendance/other-approvals/admin', attendanceCtrl.getAdminOtherApprovals);

  // Seed policy & city-based Food/Lodging entitlements (Class A Mumbai = ₹700, Class B Pune = ₹500)
  const { ensureExpenseMasters } = require('../services/seedExpenseMasters');
  await ensureExpenseMasters(companyId);

  const policy = await ExpensePolicy.findOne({ companyId, status: 'active' });
  await CityClassification.findOneAndUpdate(
    { companyId, city: 'MUMBAI' },
    { $set: { companyId, city: 'MUMBAI', cityClass: 'A', status: 'active' } },
    { upsert: true }
  );
  await CityClassification.findOneAndUpdate(
    { companyId, city: 'PUNE' },
    { $set: { companyId, city: 'PUNE', cityClass: 'B', status: 'active' } },
    { upsert: true }
  );
  await ExpenseEntitlement.deleteMany({ companyId, policyId: policy._id, expenseTypeCode: 'FOOD' });
  await ExpenseEntitlement.create([
    { companyId, policyId: policy._id, expenseTypeCode: 'FOOD', levelNumber: 8, cityClass: 'A', amount: 700, status: 'active' },
    { companyId, policyId: policy._id, expenseTypeCode: 'FOOD', levelNumber: 8, cityClass: 'B', amount: 500, status: 'active' },
    { companyId, policyId: policy._id, expenseTypeCode: 'FOOD', levelNumber: 2, cityClass: 'A', amount: 1000, status: 'active' },
  ]);
  await ExpenseEntitlement.updateMany(
    { companyId, policyId: policy._id, expenseTypeCode: 'LODGING' },
    { $set: { amount: 2500 } }
  );
});

test.after(async () => {
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

test('E2E 1: Normal user (not outstation) cannot see or submit Food & Lodging, but Travel/Other still work', async () => {
  const statusRes = await request(app).get('/api/expense/outstation-status').set(as('empA'));
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.data.isOutstationActive, false);
  assert.equal(statusRes.body.data.canClaimFoodAndLodging, false);
  assert.equal(statusRes.body.data.shouldPromptCloseOutstation, false);

  const cfgRes = await request(app).get('/api/expense/claim-config?mode=NORMAL').set(as('empA'));
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.body.data.lodgingAllowed, false);
  assert.equal(cfgRes.body.data.types.some((t) => t.code === 'FOOD'), false);

  const today = outstationService.toISTDateKey(new Date());
  const foodRes = await request(app).post('/api/expense/claims').set(as('empA')).send({
    submit: true,
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 300,
    remark: 'Lunch bill test',
    receipts: [receipt('food.jpg')],
  });
  assert.equal(foodRes.status, 422);
  assert.equal(foodRes.body.errors.some((e) => e.code === 'OUTSTATION_REQUIRED'), true);

  const lodgingRes = await request(app).post('/api/expense/claims').set(as('empA')).send({
    submit: true,
    claimMode: 'LODGING',
    fromDate: today,
    toDate: outstationService.addDaysToDateKey(today, 1),
    stayType: 'IN_HOTEL',
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    requestedAmount: 1500,
    remark: 'Hotel stay test',
    receipts: [receipt('hotel.jpg')],
  });
  assert.equal(lodgingRes.status, 422);
  assert.equal(lodgingRes.body.errors.some((e) => e.code === 'OUTSTATION_REQUIRED'), true);
});

test('E2E 2: Super Admin updates dynamic Outstation KM (100 km), cutoff (14:00), after-cutoff ₹200, grace 2d, exempt VP', async () => {
  // Non-Super Admin rejected
  const denied = await request(app).put('/api/expense/claim-control').set(as('empA')).send({
    outstationRules: { distanceThresholdKm: 100 },
  });
  assert.equal(denied.status, 403);

  const updated = await request(app).put('/api/expense/claim-control').set(as('superAdmin')).send({
    outstationRules: {
      enabled: true,
      distanceThresholdKm: 100,
      cutoffTime: '14:00',
      afterCutoffFoodLimit: 200,
      postCloseClaimDays: 2,
      nearWorkplaceRadiusMeters: 2000,
      exemptLevels: [{ levelId: String(levels.vp._id), name: 'VP', levelNumber: 2 }],
    },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.outstationRules.distanceThresholdKm, 100);
  assert.equal(updated.body.data.outstationRules.afterCutoffFoodLimit, 200);

  // Verify dynamic 100 km threshold: 90 km does NOT activate; 105 km DOES activate
  const below = await outstationService.activateOutstationIfNeeded({
    companyId,
    userId: users.empB._id,
    distanceMeters: 90000,
    timestamp: new Date(),
  });
  assert.equal(below.isOutstation, false);

  const today = outstationService.toISTDateKey(new Date());
  const [y, m, d] = today.split('-').map(Number);
  const at11AM = createDateFromIST(y, m - 1, d, 11, 0, 0);
  const above = await outstationService.activateOutstationIfNeeded({
    companyId,
    userId: users.empB._id,
    distanceMeters: 105000,
    timestamp: at11AM,
    source: 'LIVE_TRACKING',
  });
  assert.equal(above.activated, true);
  assert.equal(above.session.startedAfterCutoff, false);
  assert.equal(above.session.thresholdKmUsed, 100);
});

test('E2E 3: Outstation BEFORE 2:00 PM uses full location-based limit (Mumbai ₹700, Pune ₹500)', async () => {
  const today = outstationService.toISTDateKey(new Date());
  // empB was activated at 11:00 AM IST in E2E 2
  const cfgRes = await request(app).get('/api/expense/claim-config?mode=NORMAL').set(as('empB'));
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.body.data.lodgingAllowed, true);
  assert.equal(cfgRes.body.data.types.some((t) => t.code === 'FOOD'), true);

  const prevMumbai = await request(app).post('/api/expense/claims/preview').set(as('empB')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 650,
    remark: 'Mumbai food before 2 PM',
    receipts: [receipt('m.jpg')],
  });
  assert.equal(prevMumbai.status, 200);
  assert.equal(prevMumbai.body.data.valid, true, JSON.stringify(prevMumbai.body.data.errors));
  assert.equal(prevMumbai.body.data.allowedAmount, 650);
  assert.equal(prevMumbai.body.data.excessAmount, 0);

  const prevPune = await request(app).post('/api/expense/claims/preview').set(as('empB')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Pune',
    expenseType: 'FOOD',
    requestedAmount: 650,
    remark: 'Pune food before 2 PM',
    receipts: [receipt('p.jpg')],
  });
  assert.equal(prevPune.status, 200);
  assert.equal(prevPune.body.data.valid, true, JSON.stringify(prevPune.body.data.errors));
  assert.equal(prevPune.body.data.allowedAmount, 500);
  assert.equal(prevPune.body.data.excessAmount, 150);
});

test('E2E 4: Outstation AFTER 2:00 PM enforces Super Admin ₹200 on Day 1 and full location ₹700 on Day 2', async () => {
  const today = outstationService.toISTDateKey(new Date());
  const yesterday = outstationService.addDaysToDateKey(today, -1);
  const [yy, ym, yd] = yesterday.split('-').map(Number);
  const yesterdayAt430PM = createDateFromIST(yy, ym - 1, yd, 16, 30, 0);

  // Activate empA yesterday at 4:30 PM IST (Day 1 = yesterday after cutoff, Day 2 = today full)
  const act = await outstationService.activateOutstationIfNeeded({
    companyId,
    userId: users.empA._id,
    distanceMeters: 165000,
    timestamp: yesterdayAt430PM,
    source: 'PUNCH_IN',
  });
  assert.equal(act.activated, true);
  assert.equal(act.session.startedDateIST, yesterday);
  assert.equal(act.session.startedAfterCutoff, true);

  // Day 1 (yesterday, after 2 PM) -> capped at ₹200 (Mumbai full limit is ₹700)
  const day1 = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: yesterday,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 450,
    remark: 'Dinner on evening departure day',
    receipts: [receipt('d1.jpg')],
  });
  assert.equal(day1.status, 200);
  assert.equal(day1.body.data.valid, true, JSON.stringify(day1.body.data.errors));
  assert.equal(day1.body.data.allowedAmount, 200);
  assert.equal(day1.body.data.excessAmount, 250);

  // Day 2 (today) -> full location limit ₹700!
  const day2 = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 650,
    remark: 'Full day food on Day 2',
    receipts: [receipt('d2.jpg')],
  });
  assert.equal(day2.status, 200);
  assert.equal(day2.body.data.valid, true, JSON.stringify(day2.body.data.errors));
  assert.equal(day2.body.data.allowedAmount, 650);
  assert.equal(day2.body.data.excessAmount, 0);

  // Lodging + Food across Day 1 -> Day 2: ₹200 + ₹700 = ₹900 total food entitlement
  const entRes = await request(app).post('/api/expense/claims/food-entitlement').set(as('empA')).send({
    fromDate: yesterday,
    toDate: today,
    destinationCity: 'Mumbai',
  });
  assert.equal(entRes.status, 200);
  assert.equal(entRes.body.data.entitlement, 900);
});

test('E2E 5: Near-workplace popup shows ONLY after punch-in near workplace; closing keeps 2-day grace window then hides cleanly', async () => {
  // Before punch-in today -> popup must NOT show even if coords are near workplace
  const beforePunch = await request(app)
    .get('/api/expense/outstation-status?lat=18.5250&lng=73.8567')
    .set(as('empA'));
  assert.equal(beforePunch.status, 200);
  assert.equal(beforePunch.body.data.isOutstationActive, true);
  assert.equal(beforePunch.body.data.shouldPromptCloseOutstation, false);

  // Create today's punch-in ~510 m from Pune HQ (outside 200m gate, inside 2000m near-workplace radius)
  const todayKey = outstationService.toISTDateKey(new Date());
  const [ty, tm, td] = todayKey.split('-').map(Number);
  await Attendance.create({
    companyId,
    user: users.empA._id,
    date: new Date(Date.UTC(ty, tm - 1, td)),
    punchIn: {
      time: new Date(),
      location: { latitude: 18.5250, longitude: 73.8567, address: 'Near Pune HQ' },
      isOutside: true,
    },
    status: 'Present',
    isOutside: true,
    isOutstation: true,
  });

  // Now popup MUST trigger!
  const nearAfterPunch = await request(app)
    .get('/api/expense/outstation-status?lat=18.5250&lng=73.8567')
    .set(as('empA'));
  assert.equal(nearAfterPunch.status, 200);
  assert.equal(nearAfterPunch.body.data.shouldPromptCloseOutstation, true);

  // Dismiss once -> counter increments, session stays active
  const dismissRes = await request(app).post('/api/expense/outstation-status/dismiss-prompt').set(as('empA'));
  assert.equal(dismissRes.status, 200);
  const sessAfterDismiss = await OutstationSession.findOne({ companyId, userId: users.empA._id, status: 'ACTIVE' });
  assert.equal(sessAfterDismiss.nearWorkplacePromptDismissals, 1);

  // Close Outstation via popup -> closes session, opens 2-day grace window
  const closeRes = await request(app).post('/api/expense/outstation-status/close').set(as('empA')).send({});
  assert.equal(closeRes.status, 200);
  assert.equal(closeRes.body.closed, true);
  assert.equal(closeRes.body.data.isOutstationActive, false);
  assert.equal(closeRes.body.data.shouldPromptCloseOutstation, false);
  assert.equal(closeRes.body.data.canClaimFoodAndLodging, true); // 2-day window active!

  // During 2-day grace window, trip date (yesterday) is STILL claimable and STILL enforces ₹200 after-2 PM cap!
  const yesterday = outstationService.addDaysToDateKey(todayKey, -1);
  const graceClaim = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: yesterday,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 450,
    remark: 'Late upload within 2-day grace window',
    receipts: [receipt('g1.jpg')],
  });
  assert.equal(graceClaim.status, 200);
  assert.equal(graceClaim.body.data.valid, true, JSON.stringify(graceClaim.body.data.errors));
  assert.equal(graceClaim.body.data.allowedAmount, 200);

  // Expire the 2-day claim window -> Food & Lodging lock and hide again!
  await OutstationSession.updateMany(
    { companyId, userId: users.empA._id },
    { $set: { claimWindowEndDateIST: outstationService.addDaysToDateKey(todayKey, -1) } }
  );
  const afterExpiry = await request(app).get('/api/expense/outstation-status').set(as('empA'));
  assert.equal(afterExpiry.body.data.isOutstationActive, false);
  assert.equal(afterExpiry.body.data.canClaimFoodAndLodging, false);

  const expiredClaim = await request(app).post('/api/expense/claims').set(as('empA')).send({
    submit: true,
    claimMode: 'NORMAL',
    claimDate: yesterday,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 200,
    remark: 'After 2-day grace window expired',
    receipts: [receipt('exp.jpg')],
  });
  assert.equal(expiredClaim.status, 422);
  assert.equal(expiredClaim.body.errors.some((e) => e.code === 'OUTSTATION_REQUIRED'), true);
});

test('E2E 6: Exempt level (VP) bypasses Outstation gate & cutoff silently; Combined claim enforces per-employee eligibility', async () => {
  const today = outstationService.toISTDateKey(new Date());

  // VP has no OutstationSession at all
  const vpStatus = await request(app).get('/api/expense/outstation-status').set(as('vp'));
  assert.equal(vpStatus.status, 200);
  assert.equal(vpStatus.body.data.isOutstationActive, false);
  assert.equal(vpStatus.body.data.canClaimFoodAndLodging, true);

  const vpFood = await request(app).post('/api/expense/claims/preview').set(as('vp')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 900,
    remark: 'VP food without outstation',
    receipts: [receipt('vp.jpg')],
  });
  assert.equal(vpFood.status, 200);
  assert.equal(vpFood.body.data.valid, true, JSON.stringify(vpFood.body.data.errors));
  assert.equal(vpFood.body.data.allowedAmount, 900);

  // Combined claim: empB (active Outstation) + empA (expired/not outstation) -> rejected for empA!
  const combinedFail = await request(app).post('/api/expense/claims').set(as('empB')).send({
    submit: true,
    claimMode: 'NORMAL',
    claimDate: today,
    numberOfEmployees: 2,
    employeeIds: [String(users.empB._id), String(users.empA._id)],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 500,
    remark: 'Combined team food',
    receipts: [receipt('team.jpg')],
  });
  assert.equal(combinedFail.status, 422);
  assert.equal(combinedFail.body.errors.some((e) => e.code === 'OUTSTATION_REQUIRED' && e.message.includes('Amit Engineer')), true);

  // Combined claim: empB (active Outstation) + VP (exempt) -> succeeds!
  const combinedPass = await request(app).post('/api/expense/claims/preview').set(as('empB')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    numberOfEmployees: 2,
    employeeIds: [String(users.empB._id), String(users.vp._id)],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 900,
    remark: 'Combined with VP',
    receipts: [receipt('team-vp.jpg')],
  });
  assert.equal(combinedPass.status, 200);
  assert.equal(combinedPass.body.data.valid, true, JSON.stringify(combinedPass.body.data.errors));

  // Security regression: Non-outstation employee (empA) cannot submit CONVEYANCE claim on today and edit it into FOOD to bypass Outstation gate
  const convCreated = await request(app).post('/api/expense/claims').set(as('empA')).send({
    submit: true,
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'CONVEYANCE',
    vehicle: 'car',
    distanceKm: 10,
    requestedAmount: 50,
    remark: 'Local office errand',
    numberPlatePhotos: [receipt('np.jpg')],
    startKmPhotos: [receipt('sk.jpg')],
    endKmPhotos: [receipt('ek.jpg')],
  });
  assert.equal(convCreated.status, 201, JSON.stringify(convCreated.body));
  const claimId = convCreated.body.data._id;
  const editToFood = await request(app).put(`/api/expense/claims/${claimId}`).set(as('empA')).send({
    submit: true,
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 200,
    remark: 'Attempted type switch to food',
    receipts: [receipt('other.jpg')],
  });
  assert.equal(editToFood.status, 422);
  assert.equal(editToFood.body.errors.some((e) => e.code === 'OUTSTATION_REQUIRED'), true);
});

test('E2E 7: Outstation Dashboard excludes BOD, shows location & distance; Company Admin & Super Admin can change status and edit outstation rules ONLY', async () => {
  // Dashboard loads cleanly and excludes BOD completely
  const dashRes = await request(app).get('/api/expense/outstation/dashboard').set(as('companyAdmin'));
  assert.equal(dashRes.status, 200);
  const emps = dashRes.body.data.employees;
  assert.equal(dashRes.body.data.canManageStatus, true);
  assert.equal(dashRes.body.data.canEditRules, true);
  assert.equal(emps.some((e) => e.employeeId === String(users.bod._id)), false, 'BOD must be excluded from Outstation Dashboard');
  const empARow = emps.find((e) => e.employeeId === String(users.empA._id));
  assert.ok(empARow, 'Regular employee must appear in Outstation Dashboard');
  assert.equal(empARow.status, 'NORMAL');
  assert.equal(empARow.workingPlace?.name, 'Pune HQ');
  assert.ok(empARow.currentLocation, 'Current location from attendance must be present');
  assert.ok(empARow.distanceMeters > 0 && empARow.distanceMeters < 1000, 'Distance from working place must be calculated');

  // HR Admin can view dashboard (read-only), cannot change status or edit rules
  const hrDash = await request(app).get('/api/expense/outstation/dashboard').set(as('hrAdmin'));
  assert.equal(hrDash.status, 200);
  assert.equal(hrDash.body.data.canManageStatus, false);
  assert.equal(hrDash.body.data.canEditRules, false);

  const hrStatusBlocked = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('hrAdmin'))
    .send({ status: 'OUTSTATION' });
  assert.equal(hrStatusBlocked.status, 403);

  const hrRulesBlocked = await request(app)
    .put('/api/expense/claim-control')
    .set(as('hrAdmin'))
    .send({ outstationRules: { distanceThresholdKm: 120 } });
  assert.equal(hrRulesBlocked.status, 403);

  // Company Admin CAN edit outstationRules, but CANNOT edit Super-Admin-only claimsEnabled
  const caRulesOk = await request(app)
    .put('/api/expense/claim-control')
    .set(as('companyAdmin'))
    .send({ outstationRules: { distanceThresholdKm: 120, afterCutoffFoodLimit: 250 } });
  assert.equal(caRulesOk.status, 200);
  assert.equal(caRulesOk.body.data.outstationRules.distanceThresholdKm, 120);
  assert.equal(caRulesOk.body.data.outstationRules.afterCutoffFoodLimit, 250);

  const caSuperFieldBlocked = await request(app)
    .put('/api/expense/claim-control')
    .set(as('companyAdmin'))
    .send({ claimsEnabled: false });
  assert.equal(caSuperFieldBlocked.status, 403);

  // Company Admin marks empA as OUTSTATION -> status flips to OUTSTATION
  const markOut = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', startedAfterCutoff: false });
  assert.equal(markOut.status, 200);
  assert.equal(markOut.body.data.status, 'OUTSTATION');

  const dashAfterOut = await request(app).get('/api/expense/outstation/dashboard').set(as('superAdmin'));
  const empAAfterOut = dashAfterOut.body.data.employees.find((e) => e.employeeId === String(users.empA._id));
  assert.equal(empAAfterOut.status, 'OUTSTATION');

  // Super Admin sets empA back to NORMAL -> status flips back to NORMAL
  const markNormal = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('superAdmin'))
    .send({ status: 'NORMAL' });
  assert.equal(markNormal.status, 200);
  assert.equal(markNormal.body.data.status, 'NORMAL');
});

test('E2E 8: Return day closed before 10:00 AM gives ₹0 food with clear message; Admin date-based status change applies from date & shows countdown on backdated Normal', async () => {
  // Clear prior sessions for empA so this test starts clean
  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });

  const today = outstationService.toISTDateKey(new Date());
  const yesterday = outstationService.addDaysToDateKey(today, -1);
  const twoDaysAgo = outstationService.addDaysToDateKey(today, -2);
  const threeDaysAgo = outstationService.addDaysToDateKey(today, -3);

  // 1. Activate yesterday at 11:00 AM IST, then close today at 9:15 AM IST (before 10:00 AM!)
  const [yy, ym, yd] = yesterday.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  await outstationService.activateOutstationIfNeeded({
    companyId,
    userId: users.empA._id,
    distanceMeters: 160000,
    timestamp: createDateFromIST(yy, ym - 1, yd, 11, 0, 0),
    source: 'PUNCH_IN',
  });
  const closedEarly = await outstationService.closeActiveOutstation({
    companyId,
    userId: users.empA._id,
    reason: 'WORKPLACE_PUNCH_IN',
    timestamp: createDateFromIST(ty, tm - 1, td, 9, 15, 0),
  });
  assert.equal(closedEarly.closed, true);
  assert.equal(closedEarly.session.closedBeforeMorningCutoff, true);

  // Return day (today) Food claim -> ₹0 allowed with clear simple message
  const returnDayFood = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 300,
    remark: 'Morning return food',
    receipts: [receipt('ret.jpg')],
  });
  assert.equal(returnDayFood.status, 200);
  assert.equal(returnDayFood.body.data.valid, true, JSON.stringify(returnDayFood.body.data.errors));
  assert.equal(returnDayFood.body.data.allowedAmount, 0);
  assert.equal(returnDayFood.body.data.excessAmount, 300);
  assert.match(String(returnDayFood.body.data.explanation || ''), /10:00 AM/i);

  // Day 1 (yesterday) Food still gets full Mumbai limit (₹700)!
  const day1Food = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: yesterday,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 650,
    remark: 'Day 1 full food',
    receipts: [receipt('d1-ok.jpg')],
  });
  assert.equal(day1Food.status, 200);
  assert.equal(day1Food.body.data.allowedAmount, 650);

  // Lodging + Food across yesterday -> today: ₹700 (yesterday) + ₹0 (today closed before 10 AM) = ₹700
  const entRes = await request(app).post('/api/expense/claims/food-entitlement').set(as('empA')).send({
    fromDate: yesterday,
    toDate: today,
    destinationCity: 'Mumbai',
  });
  assert.equal(entRes.status, 200);
  assert.equal(entRes.body.data.entitlement, 700);

  // 2. Admin marks empA Outstation with a previous effectiveDate (3 days ago)
  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });
  const markBackdatedOut = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', effectiveDate: threeDaysAgo, startedAfterCutoff: false });
  assert.equal(markBackdatedOut.status, 200);
  assert.equal(markBackdatedOut.body.data.session.startedDateIST, threeDaysAgo);

  // Food for 2 days ago (covered by backdated start!) is allowed
  const backdatedFood = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: twoDaysAgo,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 500,
    remark: 'Backdated outstation food',
    receipts: [receipt('bd.jpg')],
  });
  assert.equal(backdatedFood.status, 200);
  assert.equal(backdatedFood.body.data.valid, true, JSON.stringify(backdatedFood.body.data.errors));
  assert.equal(backdatedFood.body.data.allowedAmount, 500);

  // 3. Admin sets empA to Normal with previous date (yesterday) -> user sees countdown (1 day left, closedByAdminBackdate: true)
  const backdatedNormal = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'NORMAL', effectiveDate: yesterday });
  assert.equal(backdatedNormal.status, 200);
  assert.equal(backdatedNormal.body.data.session.closedDateIST, yesterday);
  assert.equal(backdatedNormal.body.data.session.closedByAdminBackdate, true);

  const statusCountdown = await request(app).get('/api/expense/outstation-status').set(as('empA'));
  assert.equal(statusCountdown.status, 200);
  assert.equal(statusCountdown.body.data.isOutstationActive, false);
  assert.equal(statusCountdown.body.data.canClaimFoodAndLodging, true);
  assert.ok(statusCountdown.body.data.claimWindowCountdown, 'Countdown must be present for backdated Normal');
  assert.equal(statusCountdown.body.data.claimWindowCountdown.daysRemaining, 1);
  assert.equal(statusCountdown.body.data.claimWindowCountdown.closedByAdminBackdate, true);

  // 4. If closed 3 days ago (window already expired with 2-day grace) -> NO countdown & Food/Lodging hidden!
  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', effectiveDate: threeDaysAgo, startedAfterCutoff: false });
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'NORMAL', effectiveDate: threeDaysAgo });

  const expiredStatus = await request(app).get('/api/expense/outstation-status').set(as('empA'));
  assert.equal(expiredStatus.body.data.canClaimFoodAndLodging, false);
  assert.equal(expiredStatus.body.data.claimWindowCountdown, null);

  // 5. Dynamic Return Morning Cutoff Time: Company Admin changes returnZeroFoodCutoffTime to 16:00 (4:00 PM)
  const updRet = await request(app)
    .put('/api/expense/claim-control')
    .set(as('companyAdmin'))
    .send({ outstationRules: { returnZeroFoodCutoffTime: '16:00' } });
  assert.equal(updRet.status, 200);
  assert.equal(updRet.body.data.outstationRules.returnZeroFoodCutoffTime, '16:00');
  assert.equal(updRet.body.data.outstationRules.returnZeroFoodCutoffLabel, '4:00 PM');

  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });
  await outstationService.activateOutstationIfNeeded({
    companyId,
    userId: users.empA._id,
    distanceMeters: 160000,
    timestamp: createDateFromIST(yy, ym - 1, yd, 11, 0, 0),
    source: 'PUNCH_IN',
  });
  // Close today at 3:30 PM IST (< 4:00 PM dynamic cutoff!) -> ₹0 food with "4:00 PM" message
  const closedBefore4PM = await outstationService.closeActiveOutstation({
    companyId,
    userId: users.empA._id,
    reason: 'WORKPLACE_PUNCH_IN',
    timestamp: createDateFromIST(ty, tm - 1, td, 15, 30, 0),
  });
  assert.equal(closedBefore4PM.session.closedBeforeMorningCutoff, true);
  assert.equal(closedBefore4PM.session.returnCutoffTimeUsed, '16:00');

  const dynZeroFood = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 250,
    remark: 'Return before dynamic 4 PM cutoff',
    receipts: [receipt('dyn4pm.jpg')],
  });
  assert.equal(dynZeroFood.status, 200);
  assert.equal(dynZeroFood.body.data.allowedAmount, 0);
  assert.equal(dynZeroFood.body.data.excessAmount, 250);
  assert.match(String(dynZeroFood.body.data.explanation || ''), /4:00 PM/i);

  // 6. Admin Set Normal WITH Time on ANY date (previous date + morning time < 10:00 AM vs >= 10:00 AM)
  await request(app)
    .put('/api/expense/claim-control')
    .set(as('companyAdmin'))
    .send({ outstationRules: { returnZeroFoodCutoffTime: '10:00' } });

  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', effectiveDate: twoDaysAgo, startedAfterCutoff: false });

  // Invalid time format must be rejected with 400
  const badTimeRes = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'NORMAL', effectiveDate: yesterday, effectiveTime: '25:99' });
  assert.equal(badTimeRes.status, 400);

  // Set Normal on yesterday at 09:15 (before 10:00 AM) -> ₹0 food for yesterday + countdown active!
  const normalPrevMorning = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'NORMAL', effectiveDate: yesterday, effectiveTime: '09:15' });
  assert.equal(normalPrevMorning.status, 200);
  assert.equal(normalPrevMorning.body.data.effectiveTime, '09:15');
  assert.equal(normalPrevMorning.body.data.session.closedDateIST, yesterday);
  assert.equal(normalPrevMorning.body.data.session.closedBeforeMorningCutoff, true);
  assert.equal(normalPrevMorning.body.data.session.closedByAdminBackdate, true);

  const prevDayMorningFood = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: yesterday,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 300,
    remark: 'Backdated morning return food',
    receipts: [receipt('prev-am.jpg')],
  });
  assert.equal(prevDayMorningFood.status, 200);
  assert.equal(prevDayMorningFood.body.data.allowedAmount, 0);
  assert.equal(prevDayMorningFood.body.data.excessAmount, 300);
  assert.match(String(prevDayMorningFood.body.data.explanation || ''), /10:00 AM/i);

  // Start day (twoDaysAgo) still gets full location limit (₹700 Mumbai)
  const startDayFood = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: twoDaysAgo,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 650,
    remark: 'Start day full food',
    receipts: [receipt('start-ok.jpg')],
  });
  assert.equal(startDayFood.status, 200);
  assert.equal(startDayFood.body.data.allowedAmount, 650);

  // Set Normal on yesterday at 11:30 (after 10:00 AM) -> full location limit allowed on yesterday!
  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', effectiveDate: twoDaysAgo, startedAfterCutoff: false });
  const normalPrevLate = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'NORMAL', effectiveDate: yesterday, effectiveTime: '11:30' });
  assert.equal(normalPrevLate.status, 200);
  assert.equal(normalPrevLate.body.data.session.closedBeforeMorningCutoff, false);

  const prevDayLateFood = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: yesterday,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 650,
    remark: 'Backdated afternoon return food',
    receipts: [receipt('prev-pm.jpg')],
  });
  assert.equal(prevDayLateFood.status, 200);
  assert.equal(prevDayLateFood.body.data.allowedAmount, 650);

  // 7. GET /api/expense/claims/:id includes outstationInfoByEmployee ONLY for Food, Lodging, and Combined-with-Food
  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', effectiveDate: yesterday, startedAfterCutoff: false });

  // Food claim -> has outstationInfoByEmployee with OUTSTATION, distanceMeters, startedAt
  const createdFoodClaim = await request(app).post('/api/expense/claims').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 400,
    remark: 'Outstation info check food',
    receipts: [receipt('os-food.jpg')],
    submit: true,
  });
  assert.equal(createdFoodClaim.status, 201, JSON.stringify(createdFoodClaim.body));
  const getFoodClaim = await request(app)
    .get(`/api/expense/claims/${createdFoodClaim.body.data._id}`)
    .set(as('companyAdmin'));
  assert.equal(getFoodClaim.status, 200);
  const empAInfo = getFoodClaim.body.data.outstationInfoByEmployee?.[String(users.empA._id)];
  assert.ok(empAInfo, 'Food claim must include outstationInfoByEmployee');
  assert.equal(empAInfo.status, 'OUTSTATION');
  assert.ok(empAInfo.activeSession?.startedAt, 'Active session startedAt must be returned');
  assert.equal(typeof empAInfo.distanceMeters, 'number');

  // Combined claim (Conveyance + Food) -> also includes outstationInfoByEmployee
  const createdCombineClaim = await request(app).post('/api/expense/claims').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    entries: [
      {
        expenseType: 'CONVEYANCE',
        vehicle: 'car',
        distanceKm: 10,
        requestedAmount: 50,
        remark: 'Local cab',
        numberPlatePhotos: [receipt('np-c.jpg')],
        startKmPhotos: [receipt('sk-c.jpg')],
        endKmPhotos: [receipt('ek-c.jpg')],
      },
      { expenseType: 'FOOD', requestedAmount: 250, remark: 'Lunch', receipts: [receipt('c-f.jpg')] },
    ],
    submit: true,
  });
  assert.equal(createdCombineClaim.status, 201, JSON.stringify(createdCombineClaim.body));
  const getCombineClaim = await request(app)
    .get(`/api/expense/claims/${createdCombineClaim.body.data._id}`)
    .set(as('companyAdmin'));
  assert.equal(getCombineClaim.status, 200);
  assert.equal(getCombineClaim.body.data.outstationInfoByEmployee?.[String(users.empA._id)]?.status, 'OUTSTATION');

  // Lodging claim -> also includes outstationInfoByEmployee
  const createdLodgingClaim = await request(app).post('/api/expense/claims').set(as('empA')).send({
    claimMode: 'LODGING',
    expenseType: 'LODGING',
    fromDate: yesterday,
    toDate: today,
    stayType: 'IN_HOTEL',
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    requestedAmount: 1500,
    remark: 'Outstation hotel stay',
    receipts: [receipt('os-hotel.jpg')],
    serviceReports: [receipt('os-sr.jpg')],
    submit: true,
  });
  assert.equal(createdLodgingClaim.status, 201, JSON.stringify(createdLodgingClaim.body));
  const getLodgingClaim = await request(app)
    .get(`/api/expense/claims/${createdLodgingClaim.body.data._id}`)
    .set(as('companyAdmin'));
  assert.equal(getLodgingClaim.status, 200);
  assert.equal(getLodgingClaim.body.data.outstationInfoByEmployee?.[String(users.empA._id)]?.status, 'OUTSTATION');

  // Pure Conveyance claim (NO Food/Lodging) -> must NOT include outstationInfoByEmployee
  const createdConvOnly = await request(app).post('/api/expense/claims').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'CONVEYANCE',
    vehicle: 'car',
    distanceKm: 10,
    requestedAmount: 50,
    remark: 'Pure conveyance no food',
    numberPlatePhotos: [receipt('np2.jpg')],
    startKmPhotos: [receipt('sk2.jpg')],
    endKmPhotos: [receipt('ek2.jpg')],
    submit: true,
  });
  assert.equal(createdConvOnly.status, 201, JSON.stringify(createdConvOnly.body));
  const getConvOnly = await request(app)
    .get(`/api/expense/claims/${createdConvOnly.body.data._id}`)
    .set(as('companyAdmin'));
  assert.equal(getConvOnly.status, 200);
  assert.equal(getConvOnly.body.data.outstationInfoByEmployee, undefined, 'Non-Food/Non-Lodging claim must NOT return outstationInfoByEmployee');

  // 8. After employee is set back to NORMAL, old Food/Combined/Lodging claims MUST STILL show saved OUTSTATION values (NOT current Normal status!),
  //    AND Outstation Dashboard must expose latestClosedSession.closedAt for the Normal row!
  const closeNowRes = await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'NORMAL', effectiveDate: today, effectiveTime: '11:30' });
  assert.equal(closeNowRes.status, 200);

  const getOldFoodAfterNormal = await request(app)
    .get(`/api/expense/claims/${createdFoodClaim.body.data._id}`)
    .set(as('companyAdmin'));
  assert.equal(getOldFoodAfterNormal.status, 200);
  const oldFoodSnap = getOldFoodAfterNormal.body.data.outstationInfoByEmployee?.[String(users.empA._id)];
  assert.ok(oldFoodSnap, 'Old Food claim must retain outstation snapshot after employee becomes Normal');
  assert.equal(oldFoodSnap.status, 'OUTSTATION', 'Old Food claim must ALWAYS show OUTSTATION, never current Normal status');
  assert.equal(oldFoodSnap.activeSession?.startedAt, empAInfo.activeSession?.startedAt);
  assert.equal(oldFoodSnap.distanceMeters, empAInfo.distanceMeters);

  const dashAfterNormal = await request(app).get('/api/expense/outstation/dashboard').set(as('companyAdmin'));
  assert.equal(dashAfterNormal.status, 200);
  const empANormalRow = dashAfterNormal.body.data.employees.find((e) => e.employeeId === String(users.empA._id));
  assert.equal(empANormalRow.status, 'NORMAL');
  assert.ok(empANormalRow.latestClosedSession?.closedAt, 'Outstation Dashboard Normal row must include latestClosedSession.closedAt');

  // 9. Regression: If an employee already had an earlier session closed TODAY, and Admin later marks Outstation
  //    and sets Normal with a PREVIOUS date (twoDaysAgo), Outstation Dashboard MUST show the newly closed previous date (not today!)
  await new Promise((r) => setTimeout(r, 25));
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', effectiveDate: threeDaysAgo, startedAfterCutoff: false });
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'NORMAL', effectiveDate: twoDaysAgo, effectiveTime: '09:15' });

  const dashAfterBackdatedNormal = await request(app).get('/api/expense/outstation/dashboard').set(as('companyAdmin'));
  assert.equal(dashAfterBackdatedNormal.status, 200);
  const empABackdatedRow = dashAfterBackdatedNormal.body.data.employees.find((e) => e.employeeId === String(users.empA._id));
  assert.equal(empABackdatedRow.status, 'NORMAL');
  assert.equal(
    empABackdatedRow.latestClosedSession?.closedDateIST,
    twoDaysAgo,
    'Outstation Dashboard must show the most recently closed backdated Normal date, not an older today-closed session'
  );
  assert.equal(empABackdatedRow.latestClosedSession?.closedBeforeMorningCutoff, true);

  // Mobile App (/outstation-status) AND claim validation must ALSO reflect twoDaysAgo (NOT stale today session!)
  const mobileAfterBackdated = await request(app).get('/api/expense/outstation-status').set(as('empA'));
  assert.equal(mobileAfterBackdated.status, 200);
  assert.equal(mobileAfterBackdated.body.data.isOutstationActive, false);
  assert.equal(mobileAfterBackdated.body.data.claimWindowCountdown?.closedDateIST, twoDaysAgo);
  assert.equal(mobileAfterBackdated.body.data.claimWindowCountdown?.endsOnDateIST, today);
  assert.equal(mobileAfterBackdated.body.data.claimWindowCountdown?.daysRemaining, 0);

  // Claiming Food on TODAY (after Admin's backdated Normal date twoDaysAgo) must be BLOCKED!
  const blockedTodayFood = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'ABC Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 200,
    remark: 'Should be blocked after backdated Normal',
    receipts: [receipt('blk.jpg')],
  });
  assert.equal(blockedTodayFood.status, 200);
  assert.equal(blockedTodayFood.body.data.valid, false);
  assert.equal(blockedTodayFood.body.data.errors.some((e) => e.code === 'OUTSTATION_REQUIRED'), true);

  // And if Admin sets Normal to threeDaysAgo (grace window already expired!), Mobile App hides Food/Lodging & countdown immediately!
  await new Promise((r) => setTimeout(r, 25));
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', effectiveDate: threeDaysAgo, startedAfterCutoff: false });
  await request(app)
    .put(`/api/expense/outstation/employees/${users.empA._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'NORMAL', effectiveDate: threeDaysAgo, effectiveTime: '11:00' });

  const mobileExpiredBackdate = await request(app).get('/api/expense/outstation-status').set(as('empA'));
  assert.equal(mobileExpiredBackdate.status, 200);
  assert.equal(mobileExpiredBackdate.body.data.canClaimFoodAndLodging, false);
  assert.equal(mobileExpiredBackdate.body.data.claimWindowCountdown, null);
});

test('E2E 9: Outstation Request (>= dynamic 50 km) -> Reporting Manager & Admin Other Approvals -> converts to Outstation ONLY after approval', async () => {
  const OutstationRequest = require('../../../../models/OutstationRequest');
  const ExpenseClaim = require('../models/ExpenseClaim');
  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });
  await OutstationRequest.deleteMany({ companyId, userId: users.empA._id });
  await ExpenseClaim.deleteMany({ companyId, submittedBy: users.empA._id });

  // 1. Company Admin configures BOTH dynamic distances: requestDistanceKm = 50 km, distanceThresholdKm = 150 km
  //    And setting requestDistanceKm > distanceThresholdKm must be rejected (400)
  const invalidPair = await request(app)
    .put('/api/expense/claim-control')
    .set(as('companyAdmin'))
    .send({ outstationRules: { requestDistanceKm: 200, distanceThresholdKm: 150 } });
  assert.equal(invalidPair.status, 400);

  const setRule = await request(app)
    .put('/api/expense/claim-control')
    .set(as('companyAdmin'))
    .send({ outstationRules: { requestDistanceKm: 50, distanceThresholdKm: 150 } });
  assert.equal(setRule.status, 200);
  assert.equal(setRule.body.data.outstationRules.requestDistanceKm, 50);
  assert.equal(setRule.body.data.outstationRules.distanceThresholdKm, 150);

  // 2. Employee at ~10 km from Pune HQ (18.5204, 73.8567) -> cannot request Outstation
  const nearLat = 18.60;
  const nearLng = 73.8567;
  const nearStatus = await request(app)
    .get(`/api/expense/outstation-status?lat=${nearLat}&lng=${nearLng}`)
    .set(as('empA'));
  assert.equal(nearStatus.status, 200);
  assert.equal(nearStatus.body.data.isOutstationActive, false);
  assert.equal(nearStatus.body.data.canRequestOutstation, false);
  assert.equal(nearStatus.body.data.requestDistanceKm, 50);

  const blockedNearReq = await request(app)
    .post('/api/expense/outstation-requests')
    .set(as('empA'))
    .send({
      customerName: 'Local Client',
      reason: 'Short local visit',
      lat: nearLat,
      lng: nearLng,
      address: 'Pimpri, Pune',
    });
  assert.equal(blockedNearReq.status, 400);

  // 3. Employee at ~100 km away (Satara: 17.6805, 74.0183) -> still NORMAL, NOT auto-converted, canRequestOutstation = true!
  const farLat = 17.6805;
  const farLng = 74.0183;
  const farStatus = await request(app)
    .get(`/api/expense/outstation-status?lat=${farLat}&lng=${farLng}`)
    .set(as('empA'));
  assert.equal(farStatus.status, 200);
  assert.equal(farStatus.body.data.isOutstationActive, false);
  assert.equal(farStatus.body.data.canClaimFoodAndLodging, false);
  assert.equal(farStatus.body.data.canRequestOutstation, true);
  assert.ok(farStatus.body.data.currentDistanceKm >= 50);
  assert.ok(farStatus.body.data.serverDateIST);
  assert.ok(farStatus.body.data.serverTimeLabel);

  // 4. Employee submits request with Customer Name + Reason (Date/Time auto-stamped by server)
  const submitRes = await request(app)
    .post('/api/expense/outstation-requests')
    .set(as('empA'))
    .send({
      customerName: 'ABC Manufacturing Pvt Ltd',
      reason: 'Urgent machine commissioning at Satara plant',
      lat: farLat,
      lng: farLng,
      address: 'MIDC Satara, Maharashtra',
    });
  assert.equal(submitRes.status, 201, JSON.stringify(submitRes.body));
  assert.equal(submitRes.body.data.status, 'PENDING');
  assert.equal(submitRes.body.data.customerName, 'ABC Manufacturing Pvt Ltd');
  assert.equal(String(submitRes.body.data.approverId), String(users.manager._id));
  assert.ok(submitRes.body.data.distanceKm >= 50);
  const reqId1 = submitRes.body.data._id;

  // Duplicate pending request blocked (409)
  const dupRes = await request(app)
    .post('/api/expense/outstation-requests')
    .set(as('empA'))
    .send({
      customerName: 'ABC Manufacturing Pvt Ltd',
      reason: 'Duplicate try',
      lat: farLat,
      lng: farLng,
    });
  assert.equal(dupRes.status, 409);

  // While PENDING, employee is STILL Normal and CANNOT claim Food!
  const pendingStatus = await request(app).get('/api/expense/outstation-status').set(as('empA'));
  assert.equal(pendingStatus.body.data.isOutstationActive, false);
  assert.equal(pendingStatus.body.data.canClaimFoodAndLodging, false);
  assert.equal(pendingStatus.body.data.canRequestOutstation, false);
  assert.equal(pendingStatus.body.data.pendingRequest?.id, String(reqId1));

  // Appears in Reporting Manager's Mobile Other Approvals (/outstation-requests/team) AND /approvals badge count!
  const rmTeamRes = await request(app)
    .get('/api/expense/outstation-requests/team?status=PENDING')
    .set(as('manager'));
  assert.equal(rmTeamRes.status, 200);
  assert.equal(rmTeamRes.body.pendingCount, 1);
  assert.equal(rmTeamRes.body.data[0].customerName, 'ABC Manufacturing Pvt Ltd');

  const rmApprovalsBadge = await request(app)
    .get('/api/expense/approvals?status=PENDING')
    .set(as('manager'));
  assert.equal(rmApprovalsBadge.status, 200);
  assert.equal(rmApprovalsBadge.body.outstationRequestPendingCount, 1);
  assert.equal(rmApprovalsBadge.body.isApprover, true);
  assert.ok(rmApprovalsBadge.body.pendingCount >= 1);

  // Also appears in Admin Website Pending Approvals -> Other Approvals tab (/api/attendance/other-approvals/admin)
  const adminOtherRes = await request(app)
    .get('/api/attendance/other-approvals/admin?status=PENDING')
    .set(as('companyAdmin'));
  assert.equal(adminOtherRes.status, 200);
  assert.equal(adminOtherRes.body.countsByCategory.OUTSTATION_REQUEST, 1);
  const outAdminRow = adminOtherRes.body.data.find((x) => x.category === 'OUTSTATION_REQUEST');
  assert.ok(outAdminRow, 'Outstation request must appear in Admin Other Approvals tab');
  assert.equal(outAdminRow.meta.customerName, 'ABC Manufacturing Pvt Ltd');

  // Unrelated employee (empB) cannot approve/reject
  const unauthApprove = await request(app)
    .post(`/api/expense/outstation-requests/${reqId1}/approve`)
    .set(as('empB'))
    .send({});
  assert.equal(unauthApprove.status, 403);

  // 5. Reporting Manager REJECTS -> status stays NORMAL & Food stays blocked
  const rejectRes = await request(app)
    .post(`/api/expense/outstation-requests/${reqId1}/reject`)
    .set(as('manager'))
    .send({ remarks: 'Same day visit, outstation not required' });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.body.data.request.status, 'REJECTED');

  const afterRejectStatus = await request(app)
    .get(`/api/expense/outstation-status?lat=${farLat}&lng=${farLng}`)
    .set(as('empA'));
  assert.equal(afterRejectStatus.body.data.isOutstationActive, false);
  assert.equal(afterRejectStatus.body.data.canClaimFoodAndLodging, false);
  assert.equal(afterRejectStatus.body.data.canRequestOutstation, true);
  assert.equal(afterRejectStatus.body.data.latestRejectedRequest?.decisionRemarks, 'Same day visit, outstation not required');

  // 6. Employee re-applies & Reporting Manager APPROVES -> status converts to OUTSTATION and Food unlocks!
  const submitRes2 = await request(app)
    .post('/api/expense/outstation-requests')
    .set(as('empA'))
    .send({
      customerName: 'XYZ Industries Satara',
      reason: 'Overnight breakdown repair approved by client',
      lat: farLat,
      lng: farLng,
      address: 'MIDC Satara, Maharashtra',
    });
  assert.equal(submitRes2.status, 201);
  const reqId2 = submitRes2.body.data._id;

  const approveRes = await request(app)
    .post(`/api/expense/outstation-requests/${reqId2}/approve`)
    .set(as('manager'))
    .send({ remarks: 'Approved for overnight repair' });
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.body.data.request.status, 'APPROVED');
  assert.equal(approveRes.body.data.session.status, 'ACTIVE');
  assert.equal(approveRes.body.data.session.startSource, 'MANAGER_APPROVED');

  const afterApproveStatus = await request(app).get('/api/expense/outstation-status').set(as('empA'));
  assert.equal(afterApproveStatus.body.data.isOutstationActive, true);
  assert.equal(afterApproveStatus.body.data.canClaimFoodAndLodging, true);

  // Employee can now preview/claim Food for today!
  const today = outstationService.toISTDateKey(new Date());
  const foodAfterApprove = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    employeeIds: ['self'],
    customerName: 'XYZ Industries Satara',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 180,
    remark: 'Dinner during approved outstation',
    receipts: [receipt('appr-food.jpg')],
  });
  assert.equal(foodAfterApprove.status, 200);
  assert.equal(foodAfterApprove.body.data.valid, true, JSON.stringify(foodAfterApprove.body.data.errors));
  assert.equal(foodAfterApprove.body.data.allowedAmount, 180);

  // 7. Regression: Employee with NO reportsTo (empB) submits request -> Admin Other Approvals sees & approves it;
  //    AND if Admin manually clicks Mark Outstation while a request is PENDING, stale PENDING request is auto-resolved!
  await OutstationSession.deleteMany({ companyId, userId: users.empB._id });
  await OutstationRequest.deleteMany({ companyId, userId: users.empB._id });
  const empBReq = await request(app)
    .post('/api/expense/outstation-requests')
    .set(as('empB'))
    .send({
      customerName: 'Fallback Admin Client',
      reason: 'Field visit without reporting manager',
      lat: farLat,
      lng: farLng,
      address: 'Satara MIDC',
    });
  assert.equal(empBReq.status, 201);
  assert.equal(empBReq.body.data.approverId, null);

  // Admin manually marks empB Outstation -> stale PENDING request must auto-resolve to APPROVED!
  const adminForceOut = await request(app)
    .put(`/api/expense/outstation/employees/${users.empB._id}/status`)
    .set(as('companyAdmin'))
    .send({ status: 'OUTSTATION', effectiveDate: today, startedAfterCutoff: false });
  assert.equal(adminForceOut.status, 200);

  const staleCheck = await OutstationRequest.findById(empBReq.body.data._id).lean();
  assert.equal(staleCheck.status, 'APPROVED', 'Admin Mark Outstation must auto-resolve stale PENDING OutstationRequest');

  // 8. Crossing actual Outstation Distance (150 km) auto-activates Outstation AND auto-resolves any PENDING request!
  await OutstationSession.deleteMany({ companyId, userId: users.empB._id });
  await OutstationRequest.deleteMany({ companyId, userId: users.empB._id });
  // Between 50 km and 150 km (e.g. 95 km) -> activateOutstationIfNeeded does NOT auto-activate!
  const midAutoCheck = await outstationService.activateOutstationIfNeeded({
    companyId,
    userId: users.empB._id,
    distanceMeters: 95000,
    timestamp: new Date(),
  });
  assert.equal(midAutoCheck.isOutstation, false, '95 km (< 150 km actual outstation distance) must NOT auto-activate');

  // Employee submits PENDING request at ~95 km, then keeps traveling past 150 km (160 km) -> auto-activates & resolves PENDING request!
  const empBReq2 = await request(app)
    .post('/api/expense/outstation-requests')
    .set(as('empB'))
    .send({
      customerName: 'Highway Client',
      reason: 'Traveling to outstation site',
      lat: farLat,
      lng: farLng,
    });
  assert.equal(empBReq2.status, 201);
  const auto160 = await outstationService.activateOutstationIfNeeded({
    companyId,
    userId: users.empB._id,
    distanceMeters: 160000,
    timestamp: new Date(),
    source: 'LIVE_TRACKING',
  });
  assert.equal(auto160.activated, true, '160 km (>= 150 km) must auto-activate Outstation');
  const resolvedByAuto = await OutstationRequest.findById(empBReq2.body.data._id).lean();
  assert.equal(resolvedByAuto.status, 'APPROVED', 'Crossing actual Outstation Distance must auto-resolve stale PENDING request');
});

test('Regression: Multi-employee combined NORMAL Food claim enforces ₹0 return-day cap (both [0,0] and mixed [0,700])', async () => {
  await OutstationSession.deleteMany({ companyId, userId: { $in: [users.empA._id, users.empB._id] } });
  const today = outstationService.toISTDateKey(new Date());
  const yesterday = outstationService.addDaysToDateKey(today, -1);
  const graceEnd = outstationService.addDaysToDateKey(today, 2);

  // Case 1: BOTH empA and empB closed Outstation before 10:00 AM today -> ₹0 food cap for both
  await OutstationSession.create([
    {
      companyId,
      userId: users.empA._id,
      status: 'CLOSED',
      startedAt: new Date(Date.now() - 86400000),
      startedDateIST: yesterday,
      startedAfterCutoff: false,
      closedAt: new Date(),
      closedDateIST: today,
      closedReason: 'WORKPLACE_PUNCH_IN',
      closedBeforeMorningCutoff: true,
      returnCutoffTimeUsed: '10:00',
      claimWindowEndDateIST: graceEnd,
    },
    {
      companyId,
      userId: users.empB._id,
      status: 'CLOSED',
      startedAt: new Date(Date.now() - 86400000),
      startedDateIST: yesterday,
      startedAfterCutoff: false,
      closedAt: new Date(),
      closedDateIST: today,
      closedReason: 'WORKPLACE_PUNCH_IN',
      closedBeforeMorningCutoff: true,
      returnCutoffTimeUsed: '10:00',
      claimWindowEndDateIST: graceEnd,
    },
  ]);

  const bothZeroPreview = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    numberOfEmployees: 2,
    employeeIds: [String(users.empA._id), String(users.empB._id)],
    customerName: 'Combined Return Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 600,
    remark: 'Combined morning return breakfast',
    receipts: [receipt('combined-zero.jpg')],
  });
  assert.equal(bothZeroPreview.status, 200);
  assert.equal(bothZeroPreview.body.data.valid, true, JSON.stringify(bothZeroPreview.body.data.errors));
  assert.equal(bothZeroPreview.body.data.allowedAmount, 0, 'Both employees closed <10 AM must yield ₹0 combined allowed, never Actuals');
  assert.equal(bothZeroPreview.body.data.excessAmount, 600);

  // Case 2: Mixed [0, 700] — empA closed before 10:00 AM (₹0), empB still ACTIVE (₹700 in Mumbai Class A)
  await OutstationSession.deleteMany({ companyId, userId: users.empB._id });
  await OutstationSession.create({
    companyId,
    userId: users.empB._id,
    status: 'ACTIVE',
    startedAt: new Date(Date.now() - 86400000),
    startedDateIST: yesterday,
    startedAfterCutoff: false,
  });

  const mixedPreview = await request(app).post('/api/expense/claims/preview').set(as('empA')).send({
    claimMode: 'NORMAL',
    claimDate: today,
    numberOfEmployees: 2,
    employeeIds: [String(users.empA._id), String(users.empB._id)],
    customerName: 'Mixed Return Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 1000,
    remark: 'Combined meal with one early-return employee',
    receipts: [receipt('combined-mixed.jpg')],
  });
  assert.equal(mixedPreview.status, 200);
  assert.equal(mixedPreview.body.data.valid, true, JSON.stringify(mixedPreview.body.data.errors));
  assert.equal(mixedPreview.body.data.allowedAmount, 700, 'Mixed [0, 700] must allow ₹700 total (not ₹700 + ₹150 Actuals)');
  assert.equal(mixedPreview.body.data.excessAmount, 300);
});

test('Regression: Post-grace-window resubmission of rejected after-cutoff Food claim preserves ₹200 cap', async () => {
  const ExpenseClaim = require('../models/ExpenseClaim');
  await OutstationSession.deleteMany({ companyId, userId: users.empA._id });
  const tripDay = outstationService.addDaysToDateKey(outstationService.toISTDateKey(new Date()), -10);
  const expiredWindowEnd = outstationService.addDaysToDateKey(tripDay, 2);

  // Create historical closed session (after 2:00 PM cutoff) whose 2-day grace window has ALREADY expired
  await OutstationSession.create({
    companyId,
    userId: users.empA._id,
    status: 'CLOSED',
    startedAt: new Date(Date.now() - 10 * 86400000),
    startedDateIST: tripDay,
    startedAfterCutoff: true,
    cutoffTimeUsed: '14:00',
    afterCutoffLimitSnapshot: 200,
    closedAt: new Date(Date.now() - 10 * 86400000),
    closedDateIST: tripDay,
    closedReason: 'WORKPLACE_PUNCH_IN',
    closedBeforeMorningCutoff: false,
    claimWindowEndDateIST: expiredWindowEnd,
  });

  // Create a previously submitted & rejected Food claim for tripDay
  const existingClaim = await ExpenseClaim.create({
    companyId,
    claimNumber: `CLM-HIST-${Date.now()}`,
    claimMode: 'NORMAL',
    claimDate: new Date(`${tripDay}T00:00:00.000Z`),
    submittedBy: users.empA._id,
    customerName: 'Historical Client',
    destinationCity: 'Mumbai',
    cityClass: 'A',
    status: 'REJECTED',
    grandRequested: 500,
    grandAllowed: 200,
    grandExcess: 300,
    employeeClaims: [{
      employee: {
        employeeId: users.empA._id,
        name: users.empA.name,
      },
      items: [{
        expenseType: 'FOOD',
        expenseDate: new Date(`${tripDay}T00:00:00.000Z`),
        requestedAmount: 500,
        policyLimit: 200,
        allowedAmount: 200,
        excessAmount: 300,
      }],
    }],
  });

  // Resubmit via PUT /api/expense/claims/:id after grace window expired -> must STILL cap at ₹200 (never expand to ₹700)
  const resub = await request(app).put(`/api/expense/claims/${existingClaim._id}`).set(as('empA')).send({
    submit: true,
    claimMode: 'NORMAL',
    claimDate: tripDay,
    employeeIds: ['self'],
    customerName: 'Historical Client',
    destinationCity: 'Mumbai',
    expenseType: 'FOOD',
    requestedAmount: 500,
    remark: 'Resubmitted after rejection',
    receipts: [receipt('resub-food.jpg')],
  });
  assert.equal(resub.status, 200, JSON.stringify(resub.body));
  const cfgNow = await outstationService.getCompanyOutstationConfig(companyId);
  assert.ok(cfgNow.afterCutoffFoodLimit > 0 && cfgNow.afterCutoffFoodLimit < 500);
  const data = resub.body.data || {};
  assert.equal(
    Number(data.grandAllowed ?? data.totalAllowed),
    cfgNow.afterCutoffFoodLimit,
    'Resubmitted after-cutoff Food claim must retain configured after-cutoff cap even after grace window expires (never expand to ₹700)'
  );
  assert.equal(Number(data.grandExcess ?? data.totalExcess), 500 - cfgNow.afterCutoffFoodLimit);
});

test('Regression: Outstation Request RBAC blocks role=admin hierarchy users, self-approval, and missing tenant context', async () => {
  const OutstationRequest = require('../../../../models/OutstationRequest');
  const fakeReq = {
    _id: new mongoose.Types.ObjectId(),
    companyId,
    userId: users.empA._id,
    approverId: users.manager._id,
    status: 'PENDING',
  };

  // Executive / hierarchy employee stored with role: 'admin' + roleCode 'TCSS3A' + roleLevel 3 MUST NOT bypass RBAC
  const execRoleAdmin = {
    _id: new mongoose.Types.ObjectId(),
    role: 'admin',
    roleCode: 'TCSS3A',
    roleLevel: 3,
    name: 'Hierarchy Executive',
  };
  assert.equal(outstationService.canActionOutstationRequest(fakeReq, execRoleAdmin), false, 'Hierarchy role=admin must NOT approve arbitrary Outstation requests');

  // Self-approval MUST be blocked even if approverId or Company Admin matches userId
  const selfReq = { ...fakeReq, userId: users.companyAdmin._id, approverId: users.companyAdmin._id };
  assert.equal(outstationService.canActionOutstationRequest(selfReq, users.companyAdmin), false, 'Self-approval must always be blocked');

  // Legitimate Reporting Manager & Company Admin can still action other employees' requests
  assert.equal(outstationService.canActionOutstationRequest(fakeReq, users.manager), true);
  assert.equal(outstationService.canActionOutstationRequest(fakeReq, users.companyAdmin), true);

  // Missing companyId for non-SuperAdmin must fail closed with 403
  const realReq = await OutstationRequest.create({
    companyId,
    userId: users.empA._id,
    approverId: users.manager._id,
    customerName: 'RBAC Tenant Test',
    reason: 'Client visit verification',
    requestedAt: new Date(),
    requestedDateIST: outstationService.toISTDateKey(new Date()),
    requestedTimeIST: '11:00 AM',
    distanceKm: 75,
    distanceMeters: 75000,
    gpsLat: 19.0,
    gpsLng: 73.0,
    thresholdKmUsed: 50,
    status: 'PENDING',
  });

  await assert.rejects(
    () => outstationService.approveOutstationRequest({
      companyId: null,
      requestId: realReq._id,
      approverUser: users.manager,
    }),
    (err) => err && err.status === 403
  );
  await OutstationRequest.deleteOne({ _id: realReq._id });
});

test('Regression: Malformed or empty cutoffTime / returnZeroFoodCutoffTime is rejected with HTTP 400', async () => {
  const badReturn = await request(app).put('/api/expense/claim-control').set(as('superAdmin')).send({
    outstationRules: { returnZeroFoodCutoffTime: '' },
  });
  assert.equal(badReturn.status, 400);

  const badCutoff = await request(app).put('/api/expense/claim-control').set(as('superAdmin')).send({
    outstationRules: { cutoffTime: 'not-a-time' },
  });
  assert.equal(badCutoff.status, 400);
});
