const mongoose = require('mongoose');
const xml2js = require('xml2js');
const TallyVoucherQueue = require('../models/TallyVoucherQueue');
const {
  resolveTallyContext,
  fetchTallyOpenCompanies,
  cleanTallyXml,
  postTallyXml,
  getTallyDateWindow,
  fetchTallyDayBookVoucher,
} = require('./tallyConfig.service');

const PENDING_SYNC_VOUCHER_MARKER = 'PENDING-SYNC';
const STALE_SYNCING_MS = 5 * 60 * 1000;
const DEFAULT_SYNC_INTERVAL_MS = Number(process.env.TALLY_SYNC_INTERVAL_MS) || 30000;

let syncTimer = null;
let isSyncRunning = false;

/**
 * Extract normalized dependency tokens (barcodes + transaction IDs) from a queued voucher or payload
 * so vouchers touching the SAME barcode/transaction are strictly ordered (FIFO) without blocking unrelated ones.
 */
const extractDependencyTokens = (docOrMeta = {}) => {
  const tokens = new Set();
  const p = docOrMeta?.payload || docOrMeta || {};

  if (docOrMeta?.relatedTransactionId) {
    tokens.add(`txn:${String(docOrMeta.relatedTransactionId).trim()}`);
  }
  const narration = String(p?.narrationId || '').trim();
  if (narration && !/^dc internal$/i.test(narration)) {
    tokens.add(`nar:${narration.toUpperCase()}`);
  }

  const addBarcode = (raw) => {
    if (!raw) return;
    const val = typeof raw === 'string' ? raw : (raw.barcode || raw.code || '');
    const clean = String(val || '').trim().toUpperCase();
    if (clean) tokens.add(`bc:${clean}`);
  };

  addBarcode(p.barcodeStr);
  addBarcode(p.oldBarcode);
  addBarcode(p.newBarcode);
  addBarcode(p.parentBarcode);
  addBarcode(p.childBarcode);
  if (Array.isArray(p.childBarcodes)) p.childBarcodes.forEach(addBarcode);
  if (Array.isArray(p.materials)) {
    for (const m of p.materials) {
      if (Array.isArray(m?.barcodes)) m.barcodes.forEach(addBarcode);
    }
  }
  return tokens;
};

const hasTokenOverlap = (setA, setB) => {
  if (!setA || !setB || setA.size === 0 || setB.size === 0) return false;
  for (const t of setA) {
    if (setB.has(t)) return true;
  }
  return false;
};

const mergeTokensInto = (targetSet, sourceSet) => {
  if (!targetSet || !sourceSet) return;
  for (const t of sourceSet) targetSet.add(t);
};

/**
 * Determine whether an error means Tally Prime is closed, offline, unreachable,
 * or the configured Tally company is not currently open (vs. a genuine Tally XML
 * data/validation rejection such as LINEERROR / ERRORS > 0 / CREATED: 0).
 */
const isTallyOfflineError = (errOrMessage) => {
  if (!errOrMessage) return false;

  const code = String(
    errOrMessage?.code || errOrMessage?.cause?.code || ''
  ).toUpperCase();
  const status = Number(errOrMessage?.response?.status || errOrMessage?.status || 0);
  const msg = String(
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage?.message || errOrMessage?.error || ''
  );

  const networkCodes = new Set([
    'ECONNREFUSED',
    'ECONNABORTED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ECONNRESET',
    'EPIPE',
    'EAI_AGAIN',
    'ERR_NETWORK',
    'ERR_CANCELED',
    'ABORT_ERR',
    'TALLY_AGENT_OFFLINE',
    'TALLY_BRIDGE_ERROR',
  ]);
  if (networkCodes.has(code)) return true;
  if (status === 404 || status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 526) || status === 530) return true;

  if (
    /ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ECONNRESET|ERR_CANCELED|socket hang up|network error|status code (404|50[234]|52[0-6]|530)|timed out|timeout of \d+ms|canceled|aborted|offline|unreachable|Unable to reach Tally|Cannot connect to Tally|Tally Bridge Agent|SVCurrentCompany|Could not find Company|is not open in Tally Prime|No Tally company is configured|Unexpected Tally Prime response|Non-whitespace before first tag|cloudflare|ngrok|tunnel/i.test(
      msg
    )
  ) {
    return true;
  }

  return false;
};

/**
 * Determine whether an error represents an unknown transaction outcome
 * (timeout or mid-flight network drop) where Tally MAY have already created the voucher.
 * Never blindly repeat voucher creation after these errors without reconciling Tally first.
 */
const isTallyTimeoutError = (errOrMessage) => {
  if (!errOrMessage) return false;
  const code = String(errOrMessage?.code || errOrMessage?.cause?.code || '').toUpperCase();
  const msg = String(
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage?.message || errOrMessage?.error || ''
  );
  if (['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EPIPE', 'ERR_CANCELED', 'ABORT_ERR'].includes(code)) return true;
  return /ETIMEDOUT|ECONNABORTED|ECONNRESET|ERR_CANCELED|socket hang up|timed out|timeout of \d+ms|canceled|aborted/i.test(msg);
};

/**
 * Safe reconciliation lookup before replaying a timeout-queued voucher:
 * uses Tally's fast single-day Day Book report (~1s; never scans all company vouchers!).
 */
