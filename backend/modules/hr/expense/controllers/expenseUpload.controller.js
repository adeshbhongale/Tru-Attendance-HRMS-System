const crypto = require('crypto');
const mongoose = require('mongoose');
const multer = require('multer');
const path = require('path');
const { cloudinary, uploadToCloudinary, deleteFromCloudinary } = require('../../../../config/cloudinary');
const ExpenseDocument = require('../models/ExpenseDocument');
const ExpenseClaim = require('../models/ExpenseClaim');
const { getActivePolicy } = require('../services/policyEngine');
const { resolvePolicyConfig } = require('../services/claimRules');
const access = require('../services/expenseAccess');

const getMaxFileSizeMb = () => {
  const envVal = Number(process.env.MAX_PDF_UPLOAD_MB);
  return Number.isFinite(envVal) && envVal >= 1 && envVal <= 50 ? envVal : 15;
};
const MAX_FILE_SIZE_MB = getMaxFileSizeMb();
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

const getSignedUrlTtlSeconds = () => {
  const envVal = Number(process.env.PDF_SIGNED_URL_TTL_SECONDS);
  return Number.isFinite(envVal) && envVal >= 30 && envVal <= 3600 ? Math.floor(envVal) : 300;
};

const getDocumentsFolder = (companyId) => {
  const root = String(process.env.CLOUDINARY_DOCUMENTS_FOLDER || 'gatimaan/documents')
    .trim()
    .replace(/^\/+|\/+$/g, '') || 'gatimaan/documents';
  return `${root}/${companyId || 'company'}`;
};

const getSigningSecret = () =>
  String(process.env.DOCUMENT_SIGNING_SECRET || process.env.JWT_SECRET || 'gatimaan-doc-signing-fallback');

const signStreamToken = ({ docId, companyId, exp, download = false }) => {
  const payload = `${docId}|${companyId || ''}|${exp}|${download ? '1' : '0'}`;
  return crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('hex');
};

const verifyStreamToken = ({ docId, companyId, exp, download = false, sig }) => {
  if (!sig || !exp) return { ok: false, code: 'INVALID_SIGNATURE', message: 'Missing or invalid preview signature.' };
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum <= 0) {
    return { ok: false, code: 'INVALID_SIGNATURE', message: 'Invalid preview expiration.' };
  }
  const expected = signStreamToken({ docId, companyId, exp: expNum, download });
  const a = Buffer.from(String(sig), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, code: 'INVALID_SIGNATURE', message: 'Invalid preview signature.' };
  }
  if (Math.floor(Date.now() / 1000) > expNum) {
    return { ok: false, code: 'SIGNED_URL_EXPIRED', message: 'Signed preview URL has expired. Please refresh preview.' };
  }
  return { ok: true };
};

const VALID_MODULES = new Set(['EXPENSE_CLAIM', 'PETTY_CASH', 'SERVICE_REPORT', 'PAYMENT_PROOF', 'GENERAL']);
const normalizeModule = (raw, purpose = '') => {
  const up = String(raw || '').trim().toUpperCase();
  if (VALID_MODULES.has(up)) return up;
  const p = String(purpose || '').trim().toLowerCase();
  if (p === 'servicereport' || p === 'service_report') return 'SERVICE_REPORT';
  if (p === 'paymentproof' || p === 'payment_proof') return 'PAYMENT_PROOF';
  if (p.includes('petty')) return 'PETTY_CASH';
  return 'EXPENSE_CLAIM';
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    cb(null, true);
  },
});

/** multer wrapper that turns multer errors into readable 4xx JSON responses. */
exports.uploadMiddleware = (req, res, next) => {
  const ct = req.headers['content-type'] || '';
  if (ct.includes('application/json')) {
    return next();
  }
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        success: false,
        code: 'FILE_TOO_LARGE',
        message: `File is too large. Maximum allowed size is ${getMaxFileSizeMb()} MB.`,
      });
    }
    if (req.body && (req.body.image || req.body.base64 || req.body.file)) {
      return next();
    }
    return res.status(415).json({ success: false, code: 'UNSUPPORTED_FILE', message: err.message || 'Unsupported file.' });
  });
};

/** Detect the real file type from its first bytes (rejects renamed / corrupted files). */
function sniffMime(buf) {
  if (!buf || buf.length < 5) return null;
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.length < 12) return null;
  const hex = buf.subarray(0, 12).toString('hex');
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('latin1').toLowerCase();
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (['mif1', 'msf1', 'heif'].includes(brand)) return 'image/heif';
    if (['avif', 'avis'].includes(brand)) return 'image/avif';
  }
  return null;
}

const EXT = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/avif': '.avif',
};

async function receiptRulesFor(req) {
  const companyId = access.resolveCompanyId(req);
  const policy = companyId && mongoose.connection.readyState === 1 ? await getActivePolicy(companyId) : null;
  return resolvePolicyConfig(policy).receiptRules;
}

/**
 * Live-photo geo-tag sent by the mobile claim form ({ latitude, longitude, accuracy, address, capturedAt }).
 * Accepts an object (JSON body) or a JSON string (multipart field). Returns null when invalid.
 */
