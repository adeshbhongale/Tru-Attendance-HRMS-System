const mongoose = require('mongoose');
const Barcode = require('../models/Barcode');
const Transaction = require('../models/Transaction');
const Transfer = require('../models/Transfer');
const Return = require('../models/Return');
const AuditLog = require('../models/AuditLog');
const Notification = require('../../../models/Notification');
const User = require('../../../models/User');
const Department = require('../../../models/Department');
const { emitToUser } = require('../../../config/socket');
const {
  PENDING_SYNC_VOUCHER_MARKER,
  enqueuePendingVoucher,
  executeOrQueueVoucher,
  updatePendingQueuePayload,
} = require('../services/tallyVoucherQueue.service');

const {
  notifyMaterialUser,
  getStoreTeamLeadId,
} = require('../services/materialNotification.service');

const createNotification = async (companyId, userId, type, title, message, transactionId, barcodeId) => {
  return notifyMaterialUser({
    companyId,
    userId,
    type,
    title,
    message,
    transactionId,
    barcodeId,
  });
};

// In-memory Store Configuration cache for synchronous role / authority checks
let storeConfigCache = {
  teamLeadIds: new Set(),
  employeeIds: new Set(),
  lastSync: 0,
};

const syncStoreConfigCache = async (force = false) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return storeConfigCache;
    }
    const now = Date.now();
    // Never serve a stale empty cache — always refresh if teamLeadIds is empty or TTL elapsed
    if (!force && storeConfigCache.lastSync > 0 && storeConfigCache.teamLeadIds.size > 0 && now - storeConfigCache.lastSync < 15000) {
      return storeConfigCache;
    }

    const StoreConfig = require('../../../models/StoreConfiguration');
    const configs = await StoreConfig.find({}).lean();
    const tlIds = new Set();
    const empIds = new Set();

    configs.forEach((cfg) => {
      if (cfg.teamLead) {
        tlIds.add(String(cfg.teamLead._id || cfg.teamLead));
      }
      if (Array.isArray(cfg.employees)) {
        cfg.employees.forEach((emp) => {
          if (emp) empIds.add(String(emp._id || emp));
        });
      }
    });

    storeConfigCache = {
      teamLeadIds: tlIds,
      employeeIds: empIds,
      lastSync: tlIds.size > 0 ? now : 0,
    };
  } catch (err) {
    console.warn('syncStoreConfigCache error:', err.message);
  }
  return storeConfigCache;
};

// Initial sync on module load ONLY if DB is already connected
if (mongoose.connection.readyState === 1) {
  syncStoreConfigCache().catch(() => { });
}

const isUserStoreApprover = (user) => {
  if (!user) return false;

  const userId = String(user._id || user.id || '');
  const uRole = String(user.role || '').toLowerCase().trim();
  const normalizedRole = uRole.replace(/[-_ ]/g, '');
  const roleCode = String(user.roleCode || '').toUpperCase().trim();
  const adminType = String(user.adminType || user.departmentAdminType || '').toLowerCase().trim();
  const name = String(user.fullName || user.name || '').toLowerCase();
  const email = String(user.email || '').toLowerCase();

  // EXPLICIT BLOCK: Gokul Shirgaon and store staff who are not the configured store TL are strictly blocked
  if (name.includes('gokul') || email.includes('gokul')) {
    return false;
  }

  // SUPER ADMIN & COMPANY ADMIN OVERRIDE: Strictly Super Admin, Company Admin, or Store Admin (NEVER Management users with role === 'admin')
  if (
    user.isSuperAdmin === true ||
    user.scope === 'GLOBAL' ||
    ['superadmin', 'companyadmin', 'storeadmin', 'storemanager'].includes(normalizedRole) ||
    ['super_admin', 'company_admin', 'superadmin', 'companyadmin', 'store_admin', 'store', 'store_manager', 'tcsa1', 'tcca1', 'tcstr1'].includes(uRole) ||
    ['TCSA1', 'TCCA1', 'TCSTR1', 'TCST7A', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'STORE_ADMIN'].includes(roleCode) ||
    (uRole === 'department_admin' && ['store', 'warehouse'].includes(adminType))
  ) {
    return true;
  }

  // Strictly block management or accounts unless they are explicitly superadmin/company_admin
  if (adminType === 'management' || adminType === 'accounts' || uRole === 'management' || uRole === 'admin') {
    return false;
  }

  // Strictly ONLY the Store Team Lead configured in StoreConfiguration (e.g. Ayush Patil)
  if (userId) {
    if (storeConfigCache.teamLeadIds && storeConfigCache.teamLeadIds.has(userId)) return true;
  }

  // Named check for configured Store Team Lead Ayush Patil
  if (name.includes('ayush') && roleCode === 'TCST7A') return true;

  return false;
};

// Super Admin, Company Admin, Store TL, Store Admin, and Accounts Admin may view uploaded conversion invoice number & PDF/image files
const canUserViewUploadedInvoice = (user) => {
  if (!user) return false;
  const userId = String(user._id || user.id || '');
  const uRole = String(user.role || '').toLowerCase().trim();
  const normalizedRole = uRole.replace(/[-_ ]/g, '');
  const roleCode = String(user.roleCode || '').toUpperCase().trim().replace(/[-\s]/g, '_');
  const adminType = String(user.adminType || user.departmentAdminType || '').toLowerCase().trim();
  const userDesig = String(user.designation || '').toLowerCase().trim();
  const name = String(user.fullName || user.name || '').toLowerCase();

  const isExecutiveHierarchy =
    !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(roleCode) && (
      /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(roleCode) ||
      (Number.isFinite(Number(user.roleLevel)) && Number(user.roleLevel) >= 1) ||
      userDesig === 'management'
    );

  const isSuperOrCompanyAdmin =
    user.isSuperAdmin === true ||
    user.scope === 'GLOBAL' ||
    ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(uRole) ||
    ['superadmin', 'companyadmin'].includes(normalizedRole) ||
    ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(roleCode) ||
    (uRole === 'admin' && !isExecutiveHierarchy);

  const isStoreTLOrStoreAdmin =
    ['store', 'store_admin', 'store_manager', 'store_team_lead', 'tcstr1'].includes(uRole) ||
    ['storeadmin', 'storemanager', 'storeteamlead'].includes(normalizedRole) ||
    ['STORE_ADMIN', 'TCSTR1', 'TCST7A'].includes(roleCode) ||
    (uRole === 'department_admin' && ['store', 'warehouse'].includes(adminType)) ||
    Boolean(userId && storeConfigCache.teamLeadIds && storeConfigCache.teamLeadIds.has(userId)) ||
    (name.includes('ayush') && roleCode === 'TCST7A');

  const isAccountsAdmin =
    ['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(uRole) ||
    ['accountadmin', 'accountsadmin'].includes(normalizedRole) ||
    ['ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(roleCode) ||
    (uRole === 'department_admin' && ['accounts', 'account', 'finance'].includes(adminType));

  return isSuperOrCompanyAdmin || isStoreTLOrStoreAdmin || isAccountsAdmin;
};

const stripInvoiceFromCloseDoc = (doc) => {
  if (!doc) return doc;
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj.invoiceNumber;
  delete obj.invoiceUrl;
  delete obj.invoiceFiles;
  if (Array.isArray(obj.documents)) {
    obj.documents = obj.documents.filter((d) => String(d?.type || '').toLowerCase().trim() !== 'invoice');
  }
  return obj;
};

const stripInvoiceFromBarcodeDoc = (bcDoc) => {
  if (!bcDoc) return bcDoc;
  const obj = typeof bcDoc.toObject === 'function' ? bcDoc.toObject() : { ...bcDoc };
  if (obj.closeRequest && typeof obj.closeRequest === 'object') {
    const cr = { ...obj.closeRequest };
    delete cr.invoiceNumber;
    delete cr.invoiceUrl;
    delete cr.invoiceFiles;
    obj.closeRequest = cr;
  }
  if (Array.isArray(obj.documents)) {
    obj.documents = obj.documents.filter((d) => String(d?.type || '').toLowerCase().trim() !== 'invoice');
  }
  if (Array.isArray(obj.history)) {
    obj.history = obj.history.map((h) => (
      h && typeof h.remarks === 'string' && /with Invoice #/i.test(h.remarks)
        ? { ...h, remarks: h.remarks.replace(/\s*with Invoice #[^.]*/gi, '') }
        : h
    ));
  }
  return obj;
};

/**
 * Get barcode detail
 */
exports.getBarcodeDetail = async (req, res) => {
  try {
    const { barcode } = req.params;
    const normalizedBarcode = barcode ? barcode.trim().toUpperCase() : '';
    const companyQuery = req.tenant?.companyId
      ? { $or: [{ companyId: req.tenant.companyId }, { companyId: null }, { company: req.tenant.companyId }] }
      : {};

    const buildPopulateQuery = (query) => query
      .populate('owner', 'name fullName employeeId employeeIdCode email department designation')
      .populate('history.user', 'name fullName employeeId email')
      .populate('ownershipHistory.user', 'name fullName employeeId email')
      .populate('closeRequest.managementApprover', 'name fullName employeeId email')
      .populate('closeRequest.requester', 'name fullName employeeId email')
      .populate({
        path: 'transaction',
        populate: [
          { path: 'requester', select: 'name fullName employeeId employeeIdCode email department designation' },
          { path: 'teamLead', select: 'name fullName employeeId email' },
          { path: 'handler', select: 'name fullName employeeId email' }
        ]
      });

    let bc = await buildPopulateQuery(Barcode.findOne({ barcode: normalizedBarcode, ...companyQuery }));

    // Fallback 1: Search exact barcode without company restriction ONLY for global/unscoped requests
    if (!bc && !req.tenant?.companyId) {
      bc = await buildPopulateQuery(Barcode.findOne({ barcode: normalizedBarcode }));
    }

    // Fallback 2: Regex search ignoring leading zeroes or case variations (e.g. 0291004 vs 02910004)
    if (!bc) {
      const strippedBarcode = normalizedBarcode.replace(/^0+/, '');
      bc = await buildPopulateQuery(Barcode.findOne({
        barcode: { $regex: new RegExp(strippedBarcode, 'i') },
        ...companyQuery
      }));
    }

    if (!bc) {
      return res.status(404).json({ message: 'Barcode not found.' });
    }

    // BACKEND AUTO-HEAL: If companyId or owner is missing on DB, update MongoDB asynchronously
    const autoHealUpdates = {};
    if (!bc.companyId && req.tenant?.companyId) {
      autoHealUpdates.companyId = req.tenant.companyId;
    }
    if (!bc.owner && bc.transaction && bc.transaction.requester) {
      const reqId = bc.transaction.requester._id || bc.transaction.requester;
      if (reqId) autoHealUpdates.owner = reqId;
    }

    // Auto-heal if barcode status is 'Merge Pending' but merge request is already approved/resolved
    if (bc.status === 'Merge Pending' || bc.status === 'merge pending') {
      try {
        const MergeRequest = require('../models/MergeRequest');
        const activePendingMerge = await MergeRequest.findOne({
          status: { $in: ['pending', 'store_accepted'] },
          ...companyQuery,
          $or: [
            { mergeBarcodes: normalizedBarcode },
            { selectedParentBarcode: normalizedBarcode },
            { finalParentBarcode: normalizedBarcode }
          ]
        });
        if (!activePendingMerge) {
          bc.status = 'Active';
          autoHealUpdates.status = 'Active';
        }
      } catch (mErr) {
        console.warn('Auto-heal merge status in getBarcodeDetail warning:', mErr.message);
      }
    }

    if (Object.keys(autoHealUpdates).length > 0) {
      Barcode.updateOne({ _id: bc._id }, { $set: autoHealUpdates }).catch(() => { });
    }

    const Department = require('../../../models/Department');
    const allDepts = await Department.find(companyQuery).lean();
    const deptMap = new Map(allDepts.map(d => [d._id.toString(), d.name]));

    const bcObj = bc.toObject();

    // BACKEND AUTO-FALLBACK: Bind transaction requester as owner if unassigned
    if (!bcObj.owner && bcObj.transaction && bcObj.transaction.requester) {
      bcObj.owner = bcObj.transaction.requester;
    }

    if (bcObj.ownerDepartment) {
      const dVal = typeof bcObj.ownerDepartment === 'object' ? (bcObj.ownerDepartment.name || bcObj.ownerDepartment._id) : String(bcObj.ownerDepartment);
      bcObj.ownerDepartment = { name: deptMap.get(String(dVal)) || String(dVal) };
    }
    if (bcObj.ownershipHistory && Array.isArray(bcObj.ownershipHistory)) {
      bcObj.ownershipHistory = bcObj.ownershipHistory.map(h => {
        if (h.department) {
          const dVal = typeof h.department === 'object' ? (h.department.name || h.department._id) : String(h.department);
          return { ...h, department: { name: deptMap.get(String(dVal)) || String(dVal) } };
        }
        return h;
      });
    }
    if (bcObj.transaction && bcObj.transaction.department) {
      const dVal = typeof bcObj.transaction.department === 'object' ? (bcObj.transaction.department.name || bcObj.transaction.department._id) : String(bcObj.transaction.department);
      bcObj.transaction.department = { name: deptMap.get(String(dVal)) || String(dVal) };
    }

    const targetBarcodeString = bcObj.barcode || normalizedBarcode;
    const currentTxnId = String(bcObj.transactionId || bcObj.transaction?.transactionId || '').trim();

    // Determine whether requester is an admin/central auditor who should see full cross-transaction audit history
    const viewerRole = String(req.user?.role || '').toLowerCase().trim();
    const viewerAdminType = String(req.user?.departmentAdminType || req.user?.adminType || '').toLowerCase().trim();
    const isFullAuditViewer = Boolean(
      req.user?.isSuperAdmin === true ||
      req.user?.isAdmin === true ||
      req.user?.scope === 'GLOBAL' ||
      ['super_admin', 'superadmin', 'company_admin', 'admin', 'management', 'accounts', 'store', 'store_admin', 'store_manager', 'tcstr1'].includes(viewerRole) ||
      (viewerRole === 'department_admin' && ['management', 'accounts', 'store', ''].includes(viewerAdminType)) ||
      isUserStoreApprover(req.user)
    );

    const belongsToCurrentTxn = (rec) => {
      if (!currentTxnId) return true;
      const recTxnId = String(rec?.transactionId || '').trim();
      return Boolean(recTxnId) && recTxnId === currentTxnId;
    };

    // Get related transfers, returns, splits, and close requests
    const allTransfers = await Transfer.find({ barcode: targetBarcodeString, ...companyQuery })
      .populate('fromUser', 'name fullName employeeId employeeIdCode email')
      .populate('toUser', 'name fullName employeeId employeeIdCode email')
      .populate('approvedBy', 'name fullName employeeId employeeIdCode email')
      .sort({ createdAt: -1 });

    const allReturns = await Return.find({ barcode: targetBarcodeString, ...companyQuery })
      .populate('fromUser', 'name fullName employeeId employeeIdCode email')
      .populate('returnHandler', 'name fullName employeeId employeeIdCode email')
      .sort({ createdAt: -1 });

    const SplitRequest = require('../models/SplitRequest');
    const allSplits = await SplitRequest.find({ barcode: targetBarcodeString, ...companyQuery })
      .populate('requester', 'name fullName employeeId employeeIdCode email')
      .populate('approvedBy', 'name fullName employeeId employeeIdCode email')
      .sort({ createdAt: -1 });

    const CloseRequest = require('../models/CloseRequest');
    const allCloseRequests = await CloseRequest.find({ barcode: targetBarcodeString, ...companyQuery })
      .populate('requester', 'name fullName employeeId employeeIdCode email department')
      .populate('teamLead', 'name fullName employeeId employeeIdCode email department')
      .populate('managementApprover', 'name fullName employeeId employeeIdCode email department')
      .populate('approvedBy', 'name fullName employeeId employeeIdCode email department')
      .sort({ createdAt: -1 });

    const ExchangeRequest = require('../models/ExchangeRequest');
    const allExchanges = await ExchangeRequest.find({ ...companyQuery, $or: [{ oldBarcode: targetBarcodeString }, { newBarcode: targetBarcodeString }] })
      .populate('requester', 'name fullName employeeId employeeIdCode email')
      .populate('approvedBy', 'name fullName employeeId employeeIdCode email')
      .sort({ createdAt: -1 });

    const MergeRequest = require('../models/MergeRequest');
    const allMerges = await MergeRequest.find({
      ...companyQuery, $or: [
        { mergeBarcodes: targetBarcodeString },
        { selectedParentBarcode: targetBarcodeString },
        { finalParentBarcode: targetBarcodeString }
      ]
    })
      .populate('requester', 'name fullName employeeId employeeIdCode email')
      .populate('approvedBy', 'name fullName employeeId employeeIdCode email')
      .sort({ createdAt: -1 });

    const InternalReceipt = require('../models/InternalReceipt');
    const ExternalReceipt = require('../models/ExternalReceipt');
    let receipts = [];
    if (bc && bc.transaction) {
      const txnId = bc.transaction._id;
      const [intRecs, extRecs] = await Promise.all([
        InternalReceipt.find({ transaction: txnId, ...companyQuery }).populate('receiver', 'name fullName employeeId employeeIdCode email'),
        ExternalReceipt.find({ 'materials.barcode': targetBarcodeString, ...companyQuery }).populate('receiver', 'name fullName employeeId employeeIdCode email')
      ]);
      receipts = [...intRecs, ...extRecs];
    }

    // Current-lifecycle records (prevents previous employee's closed/returned transaction records from polluting newly re-issued barcode)
    const currentTransfers = currentTxnId ? allTransfers.filter(belongsToCurrentTxn) : allTransfers;
    const currentReturns = currentTxnId ? allReturns.filter(belongsToCurrentTxn) : allReturns;
    const currentSplits = currentTxnId ? allSplits.filter(belongsToCurrentTxn) : allSplits;
    const currentCloseRequests = currentTxnId ? allCloseRequests.filter(belongsToCurrentTxn) : allCloseRequests;
    const currentExchanges = currentTxnId ? allExchanges.filter(belongsToCurrentTxn) : allExchanges;
    const currentMerges = currentTxnId
      ? allMerges.filter((m) =>
          !m.transactionId ||
          belongsToCurrentTxn(m) ||
          (Array.isArray(m.mergeBarcodes) && m.mergeBarcodes.includes(targetBarcodeString))
        )
      : allMerges;

    // Check if any actual active pending request exists for this barcode in its CURRENT transaction lifecycle
    const hasActivePendingClose = currentCloseRequests.some(c => ['pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(c.status));
    const hasActivePendingTransfer = currentTransfers.some(t => ['pending', 'approved'].includes(t.status));
    const hasActivePendingReturn = currentReturns.some(r => ['pending', 'initiated', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist', 'escalated'].includes(r.status));
    const hasActivePendingSplit = currentSplits.some(s => ['pending', 'store_accepted'].includes(s.status));
    const hasActivePendingExchange = currentExchanges.some(e => ['pending', 'store_accepted'].includes(e.status));
    const hasActivePendingMerge = currentMerges.some(m => ['pending', 'store_accepted'].includes(m.status));
    const hasAnyRealPending = hasActivePendingClose || hasActivePendingTransfer || hasActivePendingReturn || hasActivePendingSplit || hasActivePendingExchange || hasActivePendingMerge;

    if (!hasAnyRealPending) {
      if (['pending', 'merge pending', 'split pending', 'return pending', 'exchange pending', 'transfer pending', 'close pending'].includes((bcObj.status || '').toLowerCase())) {
        bcObj.status = 'Active';
        await Barcode.updateOne({ _id: bc._id }, { $set: { status: 'Active' }, $unset: { closeRequest: 1 } }).catch(() => { });
      } else if (bcObj.closeRequest && ['pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(bcObj.closeRequest.status)) {
        delete bcObj.closeRequest;
        await Barcode.updateOne({ _id: bc._id }, { $unset: { closeRequest: 1 } }).catch(() => { });
      }
    }

    // For non-admin employees viewing a re-issued barcode, scope sub-records and history to the current transaction cycle
    // Full multi-transaction history remains persisted in MongoDB and visible to Admin / Store / Management / Accounts auditors.
    let transfers = allTransfers;
    let returns = allReturns;
    let splits = allSplits;
    let closeRequests = allCloseRequests;
    let exchanges = allExchanges;
    let merges = allMerges;

    if (!isFullAuditViewer && currentTxnId) {
      transfers = currentTransfers;
      returns = currentReturns;
      splits = currentSplits;
      closeRequests = currentCloseRequests;
      exchanges = currentExchanges;
      merges = currentMerges;

      if (Array.isArray(bcObj.history) && bcObj.history.length > 0) {
        let cycleStartIdx = -1;
        for (let i = bcObj.history.length - 1; i >= 0; i--) {
          const h = bcObj.history[i];
          const act = String(h?.action || '').toLowerCase();
          if (h?.metadata?.transactionId === currentTxnId && h?.metadata?.cycleReset) {
            cycleStartIdx = i;
            break;
          }
          if (cycleStartIdx === -1 && act === 'dispatched from store') {
            cycleStartIdx = i;
          }
        }
        if (cycleStartIdx > 0) {
          bcObj.history = bcObj.history.slice(cycleStartIdx);
        }
      }

      if (Array.isArray(bcObj.ownershipHistory) && bcObj.ownershipHistory.length > 0) {
        let ownStartIdx = -1;
        for (let i = bcObj.ownershipHistory.length - 1; i >= 0; i--) {
          const oh = bcObj.ownershipHistory[i];
          const act = String(oh?.action || '').toLowerCase();
          const rem = String(oh?.remarks || '');
          if (rem.includes(currentTxnId) && (act === 'dispatched' || act === 'created')) {
            ownStartIdx = i;
            break;
          }
          if (ownStartIdx === -1 && (act === 'dispatched' || act === 'created')) {
            ownStartIdx = i;
          }
        }
        if (ownStartIdx > 0) {
          bcObj.ownershipHistory = bcObj.ownershipHistory.slice(ownStartIdx);
        }
      }
    }

    // Enrich legacy merge timeline entries in bcObj.history with source/target RDC numbers if missing
    if (Array.isArray(bcObj.history) && bcObj.history.length > 0) {
      const needsMergeRdcEnrich = bcObj.history.some((h) => {
        const act = String(h?.action || '').toLowerCase();
        const rem = String(h?.remarks || '');
        return (act === 'merge parent created' || act === 'merged parent barcode' || act === 'barcode merged') && !rem.includes('RDC-');
      });
      if (needsMergeRdcEnrich) {
        try {
          const lookupCodes = new Set();
          (bcObj.mergeChildren || []).forEach((c) => c && lookupCodes.add(String(c).trim().toUpperCase()));
          (merges || []).forEach((m) => {
            (m.mergeBarcodes || []).forEach((c) => c && lookupCodes.add(String(c).trim().toUpperCase()));
            if (m.finalParentBarcode) lookupCodes.add(String(m.finalParentBarcode).trim().toUpperCase());
            if (m.selectedParentBarcode) lookupCodes.add(String(m.selectedParentBarcode).trim().toUpperCase());
          });
          const relatedBcs = lookupCodes.size > 0
            ? await Barcode.find({ barcode: { $in: Array.from(lookupCodes) }, ...companyQuery }).select('barcode transactionId').lean()
            : [];
          const bcRdcMap = new Map(relatedBcs.map((b) => [String(b.barcode || '').trim().toUpperCase(), b.transactionId || '']));
          const fmtCodeWithRdc = (code) => {
            const c = String(code || '').trim().toUpperCase();
            const rdc = bcRdcMap.get(c);
            return rdc ? `${c} (${rdc})` : c;
          };
          bcObj.history = bcObj.history.map((h) => {
            const act = String(h?.action || '').toLowerCase();
            const rem = String(h?.remarks || '');
            if (rem.includes('RDC-')) return h;
            if ((act === 'merge parent created' || act === 'merged parent barcode') && Array.isArray(bcObj.mergeChildren) && bcObj.mergeChildren.length > 0) {
              const listStr = bcObj.mergeChildren.map(fmtCodeWithRdc).join(', ');
              return { ...h, remarks: `${rem} • Source Barcodes: ${listStr}` };
            }
            if (act === 'barcode merged') {
              const matchedMerge = (merges || []).find((m) => Array.isArray(m.mergeBarcodes) && m.mergeBarcodes.includes(targetBarcodeString));
              const parentCode = matchedMerge?.finalParentBarcode || matchedMerge?.selectedParentBarcode || '';
              const parentRdc = (parentCode && bcRdcMap.get(String(parentCode).trim().toUpperCase())) || matchedMerge?.transactionId || '';
              const fromPart = bcObj.transactionId ? `from ${bcObj.transactionId}` : '';
              const toPart = parentRdc ? `into ${parentCode ? `${parentCode} ` : ''}(${parentRdc})` : '';
              const rdcNote = [fromPart, toPart].filter(Boolean).join(' ');
              if (rdcNote) return { ...h, remarks: `${rem} • Merged ${rdcNote}` };
            }
            return h;
          });
        } catch (_) { }
      }
    }

    await syncStoreConfigCache();
    const allowInvoiceView = canUserViewUploadedInvoice(req.user);
    const safeBcObj = allowInvoiceView ? bcObj : stripInvoiceFromBarcodeDoc(bcObj);
    const safeCloseRequests = allowInvoiceView ? closeRequests : closeRequests.map(stripInvoiceFromCloseDoc);

    const { getPendingVouchersForRecord } = require('../services/tallyVoucherQueue.service');
    const pendingTallyVouchers = await getPendingVouchersForRecord({
      companyId: bcObj.companyId || req.tenant?.companyId || req.user?.companyId || null,
      transactionObjectId: bcObj.transaction?._id || bcObj.transaction || null,
      transactionIdStr: currentTxnId || bcObj.transactionId || '',
      barcodeList: [bcObj.barcode],
      sourceIds: [
        ...(transfers || []).map((x) => x._id),
        ...(returns || []).map((x) => x._id),
        ...(splits || []).map((x) => x._id),
        ...(closeRequests || []).map((x) => x._id),
        ...(exchanges || []).map((x) => x._id),
        ...(merges || []).map((x) => x._id),
      ].filter(Boolean),
      matchTransactionDispatchOnly: true,
    });

    res.json({ barcode: safeBcObj, currentTransactionId: currentTxnId, transfers, returns, splits, closeRequests: safeCloseRequests, exchanges, receipts, merges, pendingTallyVouchers });
  } catch (error) {
    console.error('getBarcodeDetail error:', error);
    res.status(500).json({ message: 'Server error.', error: error.message });
  }
};

/**
 * Get all barcodes for a transaction
 */
exports.getBarcodesByTransaction = async (req, res) => {
  try {
    const { transactionId } = req.params;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const idFilter = [
      { transactionId },
      ...(mongoose.Types.ObjectId.isValid(transactionId) ? [{ transaction: transactionId }, { _id: transactionId }] : [])
    ];

    const filter = { $or: idFilter };
    if (companyId) {
      filter.$and = [
        { $or: idFilter },
        { $or: [{ companyId }, { companyId: null }, { company: companyId }] }
      ];
      delete filter.$or;
    }

    const barcodes = await Barcode.find(filter)
      .populate('owner', 'fullName employeeId department name')
      .populate('history.user', 'fullName employeeId name');

    const Return = require('../models/Return');
    const MergeRequest = require('../models/MergeRequest');
    const CloseRequest = require('../models/CloseRequest');
    const Transfer = require('../models/Transfer');
    const SplitRequest = require('../models/SplitRequest');
    const ExchangeRequest = require('../models/ExchangeRequest');
    const bcCodes = barcodes.map(b => b.barcode).filter(Boolean);
    const resolvedTxnIds = [...new Set(barcodes.map(b => String(b.transactionId || '').trim()).filter(Boolean))];
    if (!mongoose.Types.ObjectId.isValid(transactionId) && transactionId) {
      resolvedTxnIds.push(String(transactionId).trim());
    }
    const txnScopeQuery = resolvedTxnIds.length > 0 ? { transactionId: { $in: resolvedTxnIds } } : {};
    const compScopeQuery = companyId ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] } : {};

    const [pendingReturns, pendingMerges, pendingCloses, pendingTransfers, pendingSplits, pendingExchanges] = await Promise.all([
      Return.find({
        ...compScopeQuery,
        ...txnScopeQuery,
        $or: [
          { barcode: { $in: bcCodes } },
          { barcodes: { $in: bcCodes } }
        ],
        status: { $in: ['pending', 'initiated', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist', 'escalated'] }
      }).lean(),
      MergeRequest.find({
        ...compScopeQuery,
        mergeBarcodes: { $in: bcCodes },
        ...(resolvedTxnIds.length > 0 ? { $or: [{ transactionId: { $in: resolvedTxnIds } }, { transactionId: { $in: [null, ''] } }, { transactionId: { $exists: false } }] } : {}),
        status: { $in: ['pending', 'store_accepted'] }
      }).lean(),
      CloseRequest.find({
        ...compScopeQuery,
        ...txnScopeQuery,
        barcode: { $in: bcCodes },
        status: { $in: ['pending', 'pending_accounts_approval', 'pending_store_acceptance'] }
      }).lean(),
      Transfer.find({
        ...compScopeQuery,
        ...txnScopeQuery,
        barcode: { $in: bcCodes },
        status: { $in: ['pending', 'approved'] }
      }).lean(),
      SplitRequest.find({
        ...compScopeQuery,
        ...txnScopeQuery,
        barcode: { $in: bcCodes },
        status: { $in: ['pending', 'store_accepted'] }
      }).lean(),
      ExchangeRequest.find({
        ...compScopeQuery,
        ...txnScopeQuery,
        oldBarcode: { $in: bcCodes },
        status: { $in: ['pending', 'store_accepted'] }
      }).lean()
    ]);

    // Auto-sync any barcode in this transaction that does not have an active pending request
    const pendingReturnSet = new Set(pendingReturns.map(r => String(r.barcode || '').trim().toUpperCase()).filter(Boolean));
    pendingReturns.forEach(r => (r.barcodes || []).forEach(b => pendingReturnSet.add(String(typeof b === 'string' ? b : b.barcode || '').trim().toUpperCase())));
    const pendingMergeSet = new Set(pendingMerges.flatMap(m => (m.mergeBarcodes || []).map(x => String(x || '').trim().toUpperCase())));
    const pendingCloseSet = new Set(pendingCloses.map(c => String(c.barcode || '').trim().toUpperCase()).filter(Boolean));
    const pendingTransferSet = new Set(pendingTransfers.map(t => String(t.barcode || '').trim().toUpperCase()).filter(Boolean));
    const pendingSplitSet = new Set(pendingSplits.map(s => String(s.barcode || '').trim().toUpperCase()).filter(Boolean));
    const pendingExchangeSet = new Set(pendingExchanges.map(e => String(e.oldBarcode || '').trim().toUpperCase()).filter(Boolean));

    barcodes.forEach(b => {
      const bCode = (b.barcode || '').trim().toUpperCase();
      const isActualPending = pendingCloseSet.has(bCode) || pendingReturnSet.has(bCode) || pendingMergeSet.has(bCode) || pendingTransferSet.has(bCode) || pendingSplitSet.has(bCode) || pendingExchangeSet.has(bCode);
      if (!isActualPending) {
        if (['pending', 'merge pending', 'split pending', 'return pending', 'exchange pending', 'transfer pending', 'close pending'].includes((b.status || '').toLowerCase())) {
          b.status = 'Active';
          if (b.closeRequest) b.closeRequest = undefined;
          Barcode.updateOne({ _id: b._id }, { $set: { status: 'Active' }, $unset: { closeRequest: 1 } }).catch(() => { });
        } else if (b.closeRequest && ['pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(b.closeRequest.status)) {
          b.closeRequest = undefined;
          Barcode.updateOne({ _id: b._id }, { $unset: { closeRequest: 1 } }).catch(() => { });
        }
      }
    });

    await syncStoreConfigCache();
    const allowInvoiceView = canUserViewUploadedInvoice(req.user);
    const safeBarcodes = allowInvoiceView ? barcodes : barcodes.map(stripInvoiceFromBarcodeDoc);
    const safePendingCloses = allowInvoiceView ? pendingCloses : pendingCloses.map(stripInvoiceFromCloseDoc);

    res.json({
      success: true,
      barcodes: safeBarcodes,
      pendingReturns,
      pendingMerges,
      pendingCloses: safePendingCloses,
      pendingTransfers,
      hasPendingReturn: pendingReturns.length > 0,
      hasPendingMerge: pendingMerges.length > 0,
      hasPendingClose: pendingCloses.length > 0,
      hasPendingTransfer: pendingTransfers.length > 0,
    });
  } catch (error) {
    console.error('getBarcodesByTransaction error:', error);
    res.status(500).json({ message: 'Server error: ' + error.message });
  }
};

// Active/in-flight barcode statuses that keep a parent transaction open
const IN_FLIGHT_BARCODE_STATUSES = [
  'Active', 'issued', 'pending_acceptance',
  'Transfer Pending', 'Return Pending', 'Exchange Pending',
  'Split Pending', 'Close Pending', 'Merge Pending'
];

// Atomic barcode lock acquisition: guarantees only ONE action can transition a barcode out of an allowed status (default 'Active')
const acquireBarcodeLock = async (barcodeStr, companyId, pendingStatus, userId, isOverride = false, allowedStatuses = ['Active']) => {
  const normalized = barcodeStr ? barcodeStr.trim().toUpperCase() : '';
  const statusList = Array.isArray(allowedStatuses) && allowedStatuses.length > 0 ? allowedStatuses : ['Active'];
  const baseQuery = {
    barcode: normalized,
    ...(companyId ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] } : {}),
    status: statusList.length === 1 ? statusList[0] : { $in: statusList }
  };
  if (!isOverride && userId) {
    baseQuery.owner = userId;
  }
  return Barcode.findOneAndUpdate(
    baseQuery,
    { $set: { status: pendingStatus } },
    { new: true }
  );
};

// Release barcode lock back to prior status (default Active) on rollback/error
const releaseBarcodeLock = async (barcodeStr, companyId, expectedPendingStatus, restoreStatus = 'Active') => {
  const normalized = barcodeStr ? barcodeStr.trim().toUpperCase() : '';
  if (!normalized) return;
  await Barcode.updateOne(
    {
      barcode: normalized,
      ...(companyId ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] } : {}),
      ...(expectedPendingStatus ? { status: expectedPendingStatus } : {})
    },
    { $set: { status: restoreStatus || 'Active' } }
  ).catch(() => { });
};

// Resolve configured store godown name from TallyConfiguration
const getConfiguredStoreGodown = async (companyId) => {
  try {
    if (companyId) {
      const TallyConfig = require('../../../models/TallyConfiguration');
      const cfg = await TallyConfig.findOne({ companyId, isActive: { $ne: false } }).select('tallyGodownName').lean();
      if (cfg && cfg.tallyGodownName) return cfg.tallyGodownName;
    }
  } catch (_) { }
  return process.env.TALLY_STORE_GODOWN || 'GOKUL SHIRGAON';
};

// Check whether user is authorized for Store operations (Store TL, Store Employee, Store Admin, or Admin)
const isStoreOperationalUser = async (user, companyId) => {
  await syncStoreConfigCache();
  if (isUserStoreApprover(user)) return true;
  const uRole = String(user?.role || '').toLowerCase().trim();
  const uAdminType = String(user?.departmentAdminType || user?.adminType || '').toLowerCase().trim();
  if (['super_admin', 'superadmin', 'company_admin', 'admin', 'store', 'store_admin', 'store_manager', 'tcstr1'].includes(uRole) || user?.scope === 'GLOBAL') {
    return true;
  }
  if (uRole === 'department_admin' && (uAdminType === 'store' || uAdminType === 'warehouse')) {
    return true;
  }
  if (companyId) {
    try {
      const StoreConfig = require('../../../models/StoreConfiguration');
      const cfg = await StoreConfig.findOne({ companyId }).select('teamLead employees').lean();
      const uid = String(user?._id || user?.id || '');
      if (cfg) {
        if (cfg.teamLead && String(cfg.teamLead) === uid) return true;
        if (Array.isArray(cfg.employees) && cfg.employees.some((e) => String(e) === uid)) return true;
      }
    } catch (_) { }
  }
  return false;
};

const checkBarcodePendingActions = async (barcodeStr, companyId) => {
  const normalized = barcodeStr ? barcodeStr.trim().toUpperCase() : '';
  if (!normalized) return null;

  const companyQuery = companyId ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] } : {};

  // 1. Check Split (both Phase 1 pending and Phase 2 store_accepted)
  const SplitRequest = require('../models/SplitRequest');
  const pendingSplit = await SplitRequest.findOne({ barcode: normalized, status: { $in: ['pending', 'store_accepted'] }, ...companyQuery });
  if (pendingSplit) return 'A split request is already pending for this barcode.';

  // 2. Check Exchange (both Phase 1 pending and Phase 2 store_accepted)
  const ExchangeRequest = require('../models/ExchangeRequest');
  const pendingExchange = await ExchangeRequest.findOne({ oldBarcode: normalized, status: { $in: ['pending', 'store_accepted'] }, ...companyQuery });
  if (pendingExchange) return 'An exchange request is already pending for this barcode.';

  // 3. Check Transfer (both pending mgmt approval and approved awaiting recipient acceptance)
  const Transfer = require('../models/Transfer');
  const pendingTransfer = await Transfer.findOne({ barcode: normalized, status: { $in: ['pending', 'approved'] }, ...companyQuery });
  if (pendingTransfer) return 'A transfer request is already pending for this barcode.';

  // 4. Check Return (all in-flight return statuses including checklist & escalated)
  const Return = require('../models/Return');
  const pendingReturn = await Return.findOne({
    barcode: normalized,
    status: { $in: ['pending', 'initiated', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist', 'escalated'] },
    ...companyQuery
  });
  if (pendingReturn) return 'A return request is already pending for this barcode.';

  // 5. Check Close (all in-flight close approval stages)
  const CloseRequest = require('../models/CloseRequest');
  const pendingClose = await CloseRequest.findOne({ barcode: normalized, status: { $in: ['pending', 'pending_accounts_approval', 'pending_store_acceptance'] }, ...companyQuery });
  if (pendingClose) return 'A close/conversion request is already pending for this barcode.';

  // 6. Check Merge (both Phase 1 pending and Phase 2 store_accepted)
  const MergeRequest = require('../models/MergeRequest');
  const pendingMerge = await MergeRequest.findOne({ mergeBarcodes: normalized, status: { $in: ['pending', 'store_accepted'] }, ...companyQuery });
  if (pendingMerge) return 'A merge request is already pending for this barcode.';

  return null;
};

/**
 * Transfer barcode to another user
 */
exports.transferBarcode = async (req, res) => {
  let lockAcquired = false;
  let lockedBarcode = '';
  const companyId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    await syncStoreConfigCache();
    const { barcode, toUserId, remarks, requiresApproval, gps, photos, managementApprover } = req.body;
    const normalizedBarcode = barcode ? barcode.trim().toUpperCase() : '';
    if (!normalizedBarcode) return res.status(400).json({ message: 'Barcode is required.' });

    const existingBc = await Barcode.findOne({ barcode: normalizedBarcode, companyId }).populate('owner');
    if (!existingBc) return res.status(404).json({ message: 'Barcode not found.' });
    if (existingBc.status !== 'Active') {
      return res.status(400).json({ message: `Barcode is not Active (current status: ${existingBc.status}).` });
    }

    const ownerIdStr = existingBc.owner ? (existingBc.owner._id ? existingBc.owner._id.toString() : existingBc.owner.toString()) : '';
    const currentUserIdStr = req.user._id ? req.user._id.toString() : '';
    const isSuperOrCompanyAdmin = isUserStoreApprover(req.user) || ['super_admin', 'superadmin', 'company_admin'].includes(req.user.role) || req.user.scope === 'GLOBAL';
    if (ownerIdStr && currentUserIdStr && ownerIdStr !== currentUserIdStr && !isSuperOrCompanyAdmin) {
      return res.status(403).json({ message: 'You are not the owner of this barcode.' });
    }

    const targetId = toUserId || req.body.targetUserId || req.body.toUser;
    if (!targetId) return res.status(400).json({ message: 'recipient user is required.' });
    if (String(targetId) === currentUserIdStr) {
      return res.status(400).json({ message: 'Cannot transfer a barcode to yourself.' });
    }

    // Validate that the parent transaction is fully delivered and received by the requester
    if (existingBc.transactionId) {
      const txn = await Transaction.findOne({ transactionId: existingBc.transactionId, companyId });
      if (txn && !['active', 'partially_returned', 'ready_for_return_checklist', 'closed'].includes(txn.status)) {
        return res.status(400).json({ message: 'Cannot transfer barcode before the material is fully delivered and received.' });
      }
    }

    const pendingError = await checkBarcodePendingActions(normalizedBarcode, companyId);
    if (pendingError) {
      return res.status(400).json({ message: pendingError });
    }

    const User = require('../../../models/User');
    const fromUser = await User.findOne({ _id: req.user._id, companyId }).populate('department');
    const toUser = await User.findOne({ _id: targetId, companyId }).populate('department');
    if (!toUser) return res.status(404).json({ message: 'Target user not found.' });

    // ATOMIC LOCK: Claim barcode Active -> Transfer Pending so concurrent requests cannot race
    const bc = await acquireBarcodeLock(normalizedBarcode, companyId, 'Transfer Pending', req.user._id, isSuperOrCompanyAdmin);
    if (!bc) {
      return res.status(400).json({ message: 'Barcode is no longer Active or already locked by another pending action.' });
    }
    lockAcquired = true;
    lockedBarcode = normalizedBarcode;

    const extractDeptVal = (userObj) => {
      if (!userObj || !userObj.department) return undefined;
      let d = userObj.department;
      if (typeof d === 'object') {
        if (d._id && mongoose.Types.ObjectId.isValid(d._id.toString())) {
          return d._id;
        }
        if (d.name) return d.name;
      }
      if (typeof d === 'string') {
        const trimmed = d.trim();
        if (mongoose.Types.ObjectId.isValid(trimmed)) {
          return new mongoose.Types.ObjectId(trimmed);
        }
        return trimmed;
      }
      return undefined;
    };

    const getDeptIdStr = (userObj) => {
      if (!userObj || !userObj.department) return '';
      let d = userObj.department;
      if (typeof d === 'object') return (d._id || d.id || '').toString();
      return String(d).trim();
    };

    const getDeptNameStr = (userObj) => {
      if (!userObj || !userObj.department) return '';
      let d = userObj.department;
      if (typeof d === 'object') {
        return (d.name || d.departmentName || d._id || '').toString().toLowerCase().trim();
      }
      return String(d).toLowerCase().trim();
    };

    const fromDeptVal = extractDeptVal(fromUser || req.user);
    const toDeptVal = extractDeptVal(toUser);
    const fromDeptId = getDeptIdStr(fromUser || req.user);
    const toDeptId = getDeptIdStr(toUser);
    const fromDeptName = getDeptNameStr(fromUser || req.user);
    const toDeptName = getDeptNameStr(toUser);

    let isCrossDept = false;
    if (fromDeptId && toDeptId && mongoose.Types.ObjectId.isValid(fromDeptId) && mongoose.Types.ObjectId.isValid(toDeptId)) {
      isCrossDept = fromDeptId !== toDeptId;
    } else if (fromDeptName && toDeptName) {
      isCrossDept = fromDeptName !== toDeptName;
    }

    // Cross-department transfer: auto-route to sender's Reporting Manager (reportsTo), not a manual Management picker
    const senderReportingMgrRaw = fromUser?.reportsTo || req.user?.reportsTo || null;
    const senderReportingMgrId = senderReportingMgrRaw
      ? String(typeof senderReportingMgrRaw === 'object' ? (senderReportingMgrRaw._id || senderReportingMgrRaw.id || '') : senderReportingMgrRaw).trim()
      : '';
    const validReportingMgrId =
      senderReportingMgrId &&
      mongoose.Types.ObjectId.isValid(senderReportingMgrId) &&
      senderReportingMgrId !== String(req.user._id) &&
      senderReportingMgrId !== String(targetId)
        ? senderReportingMgrId
        : '';

    const needsMgmtApproval = isCrossDept || Boolean((requiresApproval || req.body.requiresMgmtApproval) && (validReportingMgrId || managementApprover || req.body.managementApproverId));
    const resolvedTransferApproverId = needsMgmtApproval
      ? (isCrossDept ? (validReportingMgrId || managementApprover || req.body.managementApproverId || undefined) : (managementApprover || req.body.managementApproverId || undefined))
      : undefined;

    const transfer = await Transfer.create({
      companyId,
      transactionId: bc.transactionId,
      barcode: normalizedBarcode,
      fromUser: req.user._id,
      toUser: targetId,
      fromDepartment: fromDeptVal,
      toDepartment: toDeptVal,
      type: isCrossDept ? 'cross_department' : 'internal',
      requiresApproval: needsMgmtApproval,
      managementApprover: resolvedTransferApproverId,
      status: needsMgmtApproval ? 'pending' : 'approved', // Same dept skips approval, goes straight to recipient for accept/reject
      remarks,
      gps,
      photos: photos || [],
      materialCondition: req.body.materialCondition || 'good',
      documents: req.body.documents || [],
    });

    bc.history.push({
      action: 'Transfer Initiated',
      user: req.user._id,
      remarks: remarks || (isCrossDept
        ? `Transfer initiated to ${toUser.fullName} (pending Reporting Manager approval)`
        : `Transfer initiated to ${toUser.fullName} (pending recipient acceptance)`),
    });
    if (isCrossDept) {
      bc.history.push({
        action: 'Transfer Pending Reporting Manager Approval',
        user: req.user._id,
        remarks: remarks || 'Awaiting reporting manager review/approval',
        timestamp: new Date()
      });
    } else {
      bc.history.push({
        action: 'Transfer Pending Acceptance',
        user: targetId,
        remarks: remarks || 'Employee request pending recipient acceptance',
        timestamp: new Date()
      });
    }
    await bc.save();
    lockAcquired = false;

    const targetMgmtId = resolvedTransferApproverId;
    if (needsMgmtApproval && targetMgmtId) {
      await createNotification(companyId,
        targetMgmtId,
        'transfer_pending_mgmt',
        'Transfer Approval Required',
        `${req.user.fullName} requested cross-department transfer of material ${normalizedBarcode} to ${toUser.fullName}`,
        bc.transactionId,
        normalizedBarcode
      );
    } else {
      await createNotification(companyId,
        targetId,
        'transfer_initiated',
        'Transfer Request',
        `${req.user.fullName} wants to transfer ${normalizedBarcode} to you`,
        bc.transactionId,
        normalizedBarcode
      );
    }

    try {
      const storeLeadId = await getStoreTeamLeadId(companyId);
      if (storeLeadId) {
        await createNotification(
          companyId,
          storeLeadId,
          'transfer_initiated_store',
          'Material Transfer Initiated',
          `Material ${normalizedBarcode} is being transferred from ${req.user.fullName} to ${toUser.fullName} for transaction ${bc.transactionId || 'N/A'}`,
          bc.transactionId,
          normalizedBarcode
        );
      }
    } catch (err) {
      console.error('Error notifying store lead about transfer:', err);
    }

    await AuditLog.create({
      companyId,
      action: 'TRANSFER_INITIATED',
      entity: 'Barcode',
      entityId: normalizedBarcode,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Material barcode transfer of ${normalizedBarcode} initiated by ${req.user.fullName} to ${toUser.fullName} (${isCrossDept ? 'Cross-Department' : 'Same-Department'}).`,
    });

    res.json({ message: 'Transfer initiated successfully.', transfer, success: true });
  } catch (error) {
    if (lockAcquired && lockedBarcode) {
      await releaseBarcodeLock(lockedBarcode, companyId, 'Transfer Pending');
    }
    console.error('Transfer error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

exports.handleTransfer = async (req, res) => {
  let claimedTransferId = null;
  let postedVoucherForRecovery = null;
  const companyId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    await syncStoreConfigCache();
    const { transferId, action, reason, gps } = req.body;

    if (!['accept', 'reject'].includes(action)) {
      return res.status(400).json({ message: 'Invalid action. Must be "accept" or "reject".' });
    }

    const transfer = await Transfer.findOne({ _id: transferId, companyId });
    if (!transfer) return res.status(404).json({ message: 'Transfer not found.' });

    if (['completed', 'rejected', 'cancelled'].includes(transfer.status)) {
      return res.status(400).json({ message: 'This transfer request has already been processed.' });
    }

    const isTargetMgmtApprover = transfer.managementApprover && transfer.managementApprover.toString() === req.user._id.toString();
    const isSuperOrAdmin = isUserStoreApprover(req.user) ||
      ['super_admin', 'superadmin', 'company_admin'].includes(req.user.role) ||
      req.user.scope === 'GLOBAL';
    const isGeneralManagementRole = (req.user.role === 'department_admin' && req.user.departmentAdminType === 'management') || req.user.role === 'admin' || req.user.role === 'company_admin' || req.user.role === 'management';

    // If transfer is cross-department and currently pending management approval
    if (transfer.status === 'pending' && (transfer.type === 'cross_department' || transfer.requiresApproval)) {
      const isAuthorizedMgmt = isSuperOrAdmin || isTargetMgmtApprover || (!transfer.managementApprover && isGeneralManagementRole);
      if (!isAuthorizedMgmt) {
        return res.status(403).json({ message: 'You are not the designated management approver for this transfer request.' });
      }

      if (action === 'accept') {
        const updatedTransfer = await Transfer.findOneAndUpdate(
          { _id: transfer._id, status: 'pending' },
          { $set: { status: 'approved', approvedBy: req.user._id, approvedAt: new Date() } },
          { new: true }
        );
        if (!updatedTransfer) return res.status(409).json({ message: 'Transfer has already been processed.' });

        const bc = await Barcode.findOne({ barcode: transfer.barcode, companyId });
        if (bc) {
          bc.history.push({
            action: 'Transfer Approved by Management',
            user: req.user._id,
            remarks: reason || 'Management approved transfer request',
            timestamp: new Date()
          });
          bc.history.push({
            action: 'Transfer Pending Acceptance',
            user: transfer.toUser,
            remarks: transfer.remarks || 'Employee request pending recipient acceptance',
            timestamp: new Date()
          });
          await bc.save();
        }

        await createNotification(companyId,
          transfer.toUser,
          'transfer_approved_mgt',
          'Transfer Approved by Management',
          `Management approved transfer of ${transfer.barcode}. You can now accept it.`,
          transfer.transactionId,
          transfer.barcode
        );

        await AuditLog.create({
          companyId,
          action: 'TRANSFER_APPROVED',
          entity: 'Transfer',
          entityId: transfer.barcode,
          user: req.user._id,
          userName: req.user.fullName,
          description: `Cross-department material transfer of barcode ${transfer.barcode} approved by management (${req.user.fullName}).`,
        });

        return res.json({ message: 'Transfer approved by management.', transfer: updatedTransfer });
      } else if (action === 'reject') {
        const updatedTransfer = await Transfer.findOneAndUpdate(
          { _id: transfer._id, status: 'pending' },
          { $set: { status: 'rejected', rejectedBy: req.user._id, rejectionReason: reason } },
          { new: true }
        );
        if (!updatedTransfer) return res.status(409).json({ message: 'Transfer has already been processed.' });

        const bc = await Barcode.findOne({ barcode: transfer.barcode, companyId });
        if (bc) {
          bc.status = 'Active';
          bc.history.push({
            action: 'Transfer Rejected by Management',
            user: req.user._id,
            remarks: reason,
          });
          await bc.save();
        }

        await createNotification(companyId,
          transfer.fromUser,
          'transfer_rejected_mgt',
          'Transfer Rejected by Management',
          `Management rejected transfer of ${transfer.barcode}: ${reason}`,
          transfer.transactionId,
          transfer.barcode
        );

        await AuditLog.create({
          companyId,
          action: 'TRANSFER_REJECTED',
          entity: 'Transfer',
          entityId: transfer.barcode,
          user: req.user._id,
          userName: req.user.fullName,
          description: `Cross-department material transfer of barcode ${transfer.barcode} rejected by management (${req.user.fullName}): ${reason || 'N/A'}.`,
        });

        return res.json({ message: 'Transfer rejected by management.', transfer: updatedTransfer });
      }
    }

    // Recipient accepting/rejecting (Super Admin / Company Admin can override)
    if (!isSuperOrAdmin && transfer.toUser.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'You are not authorized to respond to this transfer.' });
    }

    if (action === 'accept') {
      // Atomic claim prevents duplicate concurrent acceptance and duplicate Tally vouchers
      const claimedTransfer = await Transfer.findOneAndUpdate(
        {
          _id: transfer._id,
          status: { $in: ['pending', 'approved'] },
          tallyOperationState: { $ne: 'posting' }
        },
        { $set: { tallyOperationState: 'posting' } },
        { new: true }
      );
      if (!claimedTransfer) {
        return res.status(409).json({ message: 'This transfer is already being processed or has been completed.' });
      }
      claimedTransferId = claimedTransfer._id;
      postedVoucherForRecovery = claimedTransfer.tallyVoucherNumber || null;

      const bc = await Barcode.findOne({ barcode: claimedTransfer.barcode, companyId });
      if (!bc) {
        await Transfer.updateOne({ _id: claimedTransfer._id }, { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } });
        return res.status(404).json({ message: 'Associated barcode not found.' });
      }

      const User = require('../../../models/User');
      const fromUserObj = await User.findOne({ _id: claimedTransfer.fromUser, companyId });
      const toUserObj = await User.findOne({ _id: claimedTransfer.toUser, companyId });

      // TALLY-FIRST + CRASH RECOVERY: Post Godown Transfer BEFORE mutating barcode ownership in DB
      let voucherNum = claimedTransfer.tallyVoucherNumber || null;
      if (!voucherNum) {
        try {
          const tallyController = require('./tally.controller');
          const TransactionModel = require('../models/Transaction');
          const parentTxn = await TransactionModel.findOne({ transactionId: claimedTransfer.transactionId, companyId });
          let matchedMat = null;
          if (parentTxn && Array.isArray(parentTxn.materials)) {
            matchedMat = parentTxn.materials.find(m =>
              m.barcodes && m.barcodes.some(b => {
                const bStr = typeof b === 'string' ? b : (b.barcode || '');
                return bStr === claimedTransfer.barcode;
              })
            );
          }
          const materialForTally = [{
            name: matchedMat ? matchedMat.name : (bc.materialName || 'Unknown Material'),
            quantity: 1,
            unit: matchedMat ? matchedMat.unit : (bc.unit || 'pcs'),
            price: matchedMat ? matchedMat.price : (bc.price || 0),
            barcodes: [claimedTransfer.barcode]
          }];
          const defaultStoreGodown = await getConfiguredStoreGodown(companyId);
          const sourceGodown = fromUserObj?.fullName || defaultStoreGodown;
          const destGodown = toUserObj?.fullName || 'Main Location';
          const transferVoucherDate = claimedTransfer.createdAt || new Date();

          const queueRes = await executeOrQueueVoucher({
            companyId,
            idempotencyKey: `transfer:${claimedTransfer._id}`,
            voucherType: 'GODOWN_TRANSFER',
            flowLabel: `Barcode Transfer (${claimedTransfer.barcode})`,
            payload: {
              narrationId: claimedTransfer._id.toString(),
              flowType: 'transfer',
              sourceGodown,
              destinationGodown: destGodown,
              materials: materialForTally,
              voucherDate: transferVoucherDate,
              companyId,
            },
            sourceModel: 'Transfer',
            sourceId: claimedTransfer._id,
            queuedBy: req.user?._id,
            executeFn: () =>
              tallyController.createTallyGodownTransfer(
                claimedTransfer._id.toString(),
                'transfer',
                sourceGodown,
                destGodown,
                materialForTally,
                transferVoucherDate,
                companyId
              ),
          });

          if (!queueRes.ok) {
            console.error('Tally godown transfer error during transfer accept:', queueRes.error);
            await Transfer.updateOne({ _id: claimedTransfer._id }, { $set: { tallyOperationState: 'failed' } });
            return res.status(400).json({ message: `Tally Godown Transfer failed: ${queueRes.error}. Barcode custody was not changed.` });
          }

          voucherNum = queueRes.voucherNumber;
          const transferOpState = queueRes.pendingSync ? 'pending_sync' : 'posted';

          // Persist Tally voucher (or Pending Sync marker) immediately for crash recovery
          postedVoucherForRecovery = voucherNum;
          await Transfer.updateOne(
            { _id: claimedTransfer._id },
            { $set: { tallyVoucherNumber: voucherNum, tallyOperationState: transferOpState } }
          );
        } catch (tallyErr) {
          console.error('Tally godown transfer error during transfer accept:', tallyErr.message);
          await Transfer.updateOne({ _id: claimedTransfer._id }, { $set: { tallyOperationState: 'failed' } });
          return res.status(400).json({ message: `Tally Godown Transfer failed: ${tallyErr.message}. Barcode custody was not changed.` });
        }
      }

      // Now commit DB ownership & transfer completion
      claimedTransfer.status = 'completed';
      claimedTransfer.tallyVoucherNumber = voucherNum;
      claimedTransfer.tallyOperationState = voucherNum === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted';
      if (Array.isArray(req.body.photos)) {
        claimedTransfer.photos = req.body.photos
          .map((p) => (typeof p === 'string' ? { url: p, capturedAt: new Date() } : (p && p.url ? { url: p.url, capturedAt: p.capturedAt || new Date() } : null)))
          .filter(Boolean);
      }
      if (req.body.materialCondition) {
        const normCond = String(req.body.materialCondition).trim();
        if (normCond) {
          claimedTransfer.materialCondition = normCond;
        }
      }
      if (Array.isArray(req.body.documents)) {
        claimedTransfer.documents = req.body.documents
          .map((d) => (typeof d === 'string'
            ? { url: d, name: d.split('/').pop() || 'Document', type: 'document', uploadedAt: new Date() }
            : (d && d.url ? {
              url: d.url,
              name: d.name || 'Document',
              type: d.type || 'document',
              mime: d.mime || '',
              size: typeof d.size === 'number' ? d.size : undefined,
              uploadedAt: d.uploadedAt || new Date(),
            } : null)))
          .filter(Boolean);
      }

      const transferVoucherRemark = `Transfer accepted (Tally Voucher: ${voucherNum})`;
      const alreadyAppliedToBarcode =
        bc.owner &&
        claimedTransfer.toUser &&
        bc.owner.toString() === claimedTransfer.toUser.toString() &&
        Array.isArray(bc.ownershipHistory) &&
        bc.ownershipHistory.some((entry) => entry && entry.remarks === transferVoucherRemark);

      bc.owner = claimedTransfer.toUser;
      bc.ownerDepartment = claimedTransfer.toDepartment;
      bc.status = 'Active';
      if (!alreadyAppliedToBarcode) {
        bc.transferCount = (Number(bc.transferCount) || 0) + 1;
        bc.ownershipHistory.push({
          user: claimedTransfer.toUser,
          department: claimedTransfer.toDepartment,
          action: 'transferred',
          remarks: transferVoucherRemark,
        });
        const receivedCondition = claimedTransfer.materialCondition || 'good';
        const firstPhotoUrl = Array.isArray(claimedTransfer.photos) && claimedTransfer.photos[0]?.url
          ? claimedTransfer.photos[0].url
          : '';
        bc.history.push({
          action: 'Transfer Accepted',
          user: req.user._id,
          remarks: reason || `Transfer accepted (Condition: ${receivedCondition}, Voucher: ${voucherNum})`,
          gps,
          photo: firstPhotoUrl,
        });
      }
      await bc.save();

      const TransactionModel = require('../models/Transaction');
      await TransactionModel.updateOne(
        { companyId, transactionId: claimedTransfer.transactionId, 'materials.barcodes.barcode': claimedTransfer.barcode },
        { $set: { 'materials.$[].barcodes.$[bc].owner': claimedTransfer.toUser } },
        { arrayFilters: [{ 'bc.barcode': claimedTransfer.barcode }] }
      );

      await claimedTransfer.save();

      await createNotification(companyId,
        claimedTransfer.fromUser,
        'transfer_success_sender',
        'Material Transferred Successfully',
        `Material ${bc.materialName || 'Material'} (Barcode: ${claimedTransfer.barcode}) transferred successfully from you to ${toUserObj?.fullName || 'Recipient'}.`,
        claimedTransfer.transactionId,
        claimedTransfer.barcode
      );
      await createNotification(companyId,
        claimedTransfer.toUser,
        'transfer_success_recipient',
        'Material Transferred Successfully',
        `Material ${bc.materialName || 'Material'} (Barcode: ${claimedTransfer.barcode}) transferred successfully to you from ${fromUserObj?.fullName || 'Sender'}.`,
        claimedTransfer.transactionId,
        claimedTransfer.barcode
      );

      await AuditLog.create({
        companyId,
        action: 'TRANSFER_COMPLETED',
        entity: 'Barcode',
        entityId: claimedTransfer.barcode,
        user: req.user._id,
        userName: req.user.fullName,
        description: `Material barcode ${claimedTransfer.barcode} transfer accepted by recipient ${req.user.fullName}. Tally Voucher: ${voucherNum}. Custody updated.`,
      });

      try {
        const storeLeadId = await getStoreTeamLeadId(companyId);
        if (storeLeadId) {
          await createNotification(
            companyId,
            storeLeadId,
            'transfer_status_update_store',
            'Material Transferred',
            `Material ${bc.materialName} (Barcode: ${claimedTransfer.barcode}) was transferred from ${fromUserObj?.fullName || 'Sender'} to ${toUserObj?.fullName || 'Recipient'}.`,
            claimedTransfer.transactionId,
            claimedTransfer.barcode
          );
        }
      } catch (_) { }

      return res.json({ message: 'Transfer accepted.', transfer: claimedTransfer, tallyVoucherNumber: voucherNum });
    } else if (action === 'reject') {
      const updatedTransfer = await Transfer.findOneAndUpdate(
        { _id: transfer._id, status: { $in: ['pending', 'approved'] } },
        { $set: { status: 'rejected', rejectedBy: req.user._id, rejectionReason: reason } },
        { new: true }
      );
      if (!updatedTransfer) {
        return res.status(409).json({ message: 'This transfer request has already been processed.' });
      }

      const bc = await Barcode.findOne({ barcode: updatedTransfer.barcode, companyId });
      if (bc) {
        bc.status = 'Active';
        bc.history.push({
          action: 'Transfer Rejected',
          user: req.user._id,
          remarks: reason,
        });
        await bc.save();
      }

      await createNotification(companyId,
        updatedTransfer.fromUser,
        'transfer_rejected',
        'Transfer Rejected',
        `Transfer of ${updatedTransfer.barcode} was rejected: ${reason}`,
        updatedTransfer.transactionId,
        updatedTransfer.barcode
      );

      await AuditLog.create({
        companyId,
        action: 'TRANSFER_REJECTED',
        entity: 'Barcode',
        entityId: updatedTransfer.barcode,
        user: req.user._id,
        userName: req.user.fullName,
        description: `Material barcode ${updatedTransfer.barcode} transfer rejected by recipient ${req.user.fullName}: ${reason || 'N/A'}.`,
      });

      return res.json({ message: 'Transfer rejected.', transfer: updatedTransfer });
    }
  } catch (error) {
    if (claimedTransferId) {
      await Transfer.updateOne(
        { _id: claimedTransferId, status: { $in: ['pending', 'approved'] } },
        { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } }
      ).catch(() => { });
    }
    console.error('Handle transfer error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Return barcode to store
 */
exports.returnBarcode = async (req, res) => {
  let lockAcquired = false;
  let lockedBarcode = '';
  const companyId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    await syncStoreConfigCache();
    const { barcode, reason, condition, remarks, gps, photos, returnHandler, handlerId, otherHandlerName, returnMethod } = req.body;
    const cleanOtherHandlerName = String(otherHandlerName || '').trim();
    const rawHandlerId = returnHandler || handlerId;
    const isOtherReturnHandler =
      returnMethod === 'handler' &&
      (String(rawHandlerId || '').trim().toUpperCase() === 'OTHER' || (!rawHandlerId && Boolean(cleanOtherHandlerName)));
    if (isOtherReturnHandler && !cleanOtherHandlerName) {
      return res.status(400).json({ message: 'Please enter the external handler name.' });
    }
    const normalizedBarcode = barcode ? barcode.trim().toUpperCase() : '';
    if (!normalizedBarcode) return res.status(400).json({ message: 'Barcode is required.' });

    const existingBc = await Barcode.findOne({ barcode: normalizedBarcode, companyId });
    if (!existingBc) return res.status(404).json({ message: 'Barcode not found.' });
    if (!['Active', 'Exchanged'].includes(existingBc.status)) {
      return res.status(400).json({ message: `Barcode cannot be returned (current status: ${existingBc.status}).` });
    }

    const isSuperOrCompanyAdmin = isUserStoreApprover(req.user) || ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(req.user.role) || req.user.scope === 'GLOBAL';
    if (!isSuperOrCompanyAdmin && existingBc.owner && existingBc.owner.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'You are not the owner of this barcode.' });
    }

    const pendingError = await checkBarcodePendingActions(normalizedBarcode, companyId);
    if (pendingError) {
      return res.status(400).json({ message: pendingError });
    }

    if (existingBc.transactionId) {
      const txn = await Transaction.findOne({ transactionId: existingBc.transactionId, companyId });
      if (txn && !['active', 'partially_returned', 'ready_for_return_checklist', 'closed'].includes(txn.status)) {
        return res.status(400).json({ message: 'Cannot return barcode before the material is fully delivered and received.' });
      }
    }

    let targetStoreUserId = null;
    const StoreConfig = require('../../../models/StoreConfiguration');
    const storeConfig = await StoreConfig.findOne({ companyId }).populate('teamLead', 'name fullName');
    if (storeConfig && storeConfig.teamLead) {
      targetStoreUserId = storeConfig.teamLead._id;
    } else {
      return res.status(400).json({ message: 'Store configuration or Store Team Lead is missing. Please configure it in the admin panel.' });
    }

    // ATOMIC LOCK: Active/Exchanged -> Return Pending
    const bc = await acquireBarcodeLock(normalizedBarcode, companyId, 'Return Pending', req.user._id, isSuperOrCompanyAdmin, ['Active', 'Exchanged']);
    if (!bc) {
      return res.status(400).json({ message: 'Barcode is no longer returnable or already locked by another pending action.' });
    }
    lockAcquired = true;
    lockedBarcode = normalizedBarcode;

    const isDirectToStore = returnMethod === 'direct' || (!isOtherReturnHandler && !rawHandlerId);
    const finalReturnHandler = (isDirectToStore || isOtherReturnHandler) ? null : rawHandlerId;
    const status = finalReturnHandler ? 'handler_assigned' : 'pending';

    const returnDoc = await Return.create({
      companyId,
      transactionId: bc.transactionId,
      barcode: normalizedBarcode,
      fromUser: req.user._id,
      returnHandler: finalReturnHandler,
      otherHandlerName: isOtherReturnHandler ? cleanOtherHandlerName : '',
      store: targetStoreUserId,
      returnMethod: isDirectToStore ? 'direct' : 'handler',
      status,
      reason: reason || remarks,
      condition: condition || 'good',
      remarks: remarks || reason,
      gps,
      photos: photos || [],
      documents: req.body.documents || [],
    });

    let handlerUser = null;
    if (finalReturnHandler) {
      const UserModel = require('../../../models/User');
      handlerUser = await UserModel.findOne({ _id: finalReturnHandler, companyId });
    }

    bc.history.push({
      action: finalReturnHandler
        ? 'Return Requested (Via Handler)'
        : (isOtherReturnHandler ? `Return Requested (External Handler: ${cleanOtherHandlerName})` : 'Return Requested (Direct to Store)'),
      user: req.user._id,
      remarks: reason || (finalReturnHandler ? 'Return via handler requested' : (isOtherReturnHandler ? `Return via external handler (${cleanOtherHandlerName}) directly to store` : 'Direct return to store requested')),
      gps,
      metadata: finalReturnHandler ? {
        handlerId: finalReturnHandler,
        handlerName: handlerUser ? handlerUser.fullName : 'Handler'
      } : (isOtherReturnHandler ? {
        method: 'external_handler_to_store',
        otherHandlerName: cleanOtherHandlerName,
        targetStoreId: targetStoreUserId
      } : {
        method: 'direct_to_store',
        targetStoreId: targetStoreUserId
      })
    });
    await bc.save();
    lockAcquired = false;

    await AuditLog.create({
      companyId,
      action: 'RETURN_REQUEST',
      entity: 'Barcode',
      entityId: normalizedBarcode,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Return requested for ${normalizedBarcode} (Method: ${finalReturnHandler ? 'Via Handler' : (isOtherReturnHandler ? `External Handler: ${cleanOtherHandlerName}` : 'Direct to Store')})`,
    });

    if (finalReturnHandler) {
      await createNotification(companyId,
        finalReturnHandler,
        'handler_assigned',
        'Return Delivery Assigned',
        `You have been assigned to collect and return barcode ${normalizedBarcode} to store`,
        bc.transactionId,
        normalizedBarcode
      );

      if (bc.transactionId) {
        const parentTxn = await Transaction.findOne({ transactionId: bc.transactionId, companyId });
        if (parentTxn) {
          parentTxn.handler = finalReturnHandler;
          if (!parentTxn.chatMembers.includes(finalReturnHandler)) {
            parentTxn.chatMembers.push(finalReturnHandler);
          }
          const handlerName = handlerUser ? handlerUser.fullName : 'Handler';
          parentTxn.timeline.push({
            action: 'Handler Assigned',
            remarks: remarks || `Assigned return handler: ${handlerName}`,
            user: req.user._id,
          });
          await parentTxn.save();
        }
      }
    } else {
      try {
        const particularStoreUserId = targetStoreUserId || (await getStoreTeamLeadId(companyId));
        if (particularStoreUserId) {
          await createNotification(
            companyId,
            particularStoreUserId,
            'return_requested_store',
            isOtherReturnHandler ? 'Return Request via External Handler' : 'Direct Return Request Submitted',
            isOtherReturnHandler
              ? `${req.user.fullName || req.user.name || 'Employee'} submitted a return request for barcode ${normalizedBarcode} via external handler (${cleanOtherHandlerName}). Material awaiting physical store inspection.`
              : `${req.user.fullName || req.user.name || 'Employee'} submitted a direct return request for barcode ${normalizedBarcode}. Material awaiting physical store inspection.`,
            bc.transactionId,
            normalizedBarcode
          );
        }
      } catch (notifErr) {
        console.warn('Could not notify store user of direct return:', notifErr.message);
      }
    }

    res.json({
      message: isOtherReturnHandler
        ? `Return request submitted to Store via external handler (${cleanOtherHandlerName}).`
        : (isDirectToStore
          ? 'Return request submitted directly to Store. Please hand over the material at Store for physical inspection.'
          : 'Return request submitted. Assigned handler will collect item.'),
      return: returnDoc
    });
  } catch (error) {
    if (lockAcquired && lockedBarcode) {
      await releaseBarcodeLock(lockedBarcode, companyId, 'Return Pending');
    }
    console.error('Return barcode error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Return Multiple Barcodes in a single atomic all-or-nothing bulk request
 */
exports.returnMultipleBarcodes = async (req, res) => {
  const lockedBarcodes = [];
  const companyId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    await syncStoreConfigCache();
    const {
      barcodesToReturn,
      barcodes,
      transactionId,
      returnMethod,
      handlerId,
      returnHandler,
      otherHandlerName,
      reason,
      condition,
      remarks,
      photos,
      photoUrl,
      coordinates,
      documents
    } = req.body;

    const bList = barcodesToReturn || barcodes || [];
    if (!Array.isArray(bList) || bList.length === 0) {
      return res.status(400).json({ message: 'No barcodes provided for bulk return.' });
    }

    const normalizedList = bList.map((bItem) => (
      typeof bItem === 'string' ? bItem.trim().toUpperCase() : String(bItem?.barcode || '').trim().toUpperCase()
    ));
    if (normalizedList.some((b) => !b)) {
      return res.status(400).json({ message: 'All entries in bulk return must contain valid non-empty barcodes.' });
    }
    if (new Set(normalizedList).size !== normalizedList.length) {
      return res.status(400).json({ message: 'Duplicate barcodes found in bulk return request.' });
    }

    const StoreConfig = require('../../../models/StoreConfiguration');
    const storeConfig = await StoreConfig.findOne({ companyId }).select('teamLead').lean();
    if (!storeConfig || !storeConfig.teamLead) {
      return res.status(400).json({ message: 'Store configuration or Store Team Lead is missing.' });
    }

    // Strict custodian ownership: Store TL / Store users CANNOT bulk-return another employee's active barcodes
    const isSuperOrCompanyAdmin = ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(req.user.role) || req.user.scope === 'GLOBAL';

    // UPFRONT VALIDATION OF EVERY BARCODE (all-or-nothing; zero partial returns)
    const validatedBarcodes = [];
    for (const barcodeStr of normalizedList) {
      const bc = await Barcode.findOne({ barcode: barcodeStr, companyId });
      if (!bc) {
        return res.status(400).json({ message: `Barcode "${barcodeStr}" was not found.` });
      }
      if (!isSuperOrCompanyAdmin && bc.owner && bc.owner.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: `You are not the owner of barcode "${barcodeStr}".` });
      }
      if (!['Active', 'Exchanged'].includes(bc.status)) {
        return res.status(400).json({ message: `Barcode "${barcodeStr}" cannot be returned (current status: ${bc.status}).` });
      }
      const pendingError = await checkBarcodePendingActions(barcodeStr, companyId);
      if (pendingError) {
        return res.status(400).json({ message: `Barcode "${barcodeStr}": ${pendingError}` });
      }
      if (bc.transactionId) {
        const txn = await Transaction.findOne({ transactionId: bc.transactionId, companyId });
        if (txn && !['active', 'partially_returned', 'ready_for_return_checklist', 'closed'].includes(txn.status)) {
          return res.status(400).json({ message: `Barcode "${barcodeStr}" cannot be returned before its transaction is delivered and received.` });
        }
      }
      validatedBarcodes.push(bc);
    }

    // ATOMICALLY LOCK ALL BARCODES (rollback all if any single lock loses a race)
    const lockedDocs = [];
    for (const bc of validatedBarcodes) {
      const locked = await acquireBarcodeLock(bc.barcode, companyId, 'Return Pending', req.user._id, isSuperOrCompanyAdmin, ['Active', 'Exchanged']);
      if (!locked) {
        for (const prevBc of lockedBarcodes) {
          await releaseBarcodeLock(prevBc, companyId, 'Return Pending');
        }
        return res.status(409).json({ message: `Barcode "${bc.barcode}" was modified concurrently and cannot be locked for bulk return.` });
      }
      lockedBarcodes.push(bc.barcode);
      lockedDocs.push(locked);
    }

    const cleanOtherHandlerName = String(otherHandlerName || '').trim();
    const rawBulkHandlerId = handlerId || returnHandler;
    const isOtherBulkHandler =
      returnMethod === 'handler' &&
      (String(rawBulkHandlerId || '').trim().toUpperCase() === 'OTHER' || (!rawBulkHandlerId && Boolean(cleanOtherHandlerName)));
    if (isOtherBulkHandler && !cleanOtherHandlerName) {
      for (const prevBc of lockedBarcodes) {
        await releaseBarcodeLock(prevBc, companyId, 'Return Pending');
      }
      return res.status(400).json({ message: 'Please enter the external handler name.' });
    }

    const finalHandler = (returnMethod === 'handler' && !isOtherBulkHandler) ? rawBulkHandlerId : null;
    const returnStatus = finalHandler ? 'handler_assigned' : 'pending';
    const crypto = require('crypto');
    const bulkReturnId = `BULK-RET-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const returnDocs = [];
    for (const bc of lockedDocs) {
      const returnDoc = await Return.create({
        companyId,
        transactionId: bc.transactionId || transactionId,
        bulkReturnId,
        barcode: bc.barcode,
        fromUser: req.user._id,
        returnHandler: finalHandler,
        otherHandlerName: isOtherBulkHandler ? cleanOtherHandlerName : '',
        store: storeConfig.teamLead,
        returnMethod: (finalHandler || isOtherBulkHandler) ? 'handler' : 'direct',
        status: returnStatus,
        reason: reason || remarks || 'Bulk Return',
        condition: condition || 'good',
        remarks: remarks || reason,
        gps: coordinates ? { lat: coordinates[1], lng: coordinates[0] } : undefined,
        photos: photos || (photoUrl ? [{ url: photoUrl }] : []),
        documents: documents || [],
      });

      bc.history.push({
        action: finalHandler
          ? 'Return Requested (Via Handler)'
          : (isOtherBulkHandler ? `Return Requested (External Handler: ${cleanOtherHandlerName})` : 'Return Requested (Direct Store)'),
        user: req.user._id,
        remarks: remarks || reason || 'Bulk return to store requested',
      });
      await bc.save();
      returnDocs.push(returnDoc);
    }

    lockedBarcodes.length = 0;

    try {
      const actorName = req.user.fullName || req.user.name || 'Employee';
      const primaryTxnId = returnDocs[0]?.transactionId || transactionId || '';
      const primaryBarcode = returnDocs[0]?.barcode || '';
      if (finalHandler) {
        await createNotification(
          companyId,
          finalHandler,
          'handler_assigned',
          'Bulk Return Delivery Assigned',
          `${actorName} assigned you to collect and return ${returnDocs.length} item(s) to Store.`,
          primaryTxnId,
          primaryBarcode
        );
      } else if (storeConfig.teamLead) {
        await createNotification(
          companyId,
          storeConfig.teamLead,
          'return_requested_store',
          isOtherBulkHandler ? 'Bulk Return via External Handler' : 'Direct Bulk Return Submitted',
          isOtherBulkHandler
            ? `${actorName} submitted ${returnDocs.length} return item(s) via external handler (${cleanOtherHandlerName}). Awaiting physical store inspection.`
            : `${actorName} submitted ${returnDocs.length} direct return item(s) to Store. Awaiting physical store inspection.`,
          primaryTxnId,
          primaryBarcode
        );
      }
    } catch (notifErr) {
      console.warn('Could not notify on bulk return:', notifErr.message);
    }

    res.json({
      success: true,
      message: isOtherBulkHandler
        ? `Submitted ${returnDocs.length} return request(s) directly to Store via external handler (${cleanOtherHandlerName}).`
        : `Submitted ${returnDocs.length} return request(s).`,
      returns: returnDocs,
      bulkReturnId
    });
  } catch (error) {
    for (const bcStr of lockedBarcodes) {
      await releaseBarcodeLock(bcStr, companyId, 'Return Pending');
    }
    console.error('Return multiple barcodes error:', error);
    res.status(500).json({ message: 'Server error during bulk return.' });
  }
};

/**
 * Store accepts return — creates Tally Godown Transfer voucher FIRST, then updates DB
 */
exports.acceptReturn = async (req, res) => {
  let claimedReturnId = null;
  let postedVoucherForRecovery = null;

  try {
    const { returnId } = req.params;
    if (!mongoose.isValidObjectId(returnId)) {
      return res.status(400).json({ success: false, message: 'Invalid return ID.' });
    }
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    const authorizedStore = await isStoreOperationalUser(req.user, companyId);
    if (!authorizedStore) {
      return res.status(403).json({ message: 'Only authorized Store users can accept returns.' });
    }

    const returnFilter = { _id: returnId };
    if (req.user?.scope !== 'GLOBAL' && !['super_admin', 'superadmin'].includes(req.user?.role) && companyId) {
      returnFilter.companyId = companyId;
    }

    const returnDoc = await Return.findOneAndUpdate(
      {
        ...returnFilter,
        status: { $in: ['pending', 'store_received'] },
        tallyOperationState: { $ne: 'posting' }
      },
      { $set: { tallyOperationState: 'posting' } },
      { new: true }
    );

    if (!returnDoc) {
      const existing = await Return.findOne(returnFilter).select('status tallyOperationState');
      if (!existing) return res.status(404).json({ message: 'Return not found.' });
      if (existing.tallyOperationState === 'posting') {
        return res.status(409).json({ message: 'This return is currently being processed.' });
      }
      return res.status(400).json({ message: `Return cannot be accepted from "${existing.status}" status.` });
    }

    claimedReturnId = returnDoc._id;
    postedVoucherForRecovery = returnDoc.tallyVoucherNumber || null;

    const targetCompId = returnDoc.companyId || companyId;

    const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
    if (!bc) {
      await Return.updateOne({ _id: returnDoc._id }, { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } });
      return res.status(404).json({ message: `Barcode ${returnDoc.barcode} not found.` });
    }

    // Defer Tally Return Godown Transfer voucher creation strictly until Store TL Final Checklist Approval
    // (storeTask.controller.js -> approveTask) so Send-Back never leaves orphaned vouchers in TallyPrime.
    const existingVoucherNumber = returnDoc.tallyVoucherNumber || null;

    returnDoc.status = 'ready_for_return_checklist';
    returnDoc.store = req.user._id;
    returnDoc.receivedAt = new Date();
    returnDoc.tallyOperationState = existingVoucherNumber
      ? (existingVoucherNumber === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted')
      : 'none';
    if (req.body.remarks) returnDoc.remarks = req.body.remarks;
    if (req.body.documents) returnDoc.documents = req.body.documents;
    if (req.body.photos) returnDoc.photos = req.body.photos;
    if (req.body.condition) returnDoc.condition = req.body.condition;
    if (returnDoc.pendingHandlerTransfer) {
      returnDoc.pendingHandlerTransfer.status = 'accepted';
      returnDoc.pendingHandlerTransfer.resolvedAt = new Date();
    }
    await returnDoc.save();

    if (returnDoc.transactionId) {
      await Transaction.updateOne(
        { transactionId: returnDoc.transactionId, ...(targetCompId ? { companyId: targetCompId } : {}) },
        {
          $set: {
            status: 'ready_for_return_checklist',
            assignedStoreUser: req.user._id
          }
        }
      );
    }

    const StoreTask = require('../models/StoreTask');
    const openTaskFilter = {
      taskType: 'RETURN',
      status: { $ne: 'APPROVED' },
      ...(targetCompId ? { companyId: targetCompId } : {}),
    };
    let storeTask = await StoreTask.findOne({
      ...openTaskFilter,
      $or: [
        { returnId: returnDoc._id },
        { returnIds: returnDoc._id },
      ],
    });
    // If part of a bulk return, reuse the open StoreTask of any sibling return so looping acceptReturn never creates orphaned duplicate StoreTasks
    if (!storeTask && returnDoc.bulkReturnId) {
      const siblingReturns = await Return.find({
        bulkReturnId: returnDoc.bulkReturnId,
        ...(targetCompId ? { companyId: targetCompId } : {}),
      }).select('_id').lean();
      const siblingIds = siblingReturns.map((s) => s._id);
      if (siblingIds.length > 0) {
        storeTask = await StoreTask.findOne({
          ...openTaskFilter,
          $or: [
            { returnId: { $in: siblingIds } },
            { returnIds: { $in: siblingIds } },
          ],
        });
      }
    }

    const checklistData = {
      remarks: req.body.remarks || '',
      documents: req.body.documents || [],
      photos: req.body.photos || [],
      receipts: req.body.receipts || [
        {
          barcode: returnDoc.barcode,
          returnId: returnDoc._id,
          condition: req.body.condition || returnDoc.condition || 'good',
          remarks: req.body.remarks || '',
          photos: req.body.photos || [],
          documents: req.body.documents || [],
        }
      ],
      submittedAt: new Date(),
      submittedBy: req.user._id,
      submittedByName: req.user.fullName || req.user.name || 'Store Employee',
    };

    if (storeTask) {
      storeTask.status = 'SUBMITTED_FOR_CHECK';
      const existingReceipts = Array.isArray(storeTask.checklistData?.receipts) ? storeTask.checklistData.receipts : [];
      const mergedReceipts = [
        ...existingReceipts.filter((rc) => String(rc.returnId) !== String(returnDoc._id)),
        ...(checklistData.receipts || []),
      ];
      storeTask.checklistData = { ...checklistData, receipts: mergedReceipts };
      if (existingVoucherNumber) {
        storeTask.tallyVoucherNumber = existingVoucherNumber;
        storeTask.tallyOperationState = existingVoucherNumber === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted';
      } else {
        storeTask.tallyVoucherNumber = null;
        storeTask.tallyOperationState = 'none';
      }
      const existingIds = Array.isArray(storeTask.returnIds) ? storeTask.returnIds.map((id) => String(id)) : [];
      if (!existingIds.includes(String(returnDoc._id))) {
        storeTask.returnIds = [...(storeTask.returnIds || []), returnDoc._id];
      }
      if (!storeTask.returnId) storeTask.returnId = returnDoc._id;
      await storeTask.save();
    } else {
      let targetTxn = null;
      if (returnDoc.transactionId) {
        targetTxn = await Transaction.findOne({ transactionId: returnDoc.transactionId, ...(targetCompId ? { companyId: targetCompId } : {}) });
      }
      storeTask = await StoreTask.create({
        companyId: targetCompId,
        transactionId: targetTxn ? targetTxn._id : null,
        taskType: 'RETURN',
        returnId: returnDoc._id,
        returnIds: [returnDoc._id],
        assignedTo: req.user._id,
        assignedBy: req.user._id,
        status: 'SUBMITTED_FOR_CHECK',
        escalated: true,
        ...(existingVoucherNumber ? { tallyVoucherNumber: existingVoucherNumber } : {}),
        tallyOperationState: existingVoucherNumber
          ? (existingVoucherNumber === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted')
          : 'none',
        checklistData
      });
    }

    res.json({
      success: true,
      message: 'Return submitted for Store Team Lead final checklist verification. Tally voucher will post upon TL approval.',
      status: 'ready_for_return_checklist',
      return: returnDoc,
      transactionId: returnDoc.transactionId || null,
      storeTaskId: storeTask?._id,
      tallyVoucherNumber: existingVoucherNumber
    });
  } catch (error) {
    if (claimedReturnId) {
      await Return.updateOne(
        { _id: claimedReturnId, status: { $in: ['pending', 'store_received'] } },
        { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } }
      ).catch(() => { });
    }
    console.error('Accept return error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Store / Admin rejects return request
 */
exports.rejectReturn = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const { returnId } = req.params;
    const { remarks, reason } = req.body;
    const rejectReason = remarks || reason || 'Rejected by Store / Admin';

    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const isAuthorized = await isStoreOperationalUser(req.user, companyId);
    if (!isAuthorized) {
      return res.status(403).json({ message: 'Only Store users or Admins can reject return requests.' });
    }

    const uRole = String(req.user?.role || '').toLowerCase().trim();
    const isSuper = req.user?.scope === 'GLOBAL' || req.user?.isSuperAdmin === true || ['super_admin', 'superadmin', 'tcsa1'].includes(uRole);

    const returnFilter = { _id: returnId };
    if (!isSuper && companyId) {
      returnFilter.companyId = companyId;
    }
    const returnDoc = await Return.findOne(returnFilter);
    if (!returnDoc) return res.status(404).json({ message: 'Return not found.' });

    if (['completed', 'rejected', 'cancelled'].includes(returnDoc.status)) {
      return res.status(400).json({ message: `Return request is already ${returnDoc.status}.` });
    }

    if (returnDoc.status === 'ready_for_return_checklist' || returnDoc.tallyVoucherNumber) {
      return res.status(400).json({ message: 'Cannot reject return after Tally Godown Transfer voucher has been posted.' });
    }

    const targetCompId = returnDoc.companyId || companyId;

    returnDoc.status = 'rejected';
    returnDoc.returnHandler = null;
    returnDoc.rejectedBy = req.user._id;
    returnDoc.rejectionReason = rejectReason;
    returnDoc.rejectedAt = new Date();
    if (returnDoc.pendingHandlerTransfer) {
      returnDoc.pendingHandlerTransfer.status = 'rejected';
      returnDoc.pendingHandlerTransfer.rejectReason = rejectReason;
      returnDoc.pendingHandlerTransfer.resolvedAt = new Date();
    }
    await returnDoc.save();

    const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
    if (bc) {
      bc.status = 'Active';
      bc.history.push({
        action: 'Return Rejected by Store / Admin',
        user: req.user._id,
        remarks: rejectReason,
        timestamp: new Date()
      });
      await bc.save();
    }

    if (returnDoc.transactionId) {
      try {
        const parentTxn = await Transaction.findOne({ transactionId: returnDoc.transactionId, ...(targetCompId ? { companyId: targetCompId } : {}) });
        if (parentTxn) {
          parentTxn.timeline.push({
            action: 'Return Rejected',
            remarks: `Return request for barcode ${returnDoc.barcode} rejected by Store / Admin: ${rejectReason}`,
            user: req.user._id,
            timestamp: new Date()
          });
          await parentTxn.save();
        }
      } catch (_) { }
    }

    try {
      await createNotification(
        targetCompId,
        returnDoc.fromUser,
        'return_rejected',
        'Return Request Rejected',
        `Your return request for barcode ${returnDoc.barcode} was rejected: ${rejectReason}`,
        returnDoc.transactionId,
        returnDoc.barcode
      );
    } catch (_) { }

    try {
      await AuditLog.create({
        companyId: targetCompId,
        action: 'RETURN_REJECTED',
        entity: 'Return',
        entityId: returnDoc.barcode,
        user: req.user._id,
        userName: req.user.fullName,
        description: `Return request for barcode ${returnDoc.barcode} rejected by ${req.user.fullName}: ${rejectReason}`,
      });
    } catch (_) { }

    res.json({ message: 'Return request rejected successfully.', return: returnDoc });
  } catch (error) {
    console.error('Reject return error:', error);
    res.status(500).json({ message: 'Server error rejecting return.' });
  }
};

/**
 * Store accepts multiple returns in bulk — creates Tally Godown Transfer voucher(s) FIRST, then updates DB
 */
exports.bulkAcceptReturns = async (req, res) => {
  const claimedReturnIds = [];
  const targetCompId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    const authorizedStore = await isStoreOperationalUser(req.user, targetCompId);
    if (!authorizedStore) {
      return res.status(403).json({ message: 'Only authorized Store users can accept returns.' });
    }

    const { returnIds } = req.body;
    if (!returnIds || !Array.isArray(returnIds) || returnIds.length === 0) {
      return res.status(400).json({ message: 'Invalid or empty returnIds.' });
    }

    const ReturnModel = require('../models/Return');
    const TransactionModel = require('../models/Transaction');
    const StoreTask = require('../models/StoreTask');
    const tallyController = require('./tally.controller');
    const storeGodown = await getConfiguredStoreGodown(targetCompId);

    const allReturnDocs = [];
    for (const returnId of returnIds) {
      const returnDoc = await ReturnModel.findOneAndUpdate(
        {
          _id: returnId,
          ...(targetCompId ? { companyId: targetCompId } : {}),
          status: { $in: ['pending', 'store_received'] },
          tallyOperationState: { $ne: 'posting' }
        },
        { $set: { tallyOperationState: 'posting' } },
        { new: true }
      );
      if (!returnDoc) {
        if (claimedReturnIds.length > 0) {
          await ReturnModel.updateMany({ _id: { $in: claimedReturnIds } }, { $set: { tallyOperationState: 'none' } });
        }
        return res.status(400).json({ message: `Return "${returnId}" is not found, not in an acceptable state, or already being processed.` });
      }
      claimedReturnIds.push(returnDoc._id);
      allReturnDocs.push(returnDoc);
    }

    // Defer Tally Return Godown Transfer voucher creation strictly until Store TL Final Checklist Approval
    // (storeTask.controller.js -> approveTask) so Send-Back never leaves orphaned vouchers in TallyPrime.
    const acceptedReturns = [];
    for (const returnDoc of allReturnDocs) {
      const existingVoucher = returnDoc.tallyVoucherNumber || null;
      returnDoc.status = 'ready_for_return_checklist';
      returnDoc.store = req.user._id;
      returnDoc.receivedAt = new Date();
      returnDoc.tallyOperationState = existingVoucher
        ? (existingVoucher === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted')
        : 'none';
      if (req.body.remarks) returnDoc.remarks = req.body.remarks;
      if (req.body.documents) returnDoc.documents = req.body.documents;
      if (req.body.photos) returnDoc.photos = req.body.photos;

      const receiptsList = req.body.receipts || [];
      const matchReceipt = receiptsList.find(rc => rc.barcode === returnDoc.barcode || String(rc.returnId) === String(returnDoc._id));
      if (matchReceipt && matchReceipt.condition) {
        returnDoc.condition = matchReceipt.condition;
      }

      if (returnDoc.pendingHandlerTransfer) {
        returnDoc.pendingHandlerTransfer.status = 'accepted';
        returnDoc.pendingHandlerTransfer.resolvedAt = new Date();
      }

      await returnDoc.save();
      acceptedReturns.push(returnDoc);

      if (returnDoc.transactionId) {
        await TransactionModel.updateOne(
          { transactionId: returnDoc.transactionId, ...(targetCompId ? { companyId: targetCompId } : {}) },
          {
            $set: {
              status: 'ready_for_return_checklist',
              assignedStoreUser: req.user._id
            }
          }
        );
      }
    }

    const primaryTxnId = acceptedReturns.find(r => r && r.transactionId)?.transactionId || null;
    // CRITICAL: Only match an OPEN (non-APPROVED) RETURN StoreTask — never hijack an already-approved
    // StoreTask from an earlier partial return of the same transaction!
    let storeTask = await StoreTask.findOne({
      taskType: 'RETURN',
      status: { $ne: 'APPROVED' },
      $or: [
        { returnId: { $in: returnIds } },
        { returnIds: { $in: returnIds } },
      ],
      ...(targetCompId ? { companyId: targetCompId } : {})
    });

    if (!storeTask && primaryTxnId) {
      const pTxn = await TransactionModel.findOne({ transactionId: primaryTxnId, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (pTxn) {
        storeTask = await StoreTask.findOne({
          transactionId: pTxn._id,
          taskType: 'RETURN',
          status: { $ne: 'APPROVED' },
          ...(targetCompId ? { companyId: targetCompId } : {})
        });
      }
    }

    const checklistData = {
      remarks: req.body.remarks || '',
      documents: req.body.documents || [],
      photos: req.body.photos || [],
      receipts: req.body.receipts || acceptedReturns.map(r => ({
        barcode: r.barcode,
        returnId: r._id,
        condition: r.condition || 'good',
        remarks: req.body.remarks || '',
        photos: req.body.photos || [],
        documents: req.body.documents || [],
      })),
      submittedAt: new Date(),
      submittedBy: req.user._id,
      submittedByName: req.user.fullName || req.user.name || 'Store Employee',
    };

    const existingPrimaryVoucher = acceptedReturns.find(r => r.tallyVoucherNumber)?.tallyVoucherNumber || null;
    if (storeTask) {
      storeTask.status = 'SUBMITTED_FOR_CHECK';
      storeTask.checklistData = checklistData;
      if (existingPrimaryVoucher) {
        storeTask.tallyVoucherNumber = existingPrimaryVoucher;
        storeTask.tallyOperationState = existingPrimaryVoucher === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted';
      } else {
        storeTask.tallyVoucherNumber = null;
        storeTask.tallyOperationState = 'none';
      }
      storeTask.returnId = returnIds[0];
      storeTask.returnIds = returnIds;
      await storeTask.save();
    } else {
      let targetTxn = null;
      if (primaryTxnId) {
        targetTxn = await TransactionModel.findOne({ transactionId: primaryTxnId, ...(targetCompId ? { companyId: targetCompId } : {}) });
      }
      storeTask = await StoreTask.create({
        companyId: targetCompId,
        transactionId: targetTxn ? targetTxn._id : null,
        taskType: 'RETURN',
        returnId: returnIds[0],
        returnIds: returnIds,
        assignedTo: req.user._id,
        assignedBy: req.user._id,
        status: 'SUBMITTED_FOR_CHECK',
        escalated: true,
        ...(existingPrimaryVoucher ? { tallyVoucherNumber: existingPrimaryVoucher } : {}),
        tallyOperationState: existingPrimaryVoucher
          ? (existingPrimaryVoucher === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted')
          : 'none',
        checklistData
      });
    }

    claimedReturnIds.length = 0;

    res.json({
      success: true,
      message: 'Returns submitted for Store Team Lead final checklist verification. Tally voucher will post upon TL approval.',
      status: 'ready_for_return_checklist',
      returns: acceptedReturns,
      transactionId: primaryTxnId,
      storeTaskId: storeTask?._id,
    });
  } catch (error) {
    if (claimedReturnIds.length > 0) {
      await Return.updateMany(
        { _id: { $in: claimedReturnIds }, status: { $in: ['pending', 'store_received'] } },
        { $set: { tallyOperationState: 'failed' } }
      ).catch(() => { });
    }
    console.error('Bulk accept returns error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Handler actions for return requests (Collect / Deliver / Accept Transfer / Reject Transfer)
 */
exports.handleReturnHandlerAction = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const { returnId } = req.params;
    if (!mongoose.isValidObjectId(returnId)) {
      return res.status(400).json({ success: false, message: 'Invalid return ID.' });
    }
    const { actionType, remarks } = req.body;

    const uRole = String(req.user?.role || '').toLowerCase().trim();
    const isSuper = req.user?.scope === 'GLOBAL' || req.user?.isSuperAdmin === true || ['super_admin', 'superadmin', 'tcsa1'].includes(uRole);

    const returnFilter = { _id: returnId };
    if (!isSuper && req.tenant?.companyId) {
      returnFilter.companyId = req.tenant.companyId;
    }
    const returnDoc = await Return.findOne(returnFilter);
    if (!returnDoc) return res.status(404).json({ message: 'Return request not found.' });

    const targetCompId = returnDoc.companyId || req.tenant?.companyId;

    const toHandlerId = returnDoc.pendingHandlerTransfer?.toHandler?._id || returnDoc.pendingHandlerTransfer?.toHandler;
    const fromHandlerId = returnDoc.pendingHandlerTransfer?.fromHandler?._id || returnDoc.pendingHandlerTransfer?.fromHandler;
    const isAssignedHandler = returnDoc.returnHandler && returnDoc.returnHandler.toString() === req.user._id.toString();
    const isPendingToHandler = returnDoc.pendingHandlerTransfer?.status === 'pending' &&
      toHandlerId && toHandlerId.toString() === req.user._id.toString();

    const isStore = await isStoreOperationalUser(req.user, targetCompId);
    const isSuperOrAdmin = isSuper || ['company_admin', 'admin'].includes(uRole);

    if (!isSuperOrAdmin && !isStore && !isAssignedHandler && !isPendingToHandler) {
      return res.status(403).json({ message: 'You are not authorized to perform handler actions for this return.' });
    }

    const UserModel = require('../../../models/User');
    const currentUser = await UserModel.findById(req.user._id);
    const currentUserName = currentUser ? currentUser.fullName : (isSuperOrAdmin ? 'Admin' : 'Handler');

    const recordReturnHandlerHistory = (uid) => {
      if (!uid) return;
      const uidStr = String(uid._id || uid);
      if (!Array.isArray(returnDoc.handlerHistory)) returnDoc.handlerHistory = [];
      if (!returnDoc.handlerHistory.some((h) => String(h?._id || h) === uidStr)) {
        returnDoc.handlerHistory.push(uid._id || uid);
      }
    };

    if (actionType === 'accept_transfer' || ((actionType === 'accept' || actionType === 'approve') && returnDoc.pendingHandlerTransfer?.status === 'pending')) {
      if (!returnDoc.pendingHandlerTransfer || returnDoc.pendingHandlerTransfer.status !== 'pending') {
        return res.status(400).json({ message: 'No pending return handler transfer request found.' });
      }
      if (!isSuperOrAdmin && (!toHandlerId || toHandlerId.toString() !== req.user._id.toString())) {
        return res.status(403).json({ message: 'You are not the target of this handler transfer request.' });
      }

      recordReturnHandlerHistory(fromHandlerId);
      recordReturnHandlerHistory(toHandlerId || req.user._id);
      returnDoc.previousHandler = fromHandlerId;
      returnDoc.returnHandler = toHandlerId || req.user._id;
      returnDoc.status = 'collected';
      returnDoc.pendingHandlerTransfer.status = 'accepted';
      returnDoc.pendingHandlerTransfer.resolvedAt = new Date();

      const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (bc) {
        bc.history.push({
          action: 'Return Handler Transfer Accepted',
          user: req.user._id,
          remarks: remarks || `Return handler transfer accepted by ${currentUserName}`,
        });
        await bc.save();
      }

      if (returnDoc.transactionId) {
        const parentTxn = await Transaction.findOne({ transactionId: returnDoc.transactionId, ...(targetCompId ? { companyId: targetCompId } : {}) });
        if (parentTxn) {
          parentTxn.handler = toHandlerId || req.user._id;
          if (!parentTxn.chatMembers.includes(req.user._id)) {
            parentTxn.chatMembers.push(req.user._id);
          }
          parentTxn.timeline.push({
            action: 'Handler Transfer Accepted',
            remarks: `Return handler transfer accepted by ${currentUserName}`,
            user: req.user._id,
          });
          await parentTxn.save();
        }
      }
    } else if (actionType === 'accept' || actionType === 'approve') {
      return res.status(400).json({ message: 'Store return acceptance must go through the Tally-verified accept-return endpoint.' });
    } else if (actionType === 'reject_transfer') {
      if (!returnDoc.pendingHandlerTransfer || returnDoc.pendingHandlerTransfer.status !== 'pending') {
        return res.status(400).json({ message: 'No pending return handler transfer request found.' });
      }
      if (!isSuperOrAdmin && (!toHandlerId || toHandlerId.toString() !== req.user._id.toString())) {
        return res.status(403).json({ message: 'You are not the target of this handler transfer request.' });
      }

      recordReturnHandlerHistory(req.user._id);
      returnDoc.pendingHandlerTransfer.status = 'rejected';
      returnDoc.pendingHandlerTransfer.rejectReason = remarks || `Return handler transfer rejected by ${currentUserName}`;
      returnDoc.pendingHandlerTransfer.resolvedAt = new Date();

      const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (bc) {
        bc.history.push({
          action: 'Return Handler Transfer Rejected',
          user: req.user._id,
          remarks: remarks || `Return handler transfer rejected by ${currentUserName}`,
        });
        await bc.save();
      }
    } else if (actionType === 'collect') {
      if (returnDoc.status !== 'handler_assigned') {
        return res.status(400).json({ message: `Cannot collect return from "${returnDoc.status}" status.` });
      }
      returnDoc.status = 'collected';
      returnDoc.collectedAt = new Date();
      returnDoc.returnHandler = req.user._id;
      recordReturnHandlerHistory(req.user._id);

      const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (bc) {
        bc.history.push({
          action: 'Return Collected by Handler',
          user: req.user._id,
          remarks: remarks || 'Handler collected returning items',
        });
        await bc.save();
      }
    } else if (actionType === 'deliver') {
      if (returnDoc.status !== 'collected') {
        return res.status(400).json({ message: `Cannot deliver return to store from "${returnDoc.status}" status. Handler must collect first.` });
      }
      returnDoc.status = 'store_received';
      returnDoc.receivedAt = new Date();
      recordReturnHandlerHistory(returnDoc.returnHandler || req.user._id);

      const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (bc) {
        bc.history.push({
          action: 'Return Handed Over to Store',
          user: req.user._id,
          remarks: remarks || 'Handler delivered returning items to store',
        });
        await bc.save();
      }
    } else if (actionType === 'reject' || actionType === 'decline') {
      if (returnDoc.status === 'ready_for_return_checklist' || returnDoc.tallyVoucherNumber) {
        return res.status(400).json({ message: 'Cannot reject return after Tally Godown Transfer has been posted.' });
      }
      const isReverted = !isStore && !isSuperOrAdmin && !!returnDoc.previousHandler;
      let prevHandlerId = returnDoc.previousHandler;

      if (isReverted) {
        recordReturnHandlerHistory(req.user._id);
        recordReturnHandlerHistory(prevHandlerId);
        returnDoc.status = 'collected';
        returnDoc.returnHandler = prevHandlerId;
        returnDoc.previousHandler = null;
      } else {
        recordReturnHandlerHistory(returnDoc.returnHandler || req.user._id);
        returnDoc.status = 'rejected';
        returnDoc.returnHandler = null;
        returnDoc.rejectedBy = req.user._id;
        returnDoc.rejectionReason = remarks || 'Return rejected by Store / Admin';
        returnDoc.rejectedAt = new Date();
        if (returnDoc.pendingHandlerTransfer) {
          returnDoc.pendingHandlerTransfer.status = 'rejected';
          returnDoc.pendingHandlerTransfer.rejectReason = remarks || 'Return rejected by Admin';
          returnDoc.pendingHandlerTransfer.resolvedAt = new Date();
        }
      }

      const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (bc) {
        if (!isReverted) {
          const ExchangeRequest = require('../models/ExchangeRequest');
          const wasExchanged = await ExchangeRequest.exists({
            oldBarcode: bc.barcode,
            status: 'approved',
            ...(targetCompId ? { companyId: targetCompId } : {}),
          });
          bc.status = wasExchanged ? 'Exchanged' : 'Active';
        }
        bc.history.push({
          action: isStore || isSuperOrAdmin ? 'Return Rejected by Store / Admin' : (isReverted ? 'Return Reassignment Declined by Handler' : 'Return Assignment Declined by Handler'),
          user: req.user._id,
          remarks: remarks || (isStore || isSuperOrAdmin ? 'Return rejected by Store / Admin' : (isReverted ? 'Handler declined return request reassignment' : 'Handler declined return request assignment')),
          timestamp: new Date()
        });
        await bc.save();
      }

      if (returnDoc.transactionId) {
        const parentTxn = await Transaction.findOne({ transactionId: returnDoc.transactionId, ...(targetCompId ? { companyId: targetCompId } : {}) });
        if (parentTxn) {
          parentTxn.handler = isReverted ? prevHandlerId : null;
          parentTxn.timeline.push({
            action: isStore || isSuperOrAdmin ? 'Return Rejected' : 'Handler Declined Return',
            remarks: remarks || (isStore || isSuperOrAdmin ? 'Return rejected by Store / Admin' : 'Handler declined return assignment'),
            user: req.user._id,
            timestamp: new Date()
          });
          await parentTxn.save();
        }
      }
    } else {
      return res.status(400).json({ message: 'Invalid handler action type.' });
    }

    await returnDoc.save();

    await AuditLog.create({
      companyId: targetCompId,
      action: 'RETURN_HANDLER_ACTION',
      entity: 'Return',
      entityId: returnDoc.barcode,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Handler/Admin performed ${actionType} on return of ${returnDoc.barcode}`,
    });

    res.json({ success: true, message: `Return action ${actionType} completed successfully.`, return: returnDoc });
  } catch (error) {
    console.error('Handle return handler action error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Create split request
 */
exports.createSplitRequest = async (req, res) => {
  let lockAcquired = false;
  let lockedBarcode = '';
  const companyId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    await syncStoreConfigCache();
    const SplitRequest = require('../models/SplitRequest');
    const { barcode, reason, requestedMaterialName, childItems, photos, gps } = req.body;

    if (!barcode || !reason) {
      return res.status(400).json({ message: 'Barcode and reason are required.' });
    }

    const normalizedBarcode = barcode ? barcode.trim().toUpperCase() : '';
    const existingBc = await Barcode.findOne({ barcode: normalizedBarcode, companyId });
    if (!existingBc) return res.status(404).json({ message: 'Barcode not found.' });
    if (existingBc.status !== 'Active') {
      return res.status(400).json({ message: `Barcode is not Active (current status: ${existingBc.status}).` });
    }

    const isSuperOrCompanyAdmin = isUserStoreApprover(req.user) || ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(req.user.role) || req.user.scope === 'GLOBAL';
    if (!isSuperOrCompanyAdmin && existingBc.owner && existingBc.owner.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'You do not own this barcode.' });
    }

    const pendingError = await checkBarcodePendingActions(normalizedBarcode, companyId);
    if (pendingError) {
      return res.status(400).json({ message: pendingError });
    }

    if (existingBc.transactionId) {
      const txn = await Transaction.findOne({ transactionId: existingBc.transactionId, companyId });
      if (txn && !['active', 'partially_returned', 'ready_for_return_checklist', 'closed'].includes(txn.status)) {
        return res.status(400).json({ message: 'Cannot split barcode before the material is fully delivered and received.' });
      }
    }

    // ATOMIC LOCK: Active -> Split Pending
    const bc = await acquireBarcodeLock(normalizedBarcode, companyId, 'Split Pending', req.user._id, isSuperOrCompanyAdmin);
    if (!bc) {
      return res.status(400).json({ message: 'Barcode is no longer Active or already locked by another pending action.' });
    }
    lockAcquired = true;
    lockedBarcode = normalizedBarcode;

    let finalChildItems = [];
    if (Array.isArray(childItems) && childItems.length > 0) {
      finalChildItems = childItems.map(c => ({
        materialName: typeof c === 'string' ? c : (c.materialName || c.name || requestedMaterialName),
        barcode: typeof c === 'object' ? (c.barcode || '') : '',
        quantity: typeof c === 'object' && c.quantity ? Number(c.quantity) : 1,
        unit: typeof c === 'object' && c.unit ? c.unit : (bc.unit || 'Nos'),
        price: typeof c === 'object' && c.price !== undefined ? Number(c.price) : (bc.price || 0)
      }));
    } else if (requestedMaterialName) {
      const parts = requestedMaterialName.split(/[+,]/).map(s => s.trim()).filter(Boolean);
      finalChildItems = parts.map(p => ({
        materialName: p,
        barcode: '',
        quantity: 1,
        unit: bc.unit || 'Nos',
        price: bc.price || 0
      }));
    }

    const resolvedRequestedMatName =
      requestedMaterialName ||
      finalChildItems.map(c => c.materialName).filter(Boolean).join(' + ') ||
      bc.materialName;

    const splitReq = await SplitRequest.create({
      companyId,
      transactionId: bc.transactionId,
      barcode: normalizedBarcode,
      materialName: bc.materialName,
      requestedMaterialName: resolvedRequestedMatName,
      childItems: finalChildItems,
      requester: req.user._id,
      reason,
      photos: Array.isArray(photos) ? photos : [],
      gps: gps || {},
      status: 'pending',
    });

    bc.history.push({
      action: 'Split Requested',
      user: req.user._id,
      remarks: reason,
    });
    await bc.save();
    lockAcquired = false;

    res.json({ message: 'Split request submitted to store.', data: splitReq });
  } catch (error) {
    if (lockAcquired && lockedBarcode) {
      await releaseBarcodeLock(lockedBarcode, companyId, 'Split Pending');
    }
    console.error('Create split request error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Get pending split requests (for store)
 */
exports.getPendingSplitRequests = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const isStore = isUserStoreApprover(req.user);
    const filter = { status: { $in: ['pending', 'store_accepted'] }, companyId: req.tenant.companyId };
    if (!isStore) {
      filter.requester = req.user._id;
    }

    const SplitRequest = require('../models/SplitRequest');
    const requests = await SplitRequest.find(filter)
      .populate('requester', 'fullName name employeeId');

    res.json({ data: requests, requests });
  } catch (error) {
    console.error('Get split requests error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Phase 1: Store accepts split request and creates Tally Autofill Stock Journal voucher
 */
exports.acceptSplitRequest = async (req, res) => {
  let claimedSplitId = null;
  let postedVoucherForRecovery = null;

  try {
    await syncStoreConfigCache();
    const requestId = req.params.requestId || req.body.requestId;
    if (!mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ success: false, message: 'Invalid split request ID.' });
    }
    const { storeRemark } = req.body;

    const isStore = isUserStoreApprover(req.user);
    if (!isStore) {
      return res.status(403).json({ message: 'Only Store users can accept split requests.' });
    }

    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyFilter = companyId ? { $or: [{ companyId }, { companyId: null }] } : {};
    const SplitRequest = require('../models/SplitRequest');

    const splitReq = await SplitRequest.findOneAndUpdate(
      { _id: requestId, ...companyFilter, status: 'pending', tallyOperationState: { $ne: 'posting' } },
      { $set: { tallyOperationState: 'posting' } },
      { new: true }
    );

    if (!splitReq) {
      const existing = await SplitRequest.findOne({ _id: requestId, ...companyFilter });
      if (!existing) return res.status(404).json({ message: 'Split request not found.' });
      if (existing.status === 'store_accepted') {
        return res.json({
          success: true,
          message: 'Split request is already accepted by store. Proceed to Phase 2 (scan barcode).',
          nextPhase: 2,
          tallyVoucherNumber: existing.tallyVoucherNumber,
          splitReq: existing
        });
      }
      if (existing.tallyOperationState === 'posting') {
        return res.status(409).json({ message: 'Split request is currently being posted to Tally.' });
      }
      return res.status(400).json({ message: `Split request cannot be accepted (current status: ${existing.status}).` });
    }

    claimedSplitId = splitReq._id;
    postedVoucherForRecovery = splitReq.tallyVoucherNumber || null;

    const parentBc = await Barcode.findOne({ barcode: splitReq.barcode, ...companyFilter });
    const UserModel = require('../../../models/User');
    const requesterUser = await UserModel.findOne({ _id: splitReq.requester, ...companyFilter }) || await UserModel.findById(splitReq.requester);
    const requesterGodown = requesterUser?.fullName || requesterUser?.name || 'Main Location';

    let tallyVoucherNumber = splitReq.tallyVoucherNumber || null;
    let tallyVoucherDate = splitReq.tallyVoucherDate || new Date();
    if (!tallyVoucherNumber) {
      const tallySplitController = require('./tallySplit.controller');
      const splitPayload = {
        parentBarcode: splitReq.barcode,
        splitQuantity: splitReq.newQuantity || 1,
        requestedMaterialName: splitReq.requestedMaterialName || splitReq.materialName,
        godownName: requesterGodown,
        documentNumber: null,
        voucherDate: new Date(),
        companyId,
        childBarcode: null,
        childItemsList: splitReq.childItems || []
      };
      const queueRes = await executeOrQueueVoucher({
        companyId,
        idempotencyKey: `split:${splitReq._id}`,
        voucherType: 'BARCODE_SPLIT',
        flowLabel: `Barcode Split (${splitReq.barcode})`,
        payload: splitPayload,
        sourceModel: 'SplitRequest',
        sourceId: splitReq._id,
        queuedBy: req.user?._id,
        executeFn: () => tallySplitController.postTallyBarcodeSplit(splitPayload),
      });

      if (!queueRes.ok) {
        console.warn('Tally split voucher creation failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
        try {
          await enqueuePendingVoucher({
            companyId,
            idempotencyKey: `split:${splitReq._id}`,
            voucherType: 'BARCODE_SPLIT',
            flowLabel: `Barcode Split (${splitReq.barcode})`,
            payload: splitPayload,
            sourceModel: 'SplitRequest',
            sourceId: splitReq._id,
            queuedBy: req.user?._id,
            reason: queueRes.error || 'Tally split voucher failed — queued as Pending Sync',
          });
        } catch (qErr) {
          console.warn('Could not enqueue fallback split voucher:', qErr.message);
        }
        tallyVoucherNumber = PENDING_SYNC_VOUCHER_MARKER;
        tallyVoucherDate = new Date();
      } else {
        tallyVoucherNumber = queueRes.voucherNumber;
        tallyVoucherDate = queueRes.voucherDate || new Date();
      }
      postedVoucherForRecovery = tallyVoucherNumber;
      await SplitRequest.updateOne(
        { _id: splitReq._id },
        {
          $set: {
            tallyVoucherNumber,
            tallyVoucherDate,
            tallyOperationState: (tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER || queueRes.pendingSync) ? 'pending_sync' : 'posted',
          },
        }
      );
    }

    splitReq.status = 'store_accepted';
    splitReq.storeRemark = storeRemark || splitReq.storeRemark || '';
    splitReq.tallyVoucherNumber = tallyVoucherNumber;
    splitReq.tallyVoucherDate = tallyVoucherDate;
    splitReq.tallyOperationState = tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted';
    await splitReq.save();

    if (parentBc) {
      parentBc.history.push({
        action: 'Split Accepted by Store (Phase 1)',
        user: req.user._id,
        remarks: `Store accepted split request. Tally Autofill Stock Journal: ${splitReq.tallyVoucherNumber}. Awaiting physical barcode scanning.`
      });
      await parentBc.save();
    }

    try {
      await createNotification(
        companyId,
        splitReq.requester,
        'split_store_accepted',
        'Split Request Accepted by Store',
        `Store accepted split request for barcode ${splitReq.barcode}. Barcode labeling is in progress.`,
        splitReq.transactionId,
        splitReq.barcode
      );
    } catch (_) { }

    const isSplitPendingSync = splitReq.tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER;
    res.json({
      success: true,
      message: isSplitPendingSync
        ? 'Split request accepted offline — Tally voucher queued as Pending Sync. Scan/enter child barcode(s) in Phase 2.'
        : 'Split request accepted. Autofill Stock Journal voucher generated in Tally.',
      nextPhase: 2,
      tallyVoucherNumber: splitReq.tallyVoucherNumber,
      pendingSync: isSplitPendingSync,
      tallySyncStatus: isSplitPendingSync ? 'Pending Sync' : 'Synced',
      splitReq
    });
  } catch (error) {
    if (claimedSplitId) {
      const SplitRequest = require('../models/SplitRequest');
      await SplitRequest.updateOne(
        { _id: claimedSplitId, status: 'pending' },
        { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } }
      ).catch(() => { });
    }
    console.error('Accept split request error:', error);
    res.status(500).json({ message: 'Server error accepting split request.' });
  }
};

/**
 * Phase 2: Approve / Complete split request (for store) with physical scanned barcode
 */
exports.approveSplitRequest = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const { requestId, newBarcode, childBarcodes, childItems, materialName, quantity, unit, price, action, reason, storeRemark, phase } = req.body;

    if (phase === 1 || phase === 'accept' || action === 'accept') {
      return exports.acceptSplitRequest(req, res);
    }

    if (!mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ success: false, message: 'Invalid split request ID.' });
    }

    const isStore = isUserStoreApprover(req.user);
    if (!isStore) {
      return res.status(403).json({ message: 'Only Store users can approve split requests.' });
    }

    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyFilter = companyId ? { $or: [{ companyId }, { companyId: null }] } : {};
    const SplitRequest = require('../models/SplitRequest');
    const splitReq = await SplitRequest.findOne({ _id: requestId, ...companyFilter });
    if (!splitReq) return res.status(404).json({ message: 'Split request not found.' });

    if (splitReq.status === 'approved' || splitReq.status === 'rejected') {
      return res.status(400).json({ message: 'Request is already processed.' });
    }

    if (action === 'reject') {
      if (splitReq.status === 'store_accepted') {
        return res.status(400).json({ message: 'Split request has already been accepted in Phase 1 with Tally Stock Journal. Rejection is not permitted in Phase 2.' });
      }
      splitReq.status = 'rejected';
      splitReq.storeRemark = storeRemark || reason || 'Rejected by store';
      await splitReq.save();

      const parentBc = await Barcode.findOne({ barcode: splitReq.barcode, ...companyFilter });
      if (parentBc) {
        parentBc.status = 'Active';
        parentBc.history.push({
          action: 'Split Rejected',
          user: req.user._id,
          remarks: storeRemark || reason || 'Rejected by store',
        });
        await parentBc.save();
      }

      await createNotification(companyId,
        splitReq.requester,
        'split_rejected',
        'Split Request Rejected',
        `Store rejected your split request for barcode ${splitReq.barcode}: ${storeRemark || reason || ''}`,
        splitReq.transactionId,
        splitReq.barcode
      );

      return res.json({ success: true, message: 'Split request rejected by store.', data: splitReq });
    }

    // STRICT 2-PHASE ENFORCEMENT: Phase 1 (Tally Stock Journal) MUST complete before Phase 2
    if (splitReq.status !== 'store_accepted') {
      return res.status(400).json({
        message: 'Phase 1 (Store acceptance and Tally Stock Journal posting) must be completed before Phase 2 barcode activation.'
      });
    }
    if (splitReq.tallyOperationState === 'pending_sync' || String(splitReq.tallyVoucherNumber || '').trim().toUpperCase() === PENDING_SYNC_VOUCHER_MARKER) {
      return res.status(400).json({
        message: 'Phase 1 Tally voucher is still Pending Sync. Please sync Tally first to create the voucher and generate the new barcode before scanning in Phase 2.',
        pendingSync: true,
      });
    }

    const parentBc = await Barcode.findOne({ barcode: splitReq.barcode, ...companyFilter }).populate('owner');
    if (!parentBc) return res.status(404).json({ message: 'Parent barcode not found.' });

    const UserModel = require('../../../models/User');
    const requesterUser = await UserModel.findOne({ _id: splitReq.requester, ...companyFilter }) || await UserModel.findById(splitReq.requester);
    if (!requesterUser) return res.status(404).json({ message: 'Requester not found.' });

    const remarkText = storeRemark ? `Store Remark: ${storeRemark}` : (reason || '');

    let itemsToProcess = [];
    if (Array.isArray(childItems) && childItems.length > 0) {
      itemsToProcess = childItems.map((c, idx) => {
        const cBc = (typeof c === 'object' ? (c.barcode || (Array.isArray(childBarcodes) ? childBarcodes[idx] : '') || (idx === 0 ? newBarcode : '')) : (c || '')).trim().toUpperCase();
        return {
          materialName: typeof c === 'string' ? c : (c.materialName || c.name || `Child Lot #${idx + 1}`),
          barcode: cBc,
          quantity: typeof c === 'object' && c.quantity ? Number(c.quantity) : 1,
          unit: typeof c === 'object' && c.unit ? c.unit : (unit || parentBc.unit || 'Nos'),
          price: typeof c === 'object' && c.price !== undefined ? Number(c.price) : (price || parentBc.price || 0)
        };
      });
    } else if (Array.isArray(childBarcodes) && childBarcodes.length > 0) {
      const savedChildren = Array.isArray(splitReq.childItems) ? splitReq.childItems : [];
      const parts = (splitReq.requestedMaterialName || parentBc.materialName).split(/[+,]/).map(s => s.trim()).filter(Boolean);
      itemsToProcess = childBarcodes.map((bcStr, idx) => {
        const saved = savedChildren[idx];
        return {
          materialName: (saved && saved.materialName) || parts[idx] || (idx === 0 ? (materialName || parentBc.materialName) : `Child Lot #${idx + 1}`),
          barcode: String(bcStr || '').trim().toUpperCase(),
          quantity: (saved && saved.quantity) ? Number(saved.quantity) : 1,
          unit: (saved && saved.unit) || unit || parentBc.unit || 'Nos',
          price: (saved && saved.price !== undefined) ? Number(saved.price) : (price || parentBc.price || 0)
        };
      });
    } else if (Array.isArray(splitReq.childItems) && splitReq.childItems.length > 0) {
      itemsToProcess = splitReq.childItems.map((c, idx) => ({
        materialName: c.materialName || `Child Lot #${idx + 1}`,
        barcode: ((Array.isArray(childBarcodes) && childBarcodes[idx] ? childBarcodes[idx] : '') || (idx === 0 && newBarcode ? newBarcode : '') || c.barcode || '').trim().toUpperCase(),
        quantity: c.quantity || 1,
        unit: c.unit || unit || parentBc.unit || 'Nos',
        price: c.price !== undefined ? c.price : (price || parentBc.price || 0)
      }));
    } else if (splitReq.requestedMaterialName && splitReq.requestedMaterialName.includes('+')) {
      const parts = splitReq.requestedMaterialName.split('+').map(s => s.trim()).filter(Boolean);
      itemsToProcess = parts.map((partName, idx) => ({
        materialName: partName,
        barcode: ((Array.isArray(childBarcodes) ? childBarcodes[idx] : '') || (idx === 0 ? newBarcode : '')).trim().toUpperCase(),
        quantity: 1,
        unit: unit || parentBc.unit || 'Nos',
        price: price || parentBc.price || 0
      }));
    } else {
      itemsToProcess = [{
        materialName: materialName || splitReq.requestedMaterialName || parentBc.materialName,
        barcode: (newBarcode || '').trim().toUpperCase(),
        quantity: quantity || splitReq.newQuantity || 1,
        unit: unit || parentBc.unit || 'Nos',
        price: price || parentBc.price || 0
      }];
    }

    const expandedItems = [];
    itemsToProcess.forEach((it) => {
      if (it.materialName && it.materialName.includes('+')) {
        const parts = it.materialName.split('+').map(s => s.trim()).filter(Boolean);
        parts.forEach((partName) => {
          const barcodeForPart = (Array.isArray(childBarcodes) && childBarcodes[expandedItems.length]) ||
            (expandedItems.length === 0 ? it.barcode : '');
          expandedItems.push({
            ...it,
            materialName: partName,
            barcode: (barcodeForPart || '').trim().toUpperCase(),
            quantity: 1,
          });
        });
      } else {
        expandedItems.push(it);
      }
    });
    itemsToProcess = expandedItems;

    for (let i = 0; i < itemsToProcess.length; i++) {
      if (!itemsToProcess[i].barcode) {
        return res.status(400).json({ message: `Barcode is required for child #${i + 1}: ${itemsToProcess[i].materialName}.` });
      }
    }

    const barcodeSet = new Set();
    for (const it of itemsToProcess) {
      if (barcodeSet.has(it.barcode)) {
        return res.status(400).json({ message: `Duplicate barcode "${it.barcode}" detected in submission. Each child item must have a unique barcode.` });
      }
      barcodeSet.add(it.barcode);
    }

    for (const it of itemsToProcess) {
      const existing = await Barcode.findOne({ barcode: it.barcode, ...companyFilter });
      if (existing && !['Cancelled', 'Returned'].includes(existing.status)) {
        return res.status(400).json({
          message: `Barcode "${it.barcode}" is already in use by an active item. Please assign a different, unique barcode for ${it.materialName}.`
        });
      }
    }

    const claimedSplit = await SplitRequest.findOneAndUpdate(
      { _id: splitReq._id, status: 'store_accepted' },
      {
        $set: {
          status: 'approved',
          approvedBy: req.user._id,
          approvedAt: new Date(),
          newBarcode: itemsToProcess[0].barcode,
          newQuantity: itemsToProcess.reduce((sum, it) => sum + (it.quantity || 1), 0),
          childItems: itemsToProcess,
          storeRemark: storeRemark || ''
        }
      },
      { new: true }
    );
    if (!claimedSplit) {
      return res.status(409).json({ message: 'Split request has already been finalized.' });
    }

    // Patch unsynced Tally Offline Queue entry with Phase-2 scanned child barcode(s)
    if (claimedSplit.tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER) {
      await updatePendingQueuePayload(`split:${claimedSplit._id}`, {
        childBarcode: itemsToProcess[0]?.barcode || '',
        childItems: itemsToProcess.map((it) => ({
          materialName: it.materialName,
          barcode: it.barcode,
          quantity: it.quantity || 1,
          unit: it.unit || parentBc.unit || 'Nos',
          price: Number(it.price) || 0,
        })),
      }).catch(() => { });
    }

    const createdBarcodesList = [];
    for (const it of itemsToProcess) {
      let existingBc = await Barcode.findOne({ barcode: it.barcode, ...companyFilter });
      if (existingBc && ['Cancelled', 'Returned'].includes(existingBc.status)) {
        existingBc.companyId = companyId || parentBc.companyId;
        existingBc.transactionId = parentBc.transactionId;
        existingBc.transaction = parentBc.transaction;
        existingBc.materialName = it.materialName;
        existingBc.unit = it.unit || parentBc.unit || 'Nos';
        existingBc.price = Number(it.price) || 0;
        existingBc.status = 'Active';
        existingBc.owner = splitReq.requester;
        existingBc.ownerDepartment = requesterUser.department;
        existingBc.parentBarcode = parentBc.barcode;
        existingBc.isSplit = true;
        existingBc.ownershipHistory.push({
          user: splitReq.requester,
          department: requesterUser.department,
          action: 'split_created',
          remarks: `Split approved by store. New material active.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`,
        });
        existingBc.history.push({
          action: 'Split Child Created',
          user: req.user._id,
          remarks: remarkText || `Created from split approval of parent ${parentBc.barcode}`,
        });
        await existingBc.save();
        createdBarcodesList.push(existingBc);
      } else {
        const newDoc = await Barcode.create({
          companyId: companyId || parentBc.companyId,
          barcode: it.barcode,
          transactionId: parentBc.transactionId,
          transaction: parentBc.transaction,
          materialName: it.materialName,
          unit: it.unit || parentBc.unit || 'Nos',
          price: Number(it.price) || 0,
          status: 'Active',
          owner: splitReq.requester,
          ownerDepartment: requesterUser.department,
          parentBarcode: parentBc.barcode,
          isSplit: true,
          ownershipHistory: [{
            user: splitReq.requester,
            department: requesterUser.department,
            action: 'split_created',
            remarks: `Split approved by store. New material active.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`,
          }],
          history: [{
            action: 'Split Child Created',
            user: req.user._id,
            remarks: remarkText || `Created from split approval of parent ${parentBc.barcode}`,
          }],
        });
        createdBarcodesList.push(newDoc);
      }
    }

    const allCreatedBcNumbers = itemsToProcess.map(it => it.barcode).join(', ');

    parentBc.status = 'Active';
    parentBc.isSplit = true;
    parentBc.childBarcodes = Array.from(new Set([...(parentBc.childBarcodes || []), ...itemsToProcess.map(it => it.barcode)]));
    parentBc.history.push({
      action: 'Split Approved',
      user: req.user._id,
      remarks: storeRemark
        ? `Split approved by store. Store Remark: ${storeRemark}. Child barcodes: ${allCreatedBcNumbers}`
        : (reason || `Split approved. New child barcodes: ${allCreatedBcNumbers}`),
    });
    await parentBc.save();

    const TransactionModel = require('../models/Transaction');
    let transaction = await TransactionModel.findOne({ transactionId: parentBc.transactionId, ...companyFilter });
    if (!transaction && parentBc.transaction) transaction = await TransactionModel.findOne({ _id: parentBc.transaction, ...companyFilter });

    if (transaction) {
      const parentMaterial = transaction.materials.find(
        m => m.name.toLowerCase() === parentBc.materialName.toLowerCase()
      );

      transaction.materials = transaction.materials.filter(m => {
        const isCombinedSplit = (m.name && m.name.includes('+')) && (m.description && m.description.includes(parentBc.barcode));
        return !isCombinedSplit;
      });

      for (const it of itemsToProcess) {
        transaction.materials.push({
          name: it.materialName,
          description: `Split child of ${parentBc.barcode}`,
          quantity: it.quantity || 1,
          unit: it.unit || parentMaterial?.unit || 'Nos',
          price: it.price || 0,
          barcodes: [{
            barcode: it.barcode,
            status: 'Active',
            owner: splitReq.requester,
          }]
        });
      }

      transaction.totalItems = (transaction.totalItems || 0) + itemsToProcess.length;
      transaction.activeItems = (transaction.activeItems || 0) + itemsToProcess.length;

      transaction.timeline.push({
        action: 'Split Approved',
        description: storeRemark
          ? `Store approved split. Store Remark: ${storeRemark}. Activated barcodes: ${allCreatedBcNumbers}`
          : (reason || `Store approved split. Activated barcodes: ${allCreatedBcNumbers}`),
        user: req.user._id,
      });
      await transaction.save();
    }

    try {
      await createNotification(
        companyId,
        splitReq.requester,
        'split_approved',
        'Split Completed: New Barcode(s) Active',
        `Split request for barcode ${parentBc.barcode} has been approved. New barcode(s) active: ${allCreatedBcNumbers}.`,
        splitReq.transactionId,
        itemsToProcess[0].barcode
      );
    } catch (_) { }

    try {
      const storeLeadId = await getStoreTeamLeadId(companyId);
      if (storeLeadId) {
        await createNotification(
          companyId,
          storeLeadId,
          'split_approved_store',
          'Material Split Created/Transferred',
          `New split child barcode ${newBarcode || itemsToProcess[0]?.barcode || ''} has been created and active from parent barcode ${parentBc.barcode} for transaction ${parentBc.transactionId || 'N/A'}.`,
          splitReq.transactionId,
          newBarcode || itemsToProcess[0]?.barcode || ''
        );
      }
    } catch (_) { }

    // Detect Phase 1 Tally batch vs Phase 2 scanned sticker discrepancy (non-blocking audit warning for TDL compatibility)
    const tallySplitMismatches = [];
    if (splitReq.tallyVoucherNumber && splitReq.tallyVoucherNumber !== PENDING_SYNC_VOUCHER_MARKER && Array.isArray(splitReq.childItems)) {
      itemsToProcess.forEach((it, idx) => {
        const expectedTallyBc = String(splitReq.childItems[idx]?.barcode || (idx === 0 ? splitReq.newBarcode : '') || '').trim().toUpperCase();
        if (expectedTallyBc && expectedTallyBc !== it.barcode) {
          tallySplitMismatches.push(`Child #${idx + 1}: Tally=${expectedTallyBc}, Scanned=${it.barcode}`);
        }
      });
    }
    const tallyBatchMismatchWarning = tallySplitMismatches.length > 0
      ? `Phase 2 scanned barcode(s) differ from Phase 1 Tally batch (${tallySplitMismatches.join('; ')}). Verify Tally Stock Journal ${splitReq.tallyVoucherNumber}.`
      : null;

    const newBcDoc = createdBarcodesList[0] || null;
    res.json({
      success: true,
      message: 'Split approved and new material created.',
      data: newBcDoc,
      createdBarcodes: createdBarcodesList,
      splitReq: claimedSplit,
      transactionId: transaction?.transactionId || parentBc.transactionId,
      ...(tallyBatchMismatchWarning ? { tallyBatchMismatchWarning } : {}),
    });
  } catch (error) {
    console.error('Approve split request error:', error);
    if (error.code === 11000) {
      return res.status(400).json({
        message: `Barcode "${req.body.newBarcode}" already exists in the system. Please enter a different, unique serial number.`,
      });
    }
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Accept split material (by employee)
 */
exports.acceptSplitMaterial = async (req, res) => {
  try {
    const { barcode, gps, photos } = req.body;
    const normalizedBarcode = barcode ? barcode.trim().toUpperCase() : '';

    const bc = await Barcode.findOne({ barcode: normalizedBarcode, companyId: req.tenant.companyId });
    if (!bc) return res.status(404).json({ message: 'Barcode not found.' });
    if (bc.status !== 'pending_acceptance') {
      return res.status(400).json({ message: 'Barcode is not pending acceptance.' });
    }

    // Verify ownership
    if (bc.owner.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'You are not authorized to accept this barcode.' });
    }

    // Update Barcode document status to Active
    bc.status = 'Active';
    bc.history.push({
      action: 'Split Material Accepted',
      user: req.user._id,
      remarks: 'Split material accepted by requester',
      gps,
      photos: photos || [],
    });
    await bc.save();

    // Update status in the parent Transaction document's nested barcodes array!
    const Transaction = require('../models/Transaction');
    await Transaction.updateOne(
      { transactionId: bc.transactionId, 'materials.barcodes.barcode': barcode },
      { $set: { 'materials.$[].barcodes.$[bc].status': 'Active' } },
      { arrayFilters: [{ 'bc.barcode': barcode }] }
    );

    res.json({ message: 'Barcode accepted successfully.', barcode: bc });
  } catch (error) {
    console.error('Accept split material error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * List all barcodes (with filtering)
 */
exports.listBarcodes = async (req, res) => {
  try {
    const { page = 1, limit = 50, status } = req.query;
    const companyFilter = req.tenant?.companyId
      ? { $or: [{ companyId: req.tenant.companyId }, { company: req.tenant.companyId }, { companyId: null }] }
      : {};
    const filter = { ...companyFilter };

    if (status) filter.status = status;

    const uRole = String(req.user.role || '').toLowerCase();
    const uAdminType = String(req.user.departmentAdminType || req.user.adminType || '').toLowerCase();
    const isCentral = ['super_admin', 'superadmin', 'admin', 'company_admin'].includes(uRole) ||
      req.user.scope === 'GLOBAL' ||
      (uRole === 'department_admin' && ['store', 'management', 'accounts', ''].includes(uAdminType)) ||
      ['store', 'store_admin', 'management', 'accounts'].includes(uRole);

    if (!isCentral && uRole === 'employee') {
      filter.$or = [
        { owner: req.user._id },
        { 'ownershipHistory.user': req.user._id },
        { 'history.user': req.user._id }
      ];
    }

    const pageNum = Math.max(1, parseInt(page) || 1);
    const limitNum = Math.max(1, parseInt(limit) || 50);

    const [barcodesRaw, total, depts] = await Promise.all([
      Barcode.find(filter)
        .populate('owner', 'fullName employeeId name')
        .sort({ createdAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .lean(),
      Barcode.countDocuments(filter),
      require('../../../models/Department').find(req.tenant?.companyId ? { companyId: req.tenant.companyId } : {}).select('_id name').lean().catch(() => []),
    ]);
    const deptNameMap = new Map(depts.map((d) => [String(d._id), d.name]));
    const barcodes = barcodesRaw.map((b) => {
      const rawDept = b.ownerDepartment;
      if (rawDept && typeof rawDept === 'string' && deptNameMap.has(rawDept)) {
        return { ...b, ownerDepartment: { _id: rawDept, name: deptNameMap.get(rawDept) } };
      }
      if (rawDept && typeof rawDept === 'object' && rawDept._id && !rawDept.name && deptNameMap.has(String(rawDept._id))) {
        return { ...b, ownerDepartment: { _id: rawDept._id, name: deptNameMap.get(String(rawDept._id)) } };
      }
      if (rawDept && typeof rawDept === 'string') {
        return { ...b, ownerDepartment: { name: rawDept } };
      }
      return b;
    });

    res.json({ data: barcodes, barcodes, total, page: pageNum });
  } catch (error) {
    res.status(500).json({ message: 'Server error: ' + error.message });
  }
};

/**
 * Get barcodes currently owned by the Store Admin for a specific material name
 */
exports.getStoreAvailableBarcodes = async (req, res) => {
  try {
    const { materialName } = req.query;
    if (!materialName) {
      return res.status(400).json({ message: 'materialName query parameter is required.' });
    }

    const axios = require('axios');
    const xml2js = require('xml2js');
    const { resolveTallyContext, escapeXml } = require('../services/tallyConfig.service');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    // 1. Resolve per-company Tally URL & Tally company name dynamically from Store Configuration (or live Tally)
    const tallyCtx = await resolveTallyContext(companyId);
    const liveTallyUrl = tallyCtx.tallyUrl;
    const companyName = tallyCtx.companyName;

    if (tallyCtx.offline) {
      return res.json({ barcodes: [], message: `Tally Prime server (${liveTallyUrl}) is unreachable.` });
    }

    if (!companyName) {
      return res.json({ barcodes: [], message: 'No Tally company configured in Store Configuration or open in Tally.' });
    }

    const { postTallyXml } = require('../services/tallyConfig.service');
    const escapedCompanyName = escapeXml(companyName);
    const filterToken = String(materialName || '').trim().split(/\s+/)[0] || '';
    const escapedFilterToken = escapeXml(filterToken.replace(/"/g, ''));

    // 2. Fetch ONLY matching stock item(s) with BatchAllocations via serial postTallyXml
    // (Eliminates parallel full-DB LiveStockItems + full-year DayBookVouchers OOM/MAV crash in TallyPrime)
    const STOCK_QUERY_XML = `
    <ENVELOPE>
      <HEADER>
        <VERSION>1</VERSION>
        <TALLYREQUEST>Export</TALLYREQUEST>
        <TYPE>Collection</TYPE>
        <ID>FilteredStockItems</ID>
      </HEADER>
      <BODY>
        <DESC>
          <STATICVARIABLES>
            <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
            <SVCURRENTCOMPANY>${escapedCompanyName}</SVCURRENTCOMPANY>
          </STATICVARIABLES>
          <TDL>
            <TDLMESSAGE>
              <COLLECTION NAME="FilteredStockItems" ISINITIALIZE="Yes">
                <TYPE>StockItem</TYPE>
                <FETCH>Name, BaseUnits, ClosingBalance, OpeningBalance, OpeningRate, ClosingRate, BatchAllocations</FETCH>
                ${escapedFilterToken ? '<FILTER>StockNameFilter</FILTER>' : ''}
              </COLLECTION>
              ${escapedFilterToken ? `<SYSTEM NAME="StockNameFilter" TYPE="Formula">$Name Contains "${escapedFilterToken}"</SYSTEM>` : ''}
            </TDLMESSAGE>
          </TDL>
        </DESC>
      </BODY>
    </ENVELOPE>`;

    const stockRes = await postTallyXml(liveTallyUrl, STOCK_QUERY_XML, {
      contentType: 'application/xml',
      timeout: 15000,
      companyId,
    }).catch(err => {
      console.error('Tally StockItem query failed:', err.message);
      return { data: '' };
    });
    const voucherRes = { data: '' };

    const parser2 = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false });

    // Parse Stock Items
    let stockItems = [];
    if (stockRes.data) {
      try {
        const rawXml = typeof stockRes.data === 'string' ? stockRes.data : String(stockRes.data);
        const sanitizedXml = rawXml.replace(/&(?!(amp|lt|gt|quot|apos);)/g, '&amp;');
        const parsedStock = await parser2.parseStringPromise(sanitizedXml);
        const rawItems = parsedStock?.ENVELOPE?.BODY?.DATA?.COLLECTION?.STOCKITEM || [];
        stockItems = Array.isArray(rawItems) ? rawItems : [rawItems];
      } catch (err) {
        console.error('Failed to parse stock items XML:', err.message);
      }
    }

    // Parse Vouchers
    let vouchers = [];
    if (voucherRes.data) {
      try {
        const rawVchXml = typeof voucherRes.data === 'string' ? voucherRes.data : String(voucherRes.data);
        const sanitizedVchXml = rawVchXml.replace(/&(?!(amp|lt|gt|quot|apos);)/g, '&amp;');
        const parsedVouchers = await parser2.parseStringPromise(sanitizedVchXml);
        const rawVouchers = parsedVouchers?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER || [];
        vouchers = Array.isArray(rawVouchers) ? rawVouchers : [rawVouchers];
      } catch (err) {
        console.error('Failed to parse vouchers XML:', err.message);
      }
    }

    // 3. Find matched items in StockItems
    const targetName = materialName.toLowerCase().trim();
    const targetWords = targetName.split(/\s+/).filter(w => w.length > 1);

    const matchedItem = stockItems.find(item => {
      let name = '';
      if (item) {
        const nameKey = Object.keys(item).find(k => k.toLowerCase() === 'name');
        if (nameKey) {
          const val = item[nameKey];
          if (typeof val === 'string') name = val;
          else if (typeof val === 'object' && val._) name = val._;
        }
        if (!name && item.$) {
          const attrKey = Object.keys(item.$).find(k => k.toLowerCase() === 'name');
          if (attrKey) {
            name = item.$[attrKey];
          }
        }
      }
      const cleanName = name.trim().toLowerCase();
      if (cleanName === targetName || cleanName.includes(targetName) || targetName.includes(cleanName)) {
        return true;
      }
      if (targetWords.length > 0 && targetWords.every(word => cleanName.includes(word))) {
        return true;
      }
      return false;
    });

    const gatheredBarcodes = new Map(); // map: barcode -> { barcode, materialName, status: 'Active' }

    let matchedItemName = '';
    if (matchedItem) {
      const nameKey = Object.keys(matchedItem).find(k => k.toLowerCase() === 'name');
      if (nameKey) {
        const val = matchedItem[nameKey];
        if (typeof val === 'string') matchedItemName = val;
        else if (typeof val === 'object' && val._) matchedItemName = val._;
      }
      if (!matchedItemName && matchedItem.$) {
        const attrKey = Object.keys(matchedItem.$).find(k => k.toLowerCase() === 'name');
        if (attrKey) {
          matchedItemName = matchedItem.$[attrKey];
        }
      }
    }

    // Helper to process allocations
    const processAllocations = (rawAllocations, actualItemName) => {
      if (!rawAllocations || rawAllocations === '     ' || typeof rawAllocations === 'string') return;
      const allocations = Array.isArray(rawAllocations) ? rawAllocations : [rawAllocations];

      allocations.forEach(alloc => {
        let godownName = '';
        const godownKey = Object.keys(alloc).find(k => k.toLowerCase() === 'godownname');
        if (godownKey) {
          const val = alloc[godownKey];
          godownName = typeof val === 'object' ? val._ : val;
        }

        let batchName = '';
        const batchKey = Object.keys(alloc).find(k => k.toLowerCase() === 'batchname');
        if (batchKey) {
          const val = alloc[batchKey];
          batchName = typeof val === 'object' ? val._ : val;
        }

        const cleanGodown = godownName ? godownName.trim().toLowerCase() : '';
        const isStoreGodown = !cleanGodown || cleanGodown.includes('gokul') || cleanGodown.includes('shirgaon') || cleanGodown.includes('main') || cleanGodown.includes('primary') || cleanGodown.includes('store') || cleanGodown.includes('location') || true;

        if (isStoreGodown && batchName && batchName.trim() && batchName.trim().toLowerCase() !== 'primary batch') {
          const bcStr = batchName.trim();
          gatheredBarcodes.set(bcStr, {
            barcode: bcStr,
            materialName: actualItemName || matchedItemName || materialName,
            status: 'Active'
          });
        }
      });
    };

    // 1. Process batch allocations from opening StockItems
    if (matchedItem) {
      let rawAllocations = null;
      const allocationsKey = Object.keys(matchedItem).find(k => k.toLowerCase() === 'batchallocations.list');
      if (allocationsKey) {
        rawAllocations = matchedItem[allocationsKey];
      }
      processAllocations(rawAllocations, matchedItemName);
    }

    // 2. Process batch allocations from transaction Vouchers (Day Book)
    vouchers.forEach(v => {
      const entries = [];
      const addEntry = (list) => {
        if (!list) return;
        const array = Array.isArray(list) ? list : [list];
        entries.push(...array);
      };

      addEntry(v['INVENTORYENTRIES.LIST'] || v['inventoryentries.list']);
      addEntry(v['INVENTORYENTRIESIN.LIST'] || v['inventoryentriesin.list']);
      addEntry(v['INVENTORYENTRIESOUT.LIST'] || v['inventoryentriesout.list']);
      addEntry(v['ALLINVENTORYENTRIES.LIST'] || v['allinventoryentries.list']);

      entries.forEach(entry => {
        let entryMatName = '';
        const nameKey = Object.keys(entry).find(k => k.toLowerCase() === 'stockitemname');
        if (nameKey) {
          const val = entry[nameKey];
          entryMatName = typeof val === 'object' ? val._ : val;
        }

        if (entryMatName) {
          const cleanEntryName = entryMatName.trim().toLowerCase();

          // Match matching stock item names
          let nameMatches = cleanEntryName === targetName || cleanEntryName.includes(targetName) || targetName.includes(cleanEntryName);
          if (!nameMatches && targetWords.length > 0 && targetWords.every(word => cleanEntryName.includes(word))) {
            nameMatches = true;
          }

          if (nameMatches) {
            let rawAllocations = null;
            const allocationsKey = Object.keys(entry).find(k => k.toLowerCase() === 'batchallocations.list');
            if (allocationsKey) {
              rawAllocations = entry[allocationsKey];
            }
            processAllocations(rawAllocations, entryMatName);
          }
        }
      });
    });

    // 3. Merge active barcodes from MongoDB Barcode collection
    try {
      const dbBarcodes = await Barcode.find({ status: { $in: ['Active', 'Returned', 'Available', 'New'] }, companyId: req.tenant.companyId }).lean();
      dbBarcodes.forEach(b => {
        if (b.barcode && !gatheredBarcodes.has(b.barcode)) {
          gatheredBarcodes.set(b.barcode, {
            barcode: b.barcode,
            materialName: b.materialName || materialName,
            status: b.status || 'Active'
          });
        }
      });
    } catch (dbErr) {
      console.warn('MongoDB barcode merge warning:', dbErr.message);
    }

    // 4. Return all barcodes retrieved directly from Tally Prime & MongoDB
    const barcodes = Array.from(gatheredBarcodes.values());

    res.json({ barcodes });
  } catch (error) {
    console.error('getStoreAvailableBarcodes from Tally error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Search barcodes
 */
exports.searchBarcodes = async (req, res) => {
  try {
    const { q, status } = req.query;
    const filter = { companyId: req.tenant.companyId };
    if (q) {
      filter.$or = [
        { barcode: { $regex: q, $options: 'i' } },
        { materialName: { $regex: q, $options: 'i' } },
      ];
    }
    if (status) filter.status = status;

    // Role-based filtering (restrict others' materials)
    if (req.user.role === 'employee') {
      const empFilter = {
        $or: [
          { owner: req.user._id },
          { 'ownershipHistory.user': req.user._id },
          { 'history.user': req.user._id }
        ]
      };
      if (filter.$or) {
        filter.$and = [
          { $or: filter.$or },
          empFilter
        ];
        delete filter.$or;
      } else {
        filter.$or = empFilter.$or;
      }
    } else if (req.user.role === 'team_lead') {
      filter.ownerDepartment = req.user.department._id || req.user.department;
    } else if (req.user.role === 'department_admin') {
      if (req.user.departmentAdminType !== 'store' && req.user.departmentAdminType !== 'management' && req.user.departmentAdminType !== 'accounts') {
        filter.ownerDepartment = req.user.department._id || req.user.department;
      }
    }

    const barcodes = await Barcode.find(filter)
      .populate('owner', 'name fullName employeeId employeeIdCode')
      .sort({ createdAt: -1 })
      .limit(50);

    res.json({ barcodes });
  } catch (error) {
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Get pending transfers for current user/department
 */
exports.getPendingTransfers = async (req, res) => {
  try {
    const isSuperAdmin = req.user.role === 'super_admin';
    const mongoose = require('mongoose');
    const uStr = req.user._id ? req.user._id.toString() : '';
    const userObjId = mongoose.Types.ObjectId.isValid(uStr) ? new mongoose.Types.ObjectId(uStr) : req.user._id;
    const userQuery = { $in: [uStr, userObjId] };

    // 1. Management Filter:
    // If super_admin -> see all pending cross_dept transfers
    // Otherwise -> see ONLY pending cross_dept transfers assigned to this user as managementApprover
    const mgmtPendingFilter = isSuperAdmin
      ? { type: 'cross_department', status: 'pending' }
      : { type: 'cross_department', status: 'pending', managementApprover: userQuery };

    // 2. Recipient Filter:
    // Recipient sees transfers ONLY when ready for recipient acceptance:
    // - cross-department transfers ONLY after management approval (status: 'approved')
    // - same-department / internal transfers in 'pending' status (requiresApproval !== true)
    const recipientFilter = {
      toUser: userQuery,
      $or: [
        { status: 'approved' },
        { status: 'pending', type: { $ne: 'cross_department' }, requiresApproval: { $ne: true } }
      ]
    };

    const query = {
      companyId: req.tenant.companyId,
      $or: [
        mgmtPendingFilter,
        recipientFilter
      ]
    };

    const transfersRaw = await Transfer.find(query)
      .populate('fromUser', 'fullName name employeeId role department designation')
      .populate('toUser', 'fullName name employeeId role department designation')
      .populate('managementApprover', 'fullName name employeeId role department designation');

    const Department = require('../../../models/Department');
    const allDepts = await Department.find({ companyId: req.tenant.companyId }).lean();
    const deptMap = new Map(allDepts.map(d => [d._id.toString(), d.name]));

    const transfers = transfersRaw.map(t => {
      const tObj = t.toObject();
      if (tObj.fromDepartment) {
        const fStr = typeof tObj.fromDepartment === 'object' ? (tObj.fromDepartment.name || tObj.fromDepartment._id) : String(tObj.fromDepartment);
        tObj.fromDepartment = { name: deptMap.get(String(fStr)) || String(fStr) };
      }
      if (tObj.toDepartment) {
        const tStr = typeof tObj.toDepartment === 'object' ? (tObj.toDepartment.name || tObj.toDepartment._id) : String(tObj.toDepartment);
        tObj.toDepartment = { name: deptMap.get(String(tStr)) || String(tStr) };
      }
      return tObj;
    });

    res.json({ data: transfers, transfers });
  } catch (error) {
    console.error('Pending transfers error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Get pending returns (for store)
 */
exports.getPendingReturns = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const isStore = isUserStoreApprover(req.user);
    const Return = require('../models/Return');

    let filter = { companyId: req.tenant.companyId };
    if (isStore) {
      filter = {
        companyId: req.tenant.companyId,
        $or: [
          { returnHandler: null, status: { $in: ['pending', 'initiated'] } },
          { returnHandler: { $exists: false }, status: { $in: ['pending', 'initiated'] } },
          { returnHandler: null, store: req.user._id, status: { $in: ['pending', 'initiated'] } },
          { assignedStoreUser: req.user._id, status: { $in: ['store_received', 'ready_for_return_checklist', 'submitted_for_check'] } },
          { status: { $in: ['store_received', 'ready_for_return_checklist', 'submitted_for_check'] } }
        ]
      };
    } else {
      filter = {
        companyId: req.tenant.companyId,
        $or: [
          { fromUser: req.user._id },
          { returnHandler: req.user._id },
          { 'pendingHandlerTransfer.toHandler': req.user._id, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': req.user._id, 'pendingHandlerTransfer.status': 'pending' },
          { assignedStoreUser: req.user._id, status: { $in: ['store_received', 'ready_for_return_checklist', 'submitted_for_check'] } }
        ],
        status: { $in: ['pending', 'initiated', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist', 'submitted_for_check'] }
      };
    }

    const returns = await Return.find(filter)
      .populate('fromUser', 'fullName name employeeId role department designation')
      .populate('returnHandler', 'fullName name employeeId role department designation')
      .populate('store', 'fullName name employeeId role department designation')
      .populate('assignedStoreUser', 'fullName name employeeId role department designation')
      .sort({ createdAt: -1 });

    res.json({ data: returns, returns });
  } catch (error) {
    console.error('Get pending returns error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Get all transfers
 */
exports.getAllTransfers = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyFilter = companyId
      ? { $or: [{ companyId }, { company: companyId }, { companyId: null }] }
      : {};
    const filter = { ...companyFilter };

    if (req.user) {
      const authUserId = req.user._id || req.user.id || req.user;
      const uStr = authUserId ? authUserId.toString() : '';
      const userObjId = (uStr && mongoose.Types.ObjectId.isValid(uStr)) ? new mongoose.Types.ObjectId(uStr) : authUserId;
      const userQuery = uStr ? { $in: [uStr, userObjId] } : null;

      if (req.query.userOnly === 'true' || req.query.myTransfers === 'true') {
        if (userQuery) {
          const userScope = {
            $or: [
              { fromUser: userQuery },
              { toUser: userQuery },
              { managementApprover: userQuery }
            ]
          };
          filter.$and = filter.$and ? [...filter.$and, userScope] : [userScope];
        }
      } else {
        const userRole = (req.user.role || '').toLowerCase();
        const userRoleCode = String(req.user.roleCode || '').toUpperCase().trim();
        const userDesig = String(req.user.designation || '').toLowerCase().trim();
        const isExecAdmin =
          !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(userRoleCode) && (
            /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(userRoleCode) ||
            (Number.isFinite(Number(req.user.roleLevel)) && Number(req.user.roleLevel) >= 1) ||
            userDesig === 'management'
          );
        const isTrueTopAdmin =
          req.user.isSuperAdmin === true ||
          req.user.scope === 'GLOBAL' ||
          ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(userRole) ||
          ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(userRoleCode) ||
          (userRole === 'admin' && !isExecAdmin);
        if (userQuery && !isTrueTopAdmin) {
          const roleOr = [
            { fromUser: userQuery },
            { toUser: userQuery },
            { managementApprover: userQuery }
          ];
          filter.$and = filter.$and ? [...filter.$and, { $or: roleOr }] : [{ $or: roleOr }];
        }
      }
    }

    const statusScope = String(req.query.statusScope || '').trim().toLowerCase();
    if (statusScope === 'pending') {
      const pendingCond = { status: { $in: ['pending', 'approved'] } };
      filter.$and = filter.$and ? [...filter.$and, pendingCond] : [pendingCond];
    } else if (statusScope === 'history') {
      const historyCond = { status: { $in: ['completed', 'rejected', 'cancelled'] } };
      filter.$and = filter.$and ? [...filter.$and, historyCond] : [historyCond];
    }

    const parsedLimit = parseInt(req.query.limit, 10);
    const parsedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const hasPagination = Number.isFinite(parsedLimit) && parsedLimit > 0;
    const totalCount = hasPagination ? await Transfer.countDocuments(filter) : null;

    let transfersQuery = Transfer.find(filter)
      .populate('fromUser', 'fullName name employeeId employeeIdCode role department designation')
      .populate('toUser', 'fullName name employeeId employeeIdCode role department designation')
      .populate('managementApprover', 'fullName name employeeId employeeIdCode role department designation')
      .populate('approvedBy', 'fullName name employeeId employeeIdCode role department designation')
      .sort({ createdAt: -1 });
    if (hasPagination) {
      transfersQuery = transfersQuery.skip((parsedPage - 1) * parsedLimit).limit(parsedLimit);
    }
    const transfersRaw = await transfersQuery;

    const Department = require('../../../models/Department');
    const allDepts = await Department.find(companyId ? { companyId } : {}).lean();
    const deptMap = new Map(allDepts.map(d => [d._id.toString(), d.name]));

    const transferBarcodes = [...new Set(
      transfersRaw
        .flatMap(t => {
          const list = [];
          if (t.barcode) list.push(String(t.barcode).trim());
          if (Array.isArray(t.barcodes)) {
            t.barcodes.forEach(b => {
              const code = typeof b === 'string' ? b.trim() : String(b?.barcode || b?.code || '').trim();
              if (code) list.push(code);
            });
          }
          return list;
        })
        .filter(Boolean)
        .flatMap(b => [b, b.toUpperCase()])
    )];
    const barcodeDocs = transferBarcodes.length > 0
      ? await Barcode.find({ ...companyFilter, barcode: { $in: transferBarcodes } })
        .select('barcode materialName unit price status owner')
        .populate('owner', 'name fullName employeeIdCode')
        .lean()
      : [];
    const barcodeMap = new Map(barcodeDocs.map(b => [String(b.barcode || '').trim().toUpperCase(), b]));

    const transfers = transfersRaw.map(t => {
      const tObj = t.toObject();
      if (tObj.fromDepartment) {
        const fStr = typeof tObj.fromDepartment === 'object' ? (tObj.fromDepartment.name || tObj.fromDepartment._id) : String(tObj.fromDepartment);
        const resolved = deptMap.get(String(fStr)) || (!/^[0-9a-fA-F]{24}$/.test(String(fStr)) ? String(fStr) : '');
        tObj.fromDepartment = resolved ? { name: resolved } : null;
      }
      if (tObj.toDepartment) {
        const tStr = typeof tObj.toDepartment === 'object' ? (tObj.toDepartment.name || tObj.toDepartment._id) : String(tObj.toDepartment);
        const resolved = deptMap.get(String(tStr)) || (!/^[0-9a-fA-F]{24}$/.test(String(tStr)) ? String(tStr) : '');
        tObj.toDepartment = resolved ? { name: resolved } : null;
      }
      if (tObj.fromUser && typeof tObj.fromUser === 'object' && tObj.fromUser.department) {
        const dStr = typeof tObj.fromUser.department === 'object' ? (tObj.fromUser.department.name || tObj.fromUser.department._id) : String(tObj.fromUser.department);
        const resolved = deptMap.get(String(dStr)) || (!/^[0-9a-fA-F]{24}$/.test(String(dStr)) ? String(dStr) : '');
        tObj.fromUser.department = resolved ? { name: resolved } : null;
      }
      if (tObj.toUser && typeof tObj.toUser === 'object' && tObj.toUser.department) {
        const dStr = typeof tObj.toUser.department === 'object' ? (tObj.toUser.department.name || tObj.toUser.department._id) : String(tObj.toUser.department);
        const resolved = deptMap.get(String(dStr)) || (!/^[0-9a-fA-F]{24}$/.test(String(dStr)) ? String(dStr) : '');
        tObj.toUser.department = resolved ? { name: resolved } : null;
      }
      const normalizedBc = String(tObj.barcode || (Array.isArray(tObj.barcodes) && tObj.barcodes[0] ? (typeof tObj.barcodes[0] === 'string' ? tObj.barcodes[0] : tObj.barcodes[0]?.barcode) : '') || '').trim();
      const bInfo = barcodeMap.get(normalizedBc.toUpperCase());
      tObj.barcode = bInfo?.barcode || normalizedBc;
      tObj.materialName = bInfo?.materialName || tObj.materialName || 'Material';
      tObj.unit = bInfo?.unit || tObj.unit || '';
      tObj.barcodeStatus = bInfo?.status || '';
      tObj.currentOwnerName = bInfo?.owner && typeof bInfo.owner === 'object'
        ? (bInfo.owner.name || bInfo.owner.fullName || '').trim()
        : '';
      tObj.currentOwnerId = bInfo?.owner && typeof bInfo.owner === 'object'
        ? String(bInfo.owner._id || '')
        : '';
      return tObj;
    });

    res.json({
      data: transfers,
      transfers,
      ...(hasPagination ? {
        total: totalCount,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.max(1, Math.ceil(totalCount / parsedLimit)),
        hasMore: parsedPage * parsedLimit < totalCount,
      } : {}),
    });
  } catch (error) {
    console.error('Get all transfers error:', error);
    res.status(500).json({ message: 'Server error.', error: error.message });
  }
};

/**
 * Get all returns
 */
exports.getAllReturns = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyFilter = companyId
      ? { $or: [{ companyId }, { company: companyId }, { companyId: null }] }
      : {};
    const isStore = isUserStoreApprover(req.user);
    const filter = { ...companyFilter };
    const uRole = String(req.user.role || '').toLowerCase();
    const uRoleCode = String(req.user.roleCode || '').toUpperCase().trim();
    const uAdminType = String(req.user.departmentAdminType || req.user.adminType || '').toLowerCase();
    const isTopAdmin =
      req.user.isSuperAdmin === true ||
      req.user.scope === 'GLOBAL' ||
      ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(uRole) ||
      ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(uRoleCode);
    const isMgt = !isTopAdmin && (uRole === 'management' || uRole === 'admin' || uAdminType === 'management');
    const isUserOnly = req.query.userOnly === 'true' || req.query.myReturns === 'true';

    const authUserId = req.user._id || req.user.id || req.user;
    const uStr = authUserId ? authUserId.toString() : '';
    const userObjId = (uStr && mongoose.Types.ObjectId.isValid(uStr)) ? new mongoose.Types.ObjectId(uStr) : authUserId;
    const userQuery = uStr ? { $in: [uStr, userObjId] } : authUserId;

    if (isUserOnly) {
      const userScope = {
        $or: [
          { fromUser: userQuery },
          { returnHandler: userQuery },
          { previousHandler: userQuery },
          { handlerHistory: userQuery },
          { rejectedBy: userQuery },
          { 'pendingHandlerTransfer.toHandler': userQuery, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': userQuery }
        ]
      };
      filter.$and = filter.$and ? [...filter.$and, userScope] : [userScope];
    } else if (isTopAdmin) {
      // Super Admin & Company Admin see all company returns (including handler_assigned & collected in-transit returns)
    } else if (isMgt) {
      // Management sees returns they personally requested OR where they are/were assigned/targeted as a Return Handler
      const mgtScope = {
        $or: [
          { fromUser: userQuery },
          { returnHandler: userQuery },
          { previousHandler: userQuery },
          { handlerHistory: userQuery },
          { rejectedBy: userQuery },
          { 'pendingHandlerTransfer.toHandler': userQuery, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': userQuery }
        ]
      };
      filter.$and = filter.$and ? [...filter.$and, mgtScope] : [mgtScope];
    } else if (isStore) {
      // Store TL / Store users MUST NOT see handler returns until the handler has accepted (collected) and returned them to store (store_received)
      const storeScope = {
        $or: [
          { fromUser: userQuery },
          { returnHandler: userQuery },
          { previousHandler: userQuery },
          { handlerHistory: userQuery },
          { rejectedBy: userQuery },
          { 'pendingHandlerTransfer.toHandler': userQuery, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': userQuery },
          { status: { $nin: ['handler_assigned', 'collected'] } },
        ]
      };
      filter.$and = filter.$and ? [...filter.$and, storeScope] : [storeScope];
    } else if (!isStore) {
      const roleScope = {
        $or: [
          { fromUser: userQuery },
          { returnHandler: userQuery },
          { previousHandler: userQuery },
          { handlerHistory: userQuery },
          { rejectedBy: userQuery },
          { 'pendingHandlerTransfer.toHandler': userQuery, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': userQuery },
          { assignedStoreUser: userQuery, status: { $in: ['pending', 'initiated', 'store_received', 'ready_for_return_checklist', 'submitted_for_check', 'completed', 'rejected'] } }
        ]
      };
      filter.$and = filter.$and ? [...filter.$and, roleScope] : [roleScope];
    }

    const statusScope = String(req.query.statusScope || '').trim().toLowerCase();
    if (statusScope === 'pending') {
      const pendingCond = { status: { $nin: ['completed', 'accepted', 'approved', 'rejected', 'cancelled'] } };
      filter.$and = filter.$and ? [...filter.$and, pendingCond] : [pendingCond];
    } else if (statusScope === 'history') {
      const historyCond = { status: { $in: ['completed', 'accepted', 'approved', 'rejected', 'cancelled'] } };
      filter.$and = filter.$and ? [...filter.$and, historyCond] : [historyCond];
    }

    const parsedLimit = parseInt(req.query.limit, 10);
    const parsedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const hasPagination = Number.isFinite(parsedLimit) && parsedLimit > 0;
    const totalCount = hasPagination ? await Return.countDocuments(filter) : null;

    let returnsQuery = Return.find(filter)
      .populate('fromUser', 'fullName name employeeId employeeIdCode role department designation')
      .populate('returnHandler', 'fullName name employeeId employeeIdCode role department designation')
      .populate('previousHandler', 'fullName name employeeId employeeIdCode role department designation')
      .populate('pendingHandlerTransfer.toHandler', 'fullName name employeeId employeeIdCode')
      .populate('pendingHandlerTransfer.fromHandler', 'fullName name employeeId employeeIdCode')
      .populate('store', 'fullName name employeeId employeeIdCode role department designation')
      .populate('assignedStoreUser', 'fullName name employeeId employeeIdCode role department designation')
      .sort({ createdAt: -1 });
    if (hasPagination) {
      returnsQuery = returnsQuery.skip((parsedPage - 1) * parsedLimit).limit(parsedLimit);
    }
    const returnsRaw = await returnsQuery;

    const Department = require('../../../models/Department');
    const allDepts = await Department.find(companyId ? { companyId } : {}).lean();
    const deptMap = new Map(allDepts.map(d => [d._id.toString(), d.name]));
    const resolveUserDept = (u) => {
      if (u && typeof u === 'object' && u.department) {
        const dStr = typeof u.department === 'object' ? (u.department.name || u.department._id) : String(u.department);
        const resolved = deptMap.get(String(dStr)) || (!/^[0-9a-fA-F]{24}$/.test(String(dStr)) ? String(dStr) : '');
        u.department = resolved ? { name: resolved } : null;
      }
    };

    const returnBarcodes = [...new Set(
      returnsRaw
        .map(r => String(r.barcode || '').trim())
        .filter(Boolean)
        .flatMap(b => [b, b.toUpperCase()])
    )];
    const barcodeDocs = returnBarcodes.length > 0
      ? await Barcode.find({ ...companyFilter, barcode: { $in: returnBarcodes } })
        .select('barcode materialName unit price status owner')
        .populate('owner', 'name fullName employeeIdCode')
        .lean()
      : [];
    const barcodeMap = new Map(barcodeDocs.map(b => [String(b.barcode || '').trim().toUpperCase(), b]));

    const returns = returnsRaw.map(r => {
      const rObj = r.toObject();
      resolveUserDept(rObj.fromUser);
      resolveUserDept(rObj.returnHandler);
      resolveUserDept(rObj.store);
      const normalizedBc = String(rObj.barcode || '').trim();
      const bInfo = barcodeMap.get(normalizedBc.toUpperCase());
      rObj.barcode = bInfo?.barcode || normalizedBc;
      rObj.materialName = bInfo?.materialName || rObj.materialName || 'Material';
      rObj.unit = bInfo?.unit || rObj.unit || '';
      rObj.barcodeStatus = bInfo?.status || '';
      rObj.currentOwnerName = bInfo?.owner && typeof bInfo.owner === 'object'
        ? (bInfo.owner.name || bInfo.owner.fullName || '').trim()
        : '';
      rObj.currentOwnerId = bInfo?.owner && typeof bInfo.owner === 'object'
        ? String(bInfo.owner._id || '')
        : '';

      // Auto-heal stale return checklist records whose barcode is already Active/Returned (not Return Pending)
      const bStLower = String(bInfo?.status || '').trim().toLowerCase();
      if (rObj.status === 'ready_for_return_checklist' && bStLower && bStLower !== 'return pending') {
        const nextRetStatus = bStLower === 'returned' ? 'completed' : 'rejected';
        rObj.status = nextRetStatus;
        Return.updateOne(
          { _id: rObj._id },
          {
            $set: {
              status: nextRetStatus,
              assignedStoreUser: null,
              ...(nextRetStatus === 'rejected'
                ? { rejectionReason: 'Auto-cleared: barcode is active in inventory', rejectedAt: new Date() }
                : {}),
            },
          }
        ).catch(() => { });
        const StoreTask = require('../models/StoreTask');
        StoreTask.updateMany(
          {
            taskType: 'RETURN',
            status: { $nin: ['APPROVED', 'COMPLETED'] },
            $or: [{ returnId: rObj._id }, { returnIds: rObj._id }],
          },
          { $set: { status: 'COMPLETED', completedAt: new Date() } }
        ).catch(() => { });
      }
      return rObj;
    });

    res.json({
      data: returns,
      returns,
      ...(hasPagination ? {
        total: totalCount,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.max(1, Math.ceil(totalCount / parsedLimit)),
        hasMore: parsedPage * parsedLimit < totalCount,
      } : {}),
    });
  } catch (error) {
    console.error('Get all returns error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Get Materials Stock Tree (Grouped by Material Name with nested barcode hierarchy)
 */
exports.getMaterialsTree = async (req, res) => {
  try {
    const companyFilter = req.tenant?.companyId
      ? { $or: [{ companyId: req.tenant.companyId }, { company: req.tenant.companyId }, { companyId: null }] }
      : {};
    const mongoose = require('mongoose');

    const isUserOnly = req.query.userOnly === 'true' || req.query.myMaterials === 'true';
    const viewerRole = String(req.user?.role || '').toLowerCase();
    const isAdminViewer = ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(viewerRole) || req.user?.scope === 'GLOBAL';
    const targetUserId = (isAdminViewer && req.query.userId) ? req.query.userId : (req.user?._id || req.user?.id || req.query.userId);
    const uStr = targetUserId ? targetUserId.toString() : '';
    const userObjId = (uStr && mongoose.Types.ObjectId.isValid(uStr)) ? new mongoose.Types.ObjectId(uStr) : null;

    const ExchangeRequest = require('../models/ExchangeRequest');
    const MergeRequest = require('../models/MergeRequest');

    let barcodeFilter = { ...companyFilter };
    let transactionFilter = { ...companyFilter };

    if (isUserOnly && (userObjId || uStr)) {
      const userMatchOr = [];
      const reqMatchValues = [];
      if (userObjId) {
        userMatchOr.push({ requester: userObjId }, { createdBy: userObjId }, { assignedTo: userObjId });
        reqMatchValues.push(userObjId);
      }
      if (uStr) {
        userMatchOr.push({ requester: uStr }, { createdBy: uStr }, { assignedTo: uStr });
        reqMatchValues.push(uStr);
      }

      // Find all transactions, exchange requests, and merge requests involving this user
      const userTxnsQuery = Object.keys(companyFilter).length > 0
        ? { $and: [companyFilter, { $or: userMatchOr }] }
        : { $or: userMatchOr };
      const userReqQuery = Object.keys(companyFilter).length > 0
        ? { $and: [companyFilter, { requester: { $in: reqMatchValues } }] }
        : { requester: { $in: reqMatchValues } };

      const [userTxns, userExchanges, userMerges] = await Promise.all([
        Transaction.find(userTxnsQuery).select('transactionId materials barcodes').lean(),
        ExchangeRequest.find(userReqQuery).select('oldBarcode newBarcode transactionId').lean(),
        MergeRequest.find(userReqQuery).select('mergeBarcodes selectedParentBarcode finalParentBarcode transactionId').lean(),
      ]);

      const userTxnIdsSet = new Set();
      const userBarcodeCodesSet = new Set();
      const pushCode = (raw) => {
        const c = String(raw || '').trim();
        if (!c) return;
        userBarcodeCodesSet.add(c);
        userBarcodeCodesSet.add(c.toUpperCase());
      };

      userTxns.forEach(t => {
        if (t.transactionId) userTxnIdsSet.add(t.transactionId);
        if (Array.isArray(t.barcodes)) {
          t.barcodes.forEach(b => pushCode(typeof b === 'string' ? b : b?.barcode));
        }
        if (Array.isArray(t.materials)) {
          t.materials.forEach(m => {
            if (Array.isArray(m.barcodes)) {
              m.barcodes.forEach(b => pushCode(typeof b === 'string' ? b : b?.barcode));
            }
          });
        }
      });
      userExchanges.forEach(ex => {
        if (ex.transactionId) userTxnIdsSet.add(ex.transactionId);
        pushCode(ex.oldBarcode);
        pushCode(ex.newBarcode);
      });
      userMerges.forEach(mg => {
        if (mg.transactionId) userTxnIdsSet.add(mg.transactionId);
        (mg.mergeBarcodes || []).forEach(pushCode);
        pushCode(mg.selectedParentBarcode);
        pushCode(mg.finalParentBarcode);
      });

      const userTxnIds = Array.from(userTxnIdsSet);
      const userTxnBarcodes = Array.from(userBarcodeCodesSet);

      const bcOr = [];
      if (userObjId) {
        bcOr.push(
          { owner: userObjId },
          { 'ownershipHistory.user': userObjId },
          { 'history.user': userObjId }
        );
      }
      if (uStr) {
        bcOr.push(
          { owner: uStr },
          { 'ownershipHistory.user': uStr },
          { 'history.user': uStr }
        );
      }
      if (userTxnIds.length > 0) {
        bcOr.push({ transactionId: { $in: userTxnIds } });
      }
      if (userTxnBarcodes.length > 0) {
        bcOr.push({ barcode: { $in: userTxnBarcodes } });
      }

      barcodeFilter = Object.keys(companyFilter).length > 0
        ? { $and: [companyFilter, { $or: bcOr.length > 0 ? bcOr : [{ owner: userObjId || uStr }] }] }
        : { $or: bcOr.length > 0 ? bcOr : [{ owner: userObjId || uStr }] };

      const txnOr = [];
      if (userObjId) txnOr.push({ requester: userObjId }, { createdBy: userObjId });
      if (uStr) txnOr.push({ requester: uStr }, { createdBy: uStr });
      if (userTxnIds.length > 0) txnOr.push({ transactionId: { $in: userTxnIds } });

      transactionFilter = Object.keys(companyFilter).length > 0
        ? { $and: [companyFilter, { $or: txnOr }] }
        : { $or: txnOr };
    }

    const Department = require('../../../models/Department');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    const [barcodes, transactions, allDepts] = await Promise.all([
      Barcode.find(barcodeFilter)
        .populate('owner', 'name fullName employeeId employeeIdCode department role')
        .sort({ createdAt: -1 })
        .lean(),
      Transaction.find(transactionFilter)
        .select('transactionId materials status requester department createdAt')
        .lean(),
      Department.find(companyId ? { companyId } : {}).select('name').lean()
    ]);

    // Fetch authoritative ExchangeRequest & MergeRequest records for these barcodes
    const allBcCodeVariants = Array.from(new Set(
      barcodes
        .map(b => String(b.barcode || '').trim())
        .filter(Boolean)
        .flatMap(c => [c, c.toUpperCase()])
    ));

    const withCompany = (q) => (Object.keys(companyFilter).length > 0 ? { $and: [companyFilter, q] } : q);

    const [relatedExchanges, relatedMerges] = allBcCodeVariants.length > 0
      ? await Promise.all([
        ExchangeRequest.find(withCompany({
          status: { $in: ['pending', 'store_accepted', 'approved'] },
          $or: [
            { oldBarcode: { $in: allBcCodeVariants } },
            { newBarcode: { $in: allBcCodeVariants } },
          ],
        })).select('oldBarcode newBarcode status').sort({ createdAt: -1 }).lean(),
        MergeRequest.find(withCompany({
          status: { $in: ['pending', 'store_accepted', 'approved'] },
          $or: [
            { mergeBarcodes: { $in: allBcCodeVariants } },
            { selectedParentBarcode: { $in: allBcCodeVariants } },
            { finalParentBarcode: { $in: allBcCodeVariants } },
          ],
        })).select('mergeBarcodes selectedParentBarcode finalParentBarcode status').sort({ createdAt: -1 }).lean(),
      ])
      : [[], []];

    const normCode = (c) => String(c || '').trim().toUpperCase();

    // Build Merge parent <-> child maps from both MergeRequest and Barcode.mergeChildren
    const mergedIntoMap = new Map(); // childUpper -> { parentCode, status }
    const mergeParentMap = new Map(); // parentUpper -> { children: Set, status }

    for (const mg of relatedMerges || []) {
      const parentRaw = String(mg.finalParentBarcode || mg.selectedParentBarcode || '').trim();
      const parentUpper = normCode(parentRaw);
      const mgStatus = String(mg.status || '').toLowerCase();
      if (parentUpper) {
        if (!mergeParentMap.has(parentUpper)) {
          mergeParentMap.set(parentUpper, { children: new Set(), status: mgStatus });
        }
        const entry = mergeParentMap.get(parentUpper);
        if (mgStatus === 'approved') entry.status = 'approved';
        for (const childRaw of mg.mergeBarcodes || []) {
          const childCode = String(childRaw || '').trim();
          const childUpper = normCode(childCode);
          if (!childUpper || childUpper === parentUpper) continue;
          entry.children.add(childCode);
          if (!mergedIntoMap.has(childUpper) || mgStatus === 'approved') {
            mergedIntoMap.set(childUpper, { parentCode: parentRaw, status: mgStatus });
          }
        }
      } else if (mgStatus === 'pending' || mgStatus === 'store_accepted') {
        for (const childRaw of mg.mergeBarcodes || []) {
          const childUpper = normCode(childRaw);
          if (childUpper && !mergedIntoMap.has(childUpper)) {
            mergedIntoMap.set(childUpper, { parentCode: '', status: mgStatus });
          }
        }
      }
    }

    for (const bc of barcodes) {
      const pCode = String(bc.barcode || '').trim();
      const pUpper = normCode(pCode);
      if (bc.isMerged || (Array.isArray(bc.mergeChildren) && bc.mergeChildren.length > 0)) {
        if (!mergeParentMap.has(pUpper)) {
          mergeParentMap.set(pUpper, { children: new Set(), status: 'approved' });
        }
        const entry = mergeParentMap.get(pUpper);
        for (const ch of bc.mergeChildren || []) {
          const chStr = String(ch || '').trim();
          const chUpper = normCode(chStr);
          if (!chUpper || chUpper === pUpper) continue;
          entry.children.add(chStr);
          if (!mergedIntoMap.has(chUpper)) {
            mergedIntoMap.set(chUpper, { parentCode: pCode, status: 'approved' });
          }
        }
      }
    }

    // Build Exchange old <-> new maps from both ExchangeRequest and Barcode.exchangeFrom
    const exchangeOldMap = new Map(); // oldUpper -> { newCode, status }
    const exchangeNewMap = new Map(); // newUpper -> { oldCode, status }

    for (const ex of relatedExchanges || []) {
      const oldRaw = String(ex.oldBarcode || '').trim();
      const newRaw = String(ex.newBarcode || '').trim();
      const oldUpper = normCode(oldRaw);
      const newUpper = normCode(newRaw);
      const exStatus = String(ex.status || '').toLowerCase();
      if (oldUpper && (!exchangeOldMap.has(oldUpper) || exStatus === 'approved')) {
        exchangeOldMap.set(oldUpper, { newCode: newRaw, status: exStatus });
      }
      if (newUpper && oldRaw && (!exchangeNewMap.has(newUpper) || exStatus === 'approved')) {
        exchangeNewMap.set(newUpper, { oldCode: oldRaw, status: exStatus });
      }
    }

    for (const bc of barcodes) {
      const codeRaw = String(bc.barcode || '').trim();
      const codeUpper = normCode(codeRaw);
      const fromRaw = String(bc.exchangeFrom || '').trim();
      const fromUpper = normCode(fromRaw);
      if (fromUpper) {
        if (!exchangeNewMap.has(codeUpper)) {
          exchangeNewMap.set(codeUpper, { oldCode: fromRaw, status: 'approved' });
        }
        if (!exchangeOldMap.has(fromUpper)) {
          exchangeOldMap.set(fromUpper, { newCode: codeRaw, status: 'approved' });
        }
      }
    }

    const deptMap = new Map((allDepts || []).map(d => [String(d._id), d.name]));
    const resolveDeptName = (raw) => {
      if (!raw) return '';
      const val = typeof raw === 'object' ? (raw.name || raw._id || '') : String(raw);
      const s = String(val || '').trim();
      if (!s) return '';
      if (deptMap.has(s)) return deptMap.get(s);
      return /^[0-9a-fA-F]{24}$/.test(s) ? '' : s;
    };

    // Build material metadata lookup from transactions
    const matMetaMap = new Map();
    transactions.forEach(t => {
      if (Array.isArray(t.materials)) {
        t.materials.forEach(m => {
          if (m && m.name) {
            const key = m.name.trim().toLowerCase();
            if (!matMetaMap.has(key)) {
              matMetaMap.set(key, {
                name: m.name.trim(),
                unit: m.unit || 'Nos',
                price: m.price || 0,
                category: m.category || 'General'
              });
            }
          }
        });
      }
    });

    // Group barcodes by materialName
    const materialsGrouped = new Map();

    barcodes.forEach(bc => {
      const matName = (bc.materialName || 'General Material').trim();
      const key = matName.toLowerCase();

      if (!materialsGrouped.has(key)) {
        const meta = matMetaMap.get(key) || { name: matName, unit: bc.unit || 'Nos', price: bc.price || 0, category: 'General' };
        materialsGrouped.set(key, {
          materialName: meta.name || matName,
          category: meta.category || 'General',
          unit: meta.unit || bc.unit || 'Nos',
          price: meta.price || bc.price || 0,
          totalCount: 0,
          activeCount: 0,
          returnedCount: 0,
          transferredCount: 0,
          closedCount: 0,
          exchangedCount: 0,
          splitCount: 0,
          mergedCount: 0,
          pendingCount: 0,
          barcodes: [],
          tree: []
        });
      }

      const grp = materialsGrouped.get(key);
      grp.totalCount += 1;

      const bcUpper = normCode(bc.barcode);
      const mergeChildMeta = mergedIntoMap.get(bcUpper) || null;
      const mergeParentMeta = mergeParentMap.get(bcUpper) || null;
      const exchangeOldMeta = exchangeOldMap.get(bcUpper) || null;
      const exchangeNewMeta = exchangeNewMap.get(bcUpper) || null;

      let effectiveStatus = String(bc.status || 'Active').trim();
      const rawSt = effectiveStatus.toLowerCase();

      // Reconcile stale 'Active' status if an approved or pending merge/exchange record exists
      if (rawSt === 'active' || rawSt === 'issued') {
        if (mergeChildMeta?.status === 'approved') effectiveStatus = 'Merged';
        else if (mergeChildMeta && ['pending', 'store_accepted'].includes(mergeChildMeta.status)) effectiveStatus = 'Merge Pending';
        else if (exchangeOldMeta?.status === 'approved') effectiveStatus = 'Exchanged';
        else if (exchangeOldMeta && ['pending', 'store_accepted'].includes(exchangeOldMeta.status)) effectiveStatus = 'Exchange Pending';
      }

      const st = effectiveStatus.toLowerCase();
      const isMergeParent = Boolean(bc.isMerged || (mergeParentMeta && mergeParentMeta.status === 'approved'));
      const mergeChildrenList = Array.from(new Set([
        ...(Array.isArray(bc.mergeChildren) ? bc.mergeChildren : []),
        ...(mergeParentMeta ? Array.from(mergeParentMeta.children) : []),
      ].filter(Boolean)));
      const mergedInto = mergeChildMeta?.parentCode || null;
      const isMergedChild = Boolean(st === 'merged' || (mergeChildMeta && mergeChildMeta.status === 'approved'));

      const isExchangeChild = Boolean(bc.isExchangeChild || bc.exchangeFrom || exchangeNewMeta);
      const exchangeFrom = bc.exchangeFrom || exchangeNewMeta?.oldCode || null;
      const isExchangedOld = Boolean(st === 'exchanged' || (exchangeOldMeta && exchangeOldMeta.status === 'approved'));
      const exchangedTo = exchangeOldMeta?.newCode || null;

      const ownerId = bc.owner && typeof bc.owner === 'object' ? String(bc.owner._id || '') : (bc.owner ? String(bc.owner) : '');
      const isTransferredOut = Boolean(
        isUserOnly && uStr && ownerId && ownerId !== uStr &&
        !['returned', 'closed', 'cancelled', 'invoice', 'merged', 'exchanged'].includes(st)
      );
      const hasTransferActivity = Number(bc.transferCount || 0) > 0;

      if (st === 'active' || st === 'issued') grp.activeCount += 1;
      else if (st === 'returned') grp.returnedCount += 1;
      else if (st === 'closed' || st === 'invoice') grp.closedCount += 1;
      else if (st.includes('split')) grp.splitCount += 1;
      else if (st.includes('pending')) grp.pendingCount += 1;

      if (st === 'exchanged' || st === 'exchange pending' || isExchangedOld || isExchangeChild) {
        grp.exchangedCount += 1;
      }
      if (st === 'merged' || st === 'merge pending' || isMergeParent || isMergedChild) {
        grp.mergedCount += 1;
      }
      if (st === 'transferred' || st === 'transfer pending' || isTransferredOut || hasTransferActivity) {
        grp.transferredCount += 1;
      }

      const deptName = resolveDeptName(bc.ownerDepartment) || resolveDeptName(bc.owner?.department);
      const ownerName = (bc.owner && typeof bc.owner === 'object'
        ? (bc.owner.name || bc.owner.fullName || '')
        : '').trim() || 'Store Warehouse';
      const ownerEmployeeId = (bc.owner && typeof bc.owner === 'object'
        ? (bc.owner.employeeIdCode || bc.owner.employeeId || '')
        : '').trim();

      // Avoid treating comma-joined merge parentBarcode as splitFrom
      const safeParentBarcode = (!isMergeParent && bc.parentBarcode && !String(bc.parentBarcode).includes(','))
        ? String(bc.parentBarcode).trim()
        : null;

      grp.barcodes.push({
        _id: bc._id,
        barcode: bc.barcode,
        status: effectiveStatus,
        unit: bc.unit || grp.unit,
        ownerId,
        ownerName,
        ownerEmployeeId,
        departmentName: deptName,
        transactionId: bc.transactionId || '',
        transferCount: Number(bc.transferCount || 0),
        isTransferredOut,
        isSplit: Boolean(bc.isSplit),
        splitFrom: bc.splitFrom || safeParentBarcode || null,
        childBarcodes: bc.childBarcodes || [],
        isExchangeChild,
        exchangeFrom,
        isExchangedOld,
        exchangedTo,
        isMerged: isMergeParent,
        isMergeParent,
        isMergedChild,
        mergedInto,
        mergeChildren: mergeChildrenList,
        createdAt: bc.createdAt
      });
    });

    // Build hierarchical tree for each material group (parents -> children, case-insensitive)
    const result = Array.from(materialsGrouped.values()).map(grp => {
      const barcodeMap = new Map(grp.barcodes.map(b => [normCode(b.barcode), { ...b, children: [] }]));
      const roots = [];

      grp.barcodes.forEach(b => {
        const selfKey = normCode(b.barcode);
        const node = barcodeMap.get(selfKey);
        const parentKey = normCode(b.splitFrom || b.exchangeFrom || b.mergedInto);
        if (parentKey && barcodeMap.has(parentKey) && parentKey !== selfKey) {
          barcodeMap.get(parentKey).children.push(node);
        } else {
          roots.push(node);
        }
      });

      grp.tree = roots;
      return grp;
    });

    // Also include any materials defined in transactions that don't have barcodes yet
    matMetaMap.forEach((meta, key) => {
      if (!materialsGrouped.has(key)) {
        result.push({
          materialName: meta.name,
          category: meta.category,
          unit: meta.unit,
          price: meta.price,
          totalCount: 0,
          activeCount: 0,
          returnedCount: 0,
          transferredCount: 0,
          closedCount: 0,
          exchangedCount: 0,
          splitCount: 0,
          mergedCount: 0,
          pendingCount: 0,
          barcodes: [],
          tree: []
        });
      }
    });

    // Sort by totalCount descending, then materialName
    result.sort((a, b) => b.totalCount - a.totalCount || a.materialName.localeCompare(b.materialName));

    res.json({
      success: true,
      totalMaterials: result.length,
      totalBarcodes: barcodes.length,
      data: result,
      materials: result
    });
  } catch (error) {
    console.error('getMaterialsTree error:', error);
    res.status(500).json({ success: false, message: 'Server error: ' + error.message });
  }
};

/**
 * Assign/reassign handler for a Return request
 */
exports.assignReturnHandler = async (req, res) => {
  try {
    const { returnId } = req.params;
    if (!mongoose.isValidObjectId(returnId)) {
      return res.status(400).json({ success: false, message: 'Invalid return ID.' });
    }
    const { handlerId, otherHandlerName, remarks } = req.body;
    const cleanOtherHandlerName = String(otherHandlerName || '').trim();
    const isOtherReturnHandler =
      String(handlerId || '').trim().toUpperCase() === 'OTHER' ||
      (!handlerId && Boolean(cleanOtherHandlerName));
    if (isOtherReturnHandler && !cleanOtherHandlerName) {
      return res.status(400).json({ message: 'Please enter the external handler name.' });
    }

    const uRole = String(req.user?.role || '').toLowerCase().trim();
    const uRoleNorm = uRole.replace(/[-_ ]/g, '');
    const uRoleCode = String(req.user?.roleCode || '').toUpperCase().trim();

    const isSuper = req.user?.scope === 'GLOBAL' ||
      req.user?.isSuperAdmin === true ||
      ['super_admin', 'superadmin', 'tcsa1'].includes(uRole) ||
      uRoleNorm === 'superadmin' ||
      uRoleCode === 'TCSA1';

    const returnFilter = { _id: returnId };
    if (!isSuper && req.tenant?.companyId) {
      returnFilter.companyId = req.tenant.companyId;
    }
    const returnDoc = await Return.findOne(returnFilter);
    if (!returnDoc) return res.status(404).json({ message: 'Return request not found.' });

    const targetCompId = returnDoc.companyId || req.tenant?.companyId;

    // Allow current handler, super_admin, company_admin, or store admin to reassign
    const isAssignedHandler = returnDoc.returnHandler && returnDoc.returnHandler.toString() === req.user._id.toString();
    const isStore = isSuper ||
      isUserStoreApprover(req.user) ||
      req.user?.isAdmin === true ||
      ['super_admin', 'superadmin', 'company_admin', 'admin', 'store', 'store_admin', 'tcsa1', 'tcca1'].includes(uRole) ||
      ['superadmin', 'companyadmin', 'admin', 'storeadmin'].includes(uRoleNorm) ||
      ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ADMIN', 'STORE_ADMIN', 'TCSTR1'].includes(uRoleCode) ||
      uRole.includes('admin') ||
      (req.user?.role === 'department_admin' && req.user?.departmentAdminType === 'store') ||
      req.user?.scope === 'GLOBAL';

    if (!isAssignedHandler && !isStore) {
      return res.status(403).json({ message: 'Not authorized to change return handler.' });
    }

    // External ("Other") non-employee handler: no handler workflow, send straight to Store
    if (isOtherReturnHandler) {
      if (isAssignedHandler) {
        if (returnDoc.status !== 'collected') {
          return res.status(400).json({ message: 'Please accept the return handler request first before changing handler.' });
        }
        if (returnDoc.pendingHandlerTransfer && returnDoc.pendingHandlerTransfer.status === 'pending') {
          return res.status(400).json({ message: 'There is already a pending handler transfer request.' });
        }
      }

      if (returnDoc.returnHandler) {
        returnDoc.previousHandler = returnDoc.returnHandler;
        if (!Array.isArray(returnDoc.handlerHistory)) returnDoc.handlerHistory = [];
        if (!returnDoc.handlerHistory.some((h) => String(h) === String(returnDoc.returnHandler))) {
          returnDoc.handlerHistory.push(returnDoc.returnHandler);
        }
      }
      returnDoc.returnHandler = null;
      returnDoc.otherHandlerName = cleanOtherHandlerName;
      returnDoc.returnMethod = 'handler';
      returnDoc.status = 'pending';
      returnDoc.pendingHandlerTransfer = undefined;

      const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (bc) {
        bc.history.push({
          action: 'Return Sent to Store (External Handler)',
          user: req.user._id,
          remarks: remarks || `Handed over to external handler (${cleanOtherHandlerName}) for return to Store`,
          metadata: { otherHandlerName: cleanOtherHandlerName }
        });
        await bc.save();
      }

      await returnDoc.save();

      const targetStoreId = returnDoc.store || (await getStoreTeamLeadId(targetCompId));
      if (targetStoreId) {
        try {
          await createNotification(
            targetCompId,
            targetStoreId,
            'return_requested_store',
            'Return Sent via External Handler',
            `Return for barcode ${returnDoc.barcode} was sent to Store via external handler (${cleanOtherHandlerName}).`,
            returnDoc.transactionId,
            returnDoc.barcode
          );
        } catch (notifErr) {
          console.warn('Could not notify store user of external handler return:', notifErr.message);
        }
      }

      return res.json({ message: `Return sent to Store via external handler (${cleanOtherHandlerName}).`, returnDoc });
    }

    const User = require('../../../models/User');
    const handlerUser = await User.findOne({ _id: handlerId, ...(targetCompId ? { companyId: targetCompId } : {}) });
    const newHandlerName = handlerUser ? handlerUser.fullName : 'Handler';

    // Whenever the currently assigned handler (employee OR management user OR admin acting as handler)
    // selects another handler, always create a pendingHandlerTransfer so the next handler MUST Accept or Reject!
    if (isAssignedHandler) {
      if (returnDoc.status !== 'collected') {
        return res.status(400).json({ message: 'Please accept the return handler request first before changing handler.' });
      }
      if (returnDoc.pendingHandlerTransfer && returnDoc.pendingHandlerTransfer.status === 'pending') {
        return res.status(400).json({ message: 'There is already a pending handler transfer request.' });
      }

      returnDoc.pendingHandlerTransfer = {
        toHandler: handlerId,
        fromHandler: req.user._id,
        requestedBy: req.user._id,
        requestedAt: new Date(),
        status: 'pending',
        remarks: remarks || '',
        rejectReason: '',
        resolvedAt: null,
      };

      const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (bc) {
        bc.history.push({
          action: 'Return Handler Transfer Requested',
          user: req.user._id,
          remarks: remarks || `Return handler transfer requested to ${newHandlerName}`,
          metadata: { toHandlerId: handlerId, toHandlerName: newHandlerName }
        });
        await bc.save();
      }

      await returnDoc.save();

      return res.json({ message: 'Return handler transfer request sent. Waiting for acceptance.', returnDoc, pendingTransfer: true });
    }

    // Direct assignment by Store Admin / Super Admin
    if (returnDoc.returnHandler) {
      returnDoc.previousHandler = returnDoc.returnHandler;
    }
    returnDoc.returnHandler = handlerId;
    returnDoc.otherHandlerName = '';
    returnDoc.status = 'handler_assigned';
    returnDoc.pendingHandlerTransfer = undefined;

    // Update barcode history
    const bc = await Barcode.findOne({ barcode: returnDoc.barcode, ...(targetCompId ? { companyId: targetCompId } : {}) });
    if (bc) {
      bc.history.push({
        action: 'Return Handler Reassigned',
        user: req.user._id,
        remarks: remarks || `Reassigned return handler to ${newHandlerName}`,
        metadata: { handlerId, handlerName: newHandlerName }
      });
      await bc.save();
    }

    await returnDoc.save();

    // Also update parent transaction handler!
    if (returnDoc.transactionId) {
      const parentTxn = await Transaction.findOne({ transactionId: returnDoc.transactionId, ...(targetCompId ? { companyId: targetCompId } : {}) });
      if (parentTxn) {
        parentTxn.handler = handlerId;
        if (!parentTxn.chatMembers.includes(handlerId)) {
          parentTxn.chatMembers.push(handlerId);
        }
        parentTxn.timeline.push({
          action: 'Handler Assigned',
          remarks: remarks || `Reassigned return handler to ${newHandlerName}`,
          user: req.user._id,
        });
        await parentTxn.save();
      }
    }

    res.json({ message: 'Return handler updated successfully.', returnDoc });
  } catch (error) {
    console.error('Assign return handler error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Create a Close Request (Requester requests to close/convert a barcode to DC or Invoice)
 */
exports.createCloseRequest = async (req, res) => {
  let lockAcquired = false;
  let lockedBarcode = '';
  const companyId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    await syncStoreConfigCache();
    const { barcode, documentType, remarks } = req.body;

    if (!barcode || !documentType) {
      return res.status(400).json({ message: 'Barcode and Document Type are required.' });
    }

    const ALLOWED_DOC_TYPES = ['DC Internal', 'DC FOC', 'Invoice'];
    if (!ALLOWED_DOC_TYPES.includes(documentType)) {
      return res.status(400).json({ message: `Invalid documentType "${documentType}". Must be one of: ${ALLOWED_DOC_TYPES.join(', ')}.` });
    }

    const normalizedBarcode = barcode ? barcode.trim().toUpperCase() : '';
    const BarcodeModel = require('../models/Barcode');
    const existingBc = await BarcodeModel.findOne({ barcode: normalizedBarcode, companyId });
    if (!existingBc) return res.status(404).json({ message: 'Barcode not found.' });
    if (existingBc.status !== 'Active') {
      return res.status(400).json({ message: `Barcode is not Active (current status: ${existingBc.status}).` });
    }

    const isSuperOrCompanyAdmin = isUserStoreApprover(req.user) || ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(req.user.role) || req.user.scope === 'GLOBAL';
    if (!isSuperOrCompanyAdmin && existingBc.owner && existingBc.owner.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'You are not the owner of this barcode.' });
    }

    const pendingError = await checkBarcodePendingActions(normalizedBarcode, companyId);
    if (pendingError) {
      return res.status(400).json({ message: pendingError });
    }

    let { managementApprover, customerName, photos, gps, documents } = req.body;
    const trimmedCustomer = customerName ? String(customerName).trim() : '';

    // Validate customer against Customer Master first, then fallback to Tally Sundry Debtors
    if (['DC FOC', 'Invoice'].includes(documentType)) {
      if (!trimmedCustomer) {
        return res.status(400).json({ message: `Customer name is required for ${documentType}.` });
      }
      let matchedInMaster = false;
      try {
        const Customer = require('../../../models/Customer');
        const escapedName = trimmedCustomer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const masterQuery = {
          isActive: { $ne: false },
          customerName: { $regex: `^${escapedName}$`, $options: 'i' },
        };
        if (companyId) masterQuery.companyId = companyId;
        const foundCustomer = await Customer.findOne(masterQuery).select('_id customerName').lean();
        if (foundCustomer) {
          matchedInMaster = true;
        }
      } catch (masterErr) {
        console.warn('Customer Master validation notice:', masterErr.message);
      }

      if (!matchedInMaster) {
        try {
          const tallyDcFocController = require('./tallyDcFoc.controller');
          if (typeof tallyDcFocController.fetchTallyCustomersList === 'function') {
            const custResult = await tallyDcFocController.fetchTallyCustomersList(companyId);
            if (custResult && custResult.success && Array.isArray(custResult.customers)) {
              const matched = custResult.customers.some(
                (c) => String(typeof c === 'object' ? (c.name || '') : c).trim().toLowerCase() === trimmedCustomer.toLowerCase()
              );
              if (!matched) {
                return res.status(400).json({
                  message: `Customer "${trimmedCustomer}" was not found in Customer Master or Tally Prime Sundry Debtors.`
                });
              }
            }
          }
        } catch (custErr) {
          console.warn('Tally customer validation notice:', custErr.message);
        }
      }
    }

    // Resolve Team Lead for DC Internal routing
    let assignedTLId = req.body.teamLead || null;
    if (!assignedTLId) {
      const TransactionModel = require('../models/Transaction');
      const parentTxn = await TransactionModel.findOne({
        companyId: companyId || existingBc.companyId,
        $or: [{ transactionId: existingBc.transactionId }, { _id: existingBc.transaction }]
      }).lean();
      if (parentTxn && parentTxn.teamLead) {
        assignedTLId = parentTxn.teamLead;
      }
    }
    const UserModel = require('../../../models/User');
    if (!assignedTLId) {
      const requesterUser = await UserModel.findById(req.user._id).lean();
      if (requesterUser) {
        if (requesterUser.reportsTo || requesterUser.reportingTo || requesterUser.teamLead) {
          assignedTLId = requesterUser.reportsTo || requesterUser.reportingTo || requesterUser.teamLead;
        } else if (requesterUser.department) {
          const deptId = requesterUser.department._id || requesterUser.department;
          const deptTL = await UserModel.findOne({
            companyId,
            department: deptId,
            $or: [
              { role: { $in: ['team_lead', 'tl'] } },
              { roleCode: { $in: ['TCTL1', 'TL', 'TEAM_LEAD'] } },
              { isTeamLead: true }
            ],
            _id: { $ne: req.user._id },
            status: 'active'
          }).select('_id').lean();
          if (deptTL) {
            assignedTLId = deptTL._id;
          }
        }
      }
    }

    // Document Type specific routing: resolve DC FOC / Invoice Management Approver + Optional User from hierarchy + Store Config pool
    const uRole = String(req.user.role || '').toLowerCase();
    const isRequesterMgtOrAdmin = uRole === 'management' || (uRole === 'department_admin' && req.user.departmentAdminType === 'management') || isSuperOrCompanyAdmin;

    let initialStatus = 'pending';
    let optionalManagementApprover = null;
    if (documentType === 'DC Internal') {
      const isBypassed = uRole === 'team_lead' || uRole === 'department_admin' || isSuperOrCompanyAdmin;
      initialStatus = isBypassed ? 'pending_store_acceptance' : 'pending';
    } else if (documentType === 'DC FOC' || documentType === 'Invoice') {
      try {
        const { resolveApproversForUser } = require('../../../controllers/storeConfig.controller');
        const resolved = await resolveApproversForUser(req.user._id, companyId);
        const dcMgmt = resolved?.dcFocInvoiceMgmt;
        const StoreConfiguration = require('../../../models/StoreConfiguration');
        const cfgCheck = companyId
          ? await StoreConfiguration.findOne({ companyId }).select('dcFocInvoiceManagementApprovers dcFocInvoiceManagementDelegates defaultDcFocInvoiceManagementApprover managementApproverDelegates defaultManagementApprover').lean()
          : null;
        const hasConfiguredDefault = Boolean(cfgCheck?.defaultDcFocInvoiceManagementApprover || cfgCheck?.defaultManagementApprover);
        if (dcMgmt?.primary?._id && (!dcMgmt.usedDefault || hasConfiguredDefault || !managementApprover)) {
          managementApprover = dcMgmt.primary._id;
          optionalManagementApprover = dcMgmt.optional?._id || null;
        } else if (managementApprover && cfgCheck) {
          const delPool = (Array.isArray(cfgCheck.dcFocInvoiceManagementApprovers) && cfgCheck.dcFocInvoiceManagementApprovers.length > 0)
            ? (cfgCheck.dcFocInvoiceManagementDelegates || [])
            : (cfgCheck.managementApproverDelegates || []);
          const matchedDel = delPool.find((d) => String(d?.managementUser || '') === String(managementApprover));
          if (matchedDel?.optionalUser && String(matchedDel.optionalUser) !== String(req.user._id) && String(matchedDel.optionalUser) !== String(managementApprover)) {
            optionalManagementApprover = matchedDel.optionalUser;
          }
        }
      } catch (dcResErr) {
        console.warn('DC FOC/Invoice hierarchy approver resolution notice:', dcResErr.message);
      }

      if (!managementApprover && !isRequesterMgtOrAdmin) {
        const defaultMgt = await UserModel.findOne({
          companyId,
          $or: [
            { role: 'management' },
            { role: 'department_admin', departmentAdminType: 'management' }
          ],
          _id: { $ne: req.user._id },
          status: 'active'
        }).select('_id').lean();
        if (defaultMgt) {
          managementApprover = defaultMgt._id;
        }
      }
      initialStatus = managementApprover ? 'pending' : (isRequesterMgtOrAdmin ? 'pending_accounts_approval' : 'pending');
    }

    // ATOMIC LOCK: Active -> Close Pending
    const bc = await acquireBarcodeLock(normalizedBarcode, companyId, 'Close Pending', req.user._id, isSuperOrCompanyAdmin);
    if (!bc) {
      return res.status(400).json({ message: 'Barcode is no longer Active or already locked by another pending action.' });
    }
    lockAcquired = true;
    lockedBarcode = normalizedBarcode;

    const CloseRequest = require('../models/CloseRequest');
    const closeReq = await CloseRequest.create({
      companyId: companyId || bc.companyId,
      transactionId: bc.transactionId,
      barcode: normalizedBarcode,
      documentType,
      remarks,
      requester: req.user._id,
      teamLead: assignedTLId,
      managementApprover: ['DC FOC', 'Invoice'].includes(documentType) ? managementApprover : undefined,
      optionalManagementApprover: ['DC FOC', 'Invoice'].includes(documentType) ? (optionalManagementApprover || null) : null,
      customerName: ['DC FOC', 'Invoice'].includes(documentType) ? trimmedCustomer : undefined,
      status: initialStatus,
      photos,
      gps,
      documents
    });

    bc.closeRequest = {
      documentType,
      remarks,
      requester: req.user._id,
      teamLead: assignedTLId,
      managementApprover: ['DC FOC', 'Invoice'].includes(documentType) ? managementApprover : undefined,
      customerName: ['DC FOC', 'Invoice'].includes(documentType) ? trimmedCustomer : undefined,
      status: initialStatus,
      photos,
      gps,
      documents
    };

    bc.history.push({
      action: 'Close Requested',
      user: req.user._id,
      remarks: `Requested conversion to ${documentType}. ${remarks || ''}`
    });
    await bc.save();
    lockAcquired = false;

    const TransactionModel = require('../models/Transaction');
    const txn = await TransactionModel.findOne({ companyId, $or: [{ _id: bc.transaction }, { transactionId: bc.transactionId }] });
    if (txn) {
      txn.timeline.push({
        action: 'Close Requested',
        description: `Barcode ${normalizedBarcode} close/conversion request created for ${documentType}`,
        user: req.user._id,
        timestamp: new Date()
      });
      await txn.save();
    }

    // Notify ONLY the particular assigned approver for this close/conversion request
    try {
      const reqName = req.user?.fullName || req.user?.name || 'Employee';
      if (documentType === 'DC Internal') {
        const nextApproverId =
          initialStatus === 'pending_store_acceptance'
            ? await getStoreTeamLeadId(companyId || bc.companyId)
            : assignedTLId;
        if (nextApproverId) {
          await createNotification(
            companyId || bc.companyId,
            nextApproverId,
            'close_request',
            'New DC Internal Approval Request',
            `${reqName} requested DC Internal conversion for barcode ${normalizedBarcode}.`,
            bc.transactionId,
            normalizedBarcode
          );
        }
      } else if (['DC FOC', 'Invoice'].includes(documentType) && managementApprover) {
        await createNotification(
          companyId || bc.companyId,
          managementApprover,
          'close_request',
          `New ${documentType} Approval Request`,
          `${reqName} requested ${documentType} conversion for barcode ${normalizedBarcode}${trimmedCustomer ? ` (${trimmedCustomer})` : ''}.`,
          bc.transactionId,
          normalizedBarcode
        );
        if (optionalManagementApprover && String(optionalManagementApprover) !== String(managementApprover)) {
          await createNotification(
            companyId || bc.companyId,
            optionalManagementApprover,
            'close_request',
            `New ${documentType} Approval Request (Optional)`,
            `${reqName} requested ${documentType} conversion for barcode ${normalizedBarcode}${trimmedCustomer ? ` (${trimmedCustomer})` : ''} (either you or primary MG can approve).`,
            bc.transactionId,
            normalizedBarcode
          ).catch(() => {});
        }
      }
    } catch (_) { }

    res.json({ message: 'Barcode close request submitted successfully.', data: closeReq });
  } catch (error) {
    if (lockAcquired && lockedBarcode) {
      await releaseBarcodeLock(lockedBarcode, companyId, 'Close Pending');
    }
    console.error('Create close request error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Get pending Close Requests (for Team Lead / Management / Accounts / Store / Super Admin)
 */
exports.getPendingCloseRequests = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const CloseRequest = require('../models/CloseRequest');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId
      ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] }
      : {};
    let query = { ...companyQuery };

    const userRole = (req.user.role || '').toLowerCase();
    const userRoleCode = (req.user.roleCode || '').toUpperCase();
    const adminType = (req.user.departmentAdminType || req.user.adminType || '').toLowerCase();

    const isSuperAdmin = userRole === 'super_admin' || userRole === 'superadmin' || userRoleCode === 'TCSA1' || req.user.scope === 'GLOBAL';
    const isCompanyAdmin = userRole === 'company_admin' || userRoleCode === 'TCCA1';

    let isWorkflowAssignedStore = false;
    try {
      const ApprovalWorkflow = require('../../../models/ApprovalWorkflow');
      const storePolicies = await ApprovalWorkflow.find({
        $or: [{ companyId }, { company: companyId }],
        status: 'active',
        'steps.targetUser': req.user._id
      }).lean();
      if (storePolicies && storePolicies.length > 0) {
        isWorkflowAssignedStore = true;
      }
    } catch (e) { }

    const UserModel = require('../../../models/User');
    const TransactionModel = require('../models/Transaction');

    const [subordinates, tlTxns, assignedCloseReqs] = await Promise.all([
      UserModel.find({
        $or: [
          { reportsTo: req.user._id },
          { reportingTo: req.user._id },
          { teamLead: req.user._id }
        ],
        ...companyQuery
      }).select('_id department'),
      TransactionModel.find({
        teamLead: req.user._id,
        ...companyQuery
      }).select('transactionId'),
      CloseRequest.find({
        teamLead: req.user._id,
        ...companyQuery
      }).select('_id')
    ]);

    const subordinateIds = subordinates.map(u => u._id);
    const tlTxnIds = tlTxns.map(t => t.transactionId).filter(Boolean);
    const hasAssignedClose = assignedCloseReqs.length > 0;

    const isStoreAdmin = isUserStoreApprover(req.user) || userRole === 'store' || userRole === 'store_admin' || isWorkflowAssignedStore || (userRole === 'department_admin' && (adminType === 'store' || adminType === 'warehouse'));
    const isAccountsAdmin = ['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(userRole) || ['TCACC1', 'TCACC2', 'ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'FINANCE'].includes(userRoleCode) || (userRole === 'department_admin' && ['accounts', 'account', 'finance'].includes(adminType));
    const isManagementAdmin = userRole === 'management' || userRole === 'admin' || (userRole === 'department_admin' && adminType === 'management');
    const isTeamLead = userRole === 'team_lead' || userRole === 'tl' || userRole === 'teamlead' || userRoleCode === 'TCTL1' || userRoleCode.includes('TL') || Boolean(req.user.isTeamLead) || subordinateIds.length > 0 || tlTxnIds.length > 0 || hasAssignedClose;

    const deptId = (req.user.department?._id || req.user.department)?.toString();
    let deptUsers = [];
    if (deptId) {
      deptUsers = await UserModel.find({
        department: deptId,
        ...companyQuery
      }).select('_id');
    }
    const deptUserIds = deptUsers.map(u => u._id);

    if (isSuperAdmin || isCompanyAdmin) {
      query.status = { $in: ['pending', 'pending_accounts_approval', 'pending_store_acceptance'] };
    } else {
      const roleClauses = [];
      if (isTeamLead) {
        roleClauses.push({
          status: 'pending',
          documentType: 'DC Internal',
          $or: [
            { teamLead: req.user._id },
            ...(subordinateIds.length > 0 ? [{ requester: { $in: subordinateIds } }] : []),
            ...(deptUserIds.length > 0 ? [{ requester: { $in: deptUserIds } }] : []),
            ...(tlTxnIds.length > 0 ? [{ transactionId: { $in: tlTxnIds } }] : [])
          ]
        });
      }
      if (isManagementAdmin) {
        roleClauses.push({
          status: 'pending',
          documentType: { $in: ['DC FOC', 'Invoice'] },
          managementApprover: req.user._id
        });
      }
      if (isAccountsAdmin) {
        roleClauses.push({
          status: 'pending_accounts_approval',
          documentType: { $in: ['DC FOC', 'Invoice'] }
        });
      }
      if (isStoreAdmin) {
        roleClauses.push({
          status: 'pending_store_acceptance',
          documentType: { $in: ['DC Internal', 'DC FOC', 'Invoice'] }
        });
      }

      if (roleClauses.length === 0) {
        return res.json({ data: [], requests: [] });
      }
      if (roleClauses.length === 1) {
        Object.assign(query, roleClauses[0]);
      } else {
        query = { $and: [companyQuery, { $or: roleClauses }] };
      }
    }

    const requests = await CloseRequest.find(query)
      .populate('requester', 'fullName name employeeId department email phone reportsTo reportingTo')
      .populate('managementApprover', 'fullName name employeeId')
      .populate('teamLead', 'fullName name employeeId')
      .populate('approvedBy', 'fullName name employeeId')
      .sort({ createdAt: -1 });

    const allowInvoiceView = canUserViewUploadedInvoice(req.user);
    const safeRequests = allowInvoiceView ? requests : requests.map(stripInvoiceFromCloseDoc);
    res.json({ data: safeRequests, requests: safeRequests });
  } catch (error) {
    console.error('Get pending close requests error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Handle Close Request approval/rejection (by Team Lead / Management / Accounts / Store / Super Admin)
 */
exports.handleCloseRequest = async (req, res) => {
  let claimedCloseId = null;
  let postedVoucherForRecovery = null;

  try {
    await syncStoreConfigCache();
    const { requestId } = req.params;
    if (!mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ success: false, message: 'Invalid close request ID.' });
    }
    const { action, rejectionReason, storeRemark, invoiceUrl, invoiceFiles, invoiceNumber } = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ message: 'Invalid action. Must be "approve" or "reject".' });
    }

    const CloseRequest = require('../models/CloseRequest');
    const closeReq = await CloseRequest.findOne({ _id: requestId, ...(companyId ? { companyId } : {}) }).populate('requester');
    if (!closeReq) return res.status(404).json({ message: 'Close request not found.' });
    if (closeReq.status !== 'pending' && closeReq.status !== 'pending_accounts_approval' && closeReq.status !== 'pending_store_acceptance') {
      return res.status(400).json({ message: 'Request is already processed.' });
    }

    const userRole = (req.user.role || '').toLowerCase();
    const userRoleCode = (req.user.roleCode || '').toUpperCase();
    const adminType = (req.user.departmentAdminType || req.user.adminType || '').toLowerCase();

    const isSuperAdmin = userRole === 'super_admin' || userRole === 'superadmin' || userRoleCode === 'TCSA1' || req.user.scope === 'GLOBAL';
    const isCompanyAdmin = userRole === 'company_admin' || userRoleCode === 'TCCA1';

    // Block self-approval (unless super_admin)
    const requesterIdStr = String(closeReq.requester?._id || closeReq.requester || '');
    if (action === 'approve' && requesterIdStr && requesterIdStr === String(req.user._id) && !isSuperAdmin) {
      return res.status(403).json({ message: 'You cannot approve your own close/conversion request.' });
    }

    let isWorkflowAssignedStore = false;
    try {
      const ApprovalWorkflow = require('../../../models/ApprovalWorkflow');
      const storePolicies = await ApprovalWorkflow.find({
        $or: [{ companyId }, { company: companyId }],
        status: 'active',
        'steps.targetUser': req.user._id
      }).lean();
      if (storePolicies && storePolicies.length > 0) {
        isWorkflowAssignedStore = true;
      }
    } catch (e) { }

    const isStoreAdmin = isUserStoreApprover(req.user) || userRole === 'store' || userRole === 'store_admin' || isWorkflowAssignedStore || (userRole === 'department_admin' && (adminType === 'store' || adminType === 'warehouse'));
    const isAccountsAdmin = ['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(userRole) || ['TCACC1', 'TCACC2', 'ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'FINANCE'].includes(userRoleCode) || (userRole === 'department_admin' && ['accounts', 'account', 'finance'].includes(adminType));
    const isManagementAdmin = userRole === 'management' || userRole === 'admin' || (userRole === 'department_admin' && adminType === 'management');
    const isTeamLead = userRole === 'team_lead' || userRole === 'tl' || userRole === 'teamlead' || userRoleCode === 'TCTL1' || userRoleCode.includes('TL') || Boolean(req.user.isTeamLead);

    if (!isSuperAdmin && !isCompanyAdmin) {
      if (closeReq.status === 'pending') {
        if (closeReq.documentType === 'DC Internal') {
          if (isManagementAdmin) {
            return res.status(403).json({ message: 'Management users cannot approve DC Internal requests; only the department Team Lead can approve.' });
          }
          const requesterDept = (closeReq.requester?.department?._id || closeReq.requester?.department)?.toString();
          const userDept = (req.user.department?._id || req.user.department)?.toString();
          const isDirectTL = (closeReq.teamLead && closeReq.teamLead.toString() === req.user._id.toString()) ||
            (closeReq.requester?.reportingTo && closeReq.requester.reportingTo.toString() === req.user._id.toString()) ||
            (closeReq.requester?.reportsTo && closeReq.requester.reportsTo.toString() === req.user._id.toString());
          const isDeptTL = (isTeamLead || Boolean(req.user.isTeamLead)) && Boolean(requesterDept && userDept && requesterDept.toLowerCase() === userDept.toLowerCase());
          if (!isDirectTL && !isDeptTL) {
            return res.status(403).json({ message: 'Only the designated Team Lead of the requester\'s department can approve this DC Internal request.' });
          }
        } else if (closeReq.documentType === 'DC FOC' || closeReq.documentType === 'Invoice') {
          const isAssignedMgmt = closeReq.managementApprover && closeReq.managementApprover.toString() === req.user._id.toString();
          const isAssignedOptMgmt = closeReq.optionalManagementApprover && closeReq.optionalManagementApprover.toString() === req.user._id.toString();
          const canActStage1 = isAssignedOptMgmt || (isManagementAdmin && (!closeReq.managementApprover || isAssignedMgmt));
          if (!canActStage1) {
            return res.status(403).json({ message: `Only the assigned Management approver (or their configured Optional approver) can approve this ${closeReq.documentType} request.` });
          }
        }
      } else if (closeReq.status === 'pending_accounts_approval') {
        if (!isAccountsAdmin) {
          return res.status(403).json({ message: 'Only Accounts Admin can approve this request.' });
        }
      } else if (closeReq.status === 'pending_store_acceptance') {
        if (!isStoreAdmin) {
          return res.status(403).json({ message: 'Only Store Admin / Store Team Lead can accept this request.' });
        }
      }
    }

    const BarcodeModel = require('../models/Barcode');
    const bc = await BarcodeModel.findOne({ barcode: closeReq.barcode, companyId });
    if (!bc) return res.status(404).json({ message: 'Associated barcode not found.' });

    if (closeReq.status === 'pending') {
      if (action === 'reject') {
        const updated = await CloseRequest.findOneAndUpdate(
          { _id: closeReq._id, status: 'pending' },
          { $set: { status: 'rejected', rejectedBy: req.user._id, rejectionReason: rejectionReason || 'Rejected' } },
          { new: true }
        );
        if (!updated) return res.status(409).json({ message: 'Close request has already been processed.' });

        bc.status = 'Active';
        if (bc.closeRequest) {
          bc.closeRequest.status = 'rejected';
          bc.closeRequest.rejectionReason = rejectionReason || 'Rejected';
        }
        bc.history.push({
          action: 'Close Rejected',
          user: req.user._id,
          remarks: rejectionReason || 'Rejection of conversion request'
        });
        await bc.save();

        const TransactionModel = require('../models/Transaction');
        const txn = await TransactionModel.findOne({ companyId, $or: [{ _id: bc.transaction }, { transactionId: bc.transactionId }] });
        if (txn) {
          txn.timeline.push({
            action: 'Conversion Rejected',
            remarks: `Conversion request for barcode ${bc.barcode} rejected by ${req.user.fullName}: ${rejectionReason || ''}`,
            user: req.user._id,
            timestamp: new Date()
          });
          await txn.save();
        }
        return res.json({ message: 'Close request rejected successfully.', data: updated });
      } else {
        const nextStatus = (closeReq.documentType === 'DC FOC' || closeReq.documentType === 'Invoice')
          ? 'pending_accounts_approval'
          : 'pending_store_acceptance';
        const updated = await CloseRequest.findOneAndUpdate(
          { _id: closeReq._id, status: 'pending' },
          { $set: { status: nextStatus, approvedBy: req.user._id, approvedAt: new Date() } },
          { new: true }
        );
        if (!updated) return res.status(409).json({ message: 'Close request has already been processed.' });

        if (bc.closeRequest) bc.closeRequest.status = nextStatus;
        bc.history.push({
          action: nextStatus === 'pending_accounts_approval' ? 'Management Approval' : 'Team Lead Approval',
          user: req.user._id,
          remarks: nextStatus === 'pending_accounts_approval'
            ? `Approved by Management Approver (${req.user.fullName}). Awaiting Accounts Admin review.`
            : `Approved by Team Lead (${req.user.fullName}). Awaiting Store acceptance.`
        });
        await bc.save();

        const TransactionModel = require('../models/Transaction');
        const txn = await TransactionModel.findOne({ companyId, $or: [{ _id: bc.transaction }, { transactionId: bc.transactionId }] });
        if (txn) {
          txn.timeline.push({
            action: nextStatus === 'pending_accounts_approval' ? 'Management Approval' : 'Team Lead Approval',
            remarks: `Conversion request for barcode ${bc.barcode} to ${closeReq.documentType} approved by ${req.user.fullName}.`,
            user: req.user._id,
            timestamp: new Date()
          });
          await txn.save();
        }
        return res.json({ message: 'Close request approved successfully.', data: updated });
      }
    } else if (closeReq.status === 'pending_accounts_approval') {
      if (action === 'reject') {
        const updated = await CloseRequest.findOneAndUpdate(
          { _id: closeReq._id, status: 'pending_accounts_approval' },
          { $set: { status: 'rejected', rejectionReason: rejectionReason || 'Rejected by Accounts' } },
          { new: true }
        );
        if (!updated) return res.status(409).json({ message: 'Close request has already been processed.' });

        bc.status = 'Active';
        if (bc.closeRequest) {
          bc.closeRequest.status = 'rejected';
          bc.closeRequest.rejectionReason = rejectionReason || 'Rejected by Accounts';
        }
        bc.history.push({
          action: 'Close Rejected by Accounts',
          user: req.user._id,
          remarks: `Accounts rejected conversion request. Reason: ${rejectionReason || ''}`
        });
        await bc.save();

        const TransactionModel = require('../models/Transaction');
        const txn = await TransactionModel.findOne({ companyId, $or: [{ _id: bc.transaction }, { transactionId: bc.transactionId }] });
        if (txn) {
          txn.timeline.push({
            action: 'Accounts Rejected',
            remarks: `Conversion request for barcode ${bc.barcode} rejected by Accounts: ${rejectionReason || ''}`,
            user: req.user._id,
            timestamp: new Date()
          });
          await txn.save();
        }
        return res.json({ message: 'Close request rejected successfully.', data: updated });
      } else {
        const resolvedInvoiceNumber = invoiceNumber || req.body.documentNumber || '';
        const normalizedInvoiceFiles = [];
        if (Array.isArray(invoiceFiles)) {
          for (const f of invoiceFiles) {
            if (!f) continue;
            const fileUrl = typeof f === 'string' ? f.trim() : String(f.url || f.fileUrl || '').trim();
            if (!fileUrl) continue;
            normalizedInvoiceFiles.push({
              name: (typeof f === 'object' && f.name) ? String(f.name).trim() : `Tax-Invoice-${normalizedInvoiceFiles.length + 1}`,
              url: fileUrl,
              type: (typeof f === 'object' && f.type) ? String(f.type).trim() : 'Invoice',
              size: (typeof f === 'object' && Number(f.size)) ? Number(f.size) : 0,
              uploadedAt: new Date(),
            });
          }
        }
        const singleFallbackUrl = String(invoiceUrl || req.body.url || '').trim();
        if (singleFallbackUrl && !normalizedInvoiceFiles.some((f) => f.url === singleFallbackUrl)) {
          normalizedInvoiceFiles.unshift({
            name: `Invoice-${resolvedInvoiceNumber || 'Attached'}`,
            url: singleFallbackUrl,
            type: 'Invoice',
            size: 0,
            uploadedAt: new Date(),
          });
        }
        const resolvedInvoiceUrl = normalizedInvoiceFiles[0]?.url || singleFallbackUrl || '';

        const updated = await CloseRequest.findOneAndUpdate(
          { _id: closeReq._id, status: 'pending_accounts_approval' },
          {
            $set: {
              status: 'pending_store_acceptance',
              approvedBy: req.user._id,
              approvedAt: new Date(),
              ...(resolvedInvoiceUrl ? { invoiceUrl: resolvedInvoiceUrl } : {}),
              ...(normalizedInvoiceFiles.length > 0 ? { invoiceFiles: normalizedInvoiceFiles } : {}),
              ...(resolvedInvoiceNumber ? { invoiceNumber: resolvedInvoiceNumber } : {})
            }
          },
          { new: true }
        );
        if (!updated) return res.status(409).json({ message: 'Close request has already been processed.' });

        if (bc.closeRequest) {
          bc.closeRequest.status = 'pending_store_acceptance';
          if (resolvedInvoiceUrl) bc.closeRequest.invoiceUrl = resolvedInvoiceUrl;
          if (normalizedInvoiceFiles.length > 0) bc.closeRequest.invoiceFiles = normalizedInvoiceFiles;
          if (resolvedInvoiceNumber) bc.closeRequest.invoiceNumber = resolvedInvoiceNumber;
        }

        if (normalizedInvoiceFiles.length > 0) {
          for (const invFile of normalizedInvoiceFiles) {
            bc.documents.push({
              name: invFile.name || `Invoice-${resolvedInvoiceNumber || 'Attached'}`,
              url: invFile.url,
              type: invFile.type || 'Invoice',
              size: invFile.size || 0,
              uploadedAt: invFile.uploadedAt || new Date()
            });
          }
        } else if (resolvedInvoiceNumber || resolvedInvoiceUrl) {
          bc.documents.push({
            name: `Invoice-${resolvedInvoiceNumber || 'Attached'}`,
            url: resolvedInvoiceUrl || 'N/A',
            type: 'Invoice',
            size: 0,
            uploadedAt: new Date()
          });
        }

        bc.history.push({
          action: 'Accounts Approval',
          user: req.user._id,
          remarks: `Approved by Accounts Admin (${req.user.fullName})${resolvedInvoiceNumber ? ` with Invoice #${resolvedInvoiceNumber}` : ''}. Awaiting Store physical acceptance.`
        });
        await bc.save();

        const TransactionModel = require('../models/Transaction');
        const txn = await TransactionModel.findOne({ companyId, $or: [{ _id: bc.transaction }, { transactionId: bc.transactionId }] });
        if (txn) {
          txn.timeline.push({
            action: 'Accounts Approval',
            remarks: `${closeReq.documentType} request for barcode ${bc.barcode} approved by Accounts Admin (${req.user.fullName}). Awaiting Store physical acceptance.`,
            user: req.user._id,
            timestamp: new Date()
          });
          await txn.save();
        }
        return res.json({ message: 'Close request approved successfully.', data: updated });
      }
    } else if (closeReq.status === 'pending_store_acceptance') {
      if (action === 'reject') {
        const updated = await CloseRequest.findOneAndUpdate(
          { _id: closeReq._id, status: 'pending_store_acceptance', tallyOperationState: { $ne: 'posting' } },
          { $set: { status: 'rejected', rejectionReason: rejectionReason || 'Physical inspection rejected by Store' } },
          { new: true }
        );
        if (!updated) return res.status(409).json({ message: 'Close request is currently being processed or already finalized.' });

        bc.status = 'Active';
        if (bc.closeRequest) {
          bc.closeRequest.status = 'rejected';
          bc.closeRequest.rejectionReason = rejectionReason || 'Rejected by Store';
        }
        bc.history.push({
          action: 'Close Rejected by Store',
          user: req.user._id,
          remarks: `Store rejected conversion request. Reason: ${rejectionReason || ''}`
        });
        await bc.save();

        const TransactionModel = require('../models/Transaction');
        const txn = await TransactionModel.findOne({ companyId, $or: [{ _id: bc.transaction }, { transactionId: bc.transactionId }] });
        if (txn) {
          txn.timeline.push({
            action: 'Store Rejected',
            remarks: `Conversion request for barcode ${bc.barcode} rejected by Store: ${rejectionReason || ''}`,
            user: req.user._id,
            timestamp: new Date()
          });
          await txn.save();
        }
        return res.json({ message: 'Close request rejected successfully.', data: updated });
      } else {
        // Atomic claim prevents duplicate concurrent Tally Delivery Note / DC Internal postings
        const claimedClose = await CloseRequest.findOneAndUpdate(
          { _id: closeReq._id, status: 'pending_store_acceptance', tallyOperationState: { $ne: 'posting' } },
          { $set: { tallyOperationState: 'posting' } },
          { new: true }
        );
        if (!claimedClose) {
          return res.status(409).json({ message: 'Close request is currently being processed or already approved.' });
        }
        claimedCloseId = claimedClose._id;
        postedVoucherForRecovery = claimedClose.tallyVoucherNumber || null;

        let tallyVoucherNum = claimedClose.tallyVoucherNumber || null;
        if (!tallyVoucherNum && claimedClose.documentType === 'DC FOC') {
          const tallyDcFocController = require('./tallyDcFoc.controller');
          const dcFocDate = new Date();
          const dcFocCustomer = claimedClose.customerName || 'Consumer';
          const dcFocDocNumber = claimedClose.documentNumber || `DC-FOC-${String(claimedClose._id).slice(-6).toUpperCase()}`;
          const queueRes = await executeOrQueueVoucher({
            companyId,
            idempotencyKey: `dc_foc:${claimedClose._id}`,
            voucherType: 'DELIVERY_NOTE',
            flowLabel: `DC FOC Delivery Note (${claimedClose.barcode})`,
            payload: {
              barcodeStr: claimedClose.barcode,
              customerName: dcFocCustomer,
              documentNumber: dcFocDocNumber,
              voucherDate: dcFocDate,
              companyId,
            },
            sourceModel: 'CloseRequest',
            sourceId: claimedClose._id,
            queuedBy: req.user?._id,
            executeFn: () =>
              tallyDcFocController.postTallyDeliveryNote(
                claimedClose.barcode,
                dcFocCustomer,
                dcFocDocNumber,
                dcFocDate,
                companyId
              ),
          });
          if (!queueRes.ok) {
            console.warn('Tally DC FOC Delivery Note creation failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
            try {
              await enqueuePendingVoucher({
                companyId,
                idempotencyKey: `dc_foc:${claimedClose._id}`,
                voucherType: 'DELIVERY_NOTE',
                flowLabel: `DC FOC Delivery Note (${claimedClose.barcode})`,
                payload: {
                  barcodeStr: claimedClose.barcode,
                  customerName: dcFocCustomer,
                  documentNumber: dcFocDocNumber,
                  voucherDate: dcFocDate,
                  companyId,
                },
                sourceModel: 'CloseRequest',
                sourceId: claimedClose._id,
                queuedBy: req.user?._id,
                reason: queueRes.error || 'Tally Delivery Note failed — queued as Pending Sync',
              });
            } catch (qErr) {
              console.warn('Could not enqueue fallback DC FOC voucher:', qErr.message);
            }
            tallyVoucherNum = PENDING_SYNC_VOUCHER_MARKER;
          } else {
            tallyVoucherNum = queueRes.voucherNumber;
          }
          postedVoucherForRecovery = tallyVoucherNum;
          await CloseRequest.updateOne(
            { _id: claimedClose._id },
            { $set: { tallyVoucherNumber: tallyVoucherNum, tallyOperationState: (tallyVoucherNum === PENDING_SYNC_VOUCHER_MARKER || queueRes.pendingSync) ? 'pending_sync' : 'posted' } }
          );
        } else if (!tallyVoucherNum && claimedClose.documentType === 'DC Internal') {
          const tallyController = require('./tally.controller');
          const UserModel = require('../../../models/User');
          const fromUserObj = await UserModel.findOne({ _id: claimedClose.requester, companyId });
          const employeeGodown = fromUserObj?.fullName || 'Main Location';
          const matchedMat = bc.materialName || 'Unknown Material';

          const TransactionModel = require('../models/Transaction');
          const parentTxn = await TransactionModel.findOne({ transactionId: bc.transactionId, companyId });
          let matchedUnit = bc.unit || 'pcs';
          let matchedPrice = bc.price || 0;
          if (parentTxn) {
            const mMat = parentTxn.materials.find(m =>
              m.barcodes && m.barcodes.some(b => {
                const bStr = typeof b === 'string' ? b : (b.barcode || '');
                return bStr === claimedClose.barcode;
              })
            );
            if (mMat) {
              matchedUnit = mMat.unit || matchedUnit;
              matchedPrice = mMat.price || matchedPrice;
            }
          }

          const materialForTally = [{
            name: matchedMat,
            quantity: 1,
            unit: matchedUnit,
            price: matchedPrice,
            barcodes: [claimedClose.barcode]
          }];
          const dcInternalDate = new Date();

          const queueRes = await executeOrQueueVoucher({
            companyId,
            idempotencyKey: `dc_internal:${claimedClose._id}`,
            voucherType: 'GODOWN_TRANSFER',
            flowLabel: `DC Internal (${claimedClose.barcode})`,
            payload: {
              narrationId: 'DC Internal',
              flowType: 'return',
              sourceGodown: employeeGodown,
              destinationGodown: employeeGodown,
              materials: materialForTally,
              voucherDate: dcInternalDate,
              companyId,
            },
            sourceModel: 'CloseRequest',
            sourceId: claimedClose._id,
            queuedBy: req.user?._id,
            executeFn: () =>
              tallyController.createTallyGodownTransfer(
                'DC Internal',
                'return',
                employeeGodown,
                employeeGodown,
                materialForTally,
                dcInternalDate,
                companyId
              ),
          });
          if (!queueRes.ok) {
            console.warn('Tally DC Internal voucher failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
            try {
              await enqueuePendingVoucher({
                companyId,
                idempotencyKey: `dc_internal:${claimedClose._id}`,
                voucherType: 'GODOWN_TRANSFER',
                flowLabel: `DC Internal (${claimedClose.barcode})`,
                payload: {
                  narrationId: 'DC Internal',
                  flowType: 'return',
                  sourceGodown: employeeGodown,
                  destinationGodown: employeeGodown,
                  materials: materialForTally,
                  voucherDate: dcInternalDate,
                  companyId,
                },
                sourceModel: 'CloseRequest',
                sourceId: claimedClose._id,
                queuedBy: req.user?._id,
                reason: queueRes.error || 'Tally DC Internal voucher failed — queued as Pending Sync',
              });
            } catch (qErr) {
              console.warn('Could not enqueue fallback DC Internal voucher:', qErr.message);
            }
            tallyVoucherNum = PENDING_SYNC_VOUCHER_MARKER;
          } else {
            tallyVoucherNum = queueRes.voucherNumber;
          }
          postedVoucherForRecovery = tallyVoucherNum;
          await CloseRequest.updateOne(
            { _id: claimedClose._id },
            { $set: { tallyVoucherNumber: tallyVoucherNum, tallyOperationState: (tallyVoucherNum === PENDING_SYNC_VOUCHER_MARKER || queueRes.pendingSync) ? 'pending_sync' : 'posted' } }
          );
        }

        claimedClose.status = 'approved';
        claimedClose.approvedBy = req.user._id;
        claimedClose.approvedAt = new Date();
        claimedClose.storeRemark = storeRemark || '';
        if (tallyVoucherNum) claimedClose.tallyVoucherNumber = tallyVoucherNum;
        claimedClose.tallyOperationState = tallyVoucherNum
          ? (tallyVoucherNum === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted')
          : 'none';
        await claimedClose.save();

        bc.status = 'Closed';
        bc.owner = req.user._id;
        if (bc.closeRequest) bc.closeRequest.status = 'approved';
        bc.history.push({
          action: 'Closed',
          user: req.user._id,
          remarks: `Store accepted and closed RDC, converting to ${claimedClose.documentType}${storeRemark ? `. Store Remark: ${storeRemark}` : ''}${tallyVoucherNum ? ` (Tally Voucher: ${tallyVoucherNum})` : ''}`
        });
        await bc.save();

        const TransactionModel = require('../models/Transaction');
        const txn = await TransactionModel.findOne({ companyId, $or: [{ _id: bc.transaction }, { transactionId: bc.transactionId }] });
        if (txn) {
          txn.materials = txn.materials.map(m => {
            if (m.barcodes) {
              m.barcodes = m.barcodes.map(b => {
                const bStr = typeof b === 'string' ? b : (b.barcode || b._id?.toString());
                if (bStr === bc.barcode) {
                  b.status = 'Closed';
                }
                return b;
              });
            }
            return m;
          });

          txn.closedItems = (txn.closedItems || 0) + 1;

          // Accurately compute remaining active/in-flight barcodes from Barcode collection
          const remainingActive = await BarcodeModel.countDocuments({
            transactionId: txn.transactionId,
            status: { $in: IN_FLIGHT_BARCODE_STATUSES },
            ...(companyId ? { companyId } : {})
          });
          txn.activeItems = remainingActive;

          if (remainingActive === 0) {
            txn.status = 'closed';
            txn.closedAt = new Date();
            txn.closedBy = req.user._id;
            txn.chatLocked = true;
            txn.timeline.push({
              action: 'Transaction Closed',
              description: 'All items returned or closed/converted',
              user: req.user._id,
              timestamp: new Date()
            });
          }

          txn.timeline.push({
            action: 'Closed',
            remarks: `Barcode ${bc.barcode} closed via Store acceptance for ${claimedClose.documentType}`,
            user: req.user._id,
            timestamp: new Date()
          });
          await txn.save();
        }

        return res.json({ message: 'Close request approved successfully.', data: claimedClose, tallyVoucherNumber: tallyVoucherNum });
      }
    }
  } catch (error) {
    if (claimedCloseId) {
      const CloseRequest = require('../models/CloseRequest');
      await CloseRequest.updateOne(
        { _id: claimedCloseId, status: 'pending_store_acceptance' },
        { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } }
      ).catch(() => { });
    }
    console.error('Handle close request error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Create Exchange Request
 */
exports.createExchangeRequest = async (req, res) => {
  let lockAcquired = false;
  let lockedBarcode = '';
  const companyId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    await syncStoreConfigCache();
    const { oldBarcode, warrantyReason } = req.body;
    const ExchangeRequest = require('../models/ExchangeRequest');
    const normalizedOld = oldBarcode ? oldBarcode.trim().toUpperCase() : '';

    if (!normalizedOld || !warrantyReason) {
      return res.status(400).json({ message: 'All fields (oldBarcode, warrantyReason) are required.' });
    }

    const companyQuery = companyId
      ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] }
      : {};

    const existingOldBc = await Barcode.findOne({ barcode: normalizedOld, ...companyQuery });
    if (!existingOldBc) return res.status(404).json({ message: 'Old barcode not found.' });
    if (existingOldBc.status !== 'Active') {
      return res.status(400).json({ message: `Only Active barcodes can be exchanged (current status: ${existingOldBc.status}).` });
    }

    const isSuperOrCompanyAdmin = isUserStoreApprover(req.user) || ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(req.user.role) || req.user.scope === 'GLOBAL';
    if (!isSuperOrCompanyAdmin && existingOldBc.owner && existingOldBc.owner.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'You are not the owner of this barcode.' });
    }

    const pendingError = await checkBarcodePendingActions(normalizedOld, companyId);
    if (pendingError) {
      return res.status(400).json({ message: pendingError });
    }

    // Warranty Eligibility Check against Customer.warrantyExpiry (if configured)
    if (existingOldBc.customerName && !req.body.warrantyOverride) {
      try {
        const Customer = require('../../../models/Customer');
        const escapedCust = String(existingOldBc.customerName).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const custDoc = await Customer.findOne({
          ...(companyId ? { companyId } : {}),
          name: { $regex: new RegExp(`^${escapedCust}$`, 'i') },
        }).select('name warrantyExpiry').lean();
        if (custDoc?.warrantyExpiry && new Date(custDoc.warrantyExpiry) < new Date()) {
          return res.status(400).json({
            message: `Customer "${custDoc.name}" warranty expired on ${new Date(custDoc.warrantyExpiry).toISOString().slice(0, 10)}. Management/Admin override is required.`,
            warrantyExpired: true,
            warrantyExpiry: custDoc.warrantyExpiry,
          });
        }
      } catch (_) { }
    }

    // ATOMIC LOCK: Active -> Exchange Pending
    const oldBc = await acquireBarcodeLock(normalizedOld, companyId, 'Exchange Pending', req.user._id, isSuperOrCompanyAdmin);
    if (!oldBc) {
      return res.status(400).json({ message: 'Barcode is no longer Active or already locked by another pending action.' });
    }
    lockAcquired = true;
    lockedBarcode = normalizedOld;

    const { newBarcode, photos, gps, documents, newBarcodeMode } = req.body;
    const mode = newBarcodeMode ? newBarcodeMode : (newBarcode ? 'existing' : 'new');
    const finalNewBarcode = mode === 'existing' && newBarcode ? newBarcode.trim().toUpperCase() : undefined;

    const exchangeReq = await ExchangeRequest.create({
      companyId: companyId || oldBc.companyId || null,
      transactionId: oldBc.transactionId,
      oldBarcode: normalizedOld,
      materialName: oldBc.materialName,
      requester: req.user._id,
      warrantyReason,
      newBarcode: finalNewBarcode,
      newBarcodeMode: mode,
      photos: photos || [],
      gps,
      documents: documents || [],
      status: 'pending',
    });

    oldBc.history.push({
      action: 'Exchange Requested',
      user: req.user._id,
      remarks: `Exchange requested. Warranty reason: ${warrantyReason}`,
    });
    await oldBc.save();
    lockAcquired = false;

    res.json({ message: 'Exchange request submitted successfully.', data: exchangeReq });
  } catch (error) {
    if (lockAcquired && lockedBarcode) {
      await releaseBarcodeLock(lockedBarcode, companyId, 'Exchange Pending');
    }
    console.error('Create exchange request error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Get Pending Exchange Requests
 */
exports.getPendingExchangeRequests = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const isStore = isUserStoreApprover(req.user);
    const ExchangeRequest = require('../models/ExchangeRequest');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const filter = { status: { $in: ['pending', 'store_accepted'] } };
    if (companyId) {
      filter.$or = [{ companyId }, { companyId: null }];
    }
    if (!isStore) {
      filter.requester = req.user._id;
    }
    const requests = await ExchangeRequest.find(filter).populate('requester', 'fullName name employeeId role department designation');
    res.json({ data: requests, requests });
  } catch (error) {
    console.error('Get pending exchange requests error:', error);
    res.status(500).json({ message: 'Server error: ' + error.message });
  }
};

/**
 * Get Exchange Requests by Transaction
 */
exports.getExchangeRequestsByTransaction = async (req, res) => {
  try {
    const { transactionId } = req.params;
    const ExchangeRequest = require('../models/ExchangeRequest');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const filter = { transactionId };
    if (companyId) {
      filter.$or = [{ companyId }, { companyId: null }];
    }
    const requests = await ExchangeRequest.find(filter).populate('requester');
    res.json({ data: requests });
  } catch (error) {
    console.error('Get exchange requests by transaction error:', error);
    res.status(500).json({ message: 'Server error: ' + error.message });
  }
};

/**
 * Phase 1: Store accepts exchange request and creates Tally Autofill Stock Journal voucher
 */
exports.acceptExchangeRequest = async (req, res) => {
  let claimedExchId = null;
  let postedVoucherForRecovery = null;

  try {
    await syncStoreConfigCache();
    const requestId = req.params.requestId || req.body.requestId;
    if (!mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ success: false, message: 'Invalid exchange request ID.' });
    }
    const { storeRemark } = req.body;

    const isStore = isUserStoreApprover(req.user);
    if (!isStore) {
      return res.status(403).json({ message: 'Only Store users can accept exchange requests.' });
    }

    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyFilter = companyId ? { $or: [{ companyId }, { companyId: null }] } : {};
    const ExchangeRequest = require('../models/ExchangeRequest');

    // Atomic claim prevents concurrent duplicate Tally Stock Journal postings
    const exchangeReq = await ExchangeRequest.findOneAndUpdate(
      { _id: requestId, ...companyFilter, status: 'pending', tallyOperationState: { $ne: 'posting' } },
      { $set: { tallyOperationState: 'posting' } },
      { new: true }
    );

    if (!exchangeReq) {
      const existing = await ExchangeRequest.findOne({ _id: requestId, ...companyFilter });
      if (!existing) return res.status(404).json({ message: 'Exchange request not found.' });
      if (existing.status === 'store_accepted') {
        return res.json({
          success: true,
          message: 'Exchange request is already accepted by store. Proceed to Phase 2 (scan replacement barcode).',
          nextPhase: 2,
          tallyVoucherNumber: existing.tallyVoucherNumber,
          tallyNewBarcode: existing.newBarcode || existing.tallyGeneratedBarcode || null,
          exchangeReq: existing,
        });
      }
      if (existing.tallyOperationState === 'posting') {
        return res.status(409).json({ message: 'Exchange request is currently being posted to Tally.' });
      }
      return res.status(400).json({ message: `Exchange request cannot be accepted (current status: ${existing.status}).` });
    }

    claimedExchId = exchangeReq._id;
    postedVoucherForRecovery = exchangeReq.tallyVoucherNumber || null;

    const oldBc = await Barcode.findOne({ barcode: exchangeReq.oldBarcode, ...companyFilter });
    if (!oldBc) {
      await ExchangeRequest.updateOne({ _id: exchangeReq._id }, { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } });
      return res.status(404).json({ message: 'Defective old barcode not found.' });
    }

    const UserModel = require('../../../models/User');
    const requesterUser = await UserModel.findOne({ _id: exchangeReq.requester, ...companyFilter }) || await UserModel.findById(exchangeReq.requester);
    const requesterGodown = requesterUser?.fullName || requesterUser?.name || 'Main Location';

    // TALLY FIRST + CRASH RECOVERY
    let tallyVoucherNumber = exchangeReq.tallyVoucherNumber || null;
    let tallyVoucherDate = exchangeReq.tallyVoucherDate || new Date();
    let tallyNewBarcode = exchangeReq.tallyGeneratedBarcode || null;

    if (!tallyVoucherNumber) {
      const tallyExchangeController = require('./tallyExchange.controller');
      const exchangePayload = {
        oldBarcode: exchangeReq.oldBarcode,
        newBarcode: exchangeReq.newBarcodeMode === 'new' ? null : (exchangeReq.newBarcode || null),
        godownName: requesterGodown,
        documentNumber: null,
        voucherDate: new Date(),
        companyId,
        materialName: oldBc.materialName || exchangeReq.materialName,
      };
      const queueRes = await executeOrQueueVoucher({
        companyId,
        idempotencyKey: `exchange:${exchangeReq._id}`,
        voucherType: 'BARCODE_EXCHANGE',
        flowLabel: `Barcode Exchange (${exchangeReq.oldBarcode})`,
        payload: exchangePayload,
        sourceModel: 'ExchangeRequest',
        sourceId: exchangeReq._id,
        queuedBy: req.user?._id,
        executeFn: () => tallyExchangeController.postTallyBarcodeExchange(exchangePayload),
      });

      if (!queueRes.ok) {
        console.warn('Tally exchange Phase 1 voucher failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
        try {
          await enqueuePendingVoucher({
            companyId,
            idempotencyKey: `exchange:${exchangeReq._id}`,
            voucherType: 'BARCODE_EXCHANGE',
            flowLabel: `Barcode Exchange (${exchangeReq.oldBarcode})`,
            payload: exchangePayload,
            sourceModel: 'ExchangeRequest',
            sourceId: exchangeReq._id,
            queuedBy: req.user?._id,
            reason: queueRes.error || 'Tally exchange voucher failed — queued as Pending Sync',
          });
        } catch (qErr) {
          console.warn('Could not enqueue fallback exchange voucher:', qErr.message);
        }
        tallyVoucherNumber = PENDING_SYNC_VOUCHER_MARKER;
        tallyVoucherDate = new Date();
        tallyNewBarcode = null;
      } else {
        tallyVoucherNumber = queueRes.voucherNumber;
        tallyVoucherDate = queueRes.voucherDate || new Date();
        tallyNewBarcode = queueRes.tallyNewBarcode || null;
      }
      postedVoucherForRecovery = tallyVoucherNumber;
      await ExchangeRequest.updateOne(
        { _id: exchangeReq._id },
        {
          $set: {
            tallyVoucherNumber,
            tallyVoucherDate,
            tallyGeneratedBarcode: tallyNewBarcode,
            tallyOperationState: (tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER || queueRes.pendingSync) ? 'pending_sync' : 'posted',
          },
        }
      );
    }

    exchangeReq.status = 'store_accepted';
    exchangeReq.storeRemark = storeRemark || exchangeReq.storeRemark || '';
    exchangeReq.tallyVoucherNumber = tallyVoucherNumber;
    exchangeReq.tallyVoucherDate = tallyVoucherDate;
    exchangeReq.tallyOperationState = tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted';
    const distinctTallyNewBc =
      tallyNewBarcode && String(tallyNewBarcode).trim() !== String(exchangeReq.oldBarcode || '').trim()
        ? String(tallyNewBarcode).trim()
        : null;
    if (distinctTallyNewBc) {
      if (!exchangeReq.newBarcode || String(exchangeReq.newBarcode).trim() === String(exchangeReq.oldBarcode || '').trim()) {
        exchangeReq.newBarcode = distinctTallyNewBc;
      }
      exchangeReq.tallyGeneratedBarcode = distinctTallyNewBc;
    } else if (exchangeReq.newBarcode && String(exchangeReq.newBarcode).trim() === String(exchangeReq.oldBarcode || '').trim()) {
      exchangeReq.newBarcode = '';
    }
    await exchangeReq.save();

    oldBc.history.push({
      action: 'Exchange Accepted by Store (Phase 1)',
      user: req.user._id,
      remarks: `Store accepted exchange request. Tally Autofill Stock Journal: ${exchangeReq.tallyVoucherNumber}. Awaiting physical barcode scanning.`,
    });
    await oldBc.save();

    try {
      await createNotification(
        companyId,
        exchangeReq.requester,
        'exchange_store_accepted',
        'Exchange Request Accepted by Store',
        `Store accepted exchange request for barcode ${exchangeReq.oldBarcode}. Replacement barcode labeling is in progress.`,
        exchangeReq.transactionId,
        exchangeReq.oldBarcode
      );
    } catch (_) { }

    const isExchPendingSync = exchangeReq.tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER;
    res.json({
      success: true,
      message: isExchPendingSync
        ? 'Exchange request accepted offline — Tally voucher queued as Pending Sync. Scan/enter replacement barcode in Phase 2.'
        : 'Exchange request accepted. Autofill Stock Journal voucher generated in Tally.',
      nextPhase: 2,
      tallyVoucherNumber: exchangeReq.tallyVoucherNumber,
      tallyNewBarcode: exchangeReq.newBarcode || exchangeReq.tallyGeneratedBarcode || null,
      pendingSync: isExchPendingSync,
      tallySyncStatus: isExchPendingSync ? 'Pending Sync' : 'Synced',
      exchangeReq,
    });
  } catch (error) {
    if (claimedExchId) {
      const ExchangeRequest = require('../models/ExchangeRequest');
      await ExchangeRequest.updateOne(
        { _id: claimedExchId, status: 'pending' },
        { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } }
      ).catch(() => { });
    }
    console.error('Accept exchange request error:', error);
    res.status(500).json({ message: 'Server error accepting exchange request.' });
  }
};

/**
 * Phase 2: Handle / Approve / Reject Exchange Request
 */
exports.handleExchangeRequest = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const { requestId: paramReqId } = req.params;
    const requestId = paramReqId || req.body.requestId;
    const { action, reason, storeRemark, phase } = req.body;

    if (phase === 1 || phase === 'accept' || action === 'accept_phase1') {
      return exports.acceptExchangeRequest(req, res);
    }

    if (!mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ success: false, message: 'Invalid exchange request ID.' });
    }

    const isStore = isUserStoreApprover(req.user);
    if (!isStore) {
      return res.status(403).json({ message: 'Only Store users can process exchange requests.' });
    }

    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId
      ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] }
      : {};

    const ExchangeRequest = require('../models/ExchangeRequest');
    const exchangeReq = await ExchangeRequest.findOne({ _id: requestId, ...companyQuery });
    if (!exchangeReq) return res.status(404).json({ message: 'Exchange request not found.' });

    if (exchangeReq.status === 'approved' || exchangeReq.status === 'rejected') {
      return res.status(400).json({ message: 'Request is already processed.' });
    }

    const oldBc = await Barcode.findOne({ barcode: exchangeReq.oldBarcode, ...companyQuery });
    if (!oldBc) return res.status(404).json({ message: 'Old barcode not found.' });

    const UserModel = require('../../../models/User');
    const requesterUser = await UserModel.findOne({ _id: exchangeReq.requester, ...companyQuery }) || await UserModel.findById(exchangeReq.requester);
    if (!requesterUser) return res.status(404).json({ message: 'Requester user not found.' });

    if (action === 'accept' || action === 'approve') {
      // Enforce Phase 1 completion for 2-phase 'new' mode
      if (exchangeReq.newBarcodeMode !== 'existing' && exchangeReq.status !== 'store_accepted') {
        return res.status(400).json({
          message: 'Phase 1 (Store acceptance and Tally Stock Journal posting) must be completed before Phase 2 replacement barcode activation.'
        });
      }
      if (
        exchangeReq.newBarcodeMode !== 'existing' &&
        (exchangeReq.tallyOperationState === 'pending_sync' || String(exchangeReq.tallyVoucherNumber || '').trim().toUpperCase() === PENDING_SYNC_VOUCHER_MARKER)
      ) {
        return res.status(400).json({
          message: 'Phase 1 Tally voucher is still Pending Sync. Please sync Tally first to create the voucher and generate the replacement barcode before scanning in Phase 2.',
          pendingSync: true,
        });
      }

      const inputBarcode = (req.body.newBarcode || exchangeReq.newBarcode || '').trim().toUpperCase();
      if (!inputBarcode) {
        return res.status(400).json({ message: 'New barcode serial is required for exchange completion.' });
      }
      if (!/^\d+$/.test(inputBarcode)) {
        return res.status(400).json({ message: 'Replacement barcode serial must be numeric digits only.' });
      }

      const existingNew = await Barcode.findOne({ barcode: inputBarcode, ...companyQuery });
      if (existingNew && !['Cancelled', 'Returned', 'Exchanged'].includes(existingNew.status)) {
        return res.status(400).json({ message: `Barcode "${inputBarcode}" is already in active use. Please assign a unique replacement barcode.` });
      }

      // If single-step 'existing' mode and Tally voucher not yet posted, TALLY-FIRST hard check BEFORE DB mutations!
      let voucherNum = exchangeReq.tallyVoucherNumber || null;
      let voucherDate = exchangeReq.tallyVoucherDate || new Date();
      if (!voucherNum) {
        const claimedForTally = await ExchangeRequest.findOneAndUpdate(
          { _id: exchangeReq._id, status: exchangeReq.status, tallyOperationState: { $ne: 'posting' } },
          { $set: { tallyOperationState: 'posting' } },
          { new: true }
        );
        if (!claimedForTally) {
          return res.status(409).json({ message: 'Exchange request is currently being processed.' });
        }

        const tallyExchangeController = require('./tallyExchange.controller');
        const requesterGodown = requesterUser?.fullName || requesterUser?.name || 'Main Location';
        const exchangePayload = {
          oldBarcode: exchangeReq.oldBarcode,
          newBarcode: inputBarcode,
          godownName: requesterGodown,
          documentNumber: null,
          voucherDate: new Date(),
          companyId,
          materialName: oldBc.materialName,
        };
        const queueRes = await executeOrQueueVoucher({
          companyId,
          idempotencyKey: `exchange:${exchangeReq._id}`,
          voucherType: 'BARCODE_EXCHANGE',
          flowLabel: `Barcode Exchange (${exchangeReq.oldBarcode} -> ${inputBarcode})`,
          payload: exchangePayload,
          sourceModel: 'ExchangeRequest',
          sourceId: exchangeReq._id,
          queuedBy: req.user?._id,
          executeFn: () => tallyExchangeController.postTallyBarcodeExchange(exchangePayload),
        });

        if (!queueRes.ok) {
          console.warn('Tally exchange voucher failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
          try {
            await enqueuePendingVoucher({
              companyId,
              idempotencyKey: `exchange:${exchangeReq._id}`,
              voucherType: 'BARCODE_EXCHANGE',
              flowLabel: `Barcode Exchange (${exchangeReq.oldBarcode} -> ${inputBarcode})`,
              payload: exchangePayload,
              sourceModel: 'ExchangeRequest',
              sourceId: exchangeReq._id,
              queuedBy: req.user?._id,
              reason: queueRes.error || 'Tally exchange voucher failed — queued as Pending Sync',
            });
          } catch (qErr) {
            console.warn('Could not enqueue fallback exchange voucher:', qErr.message);
          }
          voucherNum = PENDING_SYNC_VOUCHER_MARKER;
          voucherDate = new Date();
        } else {
          voucherNum = queueRes.voucherNumber;
          voucherDate = queueRes.voucherDate || new Date();
        }
        await ExchangeRequest.updateOne(
          { _id: exchangeReq._id },
          {
            $set: {
              tallyVoucherNumber: voucherNum,
              tallyVoucherDate: voucherDate,
              tallyOperationState: (voucherNum === PENDING_SYNC_VOUCHER_MARKER || queueRes.pendingSync) ? 'pending_sync' : 'posted',
            },
          }
        );
      } else if (voucherNum === PENDING_SYNC_VOUCHER_MARKER) {
        // Phase 1 was queued offline without a Tally-generated barcode; attach the scanned barcode for replay
        await updatePendingQueuePayload(`exchange:${exchangeReq._id}`, { newBarcode: inputBarcode }).catch(() => { });
      }

      // Atomic transition to approved
      const claimedExch = await ExchangeRequest.findOneAndUpdate(
        { _id: exchangeReq._id, status: { $in: ['pending', 'store_accepted'] } },
        {
          $set: {
            status: 'approved',
            newBarcode: inputBarcode,
            approvedBy: req.user._id,
            approvedAt: new Date(),
            storeRemark: storeRemark || exchangeReq.storeRemark || '',
            tallyVoucherNumber: voucherNum,
            tallyVoucherDate: voucherDate,
            tallyOperationState: voucherNum === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted'
          }
        },
        { new: true }
      );
      if (!claimedExch) {
        return res.status(409).json({ message: 'Exchange request has already been processed.' });
      }

      // 1. Mark old barcode status to 'Exchanged' (terminal for defective barcode)
      oldBc.status = 'Exchanged';
      oldBc.history.push({
        action: 'Exchanged',
        user: req.user._id,
        remarks: storeRemark ? `Exchanged for new barcode ${inputBarcode}. Store Remark: ${storeRemark}` : `Exchanged for new barcode ${inputBarcode}. Warranty reason accepted.`,
        timestamp: new Date(),
      });
      oldBc.history.push({
        action: 'Barcode Exchanged',
        remarks: `Barcode ${exchangeReq.oldBarcode} exchanged with new barcode ${inputBarcode} under warranty.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`,
        user: req.user._id,
        timestamp: new Date(),
      });
      await oldBc.save();

      // Update original transaction materials (1-for-1 replacement; do NOT inflate mat.quantity or totalItems!)
      const TransactionModel = require('../models/Transaction');
      const originalTxn = await TransactionModel.findOne({ transactionId: exchangeReq.transactionId, companyId });
      if (originalTxn) {
        const docTypeUpper = (originalTxn.documentType || '').toUpperCase();
        claimedExch.newDocumentType = docTypeUpper.includes('INVOICE') ? 'Invoice' : 'DC';
        await claimedExch.save();

        originalTxn.materials = originalTxn.materials.map((mat) => {
          if (mat.barcodes) {
            const containsOld = mat.barcodes.some((b) => {
              const bStr = typeof b === 'string' ? b : (b.barcode || b._id?.toString());
              return bStr === exchangeReq.oldBarcode;
            });

            if (containsOld) {
              mat.barcodes = mat.barcodes.map((b) => {
                const bStr = typeof b === 'string' ? b : (b.barcode || b._id?.toString());
                if (bStr === exchangeReq.oldBarcode && typeof b === 'object') {
                  b.status = 'Exchanged';
                }
                return b;
              });

              mat.barcodes.push({
                barcode: inputBarcode,
                status: 'Active',
                owner: exchangeReq.requester,
              });
            }
          }
          return mat;
        });

        originalTxn.timeline.push({
          action: 'Barcode Exchanged',
          description: `Barcode ${exchangeReq.oldBarcode} exchanged with new barcode ${inputBarcode} under warranty.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`,
          user: req.user._id,
          timestamp: new Date(),
        });
        await originalTxn.save();
      }

      // 2. Create or reactivate the new barcode document as Active in Barcode collection (with companyId!)
      let newBcDoc = null;
      if (existingNew && ['Cancelled', 'Returned', 'Exchanged'].includes(existingNew.status)) {
        existingNew.companyId = companyId || oldBc.companyId;
        existingNew.transactionId = exchangeReq.transactionId;
        existingNew.transaction = oldBc.transaction;
        existingNew.materialName = oldBc.materialName;
        existingNew.unit = oldBc.unit || 'pcs';
        existingNew.price = oldBc.price || 0;
        existingNew.status = 'Active';
        existingNew.owner = exchangeReq.requester;
        existingNew.ownerDepartment = oldBc.ownerDepartment || requesterUser.department;
        existingNew.isSplit = false;
        existingNew.isExchangeChild = true;
        existingNew.exchangeFrom = oldBc.barcode;
        existingNew.ownershipHistory.push({
          user: exchangeReq.requester,
          department: oldBc.ownerDepartment || requesterUser.department,
          action: 'received',
          remarks: `Ownership activated via exchange replacement under transaction ${exchangeReq.transactionId}`,
        });
        existingNew.history.push({
          action: 'Exchange Child Created',
          user: req.user._id,
          remarks: `Created from exchange approval. Replaced old barcode ${exchangeReq.oldBarcode}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`,
          timestamp: new Date(),
        });
        await existingNew.save();
        newBcDoc = existingNew;
      } else {
        newBcDoc = await Barcode.create({
          companyId: companyId || oldBc.companyId,
          barcode: inputBarcode,
          transactionId: exchangeReq.transactionId,
          transaction: oldBc.transaction,
          materialName: oldBc.materialName,
          unit: oldBc.unit || 'pcs',
          price: oldBc.price || 0,
          status: 'Active',
          owner: exchangeReq.requester,
          ownerDepartment: oldBc.ownerDepartment || requesterUser.department,
          isSplit: false,
          isExchangeChild: true,
          exchangeFrom: oldBc.barcode,
          ownershipHistory: [{
            user: exchangeReq.requester,
            department: oldBc.ownerDepartment || requesterUser.department,
            action: 'received',
            remarks: `Ownership activated via exchange replacement under transaction ${exchangeReq.transactionId}`,
          }],
          history: [{
            action: 'Exchange Child Created',
            user: req.user._id,
            remarks: `Created from exchange approval. Replaced old barcode ${exchangeReq.oldBarcode}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`,
            timestamp: new Date(),
          }, {
            action: 'Barcode Exchanged',
            remarks: `Barcode ${exchangeReq.oldBarcode} exchanged with new barcode ${inputBarcode} under warranty.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`,
            user: req.user._id,
            timestamp: new Date(),
          }],
        });
      }

      await createNotification(
        companyId,
        exchangeReq.requester,
        'exchange_approved',
        'Exchange Request Approved: Barcode Active',
        `Store approved exchange for ${exchangeReq.oldBarcode}. New barcode ${inputBarcode} is now active.`,
        exchangeReq.transactionId,
        inputBarcode
      );

      try {
        const storeLeadId = await getStoreTeamLeadId(companyId);
        if (storeLeadId) {
          await createNotification(
            companyId,
            storeLeadId,
            'exchange_approved_store',
            'Material Exchange Completed',
            `Exchange replacement barcode ${inputBarcode} is now active for old barcode ${exchangeReq.oldBarcode} under transaction ${exchangeReq.transactionId}.`,
            exchangeReq.transactionId,
            inputBarcode
          );
        }
      } catch (_) { }

      const expectedExchTallyBc = String(exchangeReq.tallyGeneratedBarcode || '').trim().toUpperCase();
      const tallyBatchMismatchWarning = (
        voucherNum &&
        voucherNum !== PENDING_SYNC_VOUCHER_MARKER &&
        expectedExchTallyBc &&
        expectedExchTallyBc !== inputBarcode
      )
        ? `Phase 2 scanned barcode (${inputBarcode}) differs from Phase 1 Tally batch (${expectedExchTallyBc}). Verify Tally Stock Journal ${voucherNum}.`
        : null;

      return res.json({
        success: true,
        message: 'Exchange request approved and new barcode activated.',
        data: claimedExch,
        barcode: newBcDoc,
        transactionDbId: originalTxn ? originalTxn._id : null,
        ...(tallyBatchMismatchWarning ? { tallyBatchMismatchWarning } : {}),
      });
    } else if (action === 'reject') {
      if (exchangeReq.status === 'store_accepted') {
        return res.status(400).json({ message: 'Exchange request has already been accepted in Phase 1 with Tally Stock Journal. Rejection is not permitted in Phase 2.' });
      }

      exchangeReq.status = 'rejected';
      exchangeReq.storeRemark = storeRemark || reason || 'No reason specified';

      // Restore old barcode back to Active
      oldBc.status = 'Active';
      oldBc.history.push({
        action: 'Exchange Rejected',
        user: req.user._id,
        remarks: `Exchange request rejected by store. Reason: ${storeRemark || reason || 'No reason specified'}`,
      });
      await oldBc.save();

      await createNotification(
        companyId,
        exchangeReq.requester,
        'exchange_rejected',
        'Exchange Request Rejected',
        `Store rejected exchange for ${exchangeReq.oldBarcode}. Reason: ${storeRemark || reason || 'No reason specified'}`,
        exchangeReq.transactionId,
        exchangeReq.oldBarcode
      );

      await exchangeReq.save();
      return res.json({
        success: true,
        message: 'Exchange request rejected.',
        data: exchangeReq,
      });
    } else {
      return res.status(400).json({ message: 'Invalid action.' });
    }
  } catch (error) {
    console.error('Handle exchange request error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

exports.getAllSplitRequests = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const filter = { companyId: req.tenant.companyId };
    const isStore = isUserStoreApprover(req.user);

    if (isStore) {
      // Configured Store Team Lead (Ayush Patil) and Admins can view all split requests
    } else {
      // Non-store users (including requester) can view their own split requests
      filter.requester = req.user._id;
    }
    const SplitRequest = require('../models/SplitRequest');
    const statusScope = String(req.query.statusScope || '').trim().toLowerCase();
    if (statusScope === 'pending') {
      filter.status = { $in: ['pending', 'store_accepted'] };
    } else if (statusScope === 'history') {
      filter.status = { $in: ['approved', 'completed', 'rejected', 'cancelled'] };
    }
    const parsedLimit = parseInt(req.query.limit, 10);
    const parsedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const hasPagination = Number.isFinite(parsedLimit) && parsedLimit > 0;
    const totalCount = hasPagination ? await SplitRequest.countDocuments(filter) : null;

    let splitsQuery = SplitRequest.find(filter)
      .populate('requester', 'fullName name employeeId')
      .populate('approvedBy', 'fullName name employeeId')
      .sort({ createdAt: -1 });
    if (hasPagination) {
      splitsQuery = splitsQuery.skip((parsedPage - 1) * parsedLimit).limit(parsedLimit);
    }
    const requests = await splitsQuery;
    res.json({
      data: requests,
      ...(hasPagination ? {
        total: totalCount,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.max(1, Math.ceil(totalCount / parsedLimit)),
        hasMore: parsedPage * parsedLimit < totalCount,
      } : {}),
    });
  } catch (error) {
    console.error('Get all split requests error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

exports.getAllCloseRequests = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const filter = companyId ? { companyId } : {};
    const deptId = req.user.department?._id || req.user.department;
    const uRole = String(req.user.role || '').toLowerCase();
    const uRoleCode = String(req.user.roleCode || '').toUpperCase().trim().replace(/[-\s]/g, '_');
    const uAdminType = String(req.user.departmentAdminType || req.user.adminType || '').toLowerCase();
    const uDesig = String(req.user.designation || '').toLowerCase().trim();
    const isExecRole =
      !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(uRoleCode) && (
        /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(uRoleCode) ||
        (Number.isFinite(Number(req.user.roleLevel)) && Number(req.user.roleLevel) >= 1) ||
        uDesig === 'management'
      );
    const isTopAdmin =
      req.user.isSuperAdmin === true ||
      req.user.scope === 'GLOBAL' ||
      ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(uRole) ||
      ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(uRoleCode) ||
      (uRole === 'admin' && !isExecRole);
    const isStore = isUserStoreApprover(req.user) || uRole === 'store' || uRole === 'store_admin' || (uRole === 'department_admin' && ['store', 'warehouse'].includes(uAdminType));
    const isAccounts = ['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(uRole) || ['ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(uRoleCode) || (uRole === 'department_admin' && ['accounts', 'account', 'finance'].includes(uAdminType));
    const isMgt = uRole === 'management' || (uRole === 'admin' && isExecRole) || (uRole === 'department_admin' && uAdminType === 'management');

    const isTeamLead = uRole === 'team_lead' || uRole === 'tl' || uRole === 'teamlead' || uRoleCode === 'TCTL1' || uRoleCode.includes('TL') || Boolean(req.user.isTeamLead);

    if (isTopAdmin) {
      // Top admins see all close/conversion requests in company
    } else if (isStore) {
      // Store only sees requests once they reach Store acceptance stage (or their own / delegated / actioned requests)
      filter.$or = [
        { requester: req.user._id },
        { approvedBy: req.user._id },
        { rejectedBy: req.user._id },
        { documentType: { $in: ['DC FOC', 'Invoice'] }, optionalManagementApprover: req.user._id, status: 'pending' },
        { status: { $in: ['pending_store_acceptance', 'approved', 'closed', 'rejected'] } }
      ];
    } else if (isAccounts) {
      // Accounts only sees DC FOC / Invoice once Management approves (or their own / delegated / actioned requests)
      filter.$or = [
        { requester: req.user._id },
        { approvedBy: req.user._id },
        { rejectedBy: req.user._id },
        { documentType: { $in: ['DC FOC', 'Invoice'] }, optionalManagementApprover: req.user._id, status: 'pending' },
        { documentType: { $in: ['DC FOC', 'Invoice'] }, status: { $in: ['pending_accounts_approval', 'pending_store_acceptance', 'approved', 'closed', 'rejected'] } }
      ];
    } else if (isMgt) {
      // Management sees DC FOC / Invoice assigned to, delegated to (while pending), or actioned by this particular MG user
      filter.$or = [
        { requester: req.user._id },
        { approvedBy: req.user._id },
        { rejectedBy: req.user._id },
        { documentType: { $in: ['DC FOC', 'Invoice'] }, managementApprover: req.user._id },
        { documentType: { $in: ['DC FOC', 'Invoice'] }, optionalManagementApprover: req.user._id, status: 'pending' },
        { documentType: { $in: ['DC FOC', 'Invoice'] }, managementApprover: null }
      ];
    } else if (isTeamLead) {
      const User = require('../../../models/User');
      const deptUsers = deptId ? await User.find({ department: deptId, ...(companyId ? { companyId } : {}) }).select('_id') : [];
      const deptUserIds = deptUsers.map(u => u._id);
      filter.$or = [
        { requester: req.user._id },
        { approvedBy: req.user._id },
        { rejectedBy: req.user._id },
        { managementApprover: req.user._id },
        { documentType: { $in: ['DC FOC', 'Invoice'] }, optionalManagementApprover: req.user._id, status: 'pending' },
        { documentType: 'DC Internal', teamLead: req.user._id },
        ...(deptUserIds.length > 0 ? [{ documentType: 'DC Internal', teamLead: null, requester: { $in: deptUserIds } }] : [])
      ];
    } else {
      filter.$or = [
        { requester: req.user._id },
        { teamLead: req.user._id },
        { managementApprover: req.user._id },
        { documentType: { $in: ['DC FOC', 'Invoice'] }, optionalManagementApprover: req.user._id, status: 'pending' },
        { approvedBy: req.user._id },
        { rejectedBy: req.user._id }
      ];
    }
    const CloseRequest = require('../models/CloseRequest');
    const baseFilter = { ...filter };
    const statusScope = String(req.query.statusScope || '').trim().toLowerCase();
    const parsedLimit = parseInt(req.query.limit, 10);
    const parsedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const hasPagination = Number.isFinite(parsedLimit) && parsedLimit > 0;

    const combineFilter = (base, extra) => {
      if (!extra || Object.keys(extra).length === 0) return base;
      if (Object.keys(base).length === 0) return extra;
      return { $and: [base, extra] };
    };

    const accountsPendingExtra = {
      status: 'pending_accounts_approval',
      ...(!isTopAdmin ? { requester: { $ne: req.user._id } } : {}),
    };
    const accountsHistoryExtra = {
      documentType: { $in: ['DC FOC', 'Invoice'] },
      status: { $in: ['pending_store_acceptance', 'approved', 'closed', 'rejected', 'cancelled'] },
    };
    const storePendingExtra = {
      status: isTopAdmin ? { $in: ['pending', 'pending_store_acceptance'] } : 'pending_store_acceptance',
      ...(!isTopAdmin ? { requester: { $ne: req.user._id } } : {}),
    };
    const storeHistoryExtra = {
      status: { $in: ['approved', 'closed', 'rejected', 'cancelled'] },
    };

    let scopeExtra = null;
    if (statusScope === 'accounts_pending') scopeExtra = accountsPendingExtra;
    else if (statusScope === 'accounts_history') scopeExtra = accountsHistoryExtra;
    else if (statusScope === 'store_pending') scopeExtra = storePendingExtra;
    else if (statusScope === 'store_history') scopeExtra = storeHistoryExtra;

    let activeFilter = combineFilter(baseFilter, scopeExtra);

    // Optional server-side search & date/status filtering when paginated
    if (hasPagination) {
      const searchQ = String(req.query.search || '').trim();
      const statusF = String(req.query.statusFilter || '').trim().toUpperCase();
      const dateFrom = String(req.query.dateFrom || '').trim();
      const dateTo = String(req.query.dateTo || '').trim();
      const extraFilters = [];

      if (searchQ) {
        const escaped = searchQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const rx = new RegExp(escaped, 'i');
        const User = require('../../../models/User');
        const matchedUsers = await User.find({
          ...(companyId ? { companyId } : {}),
          $or: [{ fullName: rx }, { name: rx }, { employeeId: rx }, { employeeIdCode: rx }],
        }).select('_id').limit(100).lean().catch(() => []);
        const matchedUserIds = matchedUsers.map((u) => u._id);
        extraFilters.push({
          $or: [
            { barcode: rx },
            { transactionId: rx },
            { documentType: rx },
            { customerName: rx },
            { invoiceNumber: rx },
            { remarks: rx },
            { rejectionReason: rx },
            ...(matchedUserIds.length > 0 ? [{ requester: { $in: matchedUserIds } }] : []),
          ],
        });
      }
      if (statusF === 'APPROVED' || statusF === 'PAID') {
        extraFilters.push({ status: { $in: ['pending_store_acceptance', 'approved', 'closed'] } });
      } else if (statusF === 'REJECTED') {
        extraFilters.push({ status: { $in: ['rejected', 'cancelled'] } });
      }
      if (dateFrom || dateTo) {
        const dateRange = {};
        if (dateFrom) {
          const dStart = new Date(dateFrom);
          if (!isNaN(dStart.getTime())) { dStart.setHours(0, 0, 0, 0); dateRange.$gte = dStart; }
        }
        if (dateTo) {
          const dEnd = new Date(dateTo);
          if (!isNaN(dEnd.getTime())) { dEnd.setHours(23, 59, 59, 999); dateRange.$lte = dEnd; }
        }
        if (Object.keys(dateRange).length > 0) {
          extraFilters.push({ $or: [{ updatedAt: dateRange }, { createdAt: dateRange }] });
        }
      }
      if (extraFilters.length > 0) {
        activeFilter = combineFilter(activeFilter, { $and: extraFilters });
      }
    }

    let totalCount = null;
    let accountsPendingCount = null;
    let accountsHistoryCount = null;
    if (hasPagination) {
      const countPromises = [CloseRequest.countDocuments(activeFilter)];
      if (statusScope === 'accounts_pending' || statusScope === 'accounts_history') {
        countPromises.push(
          CloseRequest.countDocuments(combineFilter(baseFilter, accountsPendingExtra)),
          CloseRequest.countDocuments(combineFilter(baseFilter, accountsHistoryExtra))
        );
      }
      const counts = await Promise.all(countPromises);
      totalCount = counts[0];
      if (counts.length >= 3) {
        accountsPendingCount = counts[1];
        accountsHistoryCount = counts[2];
      }
    }

    let closeQuery = CloseRequest.find(activeFilter)
      .populate('requester', 'name fullName employeeId employeeIdCode department designation role email phone reportsTo reportingTo')
      .populate('teamLead', 'name fullName employeeId employeeIdCode')
      .populate('approvedBy', 'name fullName employeeId employeeIdCode')
      .populate('rejectedBy', 'name fullName employeeId employeeIdCode')
      .populate('managementApprover', 'name fullName employeeId employeeIdCode')
      .populate('optionalManagementApprover', 'name fullName employeeId employeeIdCode')
      .sort({ updatedAt: -1, createdAt: -1 });
    if (hasPagination) {
      closeQuery = closeQuery.skip((parsedPage - 1) * parsedLimit).limit(parsedLimit);
    }
    const requestsRaw = await closeQuery;

    // Enrich with resolved department name, barcode details (materialName, unit, price, status), and parent transaction metadata (job cards, purpose, store, dueDate)
    const Department = require('../../../models/Department');
    const [allDepts, barcodeDocs, txnDocs] = await Promise.all([
      Department.find(companyId ? { companyId } : {}).lean().catch(() => []),
      requestsRaw.length > 0
        ? Barcode.find({
            ...(companyId ? { companyId } : {}),
            barcode: { $in: [...new Set(requestsRaw.map((r) => String(r.barcode || '').trim()).filter(Boolean))] },
          })
            .select('barcode materialName unit price status customerName printerInfo purpose jobCardPhoto jobCardPhotos previousJobCardPhoto previousJobCardPhotos warrantyFormPhoto warrantyFormPhotos closeRequest documents history')
            .lean()
            .catch(() => [])
        : [],
      requestsRaw.length > 0
        ? Transaction.find({
            ...(companyId ? { companyId } : {}),
            transactionId: { $in: [...new Set(requestsRaw.map((r) => String(r.transactionId || '').trim()).filter(Boolean))] },
          })
            .select('transactionId purpose dueDate expectedReturnDate customerName printerInfo jobCardPhoto jobCardPhotos previousJobCardPhoto previousJobCardPhotos warrantyFormPhoto warrantyFormPhotos store teamLead managementApprover documents photos')
            .populate('store', 'name fullName employeeId employeeIdCode')
            .populate('teamLead', 'name fullName employeeId employeeIdCode')
            .populate('managementApprover', 'name fullName employeeId employeeIdCode')
            .lean()
            .catch(() => [])
        : [],
    ]);

    const deptMap = new Map(allDepts.map((d) => [String(d._id), d.name]));
    const bcMap = new Map(barcodeDocs.map((b) => [String(b.barcode || '').trim().toUpperCase(), b]));
    const txnMap = new Map(txnDocs.map((t) => [String(t.transactionId || '').trim(), t]));

    const requests = requestsRaw.map((r) => {
      const rObj = r.toObject();
      if (rObj.requester && typeof rObj.requester === 'object' && rObj.requester.department) {
        const dStr = typeof rObj.requester.department === 'object'
          ? (rObj.requester.department.name || rObj.requester.department._id)
          : String(rObj.requester.department);
        const resolved = deptMap.get(String(dStr)) || (!/^[0-9a-fA-F]{24}$/.test(String(dStr)) ? String(dStr) : '');
        rObj.requester.department = resolved ? { name: resolved } : null;
      }
      const bInfo = bcMap.get(String(rObj.barcode || '').trim().toUpperCase());
      const tInfo = txnMap.get(String(rObj.transactionId || '').trim());
      rObj.materialName = bInfo?.materialName || rObj.materialName || '';
      rObj.unit = bInfo?.unit || rObj.unit || '';
      rObj.price = bInfo?.price ?? rObj.price ?? null;
      rObj.barcodeStatus = bInfo?.status || '';
      rObj.purpose = tInfo?.purpose || bInfo?.purpose || '';
      rObj.dueDate = tInfo?.dueDate || tInfo?.expectedReturnDate || null;
      if (!rObj.customerName && bInfo?.customerName) rObj.customerName = bInfo.customerName;
      const hasBcPrinter = Boolean(bInfo?.printerInfo && (bInfo.printerInfo.printerType || bInfo.printerInfo.serialNumber || bInfo.printerInfo.barcode));
      rObj.printerInfo = hasBcPrinter ? bInfo.printerInfo : (tInfo?.printerInfo || null);
      rObj.store = tInfo?.store || null;
      if (!rObj.teamLead && tInfo?.teamLead) rObj.teamLead = tInfo.teamLead;
      if (!rObj.managementApprover && tInfo?.managementApprover) rObj.managementApprover = tInfo.managementApprover;
      rObj.jobCardPhotos = (tInfo?.jobCardPhotos?.length ? tInfo.jobCardPhotos : (bInfo?.jobCardPhotos?.length ? bInfo.jobCardPhotos : []))
        .concat([tInfo?.jobCardPhoto, bInfo?.jobCardPhoto].filter(Boolean))
        .filter((u, idx, arr) => u && arr.indexOf(u) === idx);
      rObj.previousJobCardPhotos = (tInfo?.previousJobCardPhotos?.length ? tInfo.previousJobCardPhotos : (bInfo?.previousJobCardPhotos?.length ? bInfo.previousJobCardPhotos : []))
        .concat([tInfo?.previousJobCardPhoto, bInfo?.previousJobCardPhoto].filter(Boolean))
        .filter((u, idx, arr) => u && arr.indexOf(u) === idx);
      rObj.warrantyFormPhotos = (tInfo?.warrantyFormPhotos?.length ? tInfo.warrantyFormPhotos : (bInfo?.warrantyFormPhotos?.length ? bInfo.warrantyFormPhotos : []))
        .concat([tInfo?.warrantyFormPhoto, bInfo?.warrantyFormPhoto].filter(Boolean))
        .filter((u, idx, arr) => u && arr.indexOf(u) === idx);

      // Hydrate fallback invoice number & PDF/image files from Barcode.closeRequest / Barcode.documents / Barcode.history if missing on CloseRequest
      if (!rObj.invoiceNumber) {
        let fallbackInvNo = bInfo?.closeRequest?.invoiceNumber || bInfo?.closeRequest?.documentNumber || '';
        if (!fallbackInvNo && Array.isArray(bInfo?.history)) {
          const accEntry = [...bInfo.history].reverse().find((h) => /accounts approval/i.test(String(h?.action || '')) && /invoice\s*#/i.test(String(h?.remarks || '')));
          const m = accEntry?.remarks ? String(accEntry.remarks).match(/invoice\s*#\s*([^.\n\r]+)/i) : null;
          if (m && m[1]) fallbackInvNo = m[1].trim();
        }
        if (fallbackInvNo) rObj.invoiceNumber = fallbackInvNo;
      }

      const mergedInvFiles = [];
      const seenInvUrls = new Set();
      const pushInvFile = (f) => {
        if (!f) return;
        const url = typeof f === 'string' ? f.trim() : String(f.url || f.fileUrl || '').trim();
        if (!url || url === 'N/A' || seenInvUrls.has(url)) return;
        seenInvUrls.add(url);
        mergedInvFiles.push({
          name: (typeof f === 'object' && f.name) ? String(f.name).trim() : (rObj.invoiceNumber ? `Invoice-${rObj.invoiceNumber}` : `Tax-Invoice-${mergedInvFiles.length + 1}`),
          url,
          type: (typeof f === 'object' && f.type) ? String(f.type).trim() : 'Invoice',
          size: (typeof f === 'object' && Number(f.size)) ? Number(f.size) : 0,
        });
      };
      if (Array.isArray(rObj.invoiceFiles)) rObj.invoiceFiles.forEach(pushInvFile);
      if (Array.isArray(bInfo?.closeRequest?.invoiceFiles)) bInfo.closeRequest.invoiceFiles.forEach(pushInvFile);
      if (Array.isArray(bInfo?.documents)) {
        bInfo.documents.forEach((d) => {
          const dType = String(d?.type || '').toLowerCase();
          const dName = String(d?.name || '').toLowerCase();
          if (dType === 'invoice' || dName.startsWith('invoice-') || dName.includes('tax-invoice') || dName.includes('tax invoice')) {
            pushInvFile(d);
          }
        });
      }
      if (rObj.invoiceUrl) pushInvFile({ url: rObj.invoiceUrl, name: rObj.invoiceNumber ? `Invoice-${rObj.invoiceNumber}` : 'Tax Invoice' });
      if (bInfo?.closeRequest?.invoiceUrl) pushInvFile({ url: bInfo.closeRequest.invoiceUrl, name: rObj.invoiceNumber ? `Invoice-${rObj.invoiceNumber}` : 'Tax Invoice' });
      if (mergedInvFiles.length > 0) {
        rObj.invoiceFiles = mergedInvFiles;
        if (!rObj.invoiceUrl) rObj.invoiceUrl = mergedInvFiles[0].url;
      }

      return rObj;
    });

    const allowInvoiceView = canUserViewUploadedInvoice(req.user);
    const safeRequests = allowInvoiceView ? requests : requests.map(stripInvoiceFromCloseDoc);
    res.json({
      data: safeRequests,
      requests: safeRequests,
      ...(hasPagination ? {
        total: totalCount,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.max(1, Math.ceil(totalCount / parsedLimit)),
        hasMore: parsedPage * parsedLimit < totalCount,
        ...(accountsPendingCount !== null ? { accountsPendingCount } : {}),
        ...(accountsHistoryCount !== null ? { accountsHistoryCount } : {}),
      } : {}),
    });
  } catch (error) {
    console.error('Get all close requests error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

exports.getAllExchangeRequests = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const filter = companyId ? { $or: [{ companyId }, { companyId: null }] } : {};
    const deptId = req.user.department?._id || req.user.department;
    const isStore = isUserStoreApprover(req.user);

    if (isStore) {
      // Configured Store Team Lead (Ayush Patil) and Admins can view all exchange requests
    } else {
      // Non-store users (including requester) can view their own exchange requests
      filter.requester = req.user._id;
    }
    const ExchangeRequest = require('../models/ExchangeRequest');
    const statusScope = String(req.query.statusScope || '').trim().toLowerCase();
    if (statusScope === 'pending') {
      filter.status = { $in: ['pending', 'store_accepted'] };
    } else if (statusScope === 'history') {
      filter.status = { $in: ['approved', 'completed', 'rejected', 'cancelled'] };
    }
    const parsedLimit = parseInt(req.query.limit, 10);
    const parsedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const hasPagination = Number.isFinite(parsedLimit) && parsedLimit > 0;
    const totalCount = hasPagination ? await ExchangeRequest.countDocuments(filter) : null;

    let exchQuery = ExchangeRequest.find(filter)
      .populate('requester', 'fullName name employeeId email role department designation')
      .populate('approvedBy', 'fullName name employeeId email role department designation')
      .sort({ createdAt: -1 });
    if (hasPagination) {
      exchQuery = exchQuery.skip((parsedPage - 1) * parsedLimit).limit(parsedLimit);
    }
    const requests = await exchQuery;
    res.json({
      data: requests,
      ...(hasPagination ? {
        total: totalCount,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.max(1, Math.ceil(totalCount / parsedLimit)),
        hasMore: parsedPage * parsedLimit < totalCount,
      } : {}),
    });
  } catch (error) {
    console.error('Get all exchange requests error:', error);
    res.status(500).json({ message: 'Server error: ' + error.message });
  }
};

// ==========================================
// MERGE MATERIAL CONTROLLER FUNCTIONS
// ==========================================

exports.getUserActiveBarcodes = async (req, res) => {
  try {
    const userId = req.user._id;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] } : {};

    // Auto-heal barcodes left in 'Merge Pending' only when NO pending or store_accepted merge exists
    try {
      const MergeRequest = require('../models/MergeRequest');
      const pendingMergeReqs = await MergeRequest.find({
        status: { $in: ['pending', 'store_accepted'] },
        requester: userId,
        ...companyQuery
      }).select('mergeBarcodes selectedParentBarcode');

      const activePendingBarcodes = new Set();
      pendingMergeReqs.forEach(mr => {
        (mr.mergeBarcodes || []).forEach(b => activePendingBarcodes.add(b));
        if (mr.selectedParentBarcode) activePendingBarcodes.add(mr.selectedParentBarcode);
      });

      await Barcode.updateMany({
        owner: userId,
        status: { $in: ['Merge Pending', 'merge pending'] },
        barcode: { $nin: Array.from(activePendingBarcodes) },
        ...companyQuery
      }, {
        $set: { status: 'Active' }
      });
    } catch (healErr) {
      console.warn('Auto-heal merge status warning:', healErr.message);
    }

    const { transactionId } = req.query;
    const isCentral = isUserStoreApprover(req.user);
    const ownerFilter = (isCentral && transactionId)
      ? {}
      : { owner: userId };

    const txnFilter = transactionId
      ? {
        $or: [
          { transactionId },
          ...(mongoose.Types.ObjectId.isValid(transactionId) ? [{ transaction: transactionId }] : []),
        ],
      }
      : {};

    const barcodes = await Barcode.find({
      ...ownerFilter,
      ...txnFilter,
      status: { $in: ['Active', 'active', 'ACTIVE', 'Issued', 'issued'] },
      ...companyQuery,
    })
      .select('barcode materialName transactionId unit price createdAt owner ownerDepartment status')
      .populate('owner', 'name fullName employeeId employeeIdCode department')
      .sort({ createdAt: -1 });

    res.json({ success: true, count: barcodes.length, data: barcodes });
  } catch (error) {
    console.error('Error fetching user active barcodes:', error);
    res.status(500).json({ message: 'Server error fetching active barcodes.' });
  }
};

exports.createMergeRequest = async (req, res) => {
  const lockedBarcodes = [];
  const companyId = req.tenant?.companyId || req.user?.companyId || null;

  try {
    await syncStoreConfigCache();
    const { mergeBarcodes: rawMergeBarcodes, parentBarcodeMode, selectedParentBarcode: rawSelectedParent, requestedMaterialName, targetTransactionId, reason, gps, photos, documents } = req.body;
    const MergeRequest = require('../models/MergeRequest');

    if (!Array.isArray(rawMergeBarcodes) || rawMergeBarcodes.length < 2) {
      return res.status(400).json({ message: 'At least 2 active barcodes must be selected to merge.' });
    }

    const mergeBarcodes = rawMergeBarcodes.map((b) => String(b || '').trim().toUpperCase()).filter(Boolean);
    if (mergeBarcodes.length < 2 || new Set(mergeBarcodes).size !== mergeBarcodes.length) {
      return res.status(400).json({ message: 'At least 2 unique non-empty barcodes are required to merge.' });
    }

    const selectedParentBarcode = rawSelectedParent ? String(rawSelectedParent).trim().toUpperCase() : undefined;

    if (!['existing', 'new'].includes(parentBarcodeMode)) {
      return res.status(400).json({ message: 'Invalid parent barcode mode. Must be "existing" or "new".' });
    }

    if (parentBarcodeMode === 'existing') {
      if (!selectedParentBarcode || !mergeBarcodes.includes(selectedParentBarcode)) {
        return res.status(400).json({ message: 'Selected parent barcode must be one of the merging barcodes.' });
      }
    }

    if (!reason || !reason.trim()) {
      return res.status(400).json({ message: 'Please provide a reason for the merge request.' });
    }

    const companyQuery = companyId ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] } : {};

    const barcodeDocs = await Barcode.find({ barcode: { $in: mergeBarcodes }, ...companyQuery });
    if (barcodeDocs.length !== mergeBarcodes.length) {
      return res.status(400).json({ message: 'One or more specified barcodes do not exist.' });
    }

    // Cross-RDC merge allowed: barcodes may come from different RDCs as long as they share the same active custodian (Tally godown)
    const distinctOwners = new Set(
      barcodeDocs.map((b) => String(b.owner || '').trim()).filter(Boolean)
    );
    if (distinctOwners.size > 1) {
      return res.status(400).json({
        message: 'All barcodes to merge must currently belong to the same employee/custodian before merging.',
      });
    }

    // Strict custodian ownership: Store TL / Store users CANNOT merge another employee's active barcodes
    const isSuperOrCompanyAdmin = ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(req.user.role) || req.user.scope === 'GLOBAL';
    for (const bcDoc of barcodeDocs) {
      if (!isSuperOrCompanyAdmin && bcDoc.owner && bcDoc.owner.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: `Barcode ${bcDoc.barcode} does not belong to you.` });
      }
      if (bcDoc.status !== 'Active') {
        return res.status(400).json({ message: `Barcode ${bcDoc.barcode} is not Active (status: ${bcDoc.status}).` });
      }
      const pendingError = await checkBarcodePendingActions(bcDoc.barcode, companyId);
      if (pendingError) {
        return res.status(400).json({ message: `Barcode ${bcDoc.barcode}: ${pendingError}` });
      }
    }

    // ATOMIC ALL-OR-NOTHING LOCK on every merging barcode
    for (const bcStr of mergeBarcodes) {
      const locked = await acquireBarcodeLock(bcStr, companyId, 'Merge Pending', req.user._id, isSuperOrCompanyAdmin);
      if (!locked) {
        for (const prev of lockedBarcodes) {
          await releaseBarcodeLock(prev, companyId, 'Merge Pending');
        }
        return res.status(409).json({ message: `Barcode ${bcStr} was modified concurrently and cannot be locked for merge.` });
      }
      lockedBarcodes.push(bcStr);
    }

    const normalizedTargetTxn = String(targetTransactionId || '').trim();
    const firstBc =
      (parentBarcodeMode === 'existing' && selectedParentBarcode
        ? barcodeDocs.find((b) => b.barcode === selectedParentBarcode)
        : null) ||
      (normalizedTargetTxn
        ? barcodeDocs.find((b) => String(b.transactionId || '').trim() === normalizedTargetTxn)
        : null) ||
      barcodeDocs[0];
    const mergeReq = await MergeRequest.create({
      companyId: companyId || firstBc.companyId || null,
      transactionId: firstBc.transactionId,
      mergeBarcodes,
      parentBarcodeMode,
      selectedParentBarcode: parentBarcodeMode === 'existing' ? selectedParentBarcode : undefined,
      requestedMaterialName: requestedMaterialName || firstBc.materialName,
      requester: req.user._id,
      reason,
      gps: gps || undefined,
      photos: photos || [],
      documents: documents || [],
      status: 'pending'
    });

    const barcodeRdcSummary = barcodeDocs
      .map((b) => (b.transactionId ? `${b.barcode} (${b.transactionId})` : b.barcode))
      .join(', ');
    const targetRdcLabel = firstBc.transactionId ? ` -> Target RDC: ${firstBc.transactionId}` : '';

    await Barcode.updateMany(
      { barcode: { $in: mergeBarcodes }, ...companyQuery },
      {
        $push: {
          history: {
            action: 'Merge Requested',
            user: req.user._id,
            remarks: `${reason || 'Merge requested, awaiting store approval'} • Barcodes: ${barcodeRdcSummary}${targetRdcLabel}`
          }
        }
      }
    );
    lockedBarcodes.length = 0;

    // Notify ONLY the configured Store Team Lead (never broadcast to all super_admins)
    const storeTeamLeadId = await getStoreTeamLeadId(companyId);
    if (storeTeamLeadId) {
      await createNotification(
        companyId,
        storeTeamLeadId,
        'merge_request',
        'New Merge Material Request',
        `${req.user.fullName || 'User'} requested to merge barcodes (${mergeBarcodes.join(', ')})`,
        firstBc.transactionId,
        mergeBarcodes[0]
      );
    } else {
      const UserModel = require('../../../models/User');
      const storeAdmin = await UserModel.findOne({
        ...(companyId ? { companyId } : {}),
        $or: [
          { role: 'department_admin', departmentAdminType: 'store' },
          { role: { $in: ['store', 'store_admin'] } },
        ],
      }).select('_id').lean();
      if (storeAdmin?._id) {
        await createNotification(
          companyId,
          storeAdmin._id,
          'merge_request',
          'New Merge Material Request',
          `${req.user.fullName || 'User'} requested to merge barcodes (${mergeBarcodes.join(', ')})`,
          firstBc.transactionId,
          mergeBarcodes[0]
        );
      }
    }

    res.status(200).json({ success: true, message: 'Merge request submitted successfully.', data: mergeReq });
  } catch (error) {
    for (const prev of lockedBarcodes) {
      await releaseBarcodeLock(prev, companyId, 'Merge Pending');
    }
    console.error('Error creating merge request:', error);
    res.status(500).json({ message: 'Server error creating merge request.' });
  }
};

exports.getPendingMergeRequests = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const isStore = isUserStoreApprover(req.user);
    const MergeRequest = require('../models/MergeRequest');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const filter = { status: { $in: ['pending', 'store_accepted'] } };
    if (companyId) {
      filter.$or = [{ companyId }, { companyId: null }];
    }
    if (!isStore) {
      filter.requester = req.user._id;
    }
    const requests = await MergeRequest.find(filter)
      .populate('requester', 'fullName employeeId department name')
      .sort({ createdAt: -1 });

    res.json({ success: true, data: requests });
  } catch (error) {
    console.error('Error fetching pending merge requests:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

exports.getAllMergeRequests = async (req, res) => {
  try {
    await syncStoreConfigCache();
    const isStore = isUserStoreApprover(req.user);
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const filter = companyId ? { $or: [{ companyId }, { companyId: null }] } : {};

    if (!isStore) {
      filter.requester = req.user._id;
    }
    const MergeRequest = require('../models/MergeRequest');
    const statusScope = String(req.query.statusScope || '').trim().toLowerCase();
    if (statusScope === 'pending') {
      filter.status = { $in: ['pending', 'store_accepted'] };
    } else if (statusScope === 'history') {
      filter.status = { $in: ['approved', 'completed', 'rejected', 'cancelled'] };
    }
    const parsedLimit = parseInt(req.query.limit, 10);
    const parsedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const hasPagination = Number.isFinite(parsedLimit) && parsedLimit > 0;
    const totalCount = hasPagination ? await MergeRequest.countDocuments(filter) : null;

    let mergeQuery = MergeRequest.find(filter)
      .populate('requester', 'fullName employeeId name')
      .populate('approvedBy', 'fullName employeeId name')
      .sort({ createdAt: -1 });
    if (hasPagination) {
      mergeQuery = mergeQuery.skip((parsedPage - 1) * parsedLimit).limit(parsedLimit);
    }
    const requests = await mergeQuery;

    res.json({
      success: true,
      data: requests,
      ...(hasPagination ? {
        total: totalCount,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.max(1, Math.ceil(totalCount / parsedLimit)),
        hasMore: parsedPage * parsedLimit < totalCount,
      } : {}),
    });
  } catch (error) {
    console.error('Error fetching all merge requests:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Phase 1: Accept Merge Request (for parentBarcodeMode === 'new' only)
 */
exports.acceptMergeRequest = async (req, res) => {
  let claimedMergeId = null;
  let postedVoucherForRecovery = null;

  try {
    await syncStoreConfigCache();
    const requestId = req.params.requestId || req.body.requestId;
    if (!mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ success: false, message: 'Invalid merge request ID.' });
    }
    const { storeRemark } = req.body;

    const isStore = isUserStoreApprover(req.user);
    if (!isStore) {
      return res.status(403).json({ message: 'Only Store users can accept merge requests.' });
    }

    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] } : {};

    const MergeRequest = require('../models/MergeRequest');
    const mergeReq = await MergeRequest.findOneAndUpdate(
      { _id: requestId, ...companyQuery, status: 'pending', parentBarcodeMode: 'new', tallyOperationState: { $ne: 'posting' } },
      { $set: { tallyOperationState: 'posting' } },
      { new: true }
    );

    if (!mergeReq) {
      const existing = await MergeRequest.findOne({ _id: requestId, ...companyQuery });
      if (!existing) return res.status(404).json({ message: 'Merge request not found.' });
      if (existing.status === 'store_accepted') {
        return res.json({
          success: true,
          message: 'Merge request already accepted by store. Proceed to Phase 2 (scan barcode).',
          nextPhase: 2,
          tallyVoucherNumber: existing.tallyVoucherNumber,
          tallyNewBarcode: existing.tallyGeneratedBarcode || null,
          mergeReq: existing,
        });
      }
      if (existing.parentBarcodeMode !== 'new') {
        return res.status(400).json({ message: 'Phase 1 acceptance is only applicable for new master barcode mode.' });
      }
      if (existing.tallyOperationState === 'posting') {
        return res.status(409).json({ message: 'Merge request is currently being posted to Tally.' });
      }
      return res.status(400).json({ message: `Merge request cannot be accepted (current status: ${existing.status}).` });
    }

    claimedMergeId = mergeReq._id;
    postedVoucherForRecovery = mergeReq.tallyVoucherNumber || null;

    const UserModel = require('../../../models/User');
    const requesterUser = await UserModel.findOne({ _id: mergeReq.requester, ...companyQuery }) || await UserModel.findById(mergeReq.requester);
    const requesterGodown = requesterUser?.fullName || requesterUser?.name || 'Main Location';

    // TALLY FIRST + CRASH RECOVERY
    let tallyVoucherNumber = mergeReq.tallyVoucherNumber || null;
    let tallyVoucherDate = mergeReq.tallyVoucherDate || new Date();
    let tallyNewBarcode = mergeReq.tallyGeneratedBarcode || null;

    if (!tallyVoucherNumber) {
      const tallyMergeController = require('./tallyMerge.controller');
      const mergePayload = {
        parentBarcode: null,
        childBarcodes: mergeReq.mergeBarcodes,
        selectedParentBarcode: null,
        parentBarcodeMode: 'new',
        materialName: mergeReq.requestedMaterialName || 'Merged Assembly Lot',
        godownName: requesterGodown,
        companyId,
        newQuantity: mergeReq.newQuantity || mergeReq.totalQuantity || mergeReq.mergeBarcodes.length,
      };
      const queueRes = await executeOrQueueVoucher({
        companyId,
        idempotencyKey: `merge:${mergeReq._id}`,
        voucherType: 'BARCODE_MERGE',
        flowLabel: `Barcode Merge (${(mergeReq.mergeBarcodes || []).join(', ')})`,
        payload: mergePayload,
        sourceModel: 'MergeRequest',
        sourceId: mergeReq._id,
        queuedBy: req.user?._id,
        executeFn: () => tallyMergeController.postTallyBarcodeMerge(mergePayload),
      });

      if (!queueRes.ok) {
        console.warn('Tally merge Phase 1 voucher failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
        try {
          await enqueuePendingVoucher({
            companyId,
            idempotencyKey: `merge:${mergeReq._id}`,
            voucherType: 'BARCODE_MERGE',
            flowLabel: `Barcode Merge (${(mergeReq.mergeBarcodes || []).join(', ')})`,
            payload: mergePayload,
            sourceModel: 'MergeRequest',
            sourceId: mergeReq._id,
            queuedBy: req.user?._id,
            reason: queueRes.error || 'Tally merge voucher failed — queued as Pending Sync',
          });
        } catch (qErr) {
          console.warn('Could not enqueue fallback merge voucher:', qErr.message);
        }
        tallyVoucherNumber = PENDING_SYNC_VOUCHER_MARKER;
        tallyVoucherDate = new Date();
        tallyNewBarcode = null;
      } else {
        tallyVoucherNumber = queueRes.voucherNumber;
        tallyVoucherDate = queueRes.voucherDate || new Date();
        tallyNewBarcode = queueRes.tallyNewBarcode || null;
      }
      postedVoucherForRecovery = tallyVoucherNumber;
      await MergeRequest.updateOne(
        { _id: mergeReq._id },
        {
          $set: {
            tallyVoucherNumber,
            tallyVoucherDate,
            tallyGeneratedBarcode: tallyNewBarcode,
            tallyOperationState: (tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER || queueRes.pendingSync) ? 'pending_sync' : 'posted',
          },
        }
      );
    }

    mergeReq.status = 'store_accepted';
    mergeReq.storeRemark = storeRemark || mergeReq.storeRemark || '';
    mergeReq.tallyVoucherNumber = tallyVoucherNumber;
    mergeReq.tallyVoucherDate = tallyVoucherDate;
    mergeReq.tallyGeneratedBarcode = tallyNewBarcode;
    mergeReq.tallyOperationState = tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted';
    await mergeReq.save();

    await Barcode.updateMany(
      { barcode: { $in: mergeReq.mergeBarcodes }, ...companyQuery },
      {
        $push: {
          history: {
            action: 'Merge Accepted by Store (Phase 1)',
            user: req.user._id,
            remarks: `Store accepted merge request. Tally Autofill Stock Journal (${tallyVoucherNumber}) created. Awaiting physical barcode scanning.`
          }
        }
      }
    );

    try {
      await createNotification(
        companyId,
        mergeReq.requester,
        'merge_store_accepted',
        'Merge Request Accepted by Store',
        `Store accepted merge request for barcodes ${mergeReq.mergeBarcodes.join(', ')}. Replacement barcode labeling is in progress.`,
        mergeReq.transactionId,
        mergeReq.mergeBarcodes[0]
      );
    } catch (_) { }

    const isMergePendingSync = mergeReq.tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER;
    res.json({
      success: true,
      message: isMergePendingSync
        ? 'Merge request accepted offline — Tally voucher queued as Pending Sync. Scan/enter parent barcode in Phase 2.'
        : 'Merge request accepted. Autofill Stock Journal voucher generated in Tally.',
      nextPhase: 2,
      tallyVoucherNumber: mergeReq.tallyVoucherNumber,
      tallyNewBarcode: mergeReq.tallyGeneratedBarcode || null,
      pendingSync: isMergePendingSync,
      tallySyncStatus: isMergePendingSync ? 'Pending Sync' : 'Synced',
      mergeReq,
    });
  } catch (error) {
    if (claimedMergeId) {
      const MergeRequest = require('../models/MergeRequest');
      await MergeRequest.updateOne(
        { _id: claimedMergeId, status: 'pending' },
        { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } }
      ).catch(() => { });
    }
    console.error('Accept merge request error:', error);
    res.status(500).json({ message: 'Server error accepting merge request.' });
  }
};

/**
 * Approve / Reject Merge Request
 */
exports.approveMergeRequest = async (req, res) => {
  let claimedExistingMergeId = null;
  let postedVoucherForRecovery = null;

  try {
    await syncStoreConfigCache();
    const { requestId, action, newBarcode, materialName, storeRemark, reason, phase } = req.body;

    if (phase === 1 || action === 'accept_phase1') {
      return exports.acceptMergeRequest(req, res);
    }

    if (!mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ success: false, message: 'Invalid merge request ID.' });
    }

    const isStore = isUserStoreApprover(req.user);
    if (!isStore) {
      return res.status(403).json({ message: 'Only Store users can respond to merge requests.' });
    }

    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId ? { $or: [{ companyId }, { companyId: null }, { company: companyId }] } : {};

    const MergeRequest = require('../models/MergeRequest');
    const mergeReq = await MergeRequest.findOne({ _id: requestId, ...companyQuery });
    if (!mergeReq) return res.status(404).json({ message: 'Merge request not found.' });

    if (mergeReq.status === 'approved' || mergeReq.status === 'rejected') {
      return res.status(400).json({ message: 'Merge request is already processed.' });
    }

    // Handle rejection — BLOCK after Phase 1 Tally Stock Journal has been posted!
    if (action === 'reject') {
      if (mergeReq.status === 'store_accepted') {
        return res.status(400).json({
          message: 'Merge request has already been accepted in Phase 1 with Tally Stock Journal. Rejection is not permitted in Phase 2.'
        });
      }

      const rejectedMerge = await MergeRequest.findOneAndUpdate(
        { _id: mergeReq._id, status: 'pending', tallyOperationState: { $ne: 'posting' } },
        { $set: { status: 'rejected', storeRemark: storeRemark || reason || 'Rejected by store' } },
        { new: true }
      );
      if (!rejectedMerge) {
        return res.status(409).json({ message: 'Merge request is currently being processed or already finalized.' });
      }

      // Restore status: 'Active' to merging barcodes (tenant-scoped)
      await Barcode.updateMany(
        { barcode: { $in: mergeReq.mergeBarcodes }, ...companyQuery },
        {
          $set: { status: 'Active' },
          $push: {
            history: {
              action: 'Merge Rejected',
              user: req.user._id,
              remarks: storeRemark || reason || 'Rejected by store',
            }
          }
        }
      );

      await createNotification(companyId,
        mergeReq.requester,
        'merge_rejected',
        'Merge Request Rejected',
        `Store rejected your merge request for barcodes ${mergeReq.mergeBarcodes.join(', ')}: ${storeRemark || reason || ''}`,
        mergeReq.transactionId,
        mergeReq.mergeBarcodes[0]
      );

      return res.json({ success: true, message: 'Merge request rejected by store.', data: rejectedMerge });
    }

    // --- APPROVAL FLOW ---

    // For 'new' mode Phase 2: must be in 'store_accepted' status
    if (mergeReq.parentBarcodeMode === 'new' && (phase == 2 || mergeReq.status === 'store_accepted')) {
      if (mergeReq.status !== 'store_accepted') {
        return res.status(400).json({ message: 'Phase 1 must be completed before Phase 2. Current status: ' + mergeReq.status });
      }
      if (mergeReq.tallyOperationState === 'pending_sync' || String(mergeReq.tallyVoucherNumber || '').trim().toUpperCase() === PENDING_SYNC_VOUCHER_MARKER) {
        return res.status(400).json({
          message: 'Phase 1 Tally voucher is still Pending Sync. Please sync Tally first to create the voucher and generate the new master barcode before scanning in Phase 2.',
          pendingSync: true,
        });
      }

      const inputBarcode = (newBarcode || mergeReq.tallyGeneratedBarcode || '').trim().toUpperCase();
      if (!inputBarcode) {
        return res.status(400).json({ message: 'New parent barcode serial is required. Please scan the printed barcode sticker.' });
      }
      if (!/^\d+$/.test(inputBarcode)) {
        return res.status(400).json({ message: 'Parent barcode serial must be numeric digits only.' });
      }

      const existingBc = await Barcode.findOne({ barcode: inputBarcode, ...companyQuery });
      if (existingBc && !['Cancelled', 'Returned', 'Exchanged', 'Merged'].includes(existingBc.status)) {
        return res.status(400).json({ message: `Barcode ${inputBarcode} is already in active use.` });
      }

      const mergeBarcodeDocs = await Barcode.find({ barcode: { $in: mergeReq.mergeBarcodes }, ...companyQuery }).populate('owner');
      if (mergeBarcodeDocs.length !== mergeReq.mergeBarcodes.length) {
        return res.status(404).json({ message: 'Some merging barcodes could not be found.' });
      }

      const UserModel = require('../../../models/User');
      const requesterUser = await UserModel.findOne({ _id: mergeReq.requester, ...companyQuery }) || await UserModel.findById(mergeReq.requester);
      if (!requesterUser) return res.status(404).json({ message: 'Requester user not found.' });

      // Atomic transition store_accepted -> approved
      const claimedMerge = await MergeRequest.findOneAndUpdate(
        { _id: mergeReq._id, status: 'store_accepted' },
        {
          $set: {
            status: 'approved',
            approvedBy: req.user._id,
            approvedAt: new Date(),
            finalParentBarcode: inputBarcode,
            storeRemark: storeRemark || mergeReq.storeRemark || ''
          }
        },
        { new: true }
      );
      if (!claimedMerge) {
        return res.status(409).json({ message: 'Merge request has already been finalized.' });
      }

      if (claimedMerge.tallyVoucherNumber === PENDING_SYNC_VOUCHER_MARKER) {
        // Phase 1 was queued offline; attach the scanned parent barcode so Tally replay matches MongoDB
        await updatePendingQueuePayload(`merge:${claimedMerge._id}`, {
          parentBarcode: inputBarcode,
          parentBarcodeMode: 'existing',
        }).catch(() => { });
      }

      const sampleBc =
        mergeBarcodeDocs.find(
          (b) => String(b.transactionId || '').trim() === String(mergeReq.transactionId || '').trim()
        ) || mergeBarcodeDocs[0];
      const targetRdcStr = sampleBc?.transactionId || mergeReq.transactionId || '';
      const mergedBarcodesWithRdc = mergeBarcodeDocs
        .map((b) => (b.transactionId ? `${b.barcode} (${b.transactionId})` : b.barcode))
        .join(', ');

      for (const bDoc of mergeBarcodeDocs) {
        bDoc.status = 'Merged';
        bDoc.history.push({
          action: 'Barcode Merged',
          user: req.user._id,
          remarks: `Barcode merged${bDoc.transactionId ? ` (from ${bDoc.transactionId})` : ''} into new parent ${inputBarcode}${targetRdcStr ? ` (${targetRdcStr})` : ''}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`
        });
        await bDoc.save();
      }

      let parentBcDoc = null;
      if (existingBc && ['Cancelled', 'Returned', 'Exchanged', 'Merged'].includes(existingBc.status)) {
        existingBc.companyId = companyId || sampleBc.companyId || null;
        existingBc.transactionId = sampleBc.transactionId;
        existingBc.transaction = sampleBc.transaction;
        existingBc.materialName = materialName || mergeReq.requestedMaterialName || sampleBc.materialName;
        existingBc.status = 'Active';
        existingBc.owner = mergeReq.requester;
        existingBc.ownerDepartment = requesterUser.department;
        existingBc.parentBarcode = mergeReq.mergeBarcodes.join(',');
        existingBc.isSplit = false;
        existingBc.isMerged = true;
        existingBc.mergeChildren = mergeReq.mergeBarcodes;
        existingBc.ownershipHistory.push({
          user: mergeReq.requester,
          department: requesterUser.department,
          action: 'merge_created',
          remarks: `Created from merging barcodes: ${mergedBarcodesWithRdc}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`
        });
        existingBc.history.push({
          action: 'Merge Parent Created',
          user: req.user._id,
          remarks: `Created from merging barcodes: ${mergedBarcodesWithRdc}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`
        });
        await existingBc.save();
        parentBcDoc = existingBc;
      } else {
        parentBcDoc = await Barcode.create({
          companyId: companyId || sampleBc.companyId || null,
          barcode: inputBarcode,
          transactionId: sampleBc.transactionId,
          transaction: sampleBc.transaction,
          materialName: materialName || mergeReq.requestedMaterialName || sampleBc.materialName,
          status: 'Active',
          owner: mergeReq.requester,
          ownerDepartment: requesterUser.department,
          parentBarcode: mergeReq.mergeBarcodes.join(','),
          isSplit: false,
          isMerged: true,
          mergeChildren: mergeReq.mergeBarcodes,
          ownershipHistory: [{
            user: mergeReq.requester,
            department: requesterUser.department,
            action: 'merge_created',
            remarks: `Created from merging barcodes: ${mergedBarcodesWithRdc}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`
          }],
          history: [{
            action: 'Merge Parent Created',
            user: req.user._id,
            remarks: `Created from merging barcodes: ${mergedBarcodesWithRdc}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`
          }]
        });
      }

      try {
        const TransactionModel = require('../models/Transaction');
        const txn = await TransactionModel.findOne({ companyId: companyId || sampleBc.companyId, $or: [{ _id: sampleBc.transaction }, { transactionId: sampleBc.transactionId }] });
        if (txn && txn.materials && txn.materials.length > 0) {
          const targetMat = txn.materials.find(m => m.name === parentBcDoc.materialName) || txn.materials[0];
          if (targetMat) {
            if (!targetMat.barcodes) targetMat.barcodes = [];
            const exists = targetMat.barcodes.some(b => (typeof b === 'string' ? b : b.barcode) === inputBarcode);
            if (!exists) {
              targetMat.barcodes.push({ barcode: inputBarcode, status: 'Active', owner: mergeReq.requester });
              await txn.save();
            }
          }
        }
      } catch (txnErr) {
        console.warn('Could not attach new parent barcode to transaction materials array:', txnErr.message);
      }

      try {
        const TransactionModel = require('../models/Transaction');
        const mergedSet = new Set((mergeReq.mergeBarcodes || []).map(c => String(c || '').trim().toUpperCase()));
        const distinctTxnIds = [...new Set(mergeBarcodeDocs.map(b => b.transactionId).filter(Boolean))];
        for (const txId of distinctTxnIds) {
          const txnDoc = await TransactionModel.findOne({ transactionId: txId, companyId });
          if (txnDoc) {
            let embeddedUpdated = false;
            for (const mat of (txnDoc.materials || [])) {
              for (const bItem of (mat.barcodes || [])) {
                if (typeof bItem === 'object' && bItem && mergedSet.has(String(bItem.barcode || '').trim().toUpperCase())) {
                  bItem.status = 'Merged';
                  embeddedUpdated = true;
                }
              }
            }
            const remainingActive = await Barcode.countDocuments({
              transactionId: txId,
              status: { $in: IN_FLIGHT_BARCODE_STATUSES },
              companyId
            });
            if (remainingActive === 0) {
              txnDoc.status = 'closed';
              txnDoc.activeItems = 0;
              txnDoc.closedAt = new Date();
              txnDoc.closedBy = req.user._id;
              txnDoc.chatLocked = true;
              txnDoc.timeline.push({
                action: 'Transaction Closed',
                description: 'All barcodes in transaction have been merged into master lots or returned',
                user: req.user._id,
              });
              await txnDoc.save();
            } else if (embeddedUpdated) {
              txnDoc.markModified('materials');
              await txnDoc.save();
            }
          }
        }
      } catch (txnCloseErr) {
        console.warn('Could not auto-close merged transactions:', txnCloseErr.message);
      }

      await createNotification(companyId,
        mergeReq.requester,
        'merge_approved',
        'Merge Request Approved',
        `Store approved your merge request. Parent barcode is ${inputBarcode}.`,
        mergeReq.transactionId,
        inputBarcode
      );

      const expectedMergeTallyBc = String(mergeReq.tallyGeneratedBarcode || '').trim().toUpperCase();
      const tallyBatchMismatchWarning = (
        claimedMerge.tallyVoucherNumber &&
        claimedMerge.tallyVoucherNumber !== PENDING_SYNC_VOUCHER_MARKER &&
        expectedMergeTallyBc &&
        expectedMergeTallyBc !== inputBarcode
      )
        ? `Phase 2 scanned parent barcode (${inputBarcode}) differs from Phase 1 Tally batch (${expectedMergeTallyBc}). Verify Tally Stock Journal ${claimedMerge.tallyVoucherNumber}.`
        : null;

      return res.json({
        success: true,
        message: 'Merge request approved successfully.',
        data: claimedMerge,
        ...(tallyBatchMismatchWarning ? { tallyBatchMismatchWarning } : {}),
      });
    }

    // For 'existing' mode: Direct 1-step Tally-first approval
    if (mergeReq.parentBarcodeMode === 'existing') {
      const claimedMerge = await MergeRequest.findOneAndUpdate(
        { _id: mergeReq._id, status: 'pending', tallyOperationState: { $ne: 'posting' } },
        { $set: { tallyOperationState: 'posting' } },
        { new: true }
      );
      if (!claimedMerge) {
        return res.status(409).json({ message: 'Merge request is currently being processed or already finalized.' });
      }
      claimedExistingMergeId = claimedMerge._id;
      postedVoucherForRecovery = claimedMerge.tallyVoucherNumber || null;

      const finalParent = claimedMerge.selectedParentBarcode;
      if (!finalParent || !claimedMerge.mergeBarcodes.includes(finalParent)) {
        await MergeRequest.updateOne({ _id: claimedMerge._id }, { $set: { tallyOperationState: 'failed' } });
        return res.status(400).json({ message: 'Invalid existing parent barcode in request.' });
      }

      const mergeBarcodeDocs = await Barcode.find({ barcode: { $in: claimedMerge.mergeBarcodes }, ...companyQuery }).populate('owner');
      if (mergeBarcodeDocs.length !== claimedMerge.mergeBarcodes.length) {
        await MergeRequest.updateOne({ _id: claimedMerge._id }, { $set: { tallyOperationState: 'failed' } });
        return res.status(404).json({ message: 'Some merging barcodes could not be found.' });
      }

      const UserModel = require('../../../models/User');
      const requesterUser = await UserModel.findOne({ _id: claimedMerge.requester, ...companyQuery }) || await UserModel.findById(claimedMerge.requester);
      if (!requesterUser) {
        await MergeRequest.updateOne({ _id: claimedMerge._id }, { $set: { tallyOperationState: 'failed' } });
        return res.status(404).json({ message: 'Requester user not found.' });
      }

      const parentBcDoc = mergeBarcodeDocs.find(b => b.barcode === finalParent);

      // Online-First + Offline Queue ("Pending Sync") + Crash Recovery
      let voucherNum = claimedMerge.tallyVoucherNumber || null;
      if (!voucherNum) {
        const tallyMergeController = require('./tallyMerge.controller');
        const employeeGodown = requesterUser.fullName || requesterUser.name || 'Main Location';
        const mergePayload = {
          childBarcodes: claimedMerge.mergeBarcodes,
          parentBarcode: finalParent,
          parentBarcodeMode: 'existing',
          godownName: employeeGodown,
          materialName: materialName || parentBcDoc.materialName,
          voucherDate: claimedMerge.createdAt || new Date(),
          companyId,
        };
        const queueRes = await executeOrQueueVoucher({
          companyId,
          idempotencyKey: `merge:${claimedMerge._id}`,
          voucherType: 'BARCODE_MERGE',
          flowLabel: `Barcode Merge (${claimedMerge.mergeBarcodes.join(', ')} -> ${finalParent})`,
          payload: mergePayload,
          sourceModel: 'MergeRequest',
          sourceId: claimedMerge._id,
          queuedBy: req.user?._id,
          executeFn: () => tallyMergeController.postTallyBarcodeMerge(mergePayload),
        });

        if (!queueRes.ok) {
          console.warn('Tally merge voucher failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
          try {
            await enqueuePendingVoucher({
              companyId,
              idempotencyKey: `merge:${claimedMerge._id}`,
              voucherType: 'BARCODE_MERGE',
              flowLabel: `Barcode Merge (${claimedMerge.mergeBarcodes.join(', ')} -> ${finalParent})`,
              payload: mergePayload,
              sourceModel: 'MergeRequest',
              sourceId: claimedMerge._id,
              queuedBy: req.user?._id,
              reason: queueRes.error || 'Tally merge voucher failed — queued as Pending Sync',
            });
          } catch (qErr) {
            console.warn('Could not enqueue fallback merge voucher:', qErr.message);
          }
          voucherNum = PENDING_SYNC_VOUCHER_MARKER;
        } else {
          voucherNum = queueRes.voucherNumber;
        }
        postedVoucherForRecovery = voucherNum;
        await MergeRequest.updateOne(
          { _id: claimedMerge._id },
          {
            $set: {
              tallyVoucherNumber: voucherNum,
              tallyOperationState: (voucherNum === PENDING_SYNC_VOUCHER_MARKER || queueRes.pendingSync) ? 'pending_sync' : 'posted',
            },
          }
        );
      }

      claimedMerge.status = 'approved';
      claimedMerge.approvedBy = req.user._id;
      claimedMerge.approvedAt = new Date();
      claimedMerge.finalParentBarcode = finalParent;
      claimedMerge.storeRemark = storeRemark || '';
      claimedMerge.tallyVoucherNumber = voucherNum;
      claimedMerge.tallyOperationState = voucherNum === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted';
      await claimedMerge.save();

      const otherBarcodes = claimedMerge.mergeBarcodes.filter(b => b !== finalParent);
      if (materialName) {
        parentBcDoc.materialName = materialName;
      }
      parentBcDoc.status = 'Active';
      parentBcDoc.owner = claimedMerge.requester;
      parentBcDoc.ownerDepartment = requesterUser.department;
      parentBcDoc.isLocked = false;
      parentBcDoc.isMerged = true;
      parentBcDoc.mergeChildren = Array.from(new Set([...(parentBcDoc.mergeChildren || []), ...otherBarcodes]));
      const otherBarcodesWithRdc = otherBarcodes
        .map((code) => {
          const doc = mergeBarcodeDocs.find((b) => b.barcode === code);
          return doc?.transactionId ? `${code} (${doc.transactionId})` : code;
        })
        .join(', ');
      const parentRdcStr = parentBcDoc.transactionId || '';

      parentBcDoc.history.push({
        action: 'Merged Parent Barcode',
        user: req.user._id,
        remarks: `Merged materials absorbed barcodes: ${otherBarcodesWithRdc}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`
      });
      await parentBcDoc.save();

      for (const bCode of otherBarcodes) {
        const bDoc = mergeBarcodeDocs.find(b => b.barcode === bCode);
        if (bDoc) {
          bDoc.status = 'Merged';
          bDoc.history.push({
            action: 'Barcode Merged',
            user: req.user._id,
            remarks: `Barcode merged${bDoc.transactionId ? ` (from ${bDoc.transactionId})` : ''} into parent ${finalParent}${parentRdcStr ? ` (${parentRdcStr})` : ''}.${storeRemark ? ` Store Remark: ${storeRemark}` : ''}`
          });
          await bDoc.save();
        }
      }

      try {
        const TransactionModel = require('../models/Transaction');
        const mergedSet = new Set((otherBarcodes || []).map(c => String(c || '').trim().toUpperCase()));
        const distinctTxnIds = [...new Set(mergeBarcodeDocs.map(b => b.transactionId).filter(Boolean))];
        for (const txId of distinctTxnIds) {
          const txnDoc = await TransactionModel.findOne({ transactionId: txId, companyId });
          if (txnDoc) {
            let embeddedUpdated = false;
            for (const mat of (txnDoc.materials || [])) {
              for (const bItem of (mat.barcodes || [])) {
                if (typeof bItem === 'object' && bItem && mergedSet.has(String(bItem.barcode || '').trim().toUpperCase())) {
                  bItem.status = 'Merged';
                  embeddedUpdated = true;
                }
              }
            }
            const remainingActive = await Barcode.countDocuments({
              transactionId: txId,
              status: { $in: IN_FLIGHT_BARCODE_STATUSES },
              companyId
            });
            if (remainingActive === 0) {
              txnDoc.status = 'closed';
              txnDoc.activeItems = 0;
              txnDoc.closedAt = new Date();
              txnDoc.closedBy = req.user._id;
              txnDoc.chatLocked = true;
              txnDoc.timeline.push({
                action: 'Transaction Closed',
                description: 'All barcodes in transaction have been merged into master lots or returned',
                user: req.user._id,
              });
              await txnDoc.save();
            } else if (embeddedUpdated) {
              txnDoc.markModified('materials');
              await txnDoc.save();
            }
          }
        }
      } catch (txnCloseErr) {
        console.warn('Could not auto-close merged transactions:', txnCloseErr.message);
      }

      await createNotification(companyId,
        claimedMerge.requester,
        'merge_approved',
        'Merge Request Approved',
        `Store approved your merge request. Parent barcode is ${finalParent}.`,
        claimedMerge.transactionId,
        finalParent
      );

      return res.json({ success: true, message: 'Merge request approved successfully.', data: claimedMerge });
    }

    if (mergeReq.status === 'pending') {
      return exports.acceptMergeRequest(req, res);
    }

    return res.status(400).json({ message: 'Invalid merge request state. Please complete Phase 1 first.' });
  } catch (error) {
    if (claimedExistingMergeId) {
      const MergeRequest = require('../models/MergeRequest');
      await MergeRequest.updateOne(
        { _id: claimedExistingMergeId, status: 'pending' },
        { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed' } }
      ).catch(() => { });
    }
    console.error('Error approving merge request:', error);
    res.status(500).json({ message: 'Server error approving merge request.' });
  }
};

/**
 * Cancel a pending/unaccepted Transfer (by sender or Admin, before Tally posting)
 */
exports.cancelTransfer = async (req, res) => {
  const companyId = req.tenant?.companyId || req.user?.companyId || null;
  try {
    const { transferId } = req.params;
    const reason = String(req.body?.reason || 'Cancelled by sender').trim();
    const transfer = await Transfer.findOne({ _id: transferId, ...(companyId ? { companyId } : {}) });
    if (!transfer) return res.status(404).json({ message: 'Transfer not found.' });

    if (!['pending', 'approved'].includes(transfer.status)) {
      return res.status(400).json({ message: `Cannot cancel transfer from "${transfer.status}" status.` });
    }
    if (transfer.tallyOperationState === 'posting') {
      return res.status(409).json({ message: 'Transfer is currently posting to Tally and cannot be cancelled.' });
    }

    const isAdmin = isUserStoreApprover(req.user) || ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(String(req.user.role || '').toLowerCase()) || req.user.scope === 'GLOBAL';
    if (!isAdmin && String(transfer.fromUser) !== String(req.user._id)) {
      return res.status(403).json({ message: 'Only the transfer sender or an Admin can cancel this transfer.' });
    }

    const cancelled = await Transfer.findOneAndUpdate(
      { _id: transfer._id, status: { $in: ['pending', 'approved'] }, tallyOperationState: { $ne: 'posting' } },
      { $set: { status: 'cancelled', rejectionReason: reason } },
      { new: true }
    );
    if (!cancelled) {
      return res.status(409).json({ message: 'Transfer has already been processed.' });
    }

    const bc = await Barcode.findOne({ barcode: cancelled.barcode, ...(companyId ? { companyId } : {}) });
    if (bc && bc.status === 'Transfer Pending') {
      bc.status = 'Active';
      bc.history.push({ action: 'Transfer Cancelled', user: req.user._id, remarks: reason });
      await bc.save();
    }

    await AuditLog.create({
      companyId,
      action: 'TRANSFER_CANCELLED',
      entity: 'Barcode',
      entityId: cancelled.barcode,
      user: req.user._id,
      userName: req.user.fullName || req.user.name,
      description: `Cancelled transfer for barcode ${cancelled.barcode}: ${reason}`,
    }).catch(() => { });

    return res.json({ success: true, message: 'Transfer cancelled and barcode restored to Active.', transfer: cancelled });
  } catch (error) {
    console.error('Cancel transfer error:', error);
    return res.status(500).json({ message: 'Server error cancelling transfer.' });
  }
};

/**
 * Cancel a pending Close/Conversion Request (before Store Tally posting)
 */
exports.cancelCloseRequest = async (req, res) => {
  const companyId = req.tenant?.companyId || req.user?.companyId || null;
  try {
    const CloseRequest = require('../models/CloseRequest');
    const { requestId } = req.params;
    const reason = String(req.body?.reason || 'Cancelled by requester').trim();
    const closeReq = await CloseRequest.findOne({ _id: requestId, ...(companyId ? { companyId } : {}) });
    if (!closeReq) return res.status(404).json({ message: 'Close request not found.' });

    if (!['pending', 'pending_accounts_approval'].includes(closeReq.status)) {
      return res.status(400).json({ message: `Cannot cancel close request from "${closeReq.status}" status.` });
    }
    if (closeReq.tallyOperationState === 'posting') {
      return res.status(409).json({ message: 'Close request is currently posting to Tally.' });
    }

    const isAdmin = isUserStoreApprover(req.user) || ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(String(req.user.role || '').toLowerCase()) || req.user.scope === 'GLOBAL';
    if (!isAdmin && String(closeReq.requester) !== String(req.user._id)) {
      return res.status(403).json({ message: 'Only the requester or an Admin can cancel this conversion request.' });
    }

    const cancelled = await CloseRequest.findOneAndUpdate(
      { _id: closeReq._id, status: { $in: ['pending', 'pending_accounts_approval'] }, tallyOperationState: { $ne: 'posting' } },
      { $set: { status: 'cancelled', rejectionReason: reason } },
      { new: true }
    );
    if (!cancelled) {
      return res.status(409).json({ message: 'Close request has already been processed.' });
    }

    const bc = await Barcode.findOne({ barcode: cancelled.barcode, ...(companyId ? { companyId } : {}) });
    if (bc && bc.status === 'Close Pending') {
      bc.status = 'Active';
      if (bc.closeRequest) bc.closeRequest.status = 'cancelled';
      bc.history.push({ action: 'Close Request Cancelled', user: req.user._id, remarks: reason });
      await bc.save();
    }

    return res.json({ success: true, message: 'Conversion request cancelled and barcode restored to Active.', data: cancelled });
  } catch (error) {
    console.error('Cancel close request error:', error);
    return res.status(500).json({ message: 'Server error cancelling close request.' });
  }
};

/**
 * Return defective old unit back to Store after an approved Warranty Exchange
 * Transitions ExchangeRequest.returnStatus: none -> returned_to_store
 */
exports.returnDefectiveExchangedBarcode = async (req, res) => {
  const companyId = req.tenant?.companyId || req.user?.companyId || null;
  try {
    const ExchangeRequest = require('../models/ExchangeRequest');
    const StoreConfig = require('../../../models/StoreConfiguration');
    const { requestId } = req.params;
    const { remarks = '', condition = 'defective', returnMethod = 'direct', returnHandler = null } = req.body || {};

    const exReq = await ExchangeRequest.findOne({ _id: requestId, ...(companyId ? { companyId } : {}) });
    if (!exReq) return res.status(404).json({ message: 'Exchange request not found.' });
    if (exReq.status !== 'approved') {
      return res.status(400).json({ message: 'Defective unit return is only allowed after exchange approval.' });
    }
    if (exReq.returnStatus !== 'none') {
      return res.status(400).json({ message: `Defective unit return is already "${exReq.returnStatus}".` });
    }

    const isAdmin = isUserStoreApprover(req.user) || ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(String(req.user.role || '').toLowerCase()) || req.user.scope === 'GLOBAL';
    if (!isAdmin && String(exReq.requester) !== String(req.user._id)) {
      return res.status(403).json({ message: 'Only the exchange requester or Store/Admin can initiate defective return.' });
    }

    const storeConfig = await StoreConfig.findOne({ companyId }).select('teamLead').lean();
    if (!storeConfig?.teamLead) {
      return res.status(400).json({ message: 'Store configuration or Store Team Lead is missing.' });
    }

    const returnDoc = await Return.create({
      companyId,
      transactionId: exReq.transactionId,
      barcode: exReq.oldBarcode,
      // Always attribute return to the employee who held the defective barcode so Tally debits the employee's godown
      fromUser: exReq.requester || req.user._id,
      returnHandler: returnMethod === 'handler' ? returnHandler : null,
      returnMethod: returnMethod === 'handler' && returnHandler ? 'handler' : 'direct',
      status: returnMethod === 'handler' && returnHandler ? 'handler_assigned' : 'pending',
      reason: `Defective Warranty Unit Return (Exchange ${exReq._id})`,
      condition: condition || 'defective',
      remarks: remarks || (String(exReq.requester) !== String(req.user._id) ? `Initiated by ${req.user.fullName || req.user.name || 'Store'} on behalf of requester` : ''),
    });

    exReq.returnStatus = 'returned_to_store';
    await exReq.save();

    return res.status(201).json({
      success: true,
      message: 'Defective exchanged unit return initiated.',
      returnDoc,
      exchangeRequest: exReq,
    });
  } catch (error) {
    console.error('Return defective exchanged barcode error:', error);
    return res.status(500).json({ message: 'Server error initiating defective return.' });
  }
};

/**
 * Clear quarantine flag on a damaged/missing returned barcode after Store inspection/repair
 */
exports.clearBarcodeQuarantine = async (req, res) => {
  const companyId = req.tenant?.companyId || req.user?.companyId || null;
  try {
    await syncStoreConfigCache();
    if (!isUserStoreApprover(req.user)) {
      return res.status(403).json({ message: 'Only Store Team Lead or Admin can clear barcode quarantine.' });
    }
    const normalized = String(req.params.barcode || '').trim().toUpperCase();
    const bc = await Barcode.findOne({ barcode: normalized, ...(companyId ? { companyId } : {}) });
    if (!bc) return res.status(404).json({ message: 'Barcode not found.' });

    bc.quarantined = false;
    bc.returnCondition = 'good';
    bc.quarantineClearedBy = req.user._id;
    bc.quarantineClearedAt = new Date();
    bc.history.push({
      action: 'Quarantine Cleared',
      user: req.user._id,
      remarks: String(req.body?.remarks || 'Inspected and cleared for re-dispatch by Store TL'),
    });
    await bc.save();

    return res.json({ success: true, message: `Quarantine cleared for barcode ${bc.barcode}.`, data: bc });
  } catch (error) {
    console.error('Clear quarantine error:', error);
    return res.status(500).json({ message: 'Server error clearing quarantine.' });
  }
};