const reconcileExistingVoucherInTally = async (queueDoc) => {
  try {
    const p = queueDoc.payload || {};
    const compId = queueDoc.companyId || p.companyId || null;
    const searchToken = String(
      p.narrationId || p.barcodeStr || p.parentBarcode || p.oldBarcode || p.documentNumber || ''
    ).trim();
    if (!searchToken) return { found: false };

    const ctx = await resolveTallyContext(compId, { requireCompany: false });
    if (!ctx.tallyUrl || !ctx.companyName) return { found: false };

    const vDate = p.voucherDate ? new Date(p.voucherDate) : new Date();
    const dateStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(isNaN(vDate.getTime()) ? new Date() : vDate).replace(/-/g, '');

    const matched = await fetchTallyDayBookVoucher({
      tallyUrl: ctx.tallyUrl,
      companyName: ctx.companyName,
      companyId: compId,
      dateStr,
      narrationMatch: searchToken,
      timeoutMs: 8000,
    });
    if (matched && matched.voucherNumber) {
      return {
        found: true,
        voucherNumber: String(matched.voucherNumber).trim(),
        voucherDate: new Date(),
      };
    }
    return { found: false };
  } catch (_) {
    return { found: false };
  }
};

/**
 * Normalize return values from any Tally voucher controller into a standard shape.
 */
const normalizeTallyResult = (rawResult) => {
  if (!rawResult) {
    return { ok: false, error: 'Tally returned no voucher confirmation.' };
  }
  if (typeof rawResult === 'string') {
    const trimmed = rawResult.trim();
    return trimmed
      ? { ok: true, voucherNumber: trimmed, voucherDate: new Date(), tallyNewBarcode: null, rawResult }
      : { ok: false, error: 'Tally returned an empty voucher number.' };
  }
  if (typeof rawResult === 'object') {
    if (rawResult.success === false) {
      return {
        ok: false,
        error: rawResult.error || rawResult.message || 'Tally voucher creation failed.',
      };
    }
    const vNum = rawResult.voucherNumber || rawResult.vNum || rawResult.confirmedVoucherNumber || '';
    if (!vNum) {
      return {
        ok: false,
        error: rawResult.error || rawResult.message || 'Tally returned no voucher confirmation.',
      };
    }
    return {
      ok: true,
      voucherNumber: String(vNum).trim(),
      voucherDate: rawResult.voucherDate || new Date(),
      tallyNewBarcode: rawResult.tallyNewBarcode || null,
      rawResult,
    };
  }
  return { ok: false, error: 'Unexpected Tally voucher response.' };
};

/**
 * Save (or reuse existing idempotent) voucher entry in MongoDB as "Pending Sync".
 */
const enqueuePendingVoucher = async ({
  companyId = null,
  idempotencyKey,
  voucherType,
  flowLabel = 'Material Voucher',
  payload,
  sourceModel = 'Manual',
  sourceId = null,
  sourceIds = [],
  relatedTransactionId = null,
  queuedBy = null,
  reason = '',
  needsReconciliation = false,
}) => {
  const key = String(idempotencyKey || `${voucherType}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`);

  const existing = await TallyVoucherQueue.findOne({ idempotencyKey: key });
  if (existing) {
    if (existing.status === 'Synced' && existing.tallyVoucherNumber) {
      return {
        alreadySynced: true,
        queueDoc: existing,
      };
    }
    // Refresh payload/error while keeping Pending Sync state
    existing.payload = payload;
    existing.lastError = String(reason || existing.lastError || '');
    if (needsReconciliation) {
      existing.needsReconciliation = true;
    }
    if (existing.status === 'Failed') {
      existing.status = 'Pending Sync';
      existing.nextRetryAt = new Date();
    }
    await existing.save();
    return { alreadySynced: false, queueDoc: existing };
  }

  const queueDoc = await TallyVoucherQueue.create({
    companyId: companyId || undefined,
    idempotencyKey: key,
    voucherType,
    flowLabel,
    payload,
    sourceModel,
    sourceId: sourceId || null,
    sourceIds: Array.isArray(sourceIds) ? sourceIds : [],
    relatedTransactionId: relatedTransactionId || null,
    status: 'Pending Sync',
    attempts: 0,
    lastError: String(reason || 'Tally Prime is closed or offline. Queued as Pending Sync.'),
    nextRetryAt: new Date(),
    needsReconciliation: Boolean(needsReconciliation),
    queuedBy: queuedBy || null,
  });

  return { alreadySynced: false, queueDoc };
};

/**
 * Try posting a voucher directly to Tally (online mode).
 * If Tally is closed / offline / company not open, automatically save it in MongoDB
 * as "Pending Sync" so approval completes cleanly and the background worker auto-pushes it
 * once Tally is opened.
 * If Tally IS online and rejects the voucher with a data/validation error (e.g., LINEERROR),
 * returns { ok: false, pendingSync: false, error } so the caller rejects with 400.
 */