function parseGeoTag(raw) {
  let g = raw;
  if (typeof g === 'string') {
    try { g = JSON.parse(g); } catch (_) { return null; }
  }
  if (!g || typeof g !== 'object') return null;
  const latitude = Number(g.latitude);
  const longitude = Number(g.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const capturedAt = g.capturedAt && !Number.isNaN(new Date(g.capturedAt).getTime()) ? new Date(g.capturedAt) : new Date();
  const accuracy = Number.isFinite(Number(g.accuracy)) ? Math.round(Number(g.accuracy)) : null;
  const address = String(g.address || '').replace(/[%$\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  return { latitude, longitude, accuracy, address, capturedAt };
}

/** Cloudinary text overlay that burns the geo-tag (lat/long, address, date-time) onto the photo. */
function geoTagOverlay(geo) {
  const when = geo.capturedAt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
  });
  const lines = [`Lat ${geo.latitude.toFixed(6)}  Long ${geo.longitude.toFixed(6)}${geo.accuracy !== null ? `  (Acc ${geo.accuracy}m)` : ''}`];
  const addrLines = [];
  let cur = '';
  for (const w of (geo.address ? geo.address.split(' ') : [])) {
    if (cur && (cur.length + 1 + w.length) > 60) { addrLines.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) addrLines.push(cur);
  lines.push(...addrLines.slice(0, 2).map((l) => l.slice(0, 64)));
  lines.push(`${when} IST`);
  return [{
    overlay: { font_family: 'Arial', font_size: 26, font_weight: 'bold', text: lines.join('\n') },
    color: '#FFFFFF',
    background: 'rgb:00000099',
    gravity: 'south_west',
    x: 12,
    y: 12,
  }];
}

function docToResponse(doc, extra = {}) {
  const id = doc?._id ? String(doc._id) : null;
  return {
    ...(id ? { documentId: id, _id: id } : {}),
    url: doc.secureUrl || doc.url,
    publicId: doc.publicId || '',
    resourceType: doc.resourceType || 'raw',
    size: doc.size ?? 0,
    name: doc.originalName || doc.name || 'document',
    type: doc.mimeType || doc.type || 'application/octet-stream',
    relatedModule: doc.relatedModule || 'EXPENSE_CLAIM',
    relatedClaimId: doc.relatedClaimId || null,
    uploadedBy: doc.uploadedBy || null,
    uploadedAt: doc.uploadedAt || doc.createdAt || new Date(),
    status: doc.status || 'ACTIVE',
    ...extra,
  };
}

async function persistDocumentRecord(req, {
  originalName,
  publicId,
  resourceType,
  secureUrl,
  mimeType,
  size,
  purpose,
  relatedModule,
  relatedClaimId,
  clientUploadId,
}) {
  if (mongoose.connection.readyState !== 1) return null;
  const companyId = access.resolveCompanyId(req);
  const uploadedBy = req.user?._id || req.user?.id;
  if (!companyId || !mongoose.Types.ObjectId.isValid(String(companyId))) return null;
  if (!uploadedBy || !mongoose.Types.ObjectId.isValid(String(uploadedBy))) return null;

  const validClaimId = relatedClaimId && mongoose.Types.ObjectId.isValid(String(relatedClaimId))
    ? new mongoose.Types.ObjectId(String(relatedClaimId))
    : null;

  const doc = await ExpenseDocument.create({
    companyId: new mongoose.Types.ObjectId(String(companyId)),
    originalName,
    publicId,
    resourceType: resourceType || 'raw',
    deliveryType: 'upload',
    secureUrl,
    mimeType,
    size: Number(size) || 0,
    uploadedBy: new mongoose.Types.ObjectId(String(uploadedBy)),
    uploadedAt: new Date(),
    relatedModule: normalizeModule(relatedModule, purpose),
    relatedClaimId: validClaimId,
    purpose: String(purpose || 'receipt').slice(0, 60),
    clientUploadId: String(clientUploadId || '').trim().slice(0, 120),
    status: 'ACTIVE',
  });
  return doc;
}

async function findExistingByClientUploadId(req, clientUploadId) {
  const key = String(clientUploadId || '').trim().slice(0, 120);
  if (!key || mongoose.connection.readyState !== 1) return null;
  const companyId = access.resolveCompanyId(req);
  const uploadedBy = req.user?._id || req.user?.id;
  if (!companyId || !mongoose.Types.ObjectId.isValid(String(companyId))) return null;
  if (!uploadedBy || !mongoose.Types.ObjectId.isValid(String(uploadedBy))) return null;
  return ExpenseDocument.findOne({
    companyId: new mongoose.Types.ObjectId(String(companyId)),
    uploadedBy: new mongoose.Types.ObjectId(String(uploadedBy)),
    clientUploadId: key,
    status: 'ACTIVE',
  }).lean();
}

/**
 * RBAC check for viewing/previewing/downloading a document.
 * - Super Admin: allowed.
 * - Different company: strictly denied (403).
 * - Company Admin / Accounts / HR Admin of the same company: allowed.
 * - Uploader (owner): allowed.
 * - Linked claim participant / assigned RM / Dept. VP / Cross-VP / CFO: allowed via access.canViewClaim.
 * - Any other employee in the company: strictly denied (403).
 */
async function canAccessDocument(req, doc) {
  if (!req.user || !doc) return false;
  if (access.isSuperAdmin(req.user)) return true;

  const reqCompanyId = access.resolveCompanyId(req);
  if (reqCompanyId && doc.companyId && String(doc.companyId) !== String(reqCompanyId)) {
    return false;
  }
  if (access.isStaff(req.user)) return true;

  const uid = String(req.user._id || req.user.id || '');
  if (uid && doc.uploadedBy && String(doc.uploadedBy) === uid) return true;

  if (mongoose.connection.readyState === 1) {
    if (doc.relatedClaimId) {
      const claim = await ExpenseClaim.findById(doc.relatedClaimId).lean();
      if (claim && access.canViewClaim(req, claim)) return true;
    }
    // Fallback: look up any claim in this company referencing this document's URL or publicId
    const orRefs = [];
    if (doc.secureUrl) {
      orRefs.push(
        { 'receipts.url': doc.secureUrl },
        { 'serviceReports.url': doc.secureUrl },
        { 'fullPayment.proofs.url': doc.secureUrl },
        { 'disbursement.paymentProofs.url': doc.secureUrl },
        { 'disbursement.paymentProof.url': doc.secureUrl },
        { 'entries.receipts.url': doc.secureUrl },
        { 'foodEntries.receipts.url': doc.secureUrl }
      );
    }
    if (doc.publicId) {
      orRefs.push(
        { 'receipts.publicId': doc.publicId },
        { 'serviceReports.publicId': doc.publicId },
        { 'fullPayment.proofs.publicId': doc.publicId },
        { 'entries.receipts.publicId': doc.publicId }
      );
    }
    if (orRefs.length > 0) {
      const claim = await ExpenseClaim.findOne({ companyId: doc.companyId, $or: orRefs }).lean();
      if (claim && access.canViewClaim(req, claim)) return true;
    }
  }
  return false;
}

/**
 * RBAC check for deleting a document.
 * - Uploader (owner) may delete unless linked to an already approved/paid claim.
 * - Super Admin / Company Admin of the same company may delete anytime.
 */
async function canDeleteDocument(req, doc) {
  if (!req.user || !doc) return { allowed: false, status: 403, message: 'Unauthorized to delete this document.' };
  if (access.isSuperAdmin(req.user)) return { allowed: true };

  const reqCompanyId = access.resolveCompanyId(req);
  if (reqCompanyId && doc.companyId && String(doc.companyId) !== String(reqCompanyId)) {
    return { allowed: false, status: 403, message: 'Access denied for this company.' };
  }
  if (access.isCompanyAdmin(req.user)) return { allowed: true };

  const uid = String(req.user._id || req.user.id || '');
  if (!uid || !doc.uploadedBy || String(doc.uploadedBy) !== uid) {
    return { allowed: false, status: 403, message: 'You can only delete documents you uploaded.' };
  }
  if (doc.relatedClaimId && mongoose.connection.readyState === 1) {
    const claim = await ExpenseClaim.findById(doc.relatedClaimId).select('status paymentStatus').lean();
    if (claim) {
      const st = String(claim.status || '').toUpperCase();
      if (['APPROVED', 'ACCOUNTS_APPROVED', 'PAID', 'DISBURSED', 'SETTLED'].includes(st)) {
        return { allowed: false, status: 409, message: 'Cannot delete a document attached to an already approved or paid claim.' };
      }
    }
  }
  return { allowed: true };
}

/**
 * POST /api/expense/uploads — multipart proof/PDF document upload (field: file)
 * Validates allowed file types, magic bytes, configurable max size, and deduplicates retries.
 */
exports.uploadProofFile = async (req, res) => {
  try {
    if (!req.file) {
      const rawImage = req.body?.image || req.body?.base64 || (typeof req.body?.file === 'string' && req.body.file.startsWith('data:') ? req.body.file : null);
      if (rawImage) {
        req.body.image = rawImage;
        return exports.uploadProofBase64(req, res);
      }
      return res.status(400).json({ success: false, code: 'NO_FILE', message: 'No file uploaded.' });
    }

    const clientUploadId = req.body?.clientUploadId || req.headers?.['x-upload-id'] || '';
    const existingDoc = await findExistingByClientUploadId(req, clientUploadId);
    if (existingDoc) {
      return res.json({ success: true, duplicate: true, data: docToResponse(existingDoc) });
    }

    const maxMb = getMaxFileSizeMb();
    const maxBytes = maxMb * 1024 * 1024;
    if (req.file.size > maxBytes) {
      return res.status(413).json({
        success: false,
        code: 'FILE_TOO_LARGE',
        message: `"${req.file.originalname}" is too large. Maximum allowed size is ${maxMb} MB.`,
      });
    }

    const rules = await receiptRulesFor(req);
    const pdfOnly = req.body?.pdfOnly === true || req.body?.pdfOnly === 'true';
    const sniffed = sniffMime(req.file.buffer);
    const declared = String(req.file.mimetype || '').trim().toLowerCase();
    const extLower = path.extname(req.file.originalname || '').toLowerCase();

    // Reject renamed/corrupted PDFs whose magic bytes do not start with %PDF-
    if ((declared === 'application/pdf' || extLower === '.pdf') && sniffed !== 'application/pdf') {
      return res.status(415).json({
        success: false,
        code: 'INVALID_PDF',
        message: `"${req.file.originalname}" is not a valid PDF document.`,
      });
    }

    let realType = sniffed || declared || 'application/octet-stream';
    if (pdfOnly && realType !== 'application/pdf') {
      return res.status(415).json({
        success: false,
        code: 'UNSUPPORTED_FILE',
        message: `Only PDF documents are allowed. "${req.file.originalname}" is not a PDF.`,
      });
    }

    const isServiceReportDoc = req.body?.purpose === 'serviceReport'
      && (realType.includes('opendocument') || realType.includes('document') || realType.includes('officedocument'));
    const allowed = rules.allowedMimeTypes.map((t) => String(t).toLowerCase());
    if (!isServiceReportDoc && allowed.length > 0 && !allowed.includes(realType)) {
      return res.status(415).json({
        success: false,
        code: 'UNSUPPORTED_FILE',
        message: `"${req.file.originalname}" is not a supported file type.`,
      });
    }

    const baseName = path.basename(req.file.originalname || 'proof').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'proof';
    const ext = EXT[realType] || (path.extname(baseName) || '.jpg');
    const originalName = path.extname(baseName) ? baseName : `${baseName}${ext}`;
    const isNonImage = !realType.startsWith('image/');
    const companyId = access.resolveCompanyId(req) || req.tenant?.companyId || 'company';
    const folder = isNonImage ? getDocumentsFolder(companyId) : `expense/${companyId}`;
    const geoTag = isNonImage ? null : parseGeoTag(req.body?.geoTag);
    const resourceType = isNonImage ? 'raw' : 'image';

    const result = await uploadToCloudinary(req.file.buffer, folder, {
      originalName,
      ext,
      forceCloudinary: true,
      resource_type: resourceType,
      ...(geoTag ? { extraTransformations: geoTagOverlay(geoTag) } : {}),
    });

    const secureUrl = result.secure_url || result.url;
    const publicId = result.public_id || result.publicId || '';
    const savedDoc = await persistDocumentRecord(req, {
      originalName,
      publicId,
      resourceType,
      secureUrl,
      mimeType: realType,
      size: req.file.size,
      purpose: req.body?.purpose || 'receipt',
      relatedModule: req.body?.relatedModule,
      relatedClaimId: req.body?.relatedClaimId || req.body?.claimId,
      clientUploadId,
    });

    const data = savedDoc
      ? docToResponse(savedDoc, geoTag ? { geoTag } : {})
      : {
          url: secureUrl,
          publicId,
          resourceType,
          size: req.file.size,
          name: originalName,
          type: realType,
          ...(geoTag ? { geoTag } : {}),
        };

    access.audit({
      req,
      action: 'RECEIPT_UPLOADED',
      claim: null,
      description: `Document uploaded: ${originalName}`,
      metadata: { ...data, purpose: req.body?.purpose || 'receipt' },
    }).catch(() => {});

    return res.json({ success: true, data });
  } catch (error) {
    console.error('Expense upload error:', error.message);
    return res.status(500).json({
      success: false,
      code: 'UPLOAD_FAILED',
      message: error.message || 'Upload to Cloudinary failed. Please check your internet connection and retry.',
    });
  }
};

/**
 * POST /api/expense/uploads/base64 — base64 image or PDF proof upload.
 * Preserves PDFs as raw `.pdf` files in `gatimaan/documents/<companyId>` (NEVER converts PDFs to `.webp`).
 */
exports.uploadProofBase64 = async (req, res) => {
  try {
    const rawImage = req.body?.image || req.body?.base64 || req.body?.file;
    const rawName = req.body?.name || 'proof';
    if (!rawImage) {
      return res.status(400).json({ success: false, code: 'NO_FILE', message: 'No file base64 data provided.' });
    }

    const clientUploadId = req.body?.clientUploadId || req.headers?.['x-upload-id'] || '';
    const existingDoc = await findExistingByClientUploadId(req, clientUploadId);
    if (existingDoc) {
      return res.json({ success: true, duplicate: true, data: docToResponse(existingDoc) });
    }

    const rawStr = String(rawImage);
    const dataUriMatch = rawStr.match(/^data:([^;]+);base64,/i);
    const declaredMime = (dataUriMatch?.[1] || req.body?.type || '').trim().toLowerCase();
    const b64Payload = rawStr.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    const padding = b64Payload.endsWith('==') ? 2 : (b64Payload.endsWith('=') ? 1 : 0);
    const decodedBytes = Math.floor((b64Payload.length * 3) / 4) - padding;

    const maxMb = getMaxFileSizeMb();
    const maxBytes = maxMb * 1024 * 1024;
    if (decodedBytes > maxBytes) {
      return res.status(413).json({
        success: false,
        code: 'FILE_TOO_LARGE',
        message: `"${rawName}" is too large. Maximum allowed size is ${maxMb} MB.`,
      });
    }

    const pdfOnly = req.body?.pdfOnly === true || req.body?.pdfOnly === 'true';
    const headerBuf = Buffer.from(b64Payload.slice(0, 64), 'base64');
    const sniffed = sniffMime(headerBuf);
    const isPdfByExt = String(rawName).toLowerCase().endsWith('.pdf');

    if ((declaredMime === 'application/pdf' || isPdfByExt) && sniffed !== 'application/pdf') {
      return res.status(415).json({
        success: false,
        code: 'INVALID_PDF',
        message: `"${rawName}" is not a valid PDF document.`,
      });
    }

    const realType = sniffed || declaredMime || (isPdfByExt ? 'application/pdf' : 'image/jpeg');
    if (pdfOnly && realType !== 'application/pdf') {
      return res.status(415).json({
        success: false,
        code: 'UNSUPPORTED_FILE',
        message: `Only PDF documents are allowed. "${rawName}" is not a PDF.`,
      });
    }

    const rules = await receiptRulesFor(req);
    const allowed = rules.allowedMimeTypes.map((t) => String(t).toLowerCase());
    if (allowed.length > 0 && !allowed.includes(realType) && !realType.startsWith('image/')) {
      return res.status(415).json({
        success: false,
        code: 'UNSUPPORTED_FILE',
        message: `"${rawName}" is not a supported file type.`,
      });
    }

    const isNonImage = !realType.startsWith('image/');
    const baseName = path.basename(rawName || 'proof').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'proof';
    const companyId = access.resolveCompanyId(req) || req.tenant?.companyId || 'company';

    if (isNonImage) {
      const ext = EXT[realType] || (path.extname(baseName) || (isPdfByExt ? '.pdf' : '.bin'));
      const originalName = baseName.toLowerCase().endsWith(ext)
        ? baseName
        : `${baseName.replace(/\.[^/.]+$/, '')}${ext}`;
      const folder = getDocumentsFolder(companyId);
      const normalizedDataUri = `data:${realType};base64,${b64Payload}`;
      const result = await uploadToCloudinary(normalizedDataUri, folder, {
        forceCloudinary: true,
        resource_type: 'raw',
        originalName,
        ext,
      });

      const secureUrl = result.secure_url || result.url;
      const publicId = result.public_id || result.publicId || '';
      const savedDoc = await persistDocumentRecord(req, {
        originalName,
        publicId,
        resourceType: 'raw',
        secureUrl,
        mimeType: realType,
        size: decodedBytes,
        purpose: req.body?.purpose || 'receipt',
        relatedModule: req.body?.relatedModule,
        relatedClaimId: req.body?.relatedClaimId || req.body?.claimId,
        clientUploadId,
      });

      const data = savedDoc
        ? docToResponse(savedDoc)
        : {
            url: secureUrl,
            publicId,
            resourceType: 'raw',
            size: decodedBytes,
            name: originalName,
            type: realType,
          };

      access.audit({
        req,
        action: 'RECEIPT_UPLOADED',
        claim: null,
        description: `PDF document uploaded: ${originalName}`,
        metadata: { ...data, purpose: req.body?.purpose || 'receipt' },
      }).catch(() => {});

      return res.json({ success: true, data });
    }

    const folder = `expense/${companyId}`;
    const geoTag = parseGeoTag(req.body?.geoTag);
    const result = await uploadToCloudinary(rawImage, folder, {
      forceCloudinary: true,
      ...(geoTag ? { extraTransformations: geoTagOverlay(geoTag) } : {}),
    });
    const secureUrl = result.secure_url || result.url;
    const publicId = result.public_id || result.publicId || '';
    const imgName = (baseName || 'proof').replace(/\.[^/.]+$/, '') + '.webp';

    const savedDoc = await persistDocumentRecord(req, {
      originalName: imgName,
      publicId,
      resourceType: 'image',
      secureUrl,
      mimeType: 'image/webp',
      size: decodedBytes || 0,
      purpose: req.body?.purpose || 'receipt',
      relatedModule: req.body?.relatedModule,
      relatedClaimId: req.body?.relatedClaimId || req.body?.claimId,
      clientUploadId,
    });

    const data = savedDoc
      ? docToResponse(savedDoc, geoTag ? { geoTag } : {})
      : {
          url: secureUrl,
          publicId,
          resourceType: 'image',
          size: decodedBytes || null,
          name: imgName,
          type: 'image/webp',
          ...(geoTag ? { geoTag } : {}),
        };

    return res.json({ success: true, data });
  } catch (error) {
    console.error('Expense base64 upload error:', error.message);
    return res.status(500).json({
      success: false,
      code: 'UPLOAD_FAILED',
      message: error.message || 'Upload to Cloudinary failed. Please check your internet connection and retry.',
    });
  }
};

/**
 * Extract { resourceType, deliveryType, publicId, format } from a Cloudinary URL belonging to our configured cloud.
 * Returns null if the URL does not belong to our Cloudinary cloud (prevents SSRF).
 */
function parseOwnCloudinaryUrl(rawUrl) {
  const cloudName = String(process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  if (!cloudName || !rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch (_) {
    return null;
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) return null;
  if (parsed.hostname.toLowerCase() !== 'res.cloudinary.com') return null;

  const parts = parsed.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  if (parts.length < 4) return null;
  if (parts[0] !== cloudName) return null;
  const resourceType = parts[1];
  const deliveryType = parts[2];
  if (!['raw', 'image', 'video'].includes(resourceType)) return null;

  let rest = parts.slice(3);
  while (rest.length > 1 && (/^s--[^/]+--$/.test(rest[0]) || /^v\d+$/.test(rest[0]))) {
    rest = rest.slice(1);
  }
  if (!rest.length) return null;
  const fullPath = rest.join('/');
  if (resourceType === 'raw') {
    return { resourceType: 'raw', deliveryType, publicId: fullPath, format: '' };
  }
  const extMatch = fullPath.match(/\.([a-zA-Z0-9]+)$/);
  const format = extMatch ? extMatch[1].toLowerCase() : '';
  const publicId = extMatch ? fullPath.slice(0, -extMatch[0].length) : fullPath;
  return { resourceType, deliveryType, publicId, format };
}

async function fetchCloudinaryAsset({ resourceType, publicId, format = '', deliveryType = 'upload' }) {
  const expiresAt = Math.floor(Date.now() / 1000) + 180;
  const tryFetch = async (rType, pId, fmt, dType) => {
    const signedUrl = cloudinary.utils.private_download_url(pId, fmt, {
      resource_type: rType,
      type: dType || 'upload',
      expires_at: expiresAt,
    });
    return fetch(signedUrl);
  };

  let upstream = await tryFetch(resourceType, publicId, format, deliveryType);
  if (!upstream.ok && [401, 403, 404].includes(upstream.status)) {
    if (resourceType === 'raw') {
      const extMatch = publicId.match(/\.([a-zA-Z0-9]+)$/);
      if (extMatch) {
        upstream = await tryFetch('image', publicId.slice(0, -extMatch[0].length), extMatch[1].toLowerCase(), deliveryType);
      }
    } else if (resourceType === 'image' && format) {
      upstream = await tryFetch('raw', `${publicId}.${format}`, '', deliveryType);
    }
    if (!upstream.ok && deliveryType === 'upload') {
      upstream = await tryFetch(resourceType, publicId, format, 'authenticated');
    }
  }
  return upstream;
}

function sendBinaryDocument(res, buf, { rawName, publicId, format, sniffed, upstreamContentType, asDownload = false }) {
  const isPdf = sniffed === 'application/pdf'
    || String(rawName || '').toLowerCase().endsWith('.pdf')
    || String(publicId || '').toLowerCase().endsWith('.pdf')
    || format === 'pdf';
  const contentType = isPdf
    ? 'application/pdf'
    : (sniffed || upstreamContentType || 'application/octet-stream');
  const fallbackName = path.basename(publicId || '') || (isPdf ? 'document.pdf' : 'document');
  const safeName = (rawName || fallbackName)
    .replace(/["\r\n\\\/]+/g, '_')
    .slice(0, 120) || (isPdf ? 'document.pdf' : 'document');
  const finalName = isPdf && !safeName.toLowerCase().endsWith('.pdf') ? `${safeName}.pdf` : safeName;
  const disposition = asDownload ? 'attachment' : 'inline';

  // Helmet's default CSP (`object-src 'none'`) and X-Frame-Options block Chrome's built-in PDF viewer
  // with "Error: Failed to load PDF document." — clear them on inline binary document responses.
  res.removeHeader('Content-Security-Policy');
  res.removeHeader('X-Frame-Options');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `${disposition}; filename="${finalName}"`);
  res.setHeader('Cache-Control', 'private, max-age=180');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', buf.length);
  return res.status(200).send(buf);
}

/**
 * GET /api/expense/uploads/documents/:id — Retrieve document metadata (authenticated + RBAC).
 */
exports.getDocument = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    const doc = await ExpenseDocument.findOne({ _id: req.params.id, status: 'ACTIVE' }).lean();
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    if (!(await canAccessDocument(req, doc))) {
      return res.status(403).json({ success: false, message: 'You do not have permission to access this document.' });
    }
    return res.json({ success: true, data: docToResponse(doc) });
  } catch (error) {
    console.error('Expense getDocument error:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to fetch document details.' });
  }
};

/**
 * POST|GET /api/expense/uploads/documents/:id/preview-url
 * Generates a short-lived HMAC-signed preview/download URL (never exposes JWT or Cloudinary secrets).
 */
exports.generatePreviewUrl = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    const doc = await ExpenseDocument.findOne({ _id: req.params.id, status: 'ACTIVE' }).lean();
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    if (!(await canAccessDocument(req, doc))) {
      return res.status(403).json({ success: false, message: 'You do not have permission to preview this document.' });
    }

    const defaultTtl = getSignedUrlTtlSeconds();
    const requestedTtl = Number(req.body?.expiresInSeconds ?? req.query?.expiresInSeconds);
    const ttl = Number.isFinite(requestedTtl) && requestedTtl >= 1 && requestedTtl <= 600
      ? Math.floor(requestedTtl)
      : defaultTtl;
    const download = req.body?.download === true || req.query?.download === '1' || req.query?.download === 'true';
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const sig = signStreamToken({
      docId: String(doc._id),
      companyId: String(doc.companyId),
      exp,
      download,
    });

    const query = `exp=${exp}&sig=${sig}${download ? '&download=1' : ''}`;
    const streamPath = `/api/expense/uploads/documents/${doc._id}/stream?${query}`;
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim() || 'https';
    const host = req.get?.('host') || '';
    const previewUrl = host ? `${proto}://${host}${streamPath}` : streamPath;

    return res.json({
      success: true,
      data: {
        documentId: String(doc._id),
        name: doc.originalName,
        type: doc.mimeType,
        size: doc.size,
        previewUrl,
        streamPath,
        exp,
        sig,
        expiresInSeconds: ttl,
        expiresAt: new Date(exp * 1000).toISOString(),
      },
    });
  } catch (error) {
    console.error('Expense generatePreviewUrl error:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to generate secure preview URL.' });
  }
};

