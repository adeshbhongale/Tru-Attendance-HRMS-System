/**
 * Comprehensive integration tests for Cloudinary PDF Upload, MongoDB Metadata,
 * Signed Preview URLs, RBAC Security, Idempotent Retries, and Consistent Deletion.
 *
 * Uses a real in-memory MongoDB instance (mongodb-memory-server), Express + Supertest,
 * and stubbed Cloudinary SDK + fetch transport so tests run deterministically offline
 * while exercising the exact production controller, routes, HMAC signer, and models.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const express = require('express');
const request = require('supertest');
const path = require('path');

let MongoMemoryServer;
try {
  ({ MongoMemoryServer } = require('mongodb-memory-server'));
} catch (_) {}

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-gatimaan-pdf';
process.env.MAX_PDF_UPLOAD_MB = '1'; // 1 MB limit for easy oversized testing
process.env.PDF_SIGNED_URL_TTL_SECONDS = '300';

const { PassThrough } = require('stream');
const cloudinaryMod = require('../../../../config/cloudinary');
const ExpenseDocument = require('../models/ExpenseDocument');
const ExpenseClaim = require('../models/ExpenseClaim');
const uploadCtrl = require('../controllers/expenseUpload.controller');
const expenseRoutes = require('../routes');

/** Generate a valid minimal single-page or multi-page PDF buffer (starts with %PDF-1.4). */
function makeValidPdfBuffer(pageCount = 1, label = 'Gatimaan Invoice') {
  const pages = [];
  for (let i = 1; i <= pageCount; i += 1) {
    pages.push(`% Page ${i} of ${pageCount}: ${label}\n`);
  }
  const body =
    `%PDF-1.4\n` +
    `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
    `2 0 obj << /Type /Pages /Count ${pageCount} /Kids [3 0 R] >> endobj\n` +
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\n` +
    pages.join('') +
    `%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

const companyA = new mongoose.Types.ObjectId();
const companyB = new mongoose.Types.ObjectId();
const USERS = {
  emp1: { _id: new mongoose.Types.ObjectId(), name: 'Ravi Employee', role: 'employee', companyId: companyA },
  emp2: { _id: new mongoose.Types.ObjectId(), name: 'Other Employee', role: 'employee', companyId: companyA },
  approver: { _id: new mongoose.Types.ObjectId(), name: 'Vikram RM', role: 'manager', companyId: companyA },
  accounts: { _id: new mongoose.Types.ObjectId(), name: 'Asha Accounts', role: 'accounts', companyId: companyA },
  admin: { _id: new mongoose.Types.ObjectId(), name: 'Super Admin', role: 'company_admin', companyId: companyA },
  otherCompanyAdmin: { _id: new mongoose.Types.ObjectId(), name: 'Foreign Admin', role: 'company_admin', companyId: companyB },
};

// In-memory fake Cloudinary bucket storing exact uploaded buffers
const fakeCloudStore = new Map();
let cloudUploadCalls = 0;
let cloudDeleteCalls = 0;
let failNextUpload = false;
let failNextDelete = false;
let origUploadStream;
let origUpload;
let origDestroy;
let origPrivateDownloadUrl;
let origFetch;

let mongod;
let app;
let skipReason = null;

const asUser = (key) => ({ 'x-test-user': key });

test.before(async () => {
  if (!MongoMemoryServer) {
    skipReason = 'mongodb-memory-server not installed';
    return;
  }

  process.env.CLOUDINARY_CLOUD_NAME = 'testcloud';
  process.env.CLOUDINARY_API_KEY = 'testkey';
  process.env.CLOUDINARY_API_SECRET = 'testsecret';

  // Stub Cloudinary SDK uploader + private_download_url directly (exercises cloudinary.js wrappers too!)
  origUploadStream = cloudinaryMod.cloudinary.uploader.upload_stream;
  origUpload = cloudinaryMod.cloudinary.uploader.upload;
  origDestroy = cloudinaryMod.cloudinary.uploader.destroy;
  origPrivateDownloadUrl = cloudinaryMod.cloudinary.utils.private_download_url;
  origFetch = global.fetch;

  cloudinaryMod.cloudinary.uploader.upload = async (input, options = {}) => {
    cloudUploadCalls += 1;
    if (failNextUpload) {
      failNextUpload = false;
      throw new Error('Simulated Cloudinary network interruption (ECONNRESET)');
    }
    const b64 = String(input || '').replace(/^data:[^;]+;base64,/i, '');
    const buffer = Buffer.from(b64, 'base64');
    const folder = options.folder || 'gatimaan/documents';
    const rawPublicId = options.public_id || `doc_${Date.now()}`;
    const fullPublicId = `${folder}/${rawPublicId}`;
    const resourceType = options.resource_type || 'raw';
    const secureUrl = `https://res.cloudinary.com/testcloud/${resourceType}/upload/v1700000000/${fullPublicId}`;
    fakeCloudStore.set(fullPublicId, { buffer, resourceType, secureUrl, folder });
    return {
      public_id: fullPublicId,
      secure_url: secureUrl,
      resource_type: resourceType,
      type: 'upload',
      bytes: buffer.length,
    };
  };

  cloudinaryMod.cloudinary.uploader.upload_stream = (options = {}, cb) => {
    const stream = new PassThrough();
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => {
      cloudUploadCalls += 1;
      if (failNextUpload) {
        failNextUpload = false;
        return cb(new Error('Simulated Cloudinary network interruption (ECONNRESET)'));
      }
      const buffer = Buffer.concat(chunks);
      const folder = options.folder || 'gatimaan/documents';
      const rawPublicId = options.public_id || `doc_${Date.now()}`;
      const fullPublicId = `${folder}/${rawPublicId}`;
      const resourceType = options.resource_type || 'raw';
      const secureUrl = `https://res.cloudinary.com/testcloud/${resourceType}/upload/v1700000000/${fullPublicId}`;
      fakeCloudStore.set(fullPublicId, {
        buffer,
        resourceType,
        secureUrl,
        folder,
      });
      cb(null, {
        public_id: fullPublicId,
        secure_url: secureUrl,
        resource_type: resourceType,
        type: 'upload',
        bytes: buffer.length,
      });
    });
    return stream;
  };

  cloudinaryMod.cloudinary.uploader.destroy = async (publicId) => {
    cloudDeleteCalls += 1;
    if (failNextDelete) {
      failNextDelete = false;
      throw new Error('Simulated Cloudinary delete failure (503)');
    }
    const existed = fakeCloudStore.delete(publicId);
    return { result: existed ? 'ok' : 'not found' };
  };

  cloudinaryMod.cloudinary.utils.private_download_url = (publicId, _fmt, opts = {}) => {
    return `https://api.cloudinary.com/v1_1/testcloud/${opts.resource_type || 'raw'}/download?public_id=${encodeURIComponent(publicId)}&sig=mocked`;
  };

  global.fetch = async (url) => {
    const u = new URL(String(url));
    const pid = u.searchParams.get('public_id');
    const rec = pid ? fakeCloudStore.get(pid) : null;
    if (!rec) {
      return {
        ok: false,
        status: 404,
        headers: new Map(),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: {
        get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/pdf' : null),
      },
      arrayBuffer: async () =>
        rec.buffer.buffer.slice(rec.buffer.byteOffset, rec.buffer.byteOffset + rec.buffer.byteLength),
    };
  };

  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  app = express();
  app.use(express.json({ limit: '10mb' }));

  // Mirror server.js: mount HMAC-signed stream route BEFORE auth middleware
  app.get('/api/expense/uploads/documents/:id/stream', uploadCtrl.streamSignedDocument);

  // Auth middleware (mirrors protect)
  app.use((req, res, next) => {
    const key = req.headers['x-test-user'];
    if (!key || !USERS[key]) {
      return res.status(401).json({ success: false, message: 'Not authorized' });
    }
    req.user = USERS[key];
    next();
  });

  app.use('/api/expense', expenseRoutes);
});