const executeOrQueueVoucher = async ({
  companyId = null,
  idempotencyKey,
  voucherType,
  flowLabel = 'Material Voucher',
  payload,
  sourceModel = 'Manual',
  sourceId = null,
  sourceIds = [],
  relatedTransactionId = null,
  queuedBy = null,
  executeFn,
}) => {
  // Drain-Before-Live Guard: never let a new live approval jump ahead of an older unsynced voucher
  // for the SAME barcode/transaction. Flush older prerequisites first; if still unsynced, queue behind them.
  try {
    const liveTokens = extractDependencyTokens({ payload, relatedTransactionId });
    if (liveTokens.size > 0 && mongoose.connection?.readyState === 1) {
      const olderQuery = {
        status: { $in: ['Pending Sync', 'Syncing', 'Failed'] },
        ...(companyId ? { companyId } : {}),
        ...(idempotencyKey ? { idempotencyKey: { $ne: String(idempotencyKey) } } : {}),
      };
      const olderUnsynced = await TallyVoucherQueue.find(olderQuery)
        .select('_id status payload relatedTransactionId createdAt')
        .sort({ createdAt: 1 })
        .limit(100)
        .lean();

      const dependentOlder = olderUnsynced.filter((q) =>
        hasTokenOverlap(extractDependencyTokens(q), liveTokens)
      );

      if (dependentOlder.length > 0) {
        const prereqIds = new Set(
          dependentOlder.filter((q) => q.status === 'Pending Sync').map((q) => String(q._id))
        );
        if (prereqIds.size > 0) {
          await syncPendingVouchers({ companyId, force: true, targetIds: prereqIds }).catch(() => {});
        }

        const stillBlockedCount = await TallyVoucherQueue.countDocuments({
          _id: { $in: dependentOlder.map((q) => q._id) },
          status: { $in: ['Pending Sync', 'Syncing', 'Failed'] },
        });

        if (stillBlockedCount > 0) {
          const waitReason = 'Queued behind an earlier Pending Sync Tally voucher for the same material/transaction.';
          const { alreadySynced, queueDoc } = await enqueuePendingVoucher({
            companyId,
            idempotencyKey,
            voucherType,
            flowLabel,
            payload,
            sourceModel,
            sourceId,
            sourceIds,
            relatedTransactionId,
            queuedBy,
            reason: waitReason,
            needsReconciliation: false,
          });
          if (alreadySynced) {
            return {
              ok: true,
              status: 'posted',
              pendingSync: false,
              voucherNumber: queueDoc.tallyVoucherNumber,
              voucherDate: queueDoc.syncedAt || new Date(),
              tallyNewBarcode: queueDoc.tallyGeneratedBarcode || null,
              queueId: queueDoc._id,
            };
          }
          console.warn(`[Tally Offline Queue] Deferred ${flowLabel} (${idempotencyKey}) behind ${stillBlockedCount} earlier pending voucher(s).`);
          return {
            ok: true,
            status: 'pending_sync',
            pendingSync: true,
            voucherNumber: PENDING_SYNC_VOUCHER_MARKER,
            voucherDate: new Date(),
            tallyNewBarcode: null,
            queueId: queueDoc._id,
            reason: waitReason,
          };
        }
      }
    }
  } catch (guardErr) {
    console.warn('[Tally Offline Queue] Drain-before-live guard check warning:', guardErr.message);
  }

  try {
    const rawResult = await executeFn();
    const norm = normalizeTallyResult(rawResult);
    if (norm.ok) {
      return {
        ok: true,
        status: 'posted',
        pendingSync: false,
        voucherNumber: norm.voucherNumber,
        voucherDate: norm.voucherDate,
        tallyNewBarcode: norm.tallyNewBarcode,
        rawResult: norm.rawResult,
      };
    }

    if (isTallyOfflineError(norm.error)) {
      const { alreadySynced, queueDoc } = await enqueuePendingVoucher({
        companyId,
        idempotencyKey,
        voucherType,
        flowLabel,
        payload,
        sourceModel,
        sourceId,
        sourceIds,
        relatedTransactionId,
        queuedBy,
        reason: norm.error,
        needsReconciliation: isTallyTimeoutError(norm.error),
      });

      if (alreadySynced) {
        return {
          ok: true,
          status: 'posted',
          pendingSync: false,
          voucherNumber: queueDoc.tallyVoucherNumber,
          voucherDate: queueDoc.syncedAt || new Date(),
          tallyNewBarcode: queueDoc.tallyGeneratedBarcode || null,
          queueId: queueDoc._id,
        };
      }

      console.warn(`[Tally Offline Queue] Queued ${flowLabel} (${idempotencyKey}) as Pending Sync: ${norm.error}`);
      return {
        ok: true,
        status: 'pending_sync',
        pendingSync: true,
        voucherNumber: PENDING_SYNC_VOUCHER_MARKER,
        voucherDate: new Date(),
        tallyNewBarcode: null,
        queueId: queueDoc._id,
        reason: norm.error,
      };
    }

    return {
      ok: false,
      status: 'failed',
      pendingSync: false,
      error: norm.error,
    };
  } catch (err) {
    const errMsg = err?.message || 'Tally voucher creation failed.';
    if (isTallyOfflineError(err)) {
      const { alreadySynced, queueDoc } = await enqueuePendingVoucher({
        companyId,
        idempotencyKey,
        voucherType,
        flowLabel,
        payload,
        sourceModel,
        sourceId,
        sourceIds,
        relatedTransactionId,
        queuedBy,
        reason: errMsg,
        needsReconciliation: isTallyTimeoutError(err),
      });

      if (alreadySynced) {
        return {
          ok: true,
          status: 'posted',
          pendingSync: false,
          voucherNumber: queueDoc.tallyVoucherNumber,
          voucherDate: queueDoc.syncedAt || new Date(),
          tallyNewBarcode: queueDoc.tallyGeneratedBarcode || null,
          queueId: queueDoc._id,
        };
      }

      console.warn(`[Tally Offline Queue] Queued ${flowLabel} (${idempotencyKey}) as Pending Sync: ${errMsg}`);
      return {
        ok: true,
        status: 'pending_sync',
        pendingSync: true,
        voucherNumber: PENDING_SYNC_VOUCHER_MARKER,
        voucherDate: new Date(),
        tallyNewBarcode: null,
        queueId: queueDoc._id,
        reason: errMsg,
      };
    }

    return {
      ok: false,
      status: 'failed',
      pendingSync: false,
      error: errMsg,
    };
  }
};