/**
 * GET /api/expense/uploads/documents/:id/stream?exp=...&sig=...
 * Serves a document inline (or as attachment with download=1) after verifying its short-lived HMAC signature
 * (or authenticated Bearer session + RBAC).
 */
exports.streamSignedDocument = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    const doc = await ExpenseDocument.findOne({ _id: req.params.id, status: 'ACTIVE' }).lean();
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }

    const download = req.query?.download === '1' || req.query?.download === 'true';
    const hasSig = Boolean(req.query?.sig || req.query?.exp);

    if (hasSig) {
      const check = verifyStreamToken({
        docId: String(doc._id),
        companyId: String(doc.companyId),
        exp: req.query.exp,
        download,
        sig: req.query.sig,
      });
      if (!check.ok) {
        return res.status(401).json({ success: false, code: check.code, message: check.message });
      }
    } else if (req.user) {
      if (!(await canAccessDocument(req, doc))) {
        return res.status(403).json({ success: false, message: 'You do not have permission to access this document.' });
      }
    } else {
      return res.status(401).json({ success: false, code: 'UNAUTHORIZED', message: 'Authentication or valid signed URL required.' });
    }

    const parsed = parseOwnCloudinaryUrl(doc.secureUrl);
    const upstream = await fetchCloudinaryAsset({
      resourceType: doc.resourceType || parsed?.resourceType || 'raw',
      publicId: doc.publicId || parsed?.publicId,
      format: parsed?.format || '',
      deliveryType: doc.deliveryType || parsed?.deliveryType || 'upload',
    });
    if (!upstream.ok) {
      return res.status(upstream.status === 404 ? 404 : 502).json({
        success: false,
        message: 'Could not retrieve document from storage.',
      });
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    return sendBinaryDocument(res, buf, {
      rawName: doc.originalName,
      publicId: doc.publicId,
      format: parsed?.format || '',
      sniffed: sniffMime(buf),
      upstreamContentType: upstream.headers.get('content-type'),
      asDownload: download,
    });
  } catch (error) {
    console.error('Expense streamSignedDocument error:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to open document.' });
  }
};

