/**
 * Verification tests for per-company dynamic Tally URL, Tally Company Name selection
 * from Store Configuration, multi-company Tally XML array parsing, and immediate
 * voucher confirmation / wrong-company rejection.
 *
 * Run: node --test modules/material/tests/tallyDynamicConfig.test.js (from backend/)
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'tally-dynamic-test-secret-2026';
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
const tallyController = require('../controllers/tally.controller');
const tallyConfigService = require('../services/tallyConfig.service');

function createMockTally({ openCompanies, godownsByCompany, rejectUnopened = true }) {
  const receivedVouchers = [];
  let counter = 500;

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c.toString(); });
      req.on('end', () => {
        if (body.includes('ActiveCompanies') || body.includes('TallyConfigCompanies')) {
          const compsXml = openCompanies
            .map((name) => `<COMPANY NAME="${name}"><NAME>${name}</NAME></COMPANY>`)
            .join('');
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>${compsXml}</COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        const compMatch = body.match(/<SVCURRENTCOMPANY>([\s\S]*?)<\/SVCURRENTCOMPANY>/);
        const reqCompany = compMatch ? compMatch[1].trim() : '';

        if (body.includes('GodownsCollection')) {
          const list = godownsByCompany[reqCompany] || ['Main Location'];
          const gXml = list.map((g) => `<GODOWN NAME="${g}"><NAME>${g}</NAME></GODOWN>`).join('');
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION>${gXml}</COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        if (body.includes('StockItemsCollection')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><COLLECTION><STOCKITEM NAME="Motor Pump"><NAME>Motor Pump</NAME><BASEUNITS>Nos</BASEUNITS></STOCKITEM></COLLECTION></DATA></BODY></ENVELOPE>`);
          return;
        }

        if (body.includes('<ID>AllMasters</ID>')) {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>1</CREATED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
          return;
        }

        if (body.includes('<ID>Vouchers</ID>')) {
          if (rejectUnopened && !openCompanies.includes(reqCompany)) {
            res.writeHead(200, { 'Content-Type': 'application/xml' });
            res.end(`<RESPONSE>Could not set 'SVCurrentCompany' to '${reqCompany}'</RESPONSE>`);
            return;
          }
          counter += 1;
          const vNum = `DYN-${counter}`;
          receivedVouchers.push({ company: reqCompany, voucherNumber: vNum, xml: body });
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(`<ENVELOPE><BODY><DESC><CMPINFOEX><IDINFO><LASTCREATEDVCHID>${vNum}</LASTCREATEDVCHID></IDINFO></CMPINFOEX></DESC><DATA><IMPORTRESULT><CREATED>1</CREATED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS><VCHNUMBER>${vNum}</VCHNUMBER></IMPORTRESULT></DATA></BODY></ENVELOPE>`);
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(`<ENVELOPE><BODY><DATA></DATA></BODY></ENVELOPE>`);
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}`, receivedVouchers });
    });
  });
}

let mongod, tallyA, tallyB, app;
let compA, compB, deptA, deptB, adminA, adminB, tokenA, tokenB;

test.before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: 'tally_dynamic_config_test' });

  // Tally Server A has TWO open companies (tests multi-company array parsing!)
  tallyA = await createMockTally({
    openCompanies: ['TCSL DEMO', 'TCSL PRODUCTION 2026'],
    godownsByCompany: {
      'TCSL DEMO': ['GOKUL SHIRGAON'],
      'TCSL PRODUCTION 2026': ['PUNE MAIN STORE', 'Rajesh Patil'],
    },
  });

  // Tally Server B is a completely separate server for Company B
  tallyB = await createMockTally({
    openCompanies: ['ACME INDUSTRIES PVT LTD', 'ACME TRADING'],
    godownsByCompany: {
      'ACME INDUSTRIES PVT LTD': ['MUMBAI CENTRAL STORE', 'Sneha Kulkarni'],
      'ACME TRADING': ['THANE STORE'],
    },
  });

  // Ensure env fallback does NOT hide per-company routing
  delete process.env.TALLY_LIVE_URL;
  delete process.env.TALLY_COMPANY_NAME;

  compA = await Company.create({ name: 'TruCode Systems', code: 'TCSL', status: 'ACTIVE' });
  compB = await Company.create({ name: 'Acme Corp', code: 'ACME', status: 'ACTIVE' });
  deptA = await Department.create({ companyId: compA._id, name: 'Store A', prefix: 'SA', status: 'active' });
  deptB = await Department.create({ companyId: compB._id, name: 'Store B', prefix: 'SB', status: 'active' });

  adminA = await User.create({
    companyId: compA._id,
    name: 'Admin A',
    fullName: 'Admin A',
    email: 'admina@test.com',
    mobile: '9111111111',
    employeeId: 'ADMA1',
    employeeIdCode: 'ADMA1',
    role: 'company_admin',
    password: 'Password123!',
    status: 'active',
  });
  adminB = await User.create({
    companyId: compB._id,
    name: 'Admin B',
    fullName: 'Admin B',
    email: 'adminb@test.com',
    mobile: '9222222222',
    employeeId: 'ADMB1',
    employeeIdCode: 'ADMB1',
    role: 'company_admin',
    password: 'Password123!',
    status: 'active',
  });

  tokenA = jwt.sign({ id: adminA._id.toString(), companyId: compA._id.toString(), tokenVersion: 0 }, process.env.JWT_SECRET);
  tokenB = jwt.sign({ id: adminB._id.toString(), companyId: compB._id.toString(), tokenVersion: 0 }, process.env.JWT_SECRET);

  app = express();
  app.use(express.json());
  app.use('/api', protect, tenantContext, sanitizeTenantPayload);
  app.use('/api/store-config', require('../../../routes/storeConfig.routes'));
  app.use('/api/tally-config', require('../../../routes/tallyConfig.routes'));
  app.use((err, req, res, next) => {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  });
});

test.after(async () => {
  if (tallyA) await new Promise((r) => tallyA.server.close(r));
  if (tallyB) await new Promise((r) => tallyB.server.close(r));
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test('1. Tally Config test endpoint returns ALL open companies & godowns for each company URL', async () => {
  const resA = await request(app)
    .post('/api/tally-config/test')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ tallyUrl: tallyA.url, companyName: 'TCSL PRODUCTION 2026' });

  assert.equal(resA.status, 200);
  assert.equal(resA.body.online, true);
  assert.deepEqual(resA.body.companies.map((c) => c.name), ['TCSL DEMO', 'TCSL PRODUCTION 2026']);
  assert.deepEqual(resA.body.godowns, ['PUNE MAIN STORE', 'Rajesh Patil']);

  const resB = await request(app)
    .post('/api/tally-config/test')
    .set('Authorization', `Bearer ${tokenB}`)
    .send({ tallyUrl: tallyB.url, companyName: 'ACME INDUSTRIES PVT LTD' });

  assert.equal(resB.status, 200);
  assert.equal(resB.body.online, true);
  assert.deepEqual(resB.body.companies.map((c) => c.name), ['ACME INDUSTRIES PVT LTD', 'ACME TRADING']);
  assert.deepEqual(resB.body.godowns, ['MUMBAI CENTRAL STORE', 'Sneha Kulkarni']);

  // Also test /api/tally-config/godowns when switching Tally company
  const godownRes = await request(app)
    .post('/api/tally-config/godowns')
    .set('Authorization', `Bearer ${tokenB}`)
    .send({ tallyUrl: tallyB.url, companyName: 'ACME TRADING' });
  assert.equal(godownRes.status, 200);
  assert.deepEqual(godownRes.body.godowns, ['THANE STORE']);
});

test('2. Saving per-company Tally URL, Company, Godown & GST Ledgers in Tally Config routes vouchers immediately', async () => {
  // Store Configuration saves cleanly without any Tally fields
  const storeSaveA = await request(app)
    .post('/api/store-config')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ department: deptA._id, teamLead: adminA._id });
  assert.equal(storeSaveA.status, 200);

  const saveA = await request(app)
    .post('/api/tally-config')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({
      tallyUrl: tallyA.url,
      companyName: 'TCSL PRODUCTION 2026',
      tallyGodownName: 'PUNE MAIN STORE',
      tallyCgstLedgerName: 'CGST @ 9%',
      tallySgstLedgerName: 'SGST @ 9%',
    });
  assert.equal(saveA.status, 200);
  assert.equal(saveA.body.data.tallyUrl, tallyA.url);
  assert.equal(saveA.body.data.companyName, 'TCSL PRODUCTION 2026');
  assert.equal(saveA.body.data.tallyGodownName, 'PUNE MAIN STORE');
  assert.equal(saveA.body.data.tallyCgstLedgerName, 'CGST @ 9%');
  assert.equal(saveA.body.data.tallySgstLedgerName, 'SGST @ 9%');

  const saveB = await request(app)
    .post('/api/tally-config')
    .set('Authorization', `Bearer ${tokenB}`)
    .send({
      tallyUrl: tallyB.url,
      companyName: 'ACME INDUSTRIES PVT LTD',
      tallyGodownName: 'MUMBAI CENTRAL STORE',
    });
  assert.equal(saveB.status, 200);

  const ctxA = await tallyConfigService.resolveTallyContext(compA._id);
  assert.equal(ctxA.defaultGodown, 'PUNE MAIN STORE');
  assert.equal(ctxA.cgstLedgerName, 'CGST @ 9%');
  assert.equal(ctxA.sgstLedgerName, 'SGST @ 9%');

  const start = Date.now();
  const vNumA = await tallyController.createTallyGodownTransfer(
    'TXN-A-101',
    'transfer',
    'PUNE MAIN STORE',
    'Rajesh Patil',
    [{ name: 'Motor Pump', quantity: 1, unit: 'Nos', price: 2500, barcodes: ['11110001'] }],
    new Date(),
    compA._id
  );
  const vNumB = await tallyController.createTallyGodownTransfer(
    'TXN-B-202',
    'transfer',
    'MUMBAI CENTRAL STORE',
    'Sneha Kulkarni',
    [{ name: 'Motor Pump', quantity: 1, unit: 'Nos', price: 3000, barcodes: ['22220001'] }],
    new Date(),
    compB._id
  );
  const elapsedMs = Date.now() - start;

  assert.ok(vNumA && vNumA.startsWith('DYN-'), `Expected voucher number for Company A, got ${vNumA}`);
  assert.ok(vNumB && vNumB.startsWith('DYN-'), `Expected voucher number for Company B, got ${vNumB}`);
  assert.equal(tallyA.receivedVouchers.length, 1);
  assert.equal(tallyA.receivedVouchers[0].company, 'TCSL PRODUCTION 2026');
  assert.equal(tallyB.receivedVouchers.length, 1);
  assert.equal(tallyB.receivedVouchers[0].company, 'ACME INDUSTRIES PVT LTD');
  assert.ok(elapsedMs < 1500, `Expected immediate confirmation without artificial delay, took ${elapsedMs}ms`);
});

test('3. Unopened / mismatched Tally company immediately fails with clear error instead of silently accepting or falling back to TCSL DEMO', async () => {
  await TallyConfiguration.updateOne(
    { companyId: compB._id },
    { $set: { companyName: 'CLOSED COMPANY NAME' } }
  );
  tallyConfigService.invalidateTallyConfigCache(compB._id);

  await assert.rejects(
    () =>
      tallyController.createTallyGodownTransfer(
        'TXN-B-FAIL',
        'transfer',
        'MUMBAI CENTRAL STORE',
        'Sneha Kulkarni',
        [{ name: 'Motor Pump', quantity: 1, unit: 'Nos', price: 3000, barcodes: ['22220002'] }],
        new Date(),
        compB._id
      ),
    (err) => {
      assert.match(err.message, /CLOSED COMPANY NAME/);
      assert.match(err.message, /not open in Tally Prime/i);
      return true;
    }
  );
  // Confirm NO voucher was posted to Tally B
  assert.equal(tallyB.receivedVouchers.length, 1);
});