/**
 * Patch payload fields on an unsynced Pending Sync queue entry (e.g., Phase-2 scanned barcode).
 */
const updatePendingQueuePayload = async (idempotencyKey, payloadPatch = {}) => {
  if (!idempotencyKey || !payloadPatch || Object.keys(payloadPatch).length === 0) return null;
  const setObj = {};
  for (const [k, v] of Object.entries(payloadPatch)) {
    setObj[`payload.${k}`] = v;
  }
  return TallyVoucherQueue.findOneAndUpdate(
    { idempotencyKey, status: { $in: ['Pending Sync', 'Failed'] } },
    { $set: setObj },
    { new: true }
  );
};

/**
 * Backfill the confirmed Tally voucher number & 'posted' state back onto the source MongoDB record(s).
 */
const backfillSourceRecord = async (queueDoc, { voucherNumber, voucherDate, tallyNewBarcode }) => {
  const { sourceModel, sourceId, sourceIds = [], relatedTransactionId } = queueDoc;
  const ids = Array.isArray(sourceIds) && sourceIds.length > 0
    ? sourceIds
    : (sourceId ? [sourceId] : []);

  try {
    if (sourceModel === 'StoreTask' && sourceId) {
      const StoreTask = require('../models/StoreTask');
      await StoreTask.updateOne(
        { _id: sourceId },
        {
          $set: {
            tallyVoucherNumber: voucherNumber,
            tallyOperationState: 'posted',
            tallyLastError: '',
          },
        }
      );
      if (relatedTransactionId) {
        const Transaction = require('../models/Transaction');
        await Transaction.updateOne(
          { _id: relatedTransactionId },
          { $set: { tallyVoucherNumber: voucherNumber, tallyStatus: 'synced' } }
        );
      }
      if (Array.isArray(sourceIds) && sourceIds.length > 0) {
        const Return = require('../models/Return');
        await Return.updateMany(
          { _id: { $in: sourceIds } },
          { $set: { tallyVoucherNumber: voucherNumber, tallyOperationState: 'posted' } }
        );
      }
    } else if (sourceModel === 'Transfer' && sourceId) {
      const Transfer = require('../models/Transfer');
      await Transfer.updateOne(
        { _id: sourceId },
        { $set: { tallyVoucherNumber: voucherNumber, tallyOperationState: 'posted' } }
      );
    } else if (sourceModel === 'Return' && ids.length > 0) {
      const Return = require('../models/Return');
      await Return.updateMany(
        { _id: { $in: ids } },
        { $set: { tallyVoucherNumber: voucherNumber, tallyOperationState: 'posted' } }
      );
      const StoreTask = require('../models/StoreTask');
      await StoreTask.updateMany(
        { $or: [{ returnId: { $in: ids } }, { returnIds: { $in: ids } }] },
        { $set: { tallyVoucherNumber: voucherNumber, tallyOperationState: 'posted', tallyLastError: '' } }
      );
    } else if (sourceModel === 'SplitRequest' && sourceId) {
      const SplitRequest = require('../models/SplitRequest');
      await SplitRequest.updateOne(
        { _id: sourceId },
        {
          $set: {
            tallyVoucherNumber: voucherNumber,
            tallyVoucherDate: voucherDate || new Date(),
            tallyOperationState: 'posted',
          },
        }
      );
    } else if (sourceModel === 'ExchangeRequest' && sourceId) {
      const ExchangeRequest = require('../models/ExchangeRequest');
      const updateFields = {
        tallyVoucherNumber: voucherNumber,
        tallyVoucherDate: voucherDate || new Date(),
        tallyOperationState: 'posted',
      };
      if (tallyNewBarcode) {
        updateFields.tallyGeneratedBarcode = tallyNewBarcode;
      }
      await ExchangeRequest.updateOne({ _id: sourceId }, { $set: updateFields });
    } else if (sourceModel === 'MergeRequest' && sourceId) {
      const MergeRequest = require('../models/MergeRequest');
      const updateFields = {
        tallyVoucherNumber: voucherNumber,
        tallyVoucherDate: voucherDate || new Date(),
        tallyOperationState: 'posted',
      };
      if (tallyNewBarcode) {
        updateFields.tallyGeneratedBarcode = tallyNewBarcode;
      }
      await MergeRequest.updateOne({ _id: sourceId }, { $set: updateFields });
    } else if (sourceModel === 'CloseRequest' && sourceId) {
      const CloseRequest = require('../models/CloseRequest');
      await CloseRequest.updateOne(
        { _id: sourceId },
        { $set: { tallyVoucherNumber: voucherNumber, tallyOperationState: 'posted' } }
      );
    }
  } catch (err) {
    console.warn(`[Tally Offline Queue] Source backfill warning (${sourceModel} ${sourceId}):`, err.message);
  }
};

/**
 * Replay a single queued voucher against the real Tally controller.
 */