/**
 * GET /api/expense/uploads/documents/:id/download — Authenticated attachment download.
 */
exports.downloadDocument = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    const doc = await ExpenseDocument.findOne({ _id: req.params.id, status: 'ACTIVE' }).lean();
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    if (!(await canAccessDocument(req, doc))) {
      return res.status(403).json({ success: false, message: 'You do not have permission to download this document.' });
    }
    const parsed = parseOwnCloudinaryUrl(doc.secureUrl);
    const upstream = await fetchCloudinaryAsset({
      resourceType: doc.resourceType || parsed?.resourceType || 'raw',
      publicId: doc.publicId || parsed?.publicId,
      format: parsed?.format || '',
      deliveryType: doc.deliveryType || parsed?.deliveryType || 'upload',
    });
    if (!upstream.ok) {
      return res.status(upstream.status === 404 ? 404 : 502).json({
        success: false,
        message: 'Could not download document from storage.',
      });
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    return sendBinaryDocument(res, buf, {
      rawName: doc.originalName,
      publicId: doc.publicId,
      format: parsed?.format || '',
      sniffed: sniffMime(buf),
      upstreamContentType: upstream.headers.get('content-type'),
      asDownload: true,
    });
  } catch (error) {
    console.error('Expense downloadDocument error:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to download document.' });
  }
};

