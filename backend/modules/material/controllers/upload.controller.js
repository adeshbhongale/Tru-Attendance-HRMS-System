const multer = require('multer');
const path = require('path');
const { uploadToCloudinary } = require('../../../config/cloudinary');

const ALLOWED_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt',
]);

const ALLOWED_MIMES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv', 'text/plain', 'application/octet-stream',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if ((ext && !ALLOWED_EXTENSIONS.has(ext)) || (mime && !ALLOWED_MIMES.has(mime))) {
      return cb(new Error(`Unsupported file type: ${ext || mime}. Only images, PDF, Word, Excel, and CSV are allowed.`));
    }
    cb(null, true);
  },
});

exports.uploadMiddleware = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'Invalid file upload.' });
    }
    next();
  });
};

const isCloudinaryUrl = (url) => /^https?:\/\/res\.cloudinary\.com\//i.test(String(url || '').trim());

/**
 * Live-photo geo-tag sent by mobile ({ latitude, longitude, accuracy, address, capturedAt }).
 * Accepts an object (JSON body) or a JSON string (multipart field). Returns null when invalid.
 * Matches Expense module's exact geo-tag parser.
 */
function parseGeoTag(raw) {
  let g = raw;
  if (typeof g === 'string') {
    try { g = JSON.parse(g); } catch (_) { return null; }
  }
  if (!g || typeof g !== 'object') return null;
  const latitude = Number(g.latitude);
  const longitude = Number(g.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return null;
  }
  const capturedAt = g.capturedAt && !Number.isNaN(new Date(g.capturedAt).getTime())
    ? new Date(g.capturedAt)
    : new Date();
  const accuracy = Number.isFinite(Number(g.accuracy)) ? Math.round(Number(g.accuracy)) : null;
  const address = String(g.address || '').replace(/[%$\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  return { latitude, longitude, accuracy, address, capturedAt };
}

/**
 * Cloudinary text overlay that burns the geo-tag (lat/long, address, date-time IST) onto the photo.
 * Exact match with Expense module's geoTagOverlay.
 */
function geoTagOverlay(geo) {
  const when = geo.capturedAt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const lines = [
    `Lat ${geo.latitude.toFixed(6)}  Long ${geo.longitude.toFixed(6)}${geo.accuracy !== null ? `  (Acc ${geo.accuracy}m)` : ''}`,
  ];
  const addrLines = [];
  let cur = '';
  for (const w of (geo.address ? geo.address.split(' ') : [])) {
    if (cur && (cur.length + 1 + w.length) > 60) {
      addrLines.push(cur);
      cur = w;
    } else {
      cur = cur ? `${cur} ${w}` : w;
    }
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

exports.uploadFile = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded.' });
    }

    const folder = req.tenant?.companyId ? `mms/company/${req.tenant.companyId}` : 'mms';
    const rawExt = path.extname(req.file.originalname || '').toLowerCase();
    const mime = String(req.file.mimetype || '').toLowerCase();
    const isPdf = mime === 'application/pdf' || rawExt === '.pdf';
    const isImage = !isPdf && (mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|heic|heif)$/i.test(rawExt));
    const ext = isPdf ? '.pdf' : rawExt;
    const originalName =
      req.file.originalname || `document_${Date.now()}${ext || ''}`;
    const geoTag = isImage ? parseGeoTag(req.body?.geoTag) : null;

    const result = await uploadToCloudinary(req.file.buffer, folder, {
      ext,
      originalName,
      resource_type: isPdf ? 'raw' : 'auto',
      forceCloudinary: true,
      strictCloudinary: true,
      ...(geoTag ? { extraTransformations: geoTagOverlay(geoTag) } : {}),
    });

    if (!result || !isCloudinaryUrl(result.secure_url)) {
      return res.status(502).json({
        success: false,
        message: 'Cloudinary upload did not return a valid Cloudinary URL.',
      });
    }

    res.json({
      success: true,
      message: 'File uploaded to Cloudinary.',
      url: result.secure_url,
      publicId: result.public_id,
      storage: 'cloudinary',
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ success: false, message: error.message || 'Cloudinary upload failed.' });
  }
};

exports.uploadBase64 = async (req, res) => {
  try {
    const { image, name, type, geoTag: rawGeoTag } = req.body || {};
    if (!image) {
      return res.status(400).json({ success: false, message: 'No file data provided.' });
    }

    const rawStr = String(image).trim();
    const dataPrefixMatch = rawStr.match(/^data:([^;]+);base64,/i);
    const detectedMime = String(type || (dataPrefixMatch && dataPrefixMatch[1]) || '').toLowerCase();
    const rawName = String(name || '').trim();
    const nameExt = path.extname(rawName).toLowerCase();

    // Strip data URI prefix and validate decoded size (<= 15MB)
    const base64Data = rawStr.replace(/^data:[^;]+;base64,/i, '');
    const buffer = Buffer.from(base64Data, 'base64');
    if (!buffer.length || buffer.length > 15 * 1024 * 1024) {
      return res.status(400).json({ success: false, message: 'Invalid or oversized file (max 15MB).' });
    }

    // Sniff PDF magic bytes (%PDF-) so PDFs uploaded without .pdf extension or mime are never corrupted as images
    const hasPdfMagic = buffer.length >= 5 && buffer.slice(0, 5).toString('ascii') === '%PDF-';
    const isPdf = hasPdfMagic || detectedMime === 'application/pdf' || nameExt === '.pdf';
    const isRawDoc = isPdf || ['.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt', '.ppt', '.pptx'].includes(nameExt) || (detectedMime.startsWith('application/') && !detectedMime.includes('octet-stream'));

    const folder = req.tenant?.companyId ? `mms/company/${req.tenant.companyId}` : 'mms';
    const ext = isPdf ? '.pdf' : (nameExt || '.jpg');
    const originalName = rawName || `document_${Date.now()}${ext}`;
    const geoTag = isRawDoc ? null : parseGeoTag(rawGeoTag);

    const result = await uploadToCloudinary(buffer, folder, {
      ext,
      originalName,
      resource_type: isRawDoc ? 'raw' : 'image',
      forceCloudinary: true,
      strictCloudinary: true,
      ...(geoTag ? { extraTransformations: geoTagOverlay(geoTag) } : {}),
    });

    if (!result || !isCloudinaryUrl(result.secure_url)) {
      return res.status(502).json({
        success: false,
        message: 'Cloudinary upload did not return a valid Cloudinary URL.',
      });
    }

    res.json({
      success: true,
      message: isPdf ? 'PDF uploaded to Cloudinary.' : 'Image uploaded to Cloudinary.',
      url: result.secure_url,
      publicId: result.public_id,
      storage: 'cloudinary',
    });
  } catch (error) {
    console.error('Base64 Upload error:', error);
    res.status(500).json({ success: false, message: error.message || 'Cloudinary upload failed.' });
  }
};