const replayQueuedVoucher = async (queueDoc) => {
  const p = queueDoc.payload || {};
  const compId = queueDoc.companyId || p.companyId || null;

  if (queueDoc.voucherType === 'GODOWN_TRANSFER') {
    const tallyController = require('../controllers/tally.controller');
    const raw = await tallyController.createTallyGodownTransfer(
      p.narrationId,
      p.flowType,
      p.sourceGodown,
      p.destinationGodown,
      p.materials,
      p.voucherDate ? new Date(p.voucherDate) : new Date(),
      compId,
      { isDispatch: Boolean(p.isDispatch) }
    );
    return normalizeTallyResult(raw);
  }

  if (queueDoc.voucherType === 'DELIVERY_NOTE') {
    const tallyDcFocController = require('../controllers/tallyDcFoc.controller');
    const raw = await tallyDcFocController.postTallyDeliveryNote(
      p.barcodeStr,
      p.customerName,
      p.documentNumber || null,
      p.voucherDate ? new Date(p.voucherDate) : new Date(),
      compId
    );
    return normalizeTallyResult(raw);
  }

  if (queueDoc.voucherType === 'BARCODE_SPLIT') {
    const tallySplitController = require('../controllers/tallySplit.controller');
    const raw = await tallySplitController.postTallyBarcodeSplit({
      ...p,
      voucherDate: p.voucherDate ? new Date(p.voucherDate) : new Date(),
      companyId: compId,
    });
    return normalizeTallyResult(raw);
  }

  if (queueDoc.voucherType === 'BARCODE_EXCHANGE') {
    const tallyExchangeController = require('../controllers/tallyExchange.controller');
    const raw = await tallyExchangeController.postTallyBarcodeExchange({
      ...p,
      voucherDate: p.voucherDate ? new Date(p.voucherDate) : new Date(),
      companyId: compId,
    });
    return normalizeTallyResult(raw);
  }

  if (queueDoc.voucherType === 'BARCODE_MERGE') {
    const tallyMergeController = require('../controllers/tallyMerge.controller');
    const raw = await tallyMergeController.postTallyBarcodeMerge({
      ...p,
      voucherDate: p.voucherDate ? new Date(p.voucherDate) : new Date(),
      companyId: compId,
    });
    return normalizeTallyResult(raw);
  }

  return { ok: false, error: `Unsupported queued voucherType: ${queueDoc.voucherType}` };
};

/**
 * Check if Tally Prime is reachable (and configured company is open) for a given ERP companyId.
 */
const checkCompanyTallyReady = async (companyId) => {
  const ctx = await resolveTallyContext(companyId || null, { skipLiveFallback: true });
  const live = await fetchTallyOpenCompanies(ctx.tallyUrl, 2500);
  if (!live.online) {
    return { ready: false, offline: true, tallyUrl: ctx.tallyUrl, reason: live.message };
  }
  if (!live.companies || live.companies.length === 0) {
    return { ready: false, offline: true, tallyUrl: ctx.tallyUrl, reason: 'No company is currently open in Tally Prime.' };
  }
  if (ctx.companyName) {
    const isOpen = live.companies.some((c) => c.toLowerCase() === ctx.companyName.toLowerCase());
    if (!isOpen) {
      return {
        ready: false,
        offline: true,
        tallyUrl: ctx.tallyUrl,
        reason: `Configured Tally company "${ctx.companyName}" is not open in Tally Prime.`,
      };
    }
  }
  return { ready: true, offline: false, tallyUrl: ctx.tallyUrl, companyName: ctx.companyName || live.companies[0] };
};

/**
 * Process Pending Sync vouchers in dependency-aware chronological FIFO order per company.
 * - Vouchers touching the SAME barcode/transaction are strictly ordered (older failure/backoff blocks dependent newer entries).
 * - Unrelated transactions/barcodes are never blocked by a single failing voucher.
 * - Optional `targetIds` (Set of string IDs) limits execution to a clicked voucher + its earlier prerequisites.
 */