/**
 * DELETE /api/expense/uploads/documents/:id
 * Deletes from Cloudinary FIRST; MongoDB record is ONLY marked DELETED after Cloudinary confirms removal.
 * If Cloudinary deletion fails, MongoDB reverts to ACTIVE and returns 502 so both stay consistent.
 */
exports.deleteDocument = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }
    const doc = await ExpenseDocument.findOne({ _id: req.params.id, status: { $ne: 'DELETED' } });
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Document not found.' });
    }

    const perm = await canDeleteDocument(req, doc);
    if (!perm.allowed) {
      return res.status(perm.status || 403).json({ success: false, message: perm.message });
    }

    doc.status = 'DELETE_PENDING';
    await doc.save();

    try {
      await deleteFromCloudinary(doc.publicId, {
        resource_type: doc.resourceType || 'raw',
        type: doc.deliveryType || 'upload',
      });
    } catch (cloudErr) {
      // Revert MongoDB status so DB and Cloudinary NEVER go out of sync
      doc.status = 'ACTIVE';
      await doc.save().catch(() => {});
      return res.status(502).json({
        success: false,
        code: 'CLOUDINARY_DELETE_FAILED',
        message: `Could not delete document from cloud storage: ${cloudErr.message}. Database record was preserved.`,
      });
    }

    doc.status = 'DELETED';
    doc.deletedBy = req.user?._id || null;
    doc.deletedAt = new Date();
    await doc.save();

    access.audit({
      req,
      action: 'DOCUMENT_DELETED',
      claim: null,
      description: `Document deleted: ${doc.originalName}`,
      metadata: { documentId: String(doc._id), publicId: doc.publicId, relatedClaimId: doc.relatedClaimId },
    }).catch(() => {});

    return res.json({
      success: true,
      message: 'Document deleted successfully.',
      data: { documentId: String(doc._id), publicId: doc.publicId, status: 'DELETED' },
    });
  } catch (error) {
    console.error('Expense deleteDocument error:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to delete document.' });
  }
};