test.after(async () => {
  if (origUploadStream) cloudinaryMod.cloudinary.uploader.upload_stream = origUploadStream;
  if (origUpload) cloudinaryMod.cloudinary.uploader.upload = origUpload;
  if (origDestroy) cloudinaryMod.cloudinary.uploader.destroy = origDestroy;
  if (origPrivateDownloadUrl) cloudinaryMod.cloudinary.utils.private_download_url = origPrivateDownloadUrl;
  if (origFetch) global.fetch = origFetch;
  if (mongoose.connection.readyState === 1) await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test.beforeEach(async () => {
  if (skipReason) return;
  await ExpenseDocument.deleteMany({});
  await ExpenseClaim.deleteMany({});
  fakeCloudStore.clear();
  cloudUploadCalls = 0;
  cloudDeleteCalls = 0;
  failNextUpload = false;
  failNextDelete = false;
});

test('1. Upload valid PDF (multipart & base64) stores raw .pdf in gatimaan/documents & metadata in MongoDB (no binary)', async (t) => {
  if (skipReason) return t.skip(skipReason);

  const pdfBuf = makeValidPdfBuffer(1, 'Hotel Invoice #101');
  const res = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .field('purpose', 'receipt')
    .field('relatedModule', 'EXPENSE_CLAIM')
    .attach('file', pdfBuf, { filename: 'hotel_invoice.pdf', contentType: 'application/pdf' });

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.success, true);
  assert.ok(res.body.data.documentId);
  assert.equal(res.body.data.resourceType, 'raw');
  assert.equal(res.body.data.type, 'application/pdf');
  assert.ok(res.body.data.publicId.startsWith(`gatimaan/documents/${companyA}/`), res.body.data.publicId);
  assert.ok(res.body.data.publicId.endsWith('.pdf'), 'PDF must keep .pdf extension (never .webp)');
  assert.ok(!res.body.data.url.endsWith('.webp'), 'PDF URL must not be .webp');
  assert.equal(res.body.data.size, pdfBuf.length);

  // Verify MongoDB document metadata (and NO binary field stored)
  const doc = await ExpenseDocument.findById(res.body.data.documentId).lean();
  assert.ok(doc);
  assert.equal(doc.originalName, 'hotel_invoice.pdf');
  assert.equal(doc.mimeType, 'application/pdf');
  assert.equal(doc.resourceType, 'raw');
  assert.equal(doc.size, pdfBuf.length);
  assert.equal(String(doc.uploadedBy), String(USERS.emp1._id));
  assert.equal(doc.status, 'ACTIVE');
  assert.equal(doc.data, undefined, 'No binary buffer in MongoDB');
  assert.equal(doc.binary, undefined, 'No binary field in MongoDB');

  // Also test base64 upload path (used by React Native mobile app)
  const b64Pdf = makeValidPdfBuffer(1, 'Mobile Base64 Receipt');
  const resB64 = await request(app)
    .post('/api/expense/uploads/base64')
    .set(asUser('emp1'))
    .send({
      image: `data:application/pdf;base64,${b64Pdf.toString('base64')}`,
      name: 'mobile_receipt.pdf',
      type: 'application/pdf',
      purpose: 'receipt',
    });

  assert.equal(resB64.status, 200, JSON.stringify(resB64.body));
  assert.ok(resB64.body.data.documentId);
  assert.equal(resB64.body.data.resourceType, 'raw');
  assert.ok(resB64.body.data.publicId.endsWith('.pdf'));
});

test('2. Reject image when pdfOnly=true, unsupported file type, and spoofed/corrupt PDF', async (t) => {
  if (skipReason) return t.skip(skipReason);

  // 2a. Image uploaded with pdfOnly=true -> 415
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const resImg = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .field('pdfOnly', 'true')
    .attach('file', pngBuf, { filename: 'photo.png', contentType: 'image/png' });
  assert.equal(resImg.status, 415);
  assert.equal(resImg.body.code, 'UNSUPPORTED_FILE');

  // 2b. Unsupported file type (.exe / text/plain) -> 415
  const txtBuf = Buffer.from('malicious script payload', 'utf8');
  const resTxt = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .attach('file', txtBuf, { filename: 'script.sh', contentType: 'text/plain' });
  assert.equal(resTxt.status, 415);

  // 2c. Spoofed .pdf (claims application/pdf, missing %PDF- magic bytes) -> 415 INVALID_PDF
  const spoofBuf = Buffer.from('<html>not actually a pdf</html>', 'utf8');
  const resSpoof = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .attach('file', spoofBuf, { filename: 'fake.pdf', contentType: 'application/pdf' });
  assert.equal(resSpoof.status, 415);
  assert.equal(resSpoof.body.code, 'INVALID_PDF');

  assert.equal(cloudUploadCalls, 0, 'Rejected files must never reach Cloudinary');
  assert.equal(await ExpenseDocument.countDocuments(), 0, 'Rejected files must not create DB records');
});

test('3. Reject PDF exceeding configured MAX_PDF_UPLOAD_MB limit (413 FILE_TOO_LARGE)', async (t) => {
  if (skipReason) return t.skip(skipReason);

  // MAX_PDF_UPLOAD_MB = 1 MB; craft a 1.2 MB valid-header PDF buffer
  const header = Buffer.from('%PDF-1.4\n', 'utf8');
  const padding = Buffer.alloc(1.2 * 1024 * 1024, 'A');
  const hugePdf = Buffer.concat([header, padding]);

  const res = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .attach('file', hugePdf, { filename: 'huge_invoice.pdf', contentType: 'application/pdf' });

  assert.equal(res.status, 413);
  assert.equal(res.body.code, 'FILE_TOO_LARGE');
  assert.equal(cloudUploadCalls, 0);
});

test('4 & 5. Generate signed preview URL & stream single-page and multi-page PDF inline (200 OK)', async (t) => {
  if (skipReason) return t.skip(skipReason);

  const multiPagePdf = makeValidPdfBuffer(5, 'Multi-Page Flight Itinerary');
  const up = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .attach('file', multiPagePdf, { filename: 'itinerary_5pages.pdf', contentType: 'application/pdf' });
  assert.equal(up.status, 200);
  const docId = up.body.data.documentId;

  // Request short-lived HMAC-signed preview URL
  const prevRes = await request(app)
    .post(`/api/expense/uploads/documents/${docId}/preview-url`)
    .set(asUser('emp1'))
    .send({ download: false });

  assert.equal(prevRes.status, 200);
  assert.ok(prevRes.body.data.previewUrl);
  assert.ok(prevRes.body.data.expiresAt);
  assert.ok(!prevRes.body.data.previewUrl.includes('token='), 'Signed URL must never expose JWT');

  const signedPath = new URL(prevRes.body.data.previewUrl).pathname + new URL(prevRes.body.data.previewUrl).search;

  // Stream PDF WITHOUT Authorization header (verifying HMAC signature works for WebView/Safari)
  const streamRes = await request(app)
    .get(signedPath)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  assert.equal(streamRes.status, 200);
  assert.equal(streamRes.headers['content-type'], 'application/pdf');
  assert.ok(String(streamRes.headers['content-disposition']).startsWith('inline;'));
  assert.equal(streamRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(Buffer.compare(streamRes.body, multiPagePdf), 0, 'Streamed multi-page PDF bytes must match exactly');

  // Direct authenticated download endpoint returns Content-Disposition: attachment
  const dlRes = await request(app)
    .get(`/api/expense/uploads/documents/${docId}/download`)
    .set(asUser('emp1'))
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(dlRes.status, 200);
  assert.ok(String(dlRes.headers['content-disposition']).startsWith('attachment;'));
  assert.equal(Buffer.compare(dlRes.body, multiPagePdf), 0);
});

test('8. Expired and tampered signed URLs are rejected (401) and regenerated URLs succeed', async (t) => {
  if (skipReason) return t.skip(skipReason);

  const pdfBuf = makeValidPdfBuffer(1, 'Confidential Contract');
  const up = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .attach('file', pdfBuf, { filename: 'contract.pdf', contentType: 'application/pdf' });
  const docId = up.body.data.documentId;

  // Build an already-expired signed URL (exp = 60s in past)
  const pastExp = Math.floor(Date.now() / 1000) - 60;
  const expiredSig = uploadCtrl._signStreamToken({ docId, companyId: String(companyA), exp: pastExp, download: false });
  const expiredRes = await request(app).get(
    `/api/expense/uploads/documents/${docId}/stream?exp=${pastExp}&sig=${expiredSig}`
  );
  assert.equal(expiredRes.status, 401);
  assert.equal(expiredRes.body.code, 'SIGNED_URL_EXPIRED');

  // Tampered signature with future exp -> 401 INVALID_SIGNATURE
  const futureExp = Math.floor(Date.now() / 1000) + 300;
  const tamperedRes = await request(app).get(
    `/api/expense/uploads/documents/${docId}/stream?exp=${futureExp}&sig=${'a'.repeat(64)}`
  );
  assert.equal(tamperedRes.status, 401);
  assert.equal(tamperedRes.body.code, 'INVALID_SIGNATURE');

  // Regenerate fresh signed URL -> 200 OK
  const freshRes = await request(app)
    .post(`/api/expense/uploads/documents/${docId}/preview-url`)
    .set(asUser('emp1'))
    .send({});
  assert.equal(freshRes.status, 200);
  const freshPath = new URL(freshRes.body.data.previewUrl).pathname + new URL(freshRes.body.data.previewUrl).search;
  const okRes = await request(app).get(freshPath);
  assert.equal(okRes.status, 200);
});

test('9 & 10. Unauthenticated requests get 401 and unauthorized employees / other companies get 403', async (t) => {
  if (skipReason) return t.skip(skipReason);

  const pdfBuf = makeValidPdfBuffer(1, 'Private Salary Proof');
  const up = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .attach('file', pdfBuf, { filename: 'private.pdf', contentType: 'application/pdf' });
  const docId = up.body.data.documentId;
  const rawUrl = up.body.data.url;

  // 9. No auth -> 401 everywhere
  assert.equal((await request(app).get(`/api/expense/uploads/documents/${docId}`)).status, 401);
  assert.equal((await request(app).post(`/api/expense/uploads/documents/${docId}/preview-url`)).status, 401);
  assert.equal((await request(app).get(`/api/expense/uploads/documents/${docId}/download`)).status, 401);
  assert.equal((await request(app).delete(`/api/expense/uploads/documents/${docId}`)).status, 401);
  assert.equal((await request(app).get(`/api/expense/uploads/documents/${docId}/stream`)).status, 401);

  // 10a. Another regular employee in SAME company -> 403
  assert.equal((await request(app).get(`/api/expense/uploads/documents/${docId}`).set(asUser('emp2'))).status, 403);
  assert.equal((await request(app).post(`/api/expense/uploads/documents/${docId}/preview-url`).set(asUser('emp2'))).status, 403);
  assert.equal((await request(app).get(`/api/expense/uploads/documents/${docId}/download`).set(asUser('emp2'))).status, 403);
  assert.equal((await request(app).delete(`/api/expense/uploads/documents/${docId}`).set(asUser('emp2'))).status, 403);
  assert.equal(
    (await request(app).get(`/api/expense/uploads/view?url=${encodeURIComponent(rawUrl)}`).set(asUser('emp2'))).status,
    403
  );

  // 10b. Admin from a DIFFERENT company -> 403 (strict multi-tenant isolation)
  assert.equal(
    (await request(app).get(`/api/expense/uploads/documents/${docId}`).set(asUser('otherCompanyAdmin'))).status,
    403
  );
  assert.equal(
    (await request(app).delete(`/api/expense/uploads/documents/${docId}`).set(asUser('otherCompanyAdmin'))).status,
    403
  );

  // Accounts / Admin in same company CAN access
  assert.equal((await request(app).get(`/api/expense/uploads/documents/${docId}`).set(asUser('accounts'))).status, 200);
  assert.equal((await request(app).get(`/api/expense/uploads/documents/${docId}`).set(asUser('admin'))).status, 200);
});

test('11. Network interruption during upload leaves no orphan DB doc; idempotent retry succeeds without duplicates', async (t) => {
  if (skipReason) return t.skip(skipReason);

  const pdfBuf = makeValidPdfBuffer(1, 'Retry Invoice');
  const clientUploadId = 'req_retry_pdf_001';

  // Simulate Cloudinary network drop on first attempt
  failNextUpload = true;
  const failRes = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .field('clientUploadId', clientUploadId)
    .attach('file', pdfBuf, { filename: 'retry.pdf', contentType: 'application/pdf' });

  assert.equal(failRes.status, 500);
  assert.equal(failRes.body.code, 'UPLOAD_FAILED');
  assert.equal(await ExpenseDocument.countDocuments(), 0, 'Failed upload must not leave orphan DB record');

  // Retry with the exact same clientUploadId -> succeeds
  const retryRes = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .field('clientUploadId', clientUploadId)
    .attach('file', pdfBuf, { filename: 'retry.pdf', contentType: 'application/pdf' });

  assert.equal(retryRes.status, 200);
  assert.ok(!retryRes.body.data.duplicate);
  const firstDocId = retryRes.body.data.documentId;
  const callsAfterFirstSuccess = cloudUploadCalls;

  // Duplicate retry with the same clientUploadId -> returns existing doc without calling Cloudinary again
  const dupRes = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .field('clientUploadId', clientUploadId)
    .attach('file', pdfBuf, { filename: 'retry.pdf', contentType: 'application/pdf' });

  assert.equal(dupRes.status, 200);
  assert.equal(dupRes.body.duplicate, true);
  assert.equal(dupRes.body.data.documentId, firstDocId);
  assert.equal(cloudUploadCalls, callsAfterFirstSuccess, 'Duplicate clientUploadId must not re-upload to Cloudinary');
  assert.equal(await ExpenseDocument.countDocuments(), 1);
});

test('12. Consistent deletion: Cloudinary failure rolls back MongoDB status; success deletes both cleanly', async (t) => {
  if (skipReason) return t.skip(skipReason);

  const pdfBuf = makeValidPdfBuffer(1, 'Deletable Bill');
  const up = await request(app)
    .post('/api/expense/uploads')
    .set(asUser('emp1'))
    .attach('file', pdfBuf, { filename: 'bill_to_delete.pdf', contentType: 'application/pdf' });
  assert.equal(up.status, 200);
  const { documentId, publicId } = up.body.data;

  // 12a. Simulate Cloudinary delete error -> 502 and MongoDB remains ACTIVE!
  failNextDelete = true;
  const failDel = await request(app)
    .delete(`/api/expense/uploads/documents/${documentId}`)
    .set(asUser('emp1'));

  assert.equal(failDel.status, 502);
  assert.equal(failDel.body.code, 'CLOUDINARY_DELETE_FAILED');
  const stillActive = await ExpenseDocument.findById(documentId).lean();
  assert.equal(stillActive.status, 'ACTIVE', 'MongoDB status must roll back to ACTIVE if Cloudinary delete fails');
  assert.ok(fakeCloudStore.has(publicId), 'File remains tracked in Cloudinary store');

  // 12b. Now Cloudinary delete succeeds -> both Cloudinary and MongoDB updated cleanly
  const okDel = await request(app)
    .delete(`/api/expense/uploads/documents/${documentId}`)
    .set(asUser('emp1'));

  assert.equal(okDel.status, 200);
  assert.equal(okDel.body.data.status, 'DELETED');
  assert.equal(fakeCloudStore.has(publicId), false, 'File must be removed from Cloudinary');
  const deletedDoc = await ExpenseDocument.findById(documentId).lean();
  assert.equal(deletedDoc.status, 'DELETED');

  // Deleted document is no longer accessible via metadata or preview-url
  assert.equal((await request(app).get(`/api/expense/uploads/documents/${documentId}`).set(asUser('emp1'))).status, 404);
  assert.equal(
    (await request(app).post(`/api/expense/uploads/documents/${documentId}/preview-url`).set(asUser('emp1'))).status,
    404
  );
});

test('13. Multiple PDFs uploaded against the same claim are linked and accessible to owner & claim approver', async (t) => {
  if (skipReason) return t.skip(skipReason);

  const pdf1 = makeValidPdfBuffer(2, 'Hotel Bill PDF');
  const pdf2 = makeValidPdfBuffer(3, 'Flight Ticket PDF');
  const pdf3 = makeValidPdfBuffer(1, 'Service Report PDF');

  const [u1, u2, u3] = await Promise.all([
    request(app)
      .post('/api/expense/uploads')
      .set(asUser('emp1'))
      .attach('file', pdf1, { filename: 'hotel.pdf', contentType: 'application/pdf' }),
    request(app)
      .post('/api/expense/uploads')
      .set(asUser('emp1'))
      .attach('file', pdf2, { filename: 'flight.pdf', contentType: 'application/pdf' }),
    request(app)
      .post('/api/expense/uploads')
      .set(asUser('emp1'))
      .attach('file', pdf3, { filename: 'service_report.pdf', contentType: 'application/pdf' }),
  ]);

  assert.equal(u1.status, 200);
  assert.equal(u2.status, 200);
  assert.equal(u3.status, 200);

  // Create claim referencing all 3 PDFs and assign approver
  const claim = await ExpenseClaim.create({
    companyId: companyA,
    company: companyA,
    submittedBy: USERS.emp1._id,
    submittedByName: USERS.emp1.name,
    claimMode: 'NORMAL',
    claimType: 'TRAVEL',
    status: 'APPROVAL_PENDING',
    paymentStatus: 'PENDING',
    managerApproval: {
      approver: USERS.approver._id,
      status: 'PENDING',
    },
    employeeClaims: [
      {
        employee: { employeeId: USERS.emp1._id, name: USERS.emp1.name },
        items: [
          {
            expenseType: 'TRAVEL',
            attachments: [
              { name: 'hotel.pdf', url: u1.body.data.url, publicId: u1.body.data.publicId, documentId: u1.body.data.documentId, type: 'application/pdf', size: pdf1.length },
              { name: 'flight.pdf', url: u2.body.data.url, publicId: u2.body.data.publicId, documentId: u2.body.data.documentId, type: 'application/pdf', size: pdf2.length },
            ],
            serviceReports: [
              { name: 'service_report.pdf', url: u3.body.data.url, publicId: u3.body.data.publicId, documentId: u3.body.data.documentId, type: 'application/pdf', size: pdf3.length },
            ],
          },
        ],
        requestedTotal: 4500,
        allowedTotal: 4500,
      },
    ],
    employeeCount: 1,
    grandRequested: 4500,
    grandAllowed: 4500,
    grandExcess: 0,
    payableAmount: 4500,
  });

  await uploadCtrl.linkDocumentsToClaim({
    companyId: companyA,
    claimId: claim._id,
    claim,
  });

  // Verify all 3 documents are linked to the claim in MongoDB
  const linked = await ExpenseDocument.find({ companyId: companyA, relatedClaimId: claim._id }).lean();
  assert.equal(linked.length, 3);

  // Approver assigned to the claim can now preview all 3 PDFs
  for (const doc of linked) {
    const prev = await request(app)
      .post(`/api/expense/uploads/documents/${doc._id}/preview-url`)
      .set(asUser('approver'))
      .send({});
    assert.equal(prev.status, 200, `Approver should access linked PDF ${doc.originalName}`);
  }

  // Unrelated employee2 is STILL blocked (403)
  const blocked = await request(app)
    .post(`/api/expense/uploads/documents/${linked[0]._id}/preview-url`)
    .set(asUser('emp2'))
    .send({});
  assert.equal(blocked.status, 403);
});