const syncPendingVouchers = async ({ companyId = null, force = false, retryFailed = false, targetIds = null } = {}) => {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) {
    return { skipped: true, reason: 'DB not connected', synced: 0, stillPending: 0, failed: 0 };
  }
  if (isSyncRunning) {
    return { skipped: true, reason: 'Sync already in progress', synced: 0, stillPending: 0, failed: 0 };
  }

  isSyncRunning = true;
  const summary = {
    skipped: false,
    checked: 0,
    synced: 0,
    stillPending: 0,
    failed: 0,
    results: [],
  };

  try {
    // 1. Recover any stale 'Syncing' entries left over from a crash
    const staleCutoff = new Date(Date.now() - STALE_SYNCING_MS);
    await TallyVoucherQueue.updateMany(
      { status: 'Syncing', syncStartedAt: { $lt: staleCutoff } },
      { $set: { status: 'Pending Sync', nextRetryAt: new Date() } }
    );

    // Optionally re-queue failed entries when user explicitly triggers retryFailed
    if (retryFailed) {
      const retryFilter = { status: 'Failed' };
      if (companyId) retryFilter.companyId = companyId;
      await TallyVoucherQueue.updateMany(retryFilter, {
        $set: { status: 'Pending Sync', attempts: 0, nextRetryAt: new Date() },
      });
    }

    // Fetch ALL unsynced entries (Pending Sync + Failed) in strict chronological FIFO order
    // so dependency blocking works even when an older entry is in backoff or Failed.
    const query = {
      status: { $in: ['Pending Sync', 'Failed'] },
    };
    if (companyId) {
      query.companyId = companyId;
    }

    const unsyncedItems = await TallyVoucherQueue.find(query).sort({ createdAt: 1 }).limit(200).lean();
    if (unsyncedItems.length === 0) {
      return summary;
    }

    // Group items by companyId so we do ONE fast readiness check per company
    const groups = new Map();
    for (const item of unsyncedItems) {
      const key = item.companyId ? String(item.companyId) : '__default__';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }

    const now = new Date();
    const targetIdSet = targetIds ? new Set(Array.from(targetIds, (id) => String(id))) : null;

    for (const [compKey, items] of groups.entries()) {
      const targetCompanyId = compKey === '__default__' ? null : compKey;
      const blockedTokens = new Set();
      let readinessChecked = false;
      let companyReady = false;

      for (const item of items) {
        const itemIdStr = String(item._id);
        const itemTokens = extractDependencyTokens(item);

        // Failed older items block newer vouchers touching the same barcode/transaction
        if (item.status === 'Failed') {
          mergeTokensInto(blockedTokens, itemTokens);
          continue;
        }

        // If an earlier voucher for the same barcode/transaction is blocked (failed/backoff/deferred), block this one too
        if (hasTokenOverlap(itemTokens, blockedTokens)) {
          mergeTokensInto(blockedTokens, itemTokens);
          if (!targetIdSet || targetIdSet.has(itemIdStr)) {
            summary.stillPending += 1;
          }
          continue;
        }

        // In single-item prerequisite mode, skip unrelated items (still let them block their own dependents above if Failed)
        if (targetIdSet && !targetIdSet.has(itemIdStr)) {
          // If an unrelated earlier Pending Sync item wasn't in targetIds, mark its tokens blocked just in case
          mergeTokensInto(blockedTokens, itemTokens);
          continue;
        }

        // Respect backoff window on automatic ticks (force=false), while blocking dependent newer vouchers from skipping ahead
        if (!force && item.nextRetryAt && new Date(item.nextRetryAt) > now) {
          mergeTokensInto(blockedTokens, itemTokens);
          summary.stillPending += 1;
          continue;
        }

        // Lazy company readiness check (only once per company when at least one item is eligible to sync)
        if (!readinessChecked) {
          readinessChecked = true;
          const readiness = await checkCompanyTallyReady(targetCompanyId);
          companyReady = Boolean(readiness.ready);
        }
        if (!companyReady) {
          mergeTokensInto(blockedTokens, itemTokens);
          summary.stillPending += 1;
          continue;
        }

        // Atomic claim to prevent concurrent double-posting
        const claimed = await TallyVoucherQueue.findOneAndUpdate(
          { _id: item._id, status: 'Pending Sync' },
          { $set: { status: 'Syncing', syncStartedAt: new Date() } },
          { new: true }
        );
        if (!claimed) continue;

        summary.checked += 1;

        try {
          // Safe Timeout Reconciliation: NEVER blindly repeat voucher creation after timeout!
          let replayRes = null;
          if (claimed.needsReconciliation) {
            const rec = await reconcileExistingVoucherInTally(claimed);
            if (rec.found && rec.voucherNumber) {
              replayRes = {
                ok: true,
                voucherNumber: rec.voucherNumber,
                voucherDate: rec.voucherDate || new Date(),
                tallyNewBarcode: null,
              };
              claimed.needsReconciliation = false;
              claimed.reconciledAt = new Date();
              claimed.reconciledNote = `Reconciled existing Tally voucher ${rec.voucherNumber} without duplicate creation.`;
            }
          }
          if (!replayRes) {
            replayRes = await replayQueuedVoucher(claimed);
          }
          if (replayRes.ok && replayRes.voucherNumber) {
            claimed.status = 'Synced';
            claimed.tallyVoucherNumber = replayRes.voucherNumber;
            claimed.tallyGeneratedBarcode = replayRes.tallyNewBarcode || '';
            claimed.syncedAt = new Date();
            claimed.lastError = '';
            await claimed.save();

            await backfillSourceRecord(claimed, {
              voucherNumber: replayRes.voucherNumber,
              voucherDate: replayRes.voucherDate,
              tallyNewBarcode: replayRes.tallyNewBarcode,
            });

            summary.synced += 1;
            summary.results.push({
              queueId: claimed._id,
              idempotencyKey: claimed.idempotencyKey,
              flowLabel: claimed.flowLabel,
              status: 'Synced',
              tallyVoucherNumber: replayRes.voucherNumber,
            });
            console.log(
              `[Tally Offline Queue] Auto-synced ${claimed.flowLabel} (${claimed.idempotencyKey}) -> Voucher: ${replayRes.voucherNumber}`
            );
          } else {
            const errMsg = replayRes.error || 'Tally voucher replay failed.';
            mergeTokensInto(blockedTokens, itemTokens);
            if (isTallyOfflineError(errMsg)) {
              claimed.status = 'Pending Sync';
              claimed.lastError = errMsg;
              claimed.nextRetryAt = new Date(Date.now() + 15000);
              await claimed.save();
              summary.stillPending += 1;
              // Tally went offline mid-batch; stop processing this company until next tick
              break;
            }

            const nextAttempts = (claimed.attempts || 0) + 1;
            const exhausted = nextAttempts >= (claimed.maxAttempts || 20);
            claimed.attempts = nextAttempts;
            claimed.lastError = errMsg;
            claimed.status = exhausted ? 'Failed' : 'Pending Sync';
            const backoffMs = Math.min(30 * 60 * 1000, 15000 * Math.pow(2, Math.min(nextAttempts - 1, 6)));
            claimed.nextRetryAt = new Date(Date.now() + backoffMs);
            await claimed.save();

            if (exhausted) summary.failed += 1;
            else summary.stillPending += 1;

            summary.results.push({
              queueId: claimed._id,
              idempotencyKey: claimed.idempotencyKey,
              flowLabel: claimed.flowLabel,
              status: claimed.status,
              error: errMsg,
            });
          }
        } catch (err) {
          const errMsg = err?.message || 'Unexpected error during Tally voucher replay.';
          mergeTokensInto(blockedTokens, itemTokens);
          if (isTallyOfflineError(err)) {
            claimed.status = 'Pending Sync';
            claimed.lastError = errMsg;
            claimed.nextRetryAt = new Date(Date.now() + 15000);
            await claimed.save();
            summary.stillPending += 1;
            break;
          }

          const nextAttempts = (claimed.attempts || 0) + 1;
          const exhausted = nextAttempts >= (claimed.maxAttempts || 20);
          claimed.attempts = nextAttempts;
          claimed.lastError = errMsg;
          claimed.status = exhausted ? 'Failed' : 'Pending Sync';
          const backoffMs = Math.min(30 * 60 * 1000, 15000 * Math.pow(2, Math.min(nextAttempts - 1, 6)));
          claimed.nextRetryAt = new Date(Date.now() + backoffMs);
          await claimed.save();

          if (exhausted) summary.failed += 1;
          else summary.stillPending += 1;

          summary.results.push({
            queueId: claimed._id,
            idempotencyKey: claimed.idempotencyKey,
            flowLabel: claimed.flowLabel,
            status: claimed.status,
            error: errMsg,
          });
        }
      }
    }

    return summary;
  } finally {
    isSyncRunning = false;
  }
};