/**
 * GET /api/expense/uploads/view?url=<cloudinaryUrl>&name=<filename>
 * Authenticated inline proxy for legacy Cloudinary URLs (enforces RBAC against ExpenseDocument / ExpenseClaim).
 */
exports.viewProofDocument = async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim().replace(/&amp;/g, '&');
    const rawName = String(req.query.name || '').trim();
    const info = parseOwnCloudinaryUrl(rawUrl);
    if (!info) {
      return res.status(400).json({ success: false, message: 'Invalid document URL.' });
    }

    // Enforce document/claim RBAC whenever DB is connected and req.user is present
    if (mongoose.connection.readyState === 1 && req.user) {
      const matchedDoc = await ExpenseDocument.findOne({
        status: 'ACTIVE',
        $or: [{ publicId: info.publicId }, { secureUrl: rawUrl }],
      }).lean();
      if (matchedDoc) {
        if (!(await canAccessDocument(req, matchedDoc))) {
          return res.status(403).json({ success: false, message: 'You do not have permission to view this document.' });
        }
      } else if (!access.isStaff(req.user)) {
        // Legacy attachment without ExpenseDocument row: verify user can view the owning claim if one exists
        const reqCompanyId = access.resolveCompanyId(req);
        const claim = await ExpenseClaim.findOne({
          ...(reqCompanyId && reqCompanyId !== 'ALL' ? { companyId: reqCompanyId } : {}),
          $or: [
            { 'receipts.url': rawUrl },
            { 'serviceReports.url': rawUrl },
            { 'fullPayment.proofs.url': rawUrl },
            { 'disbursement.paymentProofs.url': rawUrl },
            { 'disbursement.paymentProof.url': rawUrl },
            { 'entries.receipts.url': rawUrl },
            { 'foodEntries.receipts.url': rawUrl },
          ],
        }).lean();
        if (claim && !access.canViewClaim(req, claim)) {
          return res.status(403).json({ success: false, message: 'You do not have permission to view this document.' });
        }
      }
    }

    const upstream = await fetchCloudinaryAsset(info);
    if (!upstream.ok) {
      return res.status(upstream.status === 404 ? 404 : 502).json({
        success: false,
        message: 'Could not retrieve document from storage.',
      });
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    return sendBinaryDocument(res, buf, {
      rawName,
      publicId: info.publicId,
      format: info.format,
      sniffed: sniffMime(buf),
      upstreamContentType: upstream.headers.get('content-type'),
      asDownload: req.query?.download === '1' || req.query?.download === 'true',
    });
  } catch (error) {
    console.error('Expense viewProofDocument error:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to open document.' });
  }
};