/**
 * Retry a single queued/failed voucher immediately using Prerequisite-First Single Sync:
 * finds any older unsynced vouchers for the same barcode/transaction, syncs those prerequisites
 * strictly oldest-first, then syncs the clicked voucher — without flushing unrelated queued entries.
 */
const retryQueueItem = async (queueId, companyId = null) => {
  if (!queueId || !mongoose.Types.ObjectId.isValid(String(queueId))) {
    return { found: false, message: 'Invalid queued voucher ID.' };
  }
  const filter = { _id: queueId };
  if (companyId) filter.companyId = companyId;

  const doc = await TallyVoucherQueue.findOne(filter);
  if (!doc) {
    return { found: false, message: 'Queued voucher not found.' };
  }
  if (doc.status === 'Synced') {
    return { found: true, alreadySynced: true, data: doc };
  }

  doc.status = 'Pending Sync';
  doc.nextRetryAt = new Date();
  await doc.save();

  // Collect transitive earlier unsynced prerequisites sharing any barcode or transaction with this item
  const targetCompId = doc.companyId || companyId || null;
  const neededTokens = extractDependencyTokens(doc);
  const targetIds = new Set([String(doc._id)]);
  const failedPrereqIds = [];

  if (neededTokens.size > 0) {
    const earlierDocs = await TallyVoucherQueue.find({
      ...(targetCompId ? { companyId: targetCompId } : {}),
      status: { $in: ['Pending Sync', 'Failed'] },
      createdAt: { $lte: doc.createdAt },
      _id: { $ne: doc._id },
    })
      .select('_id status payload relatedTransactionId createdAt')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    for (const prev of earlierDocs) {
      const prevTokens = extractDependencyTokens(prev);
      if (hasTokenOverlap(prevTokens, neededTokens)) {
        targetIds.add(String(prev._id));
        mergeTokensInto(neededTokens, prevTokens);
        if (prev.status === 'Failed') {
          failedPrereqIds.push(prev._id);
        }
      }
    }

    // Re-open any Failed prerequisite in this chain so the user's explicit retry can attempt them in order
    if (failedPrereqIds.length > 0) {
      await TallyVoucherQueue.updateMany(
        { _id: { $in: failedPrereqIds } },
        { $set: { status: 'Pending Sync', nextRetryAt: new Date() } }
      );
    }
  }

  const syncRes = await syncPendingVouchers({
    companyId: targetCompId,
    force: true,
    targetIds,
  });
  const refreshed = await TallyVoucherQueue.findById(doc._id).lean();
  return {
    found: true,
    data: refreshed,
    syncSummary: syncRes,
    prerequisitesCount: Math.max(0, targetIds.size - 1),
  };
};

/**
 * Start periodic background auto-sync worker.
 */
const startTallyVoucherSyncWorker = (intervalMs = DEFAULT_SYNC_INTERVAL_MS) => {
  if (process.env.NODE_ENV === 'test') return null;
  if (syncTimer) return syncTimer;

  const safeInterval = Math.max(5000, Number(intervalMs) || DEFAULT_SYNC_INTERVAL_MS);
  syncTimer = setInterval(() => {
    syncPendingVouchers().catch((err) => {
      console.warn('[Tally Offline Queue] Background sync tick warning:', err.message);
    });
  }, safeInterval);

  if (typeof syncTimer.unref === 'function') {
    syncTimer.unref();
  }

  // Trigger an initial check shortly after startup
  setTimeout(() => {
    syncPendingVouchers().catch(() => {});
  }, 5000).unref?.();

  console.log(`[Tally Offline Queue] Auto-sync worker started (interval: ${safeInterval / 1000}s).`);
  return syncTimer;
};

const stopTallyVoucherSyncWorker = () => {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
};