/**
 * Link uploaded ExpenseDocument records to an ExpenseClaim after save (non-fatal).
 * Enables approvers, tagged employees, and Accounts to view all PDFs attached to the claim.
 */
exports.linkDocumentsToClaim = async ({ companyId, claimId, claim }) => {
  try {
    if (mongoose.connection.readyState !== 1 || !companyId || !claimId || !claim) return;
    const allAtts = [
      ...(Array.isArray(claim.receipts) ? claim.receipts : []),
      ...(Array.isArray(claim.serviceReports) ? claim.serviceReports : []),
      ...(Array.isArray(claim.fullPayment?.proofs) ? claim.fullPayment.proofs : []),
      ...(Array.isArray(claim.entries) ? claim.entries.flatMap((e) => [
        ...(e?.receipts || []),
        ...(e?.attachments || []),
        ...(e?.serviceReports || []),
        ...(e?.numberPlatePhotos || []),
        ...(e?.startKmPhotos || []),
        ...(e?.endKmPhotos || []),
      ]) : []),
      ...(Array.isArray(claim.foodEntries) ? claim.foodEntries.flatMap((f) => [
        ...(f?.receipts || []),
        ...(f?.attachments || []),
      ]) : []),
      ...(Array.isArray(claim.employeeClaims) ? claim.employeeClaims.flatMap((ec) =>
        (Array.isArray(ec?.items) ? ec.items : []).flatMap((it) => [
          ...(it?.attachments || []),
          ...(it?.receipts || []),
          ...(it?.serviceReports || []),
          ...(it?.numberPlatePhotos || []),
          ...(it?.startKmPhotos || []),
          ...(it?.endKmPhotos || []),
        ])
      ) : []),
    ];
    const docIds = [];
    const urls = [];
    const publicIds = [];
    for (const a of allAtts) {
      if (!a) continue;
      if (a.documentId && mongoose.Types.ObjectId.isValid(String(a.documentId))) docIds.push(new mongoose.Types.ObjectId(String(a.documentId)));
      if (a.url) urls.push(String(a.url));
      if (a.publicId) publicIds.push(String(a.publicId));
    }
    const orConds = [];
    if (docIds.length) orConds.push({ _id: { $in: docIds } });
    if (publicIds.length) orConds.push({ publicId: { $in: publicIds } });
    if (urls.length) orConds.push({ secureUrl: { $in: urls } });
    if (!orConds.length) return;

    await ExpenseDocument.updateMany(
      { companyId: new mongoose.Types.ObjectId(String(companyId)), status: 'ACTIVE', $or: orConds },
      { $set: { relatedClaimId: new mongoose.Types.ObjectId(String(claimId)) } }
    );
  } catch (_) {
    // Non-fatal linking
  }
};

exports._sniffMime = sniffMime;
exports._parseOwnCloudinaryUrl = parseOwnCloudinaryUrl;
exports._signStreamToken = signStreamToken;
exports._verifyStreamToken = verifyStreamToken;