const getVoucherTypeDisplayLabel = (voucherType, payload = {}, flowLabel = '') => {
  const vt = String(voucherType || '').toUpperCase().trim();
  const flowType = String(payload?.flowType || '').toLowerCase().trim();
  const narration = String(payload?.narrationId || '').trim();
  const labelLower = String(flowLabel || '').toLowerCase();
  if (vt === 'GODOWN_TRANSFER') {
    if (narration === 'DC Internal' || labelLower.includes('dc internal')) return 'Stock Journal / Godown Transfer (DC Internal)';
    if (flowType === 'dispatch' || labelLower.includes('dispatch')) return 'Stock Journal / Godown Transfer (Dispatch)';
    if (flowType === 'return' || labelLower.includes('return')) return 'Stock Journal / Godown Transfer (Return)';
    if (flowType === 'transfer' || labelLower.includes('transfer')) return 'Stock Journal / Godown Transfer (Transfer)';
    return 'Stock Journal / Godown Transfer';
  }
  if (vt === 'DELIVERY_NOTE') return 'Delivery Note (DC FOC)';
  if (vt === 'BARCODE_SPLIT') return 'Autofill Stock Journal (Barcode Split)';
  if (vt === 'BARCODE_EXCHANGE') return 'Autofill Stock Journal (Barcode Exchange)';
  if (vt === 'BARCODE_MERGE') return 'Autofill Stock Journal (Barcode Merge)';
  return vt ? vt.replace(/_/g, ' ') : 'Tally Voucher';
};

/**
 * Fetch unsynced (Pending Sync / Syncing / Failed) Tally voucher queue entries linked to
 * a specific Transaction and/or Barcode(s). Returns [] when all vouchers were created online or already synced.
 */
const getPendingVouchersForRecord = async ({
  companyId = null,
  transactionObjectId = null,
  transactionIdStr = '',
  barcodeList = [],
  sourceIds = [],
  matchTransactionDispatchOnly = false,
} = {}) => {
  try {
    const cleanBarcodes = [...new Set((barcodeList || []).map((b) => String(b || '').trim()).filter(Boolean))];
    const cleanSourceIds = [...new Set((sourceIds || []).filter((id) => id && mongoose.isValidObjectId(id)).map((id) => String(id)))]
      .map((id) => new mongoose.Types.ObjectId(id));
    const orClauses = [];

    if (cleanSourceIds.length > 0) {
      orClauses.push({ sourceId: { $in: cleanSourceIds } });
      orClauses.push({ sourceIds: { $in: cleanSourceIds } });
    }
    if (transactionObjectId && mongoose.isValidObjectId(transactionObjectId)) {
      const txnObjId = new mongoose.Types.ObjectId(String(transactionObjectId));
      if (matchTransactionDispatchOnly) {
        orClauses.push({ relatedTransactionId: txnObjId, sourceModel: 'StoreTask', 'payload.flowType': { $in: ['dispatch', 'transfer'] } });
      } else {
        orClauses.push({ relatedTransactionId: txnObjId });
      }
    }
    if (transactionIdStr) {
      const cleanTxnStr = String(transactionIdStr).trim();
      if (matchTransactionDispatchOnly) {
        orClauses.push({ 'payload.narrationId': cleanTxnStr, sourceModel: 'StoreTask', 'payload.flowType': { $in: ['dispatch', 'transfer'] } });
      } else {
        orClauses.push({ 'payload.narrationId': cleanTxnStr });
      }
    }
    if (cleanBarcodes.length > 0) {
      orClauses.push({ 'payload.barcodeStr': { $in: cleanBarcodes } });
      orClauses.push({ 'payload.oldBarcode': { $in: cleanBarcodes } });
      orClauses.push({ 'payload.newBarcode': { $in: cleanBarcodes } });
      orClauses.push({ 'payload.parentBarcode': { $in: cleanBarcodes } });
      orClauses.push({ 'payload.childBarcode': { $in: cleanBarcodes } });
      orClauses.push({ 'payload.childBarcodes': { $in: cleanBarcodes } });
      orClauses.push({ 'payload.materials.barcodes': { $in: cleanBarcodes } });
      orClauses.push({ 'payload.materials.barcodes.barcode': { $in: cleanBarcodes } });
    }

    if (orClauses.length === 0) return [];

    const andClauses = [{ $or: orClauses }];
    if (companyId) {
      andClauses.push({ $or: [{ companyId }, { companyId: null }, { companyId: { $exists: false } }] });
    }
    const query = {
      status: { $in: ['Pending Sync', 'Syncing', 'Failed'] },
      $and: andClauses,
    };

    const docs = await TallyVoucherQueue.find(query)
      .select('_id voucherType flowLabel status lastError attempts sourceModel payload.flowType payload.narrationId createdAt updatedAt')
      .sort({ createdAt: -1 })
      .lean();

    return docs.map((q) => ({
      _id: q._id,
      voucherType: q.voucherType,
      voucherTypeLabel: getVoucherTypeDisplayLabel(q.voucherType, q.payload, q.flowLabel),
      flowLabel: q.flowLabel || getVoucherTypeDisplayLabel(q.voucherType, q.payload, q.flowLabel),
      status: q.status,
      lastError: q.lastError || '',
      attempts: q.attempts || 0,
      sourceModel: q.sourceModel || '',
      createdAt: q.createdAt,
      updatedAt: q.updatedAt,
    }));
  } catch (err) {
    console.warn('[Tally Queue Lookup] Failed fetching pending vouchers for record:', err.message);
    return [];
  }
};

module.exports = {
  PENDING_SYNC_VOUCHER_MARKER,
  isTallyOfflineError,
  enqueuePendingVoucher,
  executeOrQueueVoucher,
  updatePendingQueuePayload,
  backfillSourceRecord,
  replayQueuedVoucher,
  syncPendingVouchers,
  retryQueueItem,
  startTallyVoucherSyncWorker,
  stopTallyVoucherSyncWorker,
  getVoucherTypeDisplayLabel,
  getPendingVouchersForRecord,
};
