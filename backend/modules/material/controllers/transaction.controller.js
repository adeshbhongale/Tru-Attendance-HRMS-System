const mongoose = require('mongoose');
const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');
const Notification = require('../../../models/Notification');
const AuditLog = require('../models/AuditLog');
const TransactionChat = require('../models/TransactionChat');
const { emitToUser, emitToTransaction } = require('../../../config/socket');

// Helper to prevent CastError when matching mixed transactionId string vs ObjectId
const getQueryByIdOrTxnId = (id, companyId) => {
  if (!id) return { _id: null };
  const base = mongoose.Types.ObjectId.isValid(id) ? { _id: id } : { transactionId: id };
  if (!companyId) return base;
  return {
    ...base,
    $or: [{ companyId }, { company: companyId }, { companyId: null }]
  };
};

const { notifyMaterialUser } = require('../services/materialNotification.service');

// Helper: create targeted notification strictly for ONE particular user
const createNotification = async (companyId, userId, type, title, message, transactionId) => {
  return notifyMaterialUser({
    companyId,
    userId,
    type,
    title,
    message,
    transactionId,
  });
};

// Helper: add timeline entry
const addTimeline = (transaction, action, description, userId, metadata = {}) => {
  if (!transaction.timeline) transaction.timeline = [];
  transaction.timeline.push({ action, description, user: userId, metadata });
};

// Helper: active / in-flight barcode statuses that keep a parent transaction open
const IN_FLIGHT_BARCODE_STATUSES = [
  'active', 'issued', 'pending_acceptance',
  'transfer pending', 'return pending', 'exchange pending',
  'split pending', 'close pending', 'merge pending'
];

// Helper: verify user is authorized for Store operations
const isUserAuthorizedForStore = async (user, companyId, transaction = null) => {
  const uRole = String(user?.role || '').toLowerCase().trim();
  const uRoleNorm = uRole.replace(/[-_ ]/g, '');
  const uRoleCode = String(user?.roleCode || '').toUpperCase().trim().replace(/[-\s]/g, '_');
  const uAdminType = String(user?.departmentAdminType || user?.adminType || '').toLowerCase().trim();
  const uId = String(user?._id || user?.id || '');

  if (
    ['super_admin', 'superadmin', 'company_admin', 'store', 'store_admin', 'tcstr1', 'store_manager'].includes(uRole) ||
    ['storeadmin', 'storemanager'].includes(uRoleNorm) ||
    ['STORE_ADMIN', 'TCSTR1', 'TCST7A'].includes(uRoleCode) ||
    user?.scope === 'GLOBAL'
  ) {
    return true;
  }
  if (uRole === 'department_admin' && uAdminType === 'store') {
    return true;
  }
  if (transaction) {
    const txnStoreId = String(transaction.store?._id || transaction.store || '');
    const assignedStoreId = String(transaction.assignedStoreUser?._id || transaction.assignedStoreUser || '');
    if ((txnStoreId && txnStoreId === uId) || (assignedStoreId && assignedStoreId === uId)) {
      return true;
    }
  }
  if (companyId) {
    try {
      const StoreConfiguration = require('../../../models/StoreConfiguration');
      const cfg = await StoreConfiguration.findOne({ companyId }).select('teamLead employees').lean();
      if (cfg) {
        if (cfg.teamLead && String(cfg.teamLead) === uId) return true;
        if (Array.isArray(cfg.employees) && cfg.employees.some((e) => String(e) === uId)) return true;
      }
    } catch (_) { }
  }
  return false;
};

/**
 * Create a new material request
 */
exports.createTransaction = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || (typeof req.user?.company === 'object' ? req.user?.company?._id : req.user?.company) || null;
    const userId = req.user?._id || req.user?.id;

    // Idempotency protection: prevent duplicate submissions on double-click / retry
    const rawIdempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey;
    const idempotencyKey = rawIdempotencyKey ? String(rawIdempotencyKey).trim() : '';
    if (idempotencyKey) {
      const existingTxn = await Transaction.findOne({
        ...(companyId ? { companyId } : {}),
        idempotencyKey
      });
      if (existingTxn) {
        return res.status(200).json({
          message: 'Material request already submitted (idempotent replay).',
          transaction: existingTxn,
          data: existingTxn,
          duplicate: true
        });
      }
    }

    let {
      materials,
      description,
      dueDate,
      documentType,
      remarks,
      customerName,
      purpose,
      jobCardPhoto,
      previousJobCardPhoto,
      warrantyFormPhoto,
      teamLeadId,
      managementApproverId,
      storeId,
      isSimplified
    } = req.body;

    const isValidObjectId = (id) => id && mongoose.Types.ObjectId.isValid(id);

    // Sanitize optional IDs
    teamLeadId = isValidObjectId(teamLeadId) ? teamLeadId : null;
    managementApproverId = isValidObjectId(managementApproverId) ? managementApproverId : null;
    storeId = isValidObjectId(storeId) ? storeId : null;

    let deptId = req.body.department || req.user?.department?._id || req.user?.department;
    if (!deptId || !isValidObjectId(deptId)) {
      try {
        const Department = require('../../../models/Department');
        let resolvedDept = null;
        if (typeof deptId === 'string' && deptId.trim()) {
          resolvedDept = await Department.findOne({
            ...(companyId ? { $or: [{ companyId }, { company: companyId }] } : {}),
            $or: [
              { name: new RegExp('^' + deptId.trim() + '$', 'i') },
              { prefix: deptId.trim().toUpperCase() }
            ]
          });
        }
        if (!resolvedDept) {
          resolvedDept = await Department.findOne({
            ...(companyId ? { $or: [{ companyId }, { company: companyId }] } : {}),
            status: 'active'
          });
        }
        if (!resolvedDept && companyId) {
          resolvedDept = await Department.findOne({ $or: [{ companyId }, { company: companyId }] });
        }
        if (!resolvedDept) {
          resolvedDept = await Department.findOne();
        }
        if (!resolvedDept) {
          resolvedDept = await Department.create({ companyId, name: 'General', prefix: 'GN', status: 'active' });
        }
        deptId = resolvedDept ? resolvedDept._id : null;
      } catch (deptErr) {
        console.warn('Could not load default department:', deptErr.message);
      }
    }

    if (!Array.isArray(materials) || materials.length === 0) {
      return res.status(400).json({ message: 'At least one material is required.' });
    }

    if (!dueDate) {
      return res.status(400).json({ message: 'Expected return date is required.' });
    }

    // Validate material names, positive quantities, and duplicate entries
    const seenMaterialNames = new Set();
    for (const mat of materials) {
      const mName = String(mat?.name || mat?.materialName || '').trim();
      const qtyNum = Number(mat?.quantity ?? mat?.qty);
      if (!mName || !Number.isFinite(qtyNum) || qtyNum < 1) {
        return res.status(400).json({ message: 'Each material needs a valid name and quantity >= 1.' });
      }
      const normKey = mName.toLowerCase();
      if (seenMaterialNames.has(normKey)) {
        return res.status(400).json({ message: `Duplicate material "${mName}" in the same request. Combine quantities into one entry.` });
      }
      seenMaterialNames.add(normKey);
    }

    if (!isSimplified) {
      // Validate each material has barcodes matching quantity
      for (const mat of materials) {
        const qtyNum = Number(mat.quantity ?? mat.qty);
        if (!mat.barcodes || mat.barcodes.length !== qtyNum) {
          return res.status(400).json({
            message: `Material "${mat.name}" requires ${qtyNum} barcode(s). Got ${mat.barcodes?.length || 0}.`,
          });
        }
      }

      // Check for duplicate barcodes
      const allBarcodes = materials.flatMap((m) => m.barcodes.map((b) => String(b.barcode || b).trim()));
      const uniqueBarcodes = new Set(allBarcodes);
      if (uniqueBarcodes.size !== allBarcodes.length) {
        return res.status(400).json({ message: 'Duplicate barcodes found.' });
      }

      // Check if any barcode already exists
      const existingBarcodes = await Barcode.find({
        ...(companyId ? { $or: [{ companyId }, { company: companyId }] } : {}),
        barcode: { $in: allBarcodes }
      });
      if (existingBarcodes.length > 0) {
        return res.status(400).json({
          message: `Barcode(s) already exist: ${existingBarcodes.map((b) => b.barcode).join(', ')}`,
        });
      }
    }

    // Validate requested materials & stock against live Tally inventory when Tally is reachable
    try {
      const tallyController = require('./tally.controller');
      if (typeof tallyController.fetchLiveInventoryData === 'function') {
        const invResult = await tallyController.fetchLiveInventoryData(companyId);
        const invItems = invResult?.materials || invResult?.data;
        if (invResult && invResult.success && Array.isArray(invItems) && invItems.length > 0) {
          const tallyItemMap = new Map();
          for (const item of invItems) {
            const key = String(item.name || '').trim().toLowerCase();
            if (key) tallyItemMap.set(key, item);
          }
          for (const mat of materials) {
            const mName = String(mat.name || mat.materialName || '').trim();
            const qtyNum = Number(mat.quantity ?? mat.qty);
            const tallyItem = tallyItemMap.get(mName.toLowerCase());
            if (!tallyItem) {
              return res.status(400).json({
                message: `Material "${mName}" does not exist in live Tally inventory.`
              });
            }
            const availableStock = Number(tallyItem.stock ?? 0);
            if (!Number.isFinite(availableStock) || availableStock < qtyNum) {
              return res.status(400).json({
                message: `Insufficient stock in Tally for "${mName}". Requested: ${qtyNum}, Available: ${availableStock}.`
              });
            }
          }
        }
      }
    } catch (tallyCheckErr) {
      console.warn('Live Tally inventory validation skipped (Tally unavailable):', tallyCheckErr.message);
    }

    // Calculate total items safely
    const totalItems = materials.reduce((sum, m) => sum + (Number(m.quantity ?? m.qty) || 1), 0);
    const userName = req.user?.fullName || req.user?.name || 'User';

    let finalTLId = teamLeadId || null;
    let finalMgtId = managementApproverId || null;

    let activePolicy = null;
    try {
      const ApprovalWorkflow = require('../../../models/ApprovalWorkflow');
      activePolicy = await ApprovalWorkflow.findOne({
        ...(companyId ? { $or: [{ companyId }, { company: companyId }] } : {}),
        module: { $in: ['Material', 'Material Movement'] },
        status: 'active'
      }).sort({ priorityOrder: 1 });
    } catch (_) { }

    const step1 = (activePolicy && activePolicy.steps && activePolicy.steps.length > 0) ? activePolicy.steps[0] : null;
    const step1Rule = step1 ? (step1.approverRule || step1.approverType) : 'ROLE';

    const requesterRole = String(req.user?.role || '').toLowerCase();
    const requesterRoleCode = String(req.user?.roleCode || '').toUpperCase();
    const isRequesterAdmin = ['super_admin', 'superadmin', 'company_admin', 'admin', 'management'].includes(requesterRole) || req.user?.scope === 'GLOBAL';
    const isRequesterTL = requesterRole === 'team_lead' ||
      requesterRole === 'tl' ||
      Boolean(req.user?.isTeamLead) ||
      requesterRoleCode === 'TCTL1' ||
      requesterRoleCode.includes('TL') ||
      ['manager', 'department_admin', 'management', 'admin', 'super_admin', 'company_admin'].includes(requesterRole);

    // Security rule: NEVER trust client-supplied isBypassed flag for regular employees!
    const isBypassed = isRequesterTL;

    const User = require('../../../models/User');
    if (isRequesterTL) {
      // If requester is already a Team Lead or Manager, TL step is skipped; advances directly to Management approval
      finalTLId = null;
    } else if (!finalTLId) {
      const fullUser = await User.findById(userId).select('reportsTo approver department companyId');

      if (step1Rule === 'IMMEDIATE_MANAGER' || step1Rule === 'REPORTS_TO') {
        if (fullUser?.reportsTo || req.user?.reportsTo) {
          finalTLId = fullUser?.reportsTo || req.user?.reportsTo?._id || req.user?.reportsTo;
        } else if (fullUser?.approver || req.user?.approver) {
          finalTLId = fullUser?.approver || req.user?.approver?._id || req.user?.approver;
        } else {
          const deptMgr = await User.findOne({
            ...(companyId ? { $or: [{ companyId }, { company: companyId }] } : {}),
            department: deptId,
            role: { $in: ['manager', 'department_admin', 'team_lead'] },
            _id: { $ne: userId },
            status: 'active'
          });
          finalTLId = deptMgr ? deptMgr._id : null;
        }
      } else {
        const deptTL = await User.findOne({
          ...(companyId ? { $or: [{ companyId }, { company: companyId }] } : {}),
          department: deptId,
          $or: [
            { role: 'team_lead' },
            { roleLevel: 8 },
            { roleLevel: 7 },
            { roleCode: /TL/i }
          ],
          _id: { $ne: userId },
          status: 'active'
        });
        finalTLId = deptTL ? deptTL._id : null;
      }
    }

    // Hierarchy-based Management Approver + Optional Approver resolution (from Store Configuration Material Request MG pool)
    let finalOptMgtId = null;
    try {
      const { resolveApproversForUser } = require('../../../controllers/storeConfig.controller');
      const resolved = await resolveApproversForUser(userId, companyId);
      const matMgmt = resolved?.materialRequestMgmt;
      if (matMgmt?.primary?._id) {
        const StoreConfiguration = require('../../../models/StoreConfiguration');
        const cfgCheck = companyId ? await StoreConfiguration.findOne({ companyId }).select('defaultManagementApprover managementApproverDelegates').lean() : null;
        if (!matMgmt.usedDefault || cfgCheck?.defaultManagementApprover || !finalMgtId) {
          finalMgtId = matMgmt.primary._id;
          finalOptMgtId = matMgmt.optional?._id || null;
        } else if (finalMgtId && Array.isArray(cfgCheck?.managementApproverDelegates)) {
          const matchedDel = cfgCheck.managementApproverDelegates.find(
            (d) => String(d?.managementUser || '') === String(finalMgtId)
          );
          if (matchedDel?.optionalUser && String(matchedDel.optionalUser) !== String(userId) && String(matchedDel.optionalUser) !== String(finalMgtId)) {
            finalOptMgtId = matchedDel.optionalUser;
          }
        }
      }
    } catch (resErr) {
      console.warn('Hierarchy management approver resolution notice:', resErr.message);
    }

    // Ensure at least a Management approver is resolved if no TL exists (prevent non-admin self-bypass)
    if (!finalMgtId) {
      try {
        const StoreConfiguration = require('../../../models/StoreConfiguration');
        const storeConf = companyId
          ? await StoreConfiguration.findOne({ companyId }).select('managementApprovers defaultManagementApprover')
          : null;
        if (storeConf?.defaultManagementApprover && String(storeConf.defaultManagementApprover) !== String(userId)) {
          finalMgtId = storeConf.defaultManagementApprover;
        } else if (storeConf && Array.isArray(storeConf.managementApprovers) && storeConf.managementApprovers.length > 0) {
          const configuredMgt = storeConf.managementApprovers.find((id) => String(id) !== String(userId)) || storeConf.managementApprovers[0];
          if (configuredMgt) finalMgtId = configuredMgt;
        }
      } catch (_) {}
    }

    if (!finalMgtId) {
      const defaultMgt = await User.findOne({
        ...(companyId ? { $or: [{ companyId }, { company: companyId }] } : {}),
        $or: [
          { role: 'management' },
          { role: 'department_admin', departmentAdminType: 'management' }
        ],
        _id: { $ne: userId },
        status: 'active'
      }).select('_id');
      if (defaultMgt) finalMgtId = defaultMgt._id;
    }

    // INITIAL STATUS LOGIC:
    // Regular employees and TLs ALWAYS start in 'submitted' (never auto-approved).
    let initialStatus = 'submitted';
    if (!finalTLId && !finalMgtId) {
      if (isRequesterAdmin) {
        initialStatus = 'mgt_approved';
      } else {
        return res.status(400).json({ message: 'No approver (Team Lead or Management) is configured for this request.' });
      }
    }

    let finalStoreId = storeId || null;
    if (!finalStoreId) {
      try {
        const StoreConfiguration = require('../../../models/StoreConfiguration');
        const storeConfig = await StoreConfiguration.findOne({ companyId });
        
        if (storeConfig && storeConfig.teamLead) {
          finalStoreId = storeConfig.teamLead;
        } else {
          return res.status(400).json({ message: 'Store configuration or Store Team Lead is missing. Please configure it in the admin panel.' });
        }
      } catch (storeErr) {
        console.warn('Could not auto-assign store admin from workflow policy:', storeErr.message);
      }
    }

    const normalizePhotoArray = (arr, single) => {
      let res = [];
      if (Array.isArray(arr) && arr.length > 0) {
        res = arr.map(s => String(typeof s === 'object' ? (s.url || s.uri || '') : s).trim()).filter(Boolean);
      }
      if (single && typeof single === 'string' && single.trim() && !res.includes(single.trim())) {
        res.unshift(single.trim());
      }
      return res;
    };

    const finalJobCardPhotos = normalizePhotoArray(req.body.jobCardPhotos, jobCardPhoto || req.body.jobCardPhoto);
    const finalPrevJobCardPhotos = normalizePhotoArray(req.body.previousJobCardPhotos, previousJobCardPhoto || req.body.previousJobCardPhoto);
    const finalWarrantyFormPhotos = normalizePhotoArray(req.body.warrantyFormPhotos, warrantyFormPhoto || req.body.warrantyFormPhoto);

    const txnPayload = {
      companyId: companyId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      requester: userId,
      department: deptId,
      teamLead: (isBypassed || isRequesterTL) ? null : finalTLId,
      managementApprover: finalMgtId,
      optionalManagementApprover: finalOptMgtId || null,
      store: finalStoreId,
      status: initialStatus,
      documentType: documentType || 'RDC',
      dueDate,
      customerName: customerName ? String(customerName).trim() : (req.body.customerName ? String(req.body.customerName).trim() : ''),
      purpose: purpose ? String(purpose).trim() : (req.body.purpose ? String(req.body.purpose).trim() : ''),
      printerInfo: {
        printerType: String(req.body.printerInfo?.printerType || req.body.printerType || '').trim(),
        serialNumber: String(req.body.printerInfo?.serialNumber || req.body.printerSerialNumber || '').trim(),
        barcode: String(req.body.printerInfo?.barcode || req.body.printerBarcode || '').trim(),
      },
      jobCardPhoto: finalJobCardPhotos[0] || (jobCardPhoto ? String(jobCardPhoto).trim() : ''),
      jobCardPhotos: finalJobCardPhotos,
      previousJobCardPhoto: finalPrevJobCardPhotos[0] || (previousJobCardPhoto ? String(previousJobCardPhoto).trim() : ''),
      previousJobCardPhotos: finalPrevJobCardPhotos,
      warrantyFormPhoto: finalWarrantyFormPhotos[0] || (warrantyFormPhoto ? String(warrantyFormPhoto).trim() : ''),
      warrantyFormPhotos: finalWarrantyFormPhotos,
      photos: [
        ...finalJobCardPhotos.map(url => ({ url, metadata: { address: 'Job Card Attachment' } })),
        ...finalPrevJobCardPhotos.map(url => ({ url, metadata: { address: 'Job Card Attachment' } })),
        ...finalWarrantyFormPhotos.map(url => ({ url, metadata: { address: 'Warranty Form Attachment' } })),
      ],
      description: description || remarks || '',
      remarks: remarks || description || '',
      materials: materials.map((m) => {
        const qty = Number(m.quantity ?? m.qty) || 1;
        const normalizedUnits = Array.isArray(m.units)
          ? m.units.slice(0, qty).map((u) => ({
              customerName: String(u?.customerName || '').trim(),
              printerInfo: {
                printerType: String(u?.printerInfo?.printerType || u?.printerType || '').trim(),
                serialNumber: String(u?.printerInfo?.serialNumber || u?.serialNumber || '').trim(),
                barcode: String(u?.printerInfo?.barcode || u?.barcode || '').trim(),
              },
            }))
          : [];
        return {
          name: String(m.name || m.materialName || '').trim(),
          description: m.description || '',
          quantity: qty,
          unit: m.unit || 'pcs',
          price: Number(m.price || m.rate) || 0,
          units: normalizedUnits,
          barcodes: isSimplified ? [] : (m.barcodes || []).map((b, bIdx) => ({
            barcode: String(b.barcode || b).trim(),
            status: 'pending_acceptance',
            owner: req.user._id,
            customerName: String(b?.customerName || normalizedUnits[bIdx]?.customerName || '').trim(),
            printerInfo: normalizedUnits[bIdx]?.printerInfo || { printerType: '', serialNumber: '', barcode: '' },
          })),
        };
      }),
      totalItems: Number(totalItems) || 1,
      activeItems: isSimplified ? 0 : (Number(totalItems) || 1),
      approvalChain: [],
      chatMembers: [
        req.user._id,
        ...((finalTLId && !isBypassed && finalTLId.toString() !== userId.toString()) ? [finalTLId] : []),
        ...(finalMgtId ? [finalMgtId] : []),
        ...(finalStoreId ? [finalStoreId] : [])
      ],
      timeline: [
        {
          action: 'Request Created',
          description: isRequesterTL
            ? `${userName} (Team Lead/Manager) created material request — TL approval bypassed, forwarded to Management Approver for review`
            : `${userName} created material request`,
          user: req.user._id,
        },
        ...(isRequesterTL ? [{
          action: 'Pending Management Approval',
          description: `Forwarded to Management Approver for authorization`,
          user: req.user._id,
        }] : [])
      ],
      workflowSnapshot: {
        numApprovalSteps: (finalTLId && finalMgtId && String(finalTLId) !== String(finalMgtId)) ? 2 : 1,
        dispatchMethod: req.body.dispatchMethod || 'direct',
        capturedAt: new Date(),
      },
    };

    // Retry safely on transactionId uniqueness collision under concurrent creation
    let transaction = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        transaction = await Transaction.create(txnPayload);
        break;
      } catch (createErr) {
        if (createErr?.code === 11000 && createErr?.keyPattern?.idempotencyKey && idempotencyKey) {
          const existingTxn = await Transaction.findOne({ ...(companyId ? { companyId } : {}), idempotencyKey });
          if (existingTxn) {
            return res.status(200).json({
              message: 'Material request already submitted (idempotent replay).',
              transaction: existingTxn,
              data: existingTxn,
              duplicate: true
            });
          }
        }
        if (createErr?.code === 11000 && createErr?.keyPattern?.transactionId && attempt < 2) {
          delete txnPayload.transactionId;
          continue;
        }
        throw createErr;
      }
    }

    if (!isSimplified) {
      // Create barcode documents (with companyId for tenant isolation)
      for (const mat of materials) {
        for (const bc of (mat.barcodes || [])) {
          await Barcode.create({
            companyId,
            barcode: String(bc.barcode || bc).trim(),
            transactionId: transaction.transactionId,
            transaction: transaction._id,
            materialName: String(mat.name || mat.materialName || '').trim(),
            unit: mat.unit || 'pcs',
            price: Number(mat.price || mat.rate) || 0,
            customerName: transaction.customerName || '',
            purpose: transaction.purpose || '',
            jobCardPhoto: transaction.jobCardPhoto || '',
            jobCardPhotos: transaction.jobCardPhotos || (transaction.jobCardPhoto ? [transaction.jobCardPhoto] : []),
            previousJobCardPhoto: transaction.previousJobCardPhoto || '',
            previousJobCardPhotos: transaction.previousJobCardPhotos || (transaction.previousJobCardPhoto ? [transaction.previousJobCardPhoto] : []),
            warrantyFormPhoto: transaction.warrantyFormPhoto || '',
            warrantyFormPhotos: transaction.warrantyFormPhotos || (transaction.warrantyFormPhoto ? [transaction.warrantyFormPhoto] : []),
            status: 'pending_acceptance',
            owner: req.user._id,
            ownerDepartment: req.user.department?._id || req.user.department || deptId,
            ownershipHistory: [
              {
                user: req.user._id,
                department: req.user.department?._id || req.user.department || deptId,
                action: 'created',
                remarks: 'Initial creation with request',
              },
            ],
            history: [
              {
                action: 'Request Created',
                user: req.user._id,
                remarks: remarks || 'Request Created',
              },
            ],
          });
        }
      }
    }

    // Notify appropriate approver (and optional Management approver when at Management stage):
    // If TL requester / bypassed -> notify Management Approver (+ Optional User)
    // Else -> notify Team Lead
    if (initialStatus === 'tl_approved' && finalMgtId) {
      try {
        await createNotification(
          companyId, finalMgtId,
          'request_created',
          'Material Request Pending Management Approval',
          `Material request ${transaction.transactionId} from ${userName} requires Management Authorization.`,
          transaction.transactionId
        );
        if (finalOptMgtId && String(finalOptMgtId) !== String(finalMgtId)) {
          await createNotification(
            companyId, finalOptMgtId,
            'request_created',
            'Material Request Pending Management Approval (Optional)',
            `Material request ${transaction.transactionId} from ${userName} is open for Management approval (either you or primary MG can approve).`,
            transaction.transactionId
          );
        }
      } catch (notifErr) {
        console.warn('Management notification notice:', notifErr.message);
      }
    } else if (finalTLId && initialStatus === 'submitted') {
      await createNotification(
        companyId, finalTLId,
        'request_created',
        'New Material Request',
        `New request ${transaction.transactionId} created by ${userName}`,
        transaction.transactionId
      );
    } else if (finalMgtId) {
      await createNotification(
        companyId, finalMgtId,
        'request_created',
        'New Material Request',
        `New request ${transaction.transactionId} created by ${userName}`,
        transaction.transactionId
      );
      if (finalOptMgtId && String(finalOptMgtId) !== String(finalMgtId)) {
        await createNotification(
          companyId, finalOptMgtId,
          'request_created',
          'New Material Request (Optional Approver)',
          `New request ${transaction.transactionId} created by ${userName} (either you or primary MG can approve).`,
          transaction.transactionId
        ).catch(() => {});
      }
    }

    // Audit log
    await AuditLog.create({
      companyId,
      action: 'CREATE',
      entity: 'Transaction',
      entityId: transaction.transactionId,
      user: req.user._id,
      userName: userName,
      description: `Created transaction ${transaction.transactionId} with ${totalItems} items`,
    });

    await transaction.populate([
      { path: 'requester', select: 'name fullName employeeId email role department' },
      { path: 'department', select: 'name' },
      { path: 'teamLead', select: 'name fullName employeeId' },
      { path: 'managementApprover', select: 'name fullName employeeId' },
      { path: 'optionalManagementApprover', select: 'name fullName employeeId' },
    ]);

    res.status(201).json({ message: 'Transaction created successfully.', transaction });
  } catch (error) {
    console.error('Create transaction error:', error);
    res.status(500).json({ message: 'Server error creating transaction.' });
  }
};

/**
 * Get all transactions (role-filtered)
 */
exports.getTransactions = async (req, res) => {
  try {
    const statusQuery = req.query.status || req.query.tab;
    const search = req.query.search;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 1000;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyFilter = companyId
      ? { $or: [{ companyId }, { company: companyId }, { companyId: null }] }
      : {};
    const filter = { ...companyFilter };

    const uRole = String(req.user.role || '').toLowerCase();
    const uAdminType = String(req.user.departmentAdminType || req.user.adminType || '').toLowerCase();
    const uRoleCode = String(req.user.roleCode || '').toUpperCase();
    const uDeptName = String(req.user.department?.name || req.user.departmentName || req.user.department || '').toLowerCase();

    // Check StoreConfiguration for store employees and store team lead
    let isStoreConfigEmployee = false;
    let isStoreConfigTL = false;
    try {
      if (companyId) {
        const StoreConfiguration = require('../../../models/StoreConfiguration');
        const sCfg = await StoreConfiguration.findOne({ companyId }).lean();
        if (sCfg) {
          if (Array.isArray(sCfg.employees)) {
            isStoreConfigEmployee = sCfg.employees.some(e => e && e.toString() === req.user._id.toString());
          }
          if (sCfg.teamLead) {
            isStoreConfigTL = sCfg.teamLead.toString() === req.user._id.toString();
          }
        }
      }
    } catch (cfgErr) {
      console.warn('StoreConfiguration lookup warning in getTransactions:', cfgErr.message);
    }

    const isStoreAdminOrTL = isStoreConfigTL ||
      ['store', 'store_admin', 'store_manager'].includes(uRole) ||
      ['STORE_ADMIN', 'TCSTR1', 'TCST7A'].includes(uRoleCode) ||
      (uRole === 'department_admin' && ['store', 'warehouse'].includes(uAdminType));
    const isStoreUser = isStoreAdminOrTL;

    const uDesig = String(req.user.designation || '').toLowerCase().trim();
    const isExecRole =
      !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(uRoleCode) && (
        /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(uRoleCode) ||
        (Number.isFinite(Number(req.user.roleLevel)) && Number(req.user.roleLevel) >= 1) ||
        uDesig === 'management'
      );

    const isCentral =
      req.user.isSuperAdmin === true ||
      req.user.scope === 'GLOBAL' ||
      ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(uRole) ||
      ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(uRoleCode) ||
      (uRole === 'admin' && !isExecRole);

    const isManagementRole = !isCentral && (
      uRole === 'management' ||
      (uRole === 'admin' && isExecRole) ||
      (uRole === 'department_admin' && uAdminType === 'management')
    );

    let userDeptId = null;
    if (req.user.department) {
      if (mongoose.Types.ObjectId.isValid(req.user.department._id)) {
        userDeptId = req.user.department._id;
      } else if (mongoose.Types.ObjectId.isValid(req.user.department)) {
        userDeptId = req.user.department;
      } else if (typeof req.user.department === 'string') {
        try {
          const Department = require('../../../models/Department');
          const dDoc = await Department.findOne({
            ...companyFilter,
            $or: [
              { name: new RegExp('^' + req.user.department + '$', 'i') },
              { prefix: req.user.department.toUpperCase() }
            ]
          }).lean();
          if (dDoc) {
            userDeptId = dDoc._id;
          }
        } catch (deptErr) {
          console.warn('Department ObjectId resolution warning:', deptErr.message);
        }
      }
    }

    // Dynamic Assignment-based & Role filtering
    if (!isCentral) {
      if (isStoreAdminOrTL) {
        const storeVisibleStatuses = [
          'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist',
          'ready_for_return_checklist', 'store_accepted', 'handler_assigned',
          'dispatched', 'active', 'partially_returned', 'closed', 'completed'
        ];
        const storePostMgtStatuses = [...storeVisibleStatuses, 'rejected', 'cancelled'];
        filter.$or = [
          { requester: req.user._id },
          { teamLead: req.user._id },
          { handler: req.user._id },
          { handlerHistory: req.user._id },
          { 'pendingHandlerTransfer.toHandler': req.user._id, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': req.user._id },
          { store: req.user._id, status: { $in: storePostMgtStatuses } },
          { assignedStoreUser: req.user._id, status: { $in: storePostMgtStatuses } },
          { assignedStoreUser: String(req.user._id), status: { $in: storePostMgtStatuses } },
          { assignedTo: req.user._id, status: { $in: storePostMgtStatuses } },
          { assignedTo: String(req.user._id), status: { $in: storePostMgtStatuses } },
          { status: { $in: storeVisibleStatuses } },
        ];
      } else if (isManagementRole) {
        filter.$or = [
          { requester: req.user._id },
          { receiver: req.user._id },
          { teamLead: req.user._id },
          { managementApprover: req.user._id },
          { optionalManagementApprover: req.user._id, status: { $in: ['tl_approved', 'submitted'] } },
          { 'approvalChain.user': req.user._id },
          { status: 'tl_approved', managementApprover: null },
          { handler: req.user._id },
          { handlerHistory: req.user._id },
          { 'pendingHandlerTransfer.toHandler': req.user._id, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': req.user._id },
        ];
      } else if (uRole === 'team_lead') {
        filter.$or = [
          { requester: req.user._id },
          { receiver: req.user._id },
          { handler: req.user._id },
          { handlerHistory: req.user._id },
          { assignedStoreUser: req.user._id },
          { assignedStoreUser: String(req.user._id) },
          { 'pendingHandlerTransfer.toHandler': req.user._id, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': req.user._id },
          { teamLead: req.user._id },
          { managementApprover: req.user._id },
          { optionalManagementApprover: req.user._id, status: { $in: ['tl_approved', 'submitted'] } },
          { 'approvalChain.user': req.user._id },
          ...(userDeptId ? [{ status: 'submitted', teamLead: null, department: userDeptId }] : []),
        ];
      } else if (uRole === 'department_admin') {
        const storePostMgtStatuses = [
          'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist',
          'ready_for_return_checklist', 'store_accepted', 'handler_assigned',
          'dispatched', 'active', 'partially_returned', 'closed', 'completed', 'rejected', 'cancelled'
        ];
        filter.$or = [
          { store: req.user._id, status: { $in: storePostMgtStatuses } },
          { assignedStoreUser: req.user._id, status: { $in: storePostMgtStatuses } },
          { assignedStoreUser: String(req.user._id), status: { $in: storePostMgtStatuses } },
          { assignedTo: req.user._id, status: { $in: storePostMgtStatuses } },
          { assignedTo: String(req.user._id), status: { $in: storePostMgtStatuses } },
          { requester: req.user._id },
          { receiver: req.user._id },
          { managementApprover: req.user._id },
          { optionalManagementApprover: req.user._id, status: { $in: ['tl_approved', 'submitted'] } },
          { teamLead: req.user._id },
          { 'approvalChain.user': req.user._id },
          { handler: req.user._id },
          { handlerHistory: req.user._id },
          { 'pendingHandlerTransfer.toHandler': req.user._id, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': req.user._id },
          ...(uAdminType === 'store' ? [{ status: { $in: storePostMgtStatuses } }] : []),
        ];
      } else {
        const userBarcodes = await Barcode.find({
          ...companyFilter,
          $or: [
            { owner: req.user._id },
            { 'ownershipHistory.user': req.user._id }
          ]
        });
        const txnIds = userBarcodes.map(b => b.transactionId);

        // Find active return requests where the user is the return handler
        const ReturnModel = require('../models/Return');
        const activeReturns = await ReturnModel.find({
          ...companyFilter,
          returnHandler: req.user._id,
          status: { $in: ['handler_assigned', 'collected'] }
        });
        const activeReturnTxnIds = activeReturns.map(r => r.transactionId);

        // Find active barcode transfers relevant to user
        const TransferModel = require('../models/Transfer');
        const activeTransfers = await TransferModel.find({
          ...companyFilter,
          $or: [
            { toUser: req.user._id, status: { $in: ['approved', 'completed'] } },
            { toUser: req.user._id, type: 'internal', status: 'pending' },
            { fromUser: req.user._id, status: { $in: ['pending', 'approved', 'completed'] } },
            { managementApprover: req.user._id, status: 'pending' }
          ]
        });
        const transferTxnIds = activeTransfers.map(t => t.transactionId);

        // Include any StoreTasks explicitly escalated/assigned to this store employee
        let assignedStoreTaskTxnIds = [];
        try {
          const StoreTaskModel = require('../models/StoreTask');
          const myStoreTasks = await StoreTaskModel.find({
            ...companyFilter,
            assignedTo: req.user._id,
            transactionId: { $ne: null },
          }).select('transactionId').lean();
          assignedStoreTaskTxnIds = myStoreTasks.map((st) => st.transactionId).filter(Boolean);
        } catch (_) {}

        filter.$or = [
          { requester: req.user._id },
          { receiver: req.user._id },
          { sender: req.user._id },
          { createdBy: req.user._id },
          { teamLead: req.user._id },
          { managementApprover: req.user._id },
          { optionalManagementApprover: req.user._id, status: { $in: ['tl_approved', 'submitted'] } },
          { 'approvalChain.user': req.user._id },
          { assignedStoreUser: req.user._id },
          { assignedStoreUser: String(req.user._id) },
          { assignedTo: req.user._id },
          { assignedTo: String(req.user._id) },
          ...(assignedStoreTaskTxnIds.length > 0 ? [{ _id: { $in: assignedStoreTaskTxnIds } }] : []),
          { handler: req.user._id },
          { handlerHistory: req.user._id },
          { 'pendingHandlerTransfer.toHandler': req.user._id, 'pendingHandlerTransfer.status': 'pending' },
          { 'pendingHandlerTransfer.fromHandler': req.user._id },
          { transactionId: { $in: [...txnIds, ...activeReturnTxnIds, ...transferTxnIds] } },
          ...(isStoreUser ? [
            { store: req.user._id },
            { status: { $in: ['mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist'] } }
          ] : [])
        ];
      }
      if (companyId && Array.isArray(filter.$or)) {
        const roleOr = filter.$or;
        delete filter.$or;
        filter.$and = [...(filter.$and || []), companyFilter, { $or: roleOr }];
      }
    }

    if (statusQuery && statusQuery !== 'all') {
      if (statusQuery === 'in_progress') {
        filter.status = { $in: ['submitted', 'tl_approved', 'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist', 'store_accepted', 'handler_assigned', 'dispatched', 'active', 'partially_returned'] };
      } else if (statusQuery === 'pending') {
        filter.status = { $in: ['submitted', 'tl_approved', 'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist', 'store_accepted', 'handler_assigned', 'dispatched'] };
      } else if (statusQuery === 'history') {
        filter.status = { $in: ['active', 'partially_returned', 'completed', 'closed', 'approved', 'rejected', 'cancelled'] };
      } else if (statusQuery === 'completed') {
        filter.status = 'closed';
      } else {
        filter.status = statusQuery;
      }
    }

    if (search) {
      const searchCond = {
        $or: [
          { transactionId: { $regex: search, $options: 'i' } },
          { description: { $regex: search, $options: 'i' } },
        ]
      };
      if (filter.$and) {
        filter.$and.push(searchCond);
      } else {
        filter.$and = [searchCond];
      }
    }

    const allTransactions = await Transaction.find(filter)
      .populate('requester', 'name fullName employeeId employeeIdCode email role username department designation')
      .populate('department', 'name prefix')
      .populate('teamLead', 'name fullName employeeId employeeIdCode role department designation')
      .populate('handler', 'name fullName employeeId employeeIdCode role department designation')
      .populate('managementApprover', 'name fullName employeeId employeeIdCode role department designation')
      .populate('optionalManagementApprover', 'name fullName employeeId employeeIdCode role department designation')
      .populate('store', 'name fullName employeeId employeeIdCode role department designation')
      .populate('pendingHandlerTransfer.toHandler', 'name fullName employeeId employeeIdCode')
      .populate('pendingHandlerTransfer.fromHandler', 'name fullName employeeId employeeIdCode')
      .populate('timeline.user', 'name fullName employeeId employeeIdCode')
      .populate('approvalChain.user', 'name fullName employeeId employeeIdCode')
      .sort({ createdAt: -1 });

    // Auto-sync status for post-dispatch transactions: if all barcodes are merged/returned/closed, status is 'closed'
    const activePostDispatch = ['active', 'partially_returned', 'completed'];
    const postDispatchTxns = allTransactions.filter(t => activePostDispatch.includes(t.status));
    if (postDispatchTxns.length > 0) {
      const postTxnIds = postDispatchTxns.map(t => t.transactionId);
      const allTxnBarcodes = await Barcode.find({ ...companyFilter, transactionId: { $in: postTxnIds } }).select('transactionId status').lean();

      const barcodesByTxnId = {};
      allTxnBarcodes.forEach(b => {
        if (!barcodesByTxnId[b.transactionId]) barcodesByTxnId[b.transactionId] = [];
        barcodesByTxnId[b.transactionId].push(b);
      });

      const txnsToClose = [];
      postDispatchTxns.forEach(txn => {
        const tBarcodes = barcodesByTxnId[txn.transactionId] || [];
        if (tBarcodes.length > 0) {
          const hasActive = tBarcodes.some(b => IN_FLIGHT_BARCODE_STATUSES.includes((b.status || '').toLowerCase()));
          if (!hasActive) {
            txn.status = 'closed';
            txn.activeItems = 0;
            txn.chatLocked = true;
            txnsToClose.push(txn._id);
          }
        }
      });

      if (txnsToClose.length > 0) {
        Transaction.updateMany(
          { _id: { $in: txnsToClose } },
          { $set: { status: 'closed', activeItems: 0, chatLocked: true, closedAt: new Date() } }
        ).catch(err => console.warn('Could not batch update auto-closed transactions:', err.message));
      }
    }
    
    // Auto-sync status for stuck dispatch tasks (Fix for 500 errors preventing status transition)
    const preDispatchTxns = allTransactions.filter(t => ['mgt_approved', 'ready_for_dispatch', 'store_accepted'].includes(t.status));
    if (preDispatchTxns.length > 0) {
      const StoreTask = require('../models/StoreTask');
      const storeTasks = await StoreTask.find({
        transactionId: { $in: preDispatchTxns.map(t => t._id) },
        status: 'SUBMITTED_FOR_CHECK'
      }).lean();

      if (storeTasks.length > 0) {
        const submittedTxnIds = storeTasks.map(st => String(st.transactionId));
        preDispatchTxns.forEach(txn => {
          if (submittedTxnIds.includes(String(txn._id))) {
            txn.status = 'ready_for_dispatch_checklist';
          }
        });
        
        Transaction.updateMany(
          { _id: { $in: submittedTxnIds } },
          { $set: { status: 'ready_for_dispatch_checklist' } }
        ).catch(err => console.warn('Could not auto-sync stranded transactions:', err.message));
      }
    }

    let filteredTransactions = allTransactions;
    const isTopAdmin = ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(uRole) || req.user.scope === 'GLOBAL';
    if (!isTopAdmin) {
      const txnIds = filteredTransactions.map(t => t.transactionId);
      const tenantMatch = companyId ? { companyId } : {};
      const barcodesForTxns = await Barcode.find({ ...tenantMatch, transactionId: { $in: txnIds } });

      // Fetch active returns for the user to keep return handler transactions visible
      const ReturnModel = require('../models/Return');
      const activeReturnsForUser = await ReturnModel.find({
        ...tenantMatch,
        returnHandler: req.user._id,
        status: { $in: ['handler_assigned', 'collected'] }
      });
      const activeReturnTxnIds = new Set(activeReturnsForUser.map(r => r.transactionId));

      // Fetch completed, pending, or approved barcode transfers for the user (recipient or sender)
      const TransferModel = require('../models/Transfer');
      const transfersForUser = await TransferModel.find({
        ...tenantMatch,
        $or: [
          { toUser: req.user._id },
          { fromUser: req.user._id }
        ],
        status: { $in: ['pending', 'approved', 'completed'] }
      });
      const userTransferTxnIds = new Set(transfersForUser.map(t => t.transactionId));

      // Build a set of transaction IDs where user owns or owned a barcode
      const userBarcodeTxnIds = new Set(
        barcodesForTxns
          .filter(b =>
            (b.owner?._id || b.owner)?.toString() === req.user._id.toString() ||
            b.ownershipHistory?.some(h => h.user?.toString() === req.user._id.toString())
          )
          .map(b => b.transactionId)
      );

      const uId = req.user._id.toString();

      filteredTransactions = filteredTransactions.filter(txn => {
        const reqId = (txn.requester?._id || txn.requester || txn.sender?._id || txn.sender || txn.createdBy?._id || txn.createdBy)?.toString();
        const isRequester = reqId === uId;
        const isReceiver = (txn.receiver?._id || txn.receiver)?.toString() === uId;

        // 1. Requester ALWAYS sees each and every transaction
        if (isRequester) {
          return true;
        }

        // 2. Targeted transferee / barcode holder / handler
        if (userTransferTxnIds.has(txn.transactionId)) return true;
        if (activeReturnTxnIds.has(txn.transactionId)) return true;
        if (userBarcodeTxnIds.has(txn.transactionId)) return true;

        const tlId = (txn.teamLead?._id || txn.teamLead)?.toString();
        const mgtId = (txn.managementApprover?._id || txn.managementApprover)?.toString();
        const storeId = (txn.store?._id || txn.store)?.toString();
        const assignedStoreUserId = (txn.assignedStoreUser?._id || txn.assignedStoreUser)?.toString();
        const assignedToId = (txn.assignedTo?._id || txn.assignedTo)?.toString();
        const handlerId = (txn.handler?._id || txn.handler)?.toString();
        const toHandlerId = (txn.pendingHandlerTransfer?.toHandler?._id || txn.pendingHandlerTransfer?.toHandler)?.toString();

        const isAssignedTL = tlId === uId;
        const optMgtId = String(txn.optionalManagementApprover?._id || txn.optionalManagementApprover || '');
        const isAssignedMgt = mgtId === uId;
        const isAssignedOptMgt = Boolean(optMgtId && optMgtId === uId);
        const hasApprovedByMe = Array.isArray(txn.approvalChain) && txn.approvalChain.some(
          a => a.action === 'approved' && String(a.user?._id || a.user || '') === uId
        );
        const hasActedByMe = Array.isArray(txn.approvalChain) && txn.approvalChain.some(
          a => String(a.user?._id || a.user || '') === uId
        );
        const isAssignedStore = storeId === uId || assignedStoreUserId === uId || assignedToId === uId || isStoreConfigEmployee;
        const isAssignedHandler = handlerId === uId;
        const isPendingToHandler = toHandlerId === uId;
        const isPastHandler =
          (Array.isArray(txn.handlerHistory) && txn.handlerHistory.some((h) => String(h?._id || h || '') === uId)) ||
          String(txn.pendingHandlerTransfer?.fromHandler?._id || txn.pendingHandlerTransfer?.fromHandler || '') === uId;

        const txnDeptId = String(txn.department?._id || txn.department || '');
        const isSameDeptTL = uRole === 'team_lead' && Boolean(userDeptId) && Boolean(txnDeptId) && txnDeptId === String(userDeptId);
        const isTLRole = isAssignedTL || isSameDeptTL;
        const isMgtUser = uRole === 'management' || (uRole === 'department_admin' && (uAdminType === 'management' || !uAdminType));
        const hasAssignedMgt = Boolean(mgtId);
        const isMgtRole = hasAssignedMgt ? isAssignedMgt : (isMgtUser || isAssignedMgt);
        const isStoreRole =
          ['store', 'store_admin', 'store_manager', 'tcstr1'].includes(uRole) ||
          ['STORE_ADMIN', 'TCSTR1', 'TCST7A'].includes(uRoleCode) ||
          (uRole === 'department_admin' && uAdminType === 'store') ||
          isAssignedStore ||
          isStoreConfigTL;

        const status = (txn.status || '').toLowerCase();

        // 3. Rejection Scenarios
        if (status === 'rejected' || status === 'cancelled') {
          const hasTLApproval = Array.isArray(txn.approvalChain) && txn.approvalChain.some(
            a => a.role === 'team_lead' && a.action === 'approved'
          );
          const hasMgtApproval = Array.isArray(txn.approvalChain) && txn.approvalChain.some(
            a => (a.role === 'management' || a.role === 'department_admin') && a.action === 'approved'
          );
          const isDeliveryRejection = txn.rejectedDeliveryStatus === 'rejected_by_requester' ||
            (Array.isArray(txn.timeline) && txn.timeline.some(t => (t.action || '').includes('Rejected') && (t.description || '').toLowerCase().includes('delivery')));

          // Case 3A: Rejected at Delivery / Receipt Stage (Store sent to requester and then rejected)
          // Show all participants in this process (Requester, TL, Management, Store, Handler)
          if (isDeliveryRejection || hasMgtApproval) {
            return isTLRole || isMgtRole || isStoreRole || isAssignedHandler || isPendingToHandler || isPastHandler || hasActedByMe;
          }

          // Case 3B: Rejected by Management (TL approved, Management rejected)
          // Show Management, TL, Requester, and Optional MG if they acted (Hide from Store, Handlers)
          if (hasTLApproval) {
            return isTLRole || isMgtRole || hasActedByMe;
          }

          // Case 3C: Rejected by Team Leader (rejected at submitted stage)
          // Show ONLY Team Leader and Requester (plus Optional MG if TL-bypassed & they acted)
          return isTLRole || hasActedByMe;
        }

        // 4. Sequential Lifecycle Progression
        if (status === 'submitted') {
          // If TL approval is bypassed (no team lead assigned, or requester is TL/manager),
          // it is pending Management approval, so Management (+ Optional MG) should see it!
          const isTLBypassed = !txn.teamLead || (typeof txn.teamLead === 'object' && !txn.teamLead?._id);
          if (isTLBypassed) {
            return isMgtRole || isAssignedOptMgt;
          }
          // Visible ONLY to Requester and TL
          return isTLRole;
        }

        if (status === 'tl_approved') {
          // Visible to Requester, TL, Management, and Optional Management Approver
          return isTLRole || isMgtRole || isAssignedOptMgt;
        }

        if (['mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(status)) {
          // Store fulfillment stage: Visible to Requester, TL, Store, and the particular MG/TL who approved it (for History)
          return isTLRole || isStoreRole || isAssignedMgt || hasApprovedByMe;
        }

        if (['store_accepted', 'handler_assigned', 'dispatched'].includes(status)) {
          // Store dispatch / transit stage: Visible to Requester, designated Receiver (once dispatched), TL, Store, Handlers, and approving MG/TL
          return (isReceiver && status === 'dispatched') || isTLRole || isStoreRole || isAssignedHandler || isPendingToHandler || isPastHandler || isAssignedMgt || hasApprovedByMe;
        }

        if (['active', 'partially_returned', 'closed', 'completed'].includes(status)) {
          // Visible to all participants
          return isReceiver || isTLRole || isMgtRole || isStoreRole || isAssignedHandler || isPendingToHandler || isPastHandler || hasApprovedByMe;
        }

        return false;
      });
    }

    const totalFiltered = filteredTransactions.length;
    const paginatedTransactions = filteredTransactions.slice((page - 1) * limit, page * limit);

    res.json({
      data: paginatedTransactions, // Added for frontend compatibility
      transactions: paginatedTransactions,
      pagination: {
        total: totalFiltered,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(totalFiltered / limit),
      },
    });
  } catch (error) {
    console.error('Get transactions error:', error);
    res.status(500).json({ message: 'Server error fetching transactions.' });
  }
};

/**
 * Get single transaction detail
 */
exports.getTransaction = async (req, res) => {
  try {
    const { id } = req.params;
    const companyId = req.tenant?.companyId || req.user?.companyId || (typeof req.user?.company === 'object' ? req.user?.company?._id : req.user?.company) || null;

    let transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId))
      .populate('requester', 'name fullName employeeId email role department designation')
      .populate('teamLead', 'name fullName employeeId email')
      .populate('handler', 'name fullName employeeId email')
      .populate('managementApprover', 'name fullName employeeId email')
      .populate('store', 'name fullName employeeId email')
      .populate('approvalChain.user', 'name fullName employeeId role')
      .populate('timeline.user', 'name fullName employeeId')
      .populate('chatMembers', 'name fullName employeeId profilePhoto')
      .populate('materials.barcodes.owner', 'name fullName employeeId')
      .populate('pendingHandlerTransfer.toHandler', 'name fullName employeeId email')
      .populate('pendingHandlerTransfer.fromHandler', 'name fullName employeeId email')
      .populate('pendingHandlerTransfer.requestedBy', 'name fullName employeeId');

    // Fallback: If id is an ObjectId or string of a Return or Barcode, resolve the associated Transaction
    if (!transaction && id) {
      try {
        const ReturnModel = require('../models/Return');
        const tenantScope = companyId ? { companyId } : {};
        let retDoc = null;
        if (mongoose.Types.ObjectId.isValid(id)) {
          retDoc = await ReturnModel.findOne({ _id: id, ...tenantScope });
        }
        if (!retDoc) {
          retDoc = await ReturnModel.findOne({
            ...tenantScope,
            $or: [
              { transactionId: id },
              { bulkReturnId: id },
              { barcode: id }
            ]
          });
        }
        if (!retDoc) {
          const bcDoc = await Barcode.findOne({ barcode: id, ...tenantScope });
          if (bcDoc && bcDoc.transactionId) {
            retDoc = { transactionId: bcDoc.transactionId };
          }
        }
        if (retDoc && retDoc.transactionId) {
          transaction = await Transaction.findOne(getQueryByIdOrTxnId(retDoc.transactionId, companyId))
            .populate('requester', 'name fullName employeeId email role department designation')
            .populate('teamLead', 'name fullName employeeId email')
            .populate('handler', 'name fullName employeeId email')
            .populate('managementApprover', 'name fullName employeeId email')
            .populate('store', 'name fullName employeeId email')
            .populate('approvalChain.user', 'name fullName employeeId role')
            .populate('timeline.user', 'name fullName employeeId')
            .populate('chatMembers', 'name fullName employeeId profilePhoto')
            .populate('materials.barcodes.owner', 'name fullName employeeId')
            .populate('pendingHandlerTransfer.toHandler', 'name fullName employeeId email')
            .populate('pendingHandlerTransfer.fromHandler', 'name fullName employeeId email')
            .populate('pendingHandlerTransfer.requestedBy', 'name fullName employeeId');
        }
      } catch (retLookupErr) {
        // ignore lookup error
      }
    }

    // Fallback: Synthesize transaction if only Return record exists without parent Transaction
    if (!transaction && id) {
      try {
        const ReturnModel = require('../models/Return');
        const tenantScope = companyId ? { companyId } : {};
        let retDoc = null;
        if (mongoose.Types.ObjectId.isValid(id)) {
          retDoc = await ReturnModel.findOne({ _id: id, ...tenantScope }).populate('fromUser', 'name fullName employeeId email');
        }
        if (!retDoc) {
          retDoc = await ReturnModel.findOne({
            ...tenantScope,
            $or: [
              { transactionId: id },
              { bulkReturnId: id },
              { barcode: id }
            ]
          }).populate('fromUser', 'name fullName employeeId email');
        }

        if (retDoc) {
          const retBarcode = await Barcode.findOne({ barcode: retDoc.barcode, ...tenantScope }).populate('owner', 'name fullName employeeId').lean();
          const syntheticTxn = {
            _id: retDoc._id,
            transactionId: retDoc.transactionId || id,
            status: retDoc.status === 'completed' ? 'closed' : 'ready_for_dispatch',
            requester: retDoc.fromUser || retBarcode?.owner || { fullName: 'Return User' },
            materials: [
              {
                name: retBarcode?.materialName || 'Returned Material',
                quantity: 1,
                barcodes: [retDoc.barcode],
                returnId: retDoc._id
              }
            ],
            materialsCount: 1,
            department: retBarcode?.ownerDepartment || null,
            jobCardPhoto: retBarcode?.jobCardPhoto || '',
            jobCardPhotos: retBarcode?.jobCardPhotos || [],
            previousJobCardPhoto: retBarcode?.previousJobCardPhoto || '',
            previousJobCardPhotos: retBarcode?.previousJobCardPhotos || [],
            warrantyFormPhoto: retBarcode?.warrantyFormPhoto || '',
            warrantyFormPhotos: retBarcode?.warrantyFormPhotos || [],
            photos: retDoc.photos || retBarcode?.photos || [],
            documents: retDoc.documents || retBarcode?.documents || [],
          };
          return res.json({
            data: syntheticTxn,
            transaction: syntheticTxn,
            barcodes: retBarcode ? [retBarcode] : [],
            returns: [retDoc],
            receipts: []
          });
        }
      } catch (synthErr) {
        console.warn('Synthetic transaction fallback error:', synthErr);
      }
    }

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    if (transaction.status === 'rejected' && req.user.role !== 'super_admin') {
      const userIdStr = req.user._id.toString();
      const isRequester = (transaction.requester?._id || transaction.requester)?.toString() === userIdStr;
      const isTeamLead = (transaction.teamLead?._id || transaction.teamLead)?.toString() === userIdStr;
      const isManagement = (transaction.managementApprover?._id || transaction.managementApprover)?.toString() === userIdStr;
      const isStoreAdmin = req.user.role === 'department_admin' && (req.user.departmentAdminType === 'store' || req.user.department?.name?.toLowerCase()?.includes('store'));
      const isAssignedStore = (transaction.store?._id || transaction.store)?.toString() === userIdStr;
      const isAssignedHandler = (transaction.handler?._id || transaction.handler)?.toString() === userIdStr;
      const isPendingTransferHandler = transaction.pendingHandlerTransfer?.toHandler &&
        (transaction.pendingHandlerTransfer.toHandler._id || transaction.pendingHandlerTransfer.toHandler)?.toString() === userIdStr;

      if (!isRequester && !isTeamLead && !isManagement && !isStoreAdmin && !isAssignedStore && !isAssignedHandler && !isPendingTransferHandler) {
        return res.status(403).json({ message: 'Access denied. You do not have permission to view this rejected transaction.' });
      }
    }

    // Parallelize barcode, return, and receipt queries for maximum speed
    const ReturnModel = require('../models/Return');
    const InternalReceipt = require('../models/InternalReceipt');
    const ExternalReceipt = require('../models/ExternalReceipt');
    const TransferModel = require('../models/Transfer');
    const Department = require('../../../models/Department');

    const companyMatch = companyId
      ? { $or: [{ companyId }, { company: companyId }, { companyId: null }] }
      : null;
    const bcMatch = {
      $or: [
        ...(transaction.transactionId ? [{ transactionId: transaction.transactionId }] : []),
        { transaction: transaction._id },
      ],
    };
    const bcQuery = companyMatch ? { $and: [companyMatch, bcMatch] } : bcMatch;
    const retQuery = companyMatch
      ? { $and: [companyMatch, { transactionId: transaction.transactionId }] }
      : { transactionId: transaction.transactionId };

    const [barcodesRaw, returnsRaw, internalReceiptsRaw, allDepts] = await Promise.all([
      Barcode.find(bcQuery)
        .populate('owner', 'name fullName employeeId employeeIdCode department')
        .populate('history.user', 'name fullName employeeId employeeIdCode')
        .populate('closeRequest.managementApprover', 'name fullName employeeId employeeIdCode')
        .populate('closeRequest.requester', 'name fullName employeeId employeeIdCode')
        .lean(),
      ReturnModel.find(retQuery)
        .populate('fromUser', 'name fullName employeeId employeeIdCode')
        .populate('returnHandler', 'name fullName employeeId employeeIdCode')
        .lean(),
      InternalReceipt.find({ transaction: transaction._id })
        .populate('receiver', 'name fullName employeeId employeeIdCode')
        .lean(),
      Department.find(companyId ? { companyId } : {}).lean()
    ]);

    const hydrateLeanUser = (u) => {
      if (!u || typeof u !== 'object') return u;
      return {
        ...u,
        fullName: u.fullName || u.name || '',
        name: u.name || u.fullName || '',
        employeeId: u.employeeId || u.employeeIdCode || '',
      };
    };

    const returns = (returnsRaw || []).map(r => ({
      ...r,
      fromUser: hydrateLeanUser(r.fromUser),
      returnHandler: hydrateLeanUser(r.returnHandler),
    }));
    const internalReceipts = (internalReceiptsRaw || []).map(ir => ({
      ...ir,
      receiver: hydrateLeanUser(ir.receiver),
    }));

    // Stage-aware access control for single transaction fetch
    const viewRole = String(req.user.role || '').toLowerCase();
    const viewAdminType = String(req.user.departmentAdminType || req.user.adminType || '').toLowerCase();
    const isTopAdminView = ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(viewRole) ||
      req.user.scope === 'GLOBAL';
    if (!isTopAdminView) {
      const userIdStr = req.user._id.toString();
      const txnStatus = String(transaction.status || '').toLowerCase();
      const isTLBypassedView = !transaction.teamLead || (typeof transaction.teamLead === 'object' && !transaction.teamLead?._id);
      const isStoreView = await isUserAuthorizedForStore(req.user, companyId, transaction);
      const isMgtUserView = viewRole === 'management' || (viewRole === 'department_admin' && ['management', ''].includes(viewAdminType));
      const isAccUserView = viewRole === 'accounts' || (viewRole === 'department_admin' && viewAdminType === 'accounts');
      const assignedMgtIdStr = (transaction.managementApprover?._id || transaction.managementApprover)?.toString() || '';
      const isAssignedMgtView = Boolean(assignedMgtIdStr && assignedMgtIdStr === userIdStr);
      const isAuthorizedMgtForTxn = assignedMgtIdStr ? isAssignedMgtView : isMgtUserView;

      const storeAllowedStatuses = [
        'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist',
        'ready_for_return_checklist', 'store_accepted', 'handler_assigned',
        'dispatched', 'active', 'partially_returned', 'closed', 'completed'
      ];
      const hasMgtApprovalChain = Array.isArray(transaction.approvalChain) && transaction.approvalChain.some(
        a => (a.role === 'management' || a.role === 'department_admin') && a.action === 'approved'
      );
      const hasTLApprovalChain = Array.isArray(transaction.approvalChain) && transaction.approvalChain.some(
        a => a.role === 'team_lead' && a.action === 'approved'
      );
      const isDeliveryRej = Boolean(transaction.requesterRejected || transaction.rejectedDeliveryStatus);

      const canStoreViewAtStage = isStoreView && (
        storeAllowedStatuses.includes(txnStatus) ||
        (['rejected', 'cancelled'].includes(txnStatus) && (hasMgtApprovalChain || isDeliveryRej))
      );
      const canMgtViewAtStage = isAuthorizedMgtForTxn && (
        txnStatus === 'tl_approved' ||
        (txnStatus === 'submitted' && isTLBypassedView) ||
        ['active', 'partially_returned', 'closed', 'completed'].includes(txnStatus) ||
        (['rejected', 'cancelled'].includes(txnStatus) && (hasTLApprovalChain || isTLBypassedView || hasMgtApprovalChain || isDeliveryRej))
      );
      const canAccViewAtStage = isAccUserView && ['active', 'partially_returned', 'closed', 'completed'].includes(txnStatus);

      const isParticipant =
        canStoreViewAtStage ||
        canMgtViewAtStage ||
        canAccViewAtStage ||
        (transaction.requester?._id || transaction.requester)?.toString() === userIdStr ||
        (transaction.receiver?._id || transaction.receiver)?.toString() === userIdStr ||
        (transaction.teamLead?._id || transaction.teamLead)?.toString() === userIdStr ||
        (transaction.handler?._id || transaction.handler)?.toString() === userIdStr ||
        (transaction.pendingHandlerTransfer?.toHandler?._id || transaction.pendingHandlerTransfer?.toHandler)?.toString() === userIdStr ||
        (transaction.pendingHandlerTransfer?.fromHandler?._id || transaction.pendingHandlerTransfer?.fromHandler)?.toString() === userIdStr ||
        (viewRole === 'team_lead' && transaction.department && req.user.department &&
          String(transaction.department?._id || transaction.department) === String(req.user.department?._id || req.user.department)) ||
        barcodesRaw.some(b =>
          (b.owner?._id || b.owner)?.toString() === userIdStr ||
          b.ownershipHistory?.some(h => h.user?.toString() === userIdStr)
        ) ||
        returns.some(r => (r.returnHandler?._id || r.returnHandler)?.toString() === userIdStr);

      if (!isParticipant) {
        const hasTransferLink = await TransferModel.exists({
          ...(companyId ? { companyId } : {}),
          transactionId: transaction.transactionId,
          $or: [{ toUser: req.user._id }, { fromUser: req.user._id }, { managementApprover: req.user._id }]
        });
        if (!hasTransferLink) {
          return res.status(403).json({ message: 'Access denied. You do not have permission to view this transaction.' });
        }
      }
    }

    const deptMap = new Map(allDepts.map(d => [d._id.toString(), d.name]));

    let barcodes = barcodesRaw.map(b => {
      const bObj = {
        ...b,
        owner: hydrateLeanUser(b.owner),
        history: Array.isArray(b.history)
          ? b.history.map(h => ({ ...h, user: hydrateLeanUser(h.user) }))
          : b.history,
        closeRequest: b.closeRequest
          ? {
              ...b.closeRequest,
              managementApprover: hydrateLeanUser(b.closeRequest.managementApprover),
              requester: hydrateLeanUser(b.closeRequest.requester),
            }
          : b.closeRequest,
      };
      if (bObj.ownerDepartment) {
        const dVal = typeof bObj.ownerDepartment === 'object' ? (bObj.ownerDepartment.name || bObj.ownerDepartment._id) : String(bObj.ownerDepartment);
        bObj.ownerDepartment = { name: deptMap.get(String(dVal)) || String(dVal) };
      }
      return bObj;
    });

    // Restrict uploaded conversion invoice number & PDF/image files to Super Admin, Company Admin, Store TL/Admin, and Accounts Admin
    let canViewInvoice = false;
    {
      const ivRole = String(req.user?.role || '').toLowerCase().trim();
      const ivRoleNorm = ivRole.replace(/[-_ ]/g, '');
      const ivRoleCode = String(req.user?.roleCode || '').toUpperCase().trim().replace(/[-\s]/g, '_');
      const ivAdminType = String(req.user?.departmentAdminType || req.user?.adminType || '').toLowerCase().trim();
      const ivDesig = String(req.user?.designation || '').toLowerCase().trim();
      const ivIsExec =
        !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(ivRoleCode) && (
          /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(ivRoleCode) ||
          (Number.isFinite(Number(req.user?.roleLevel)) && Number(req.user?.roleLevel) >= 1) ||
          ivDesig === 'management'
        );
      const isSuperOrCompanySide =
        req.user?.isSuperAdmin === true ||
        req.user?.scope === 'GLOBAL' ||
        ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(ivRole) ||
        ['superadmin', 'companyadmin'].includes(ivRoleNorm) ||
        ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(ivRoleCode) ||
        (ivRole === 'admin' && !ivIsExec);
      const isStoreSide =
        ['store', 'store_admin', 'store_manager', 'store_team_lead', 'tcstr1'].includes(ivRole) ||
        ['storeadmin', 'storemanager', 'storeteamlead'].includes(ivRoleNorm) ||
        ['STORE_ADMIN', 'TCSTR1', 'TCST7A'].includes(ivRoleCode) ||
        (ivRole === 'department_admin' && ['store', 'warehouse'].includes(ivAdminType));
      const isAccountsSide =
        ['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(ivRole) ||
        ['accountadmin', 'accountsadmin'].includes(ivRoleNorm) ||
        ['ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(ivRoleCode) ||
        (ivRole === 'department_admin' && ['accounts', 'account', 'finance'].includes(ivAdminType));
      canViewInvoice = isSuperOrCompanySide || isStoreSide || isAccountsSide;
      if (!canViewInvoice && companyId) {
        try {
          const StoreConfiguration = require('../../../models/StoreConfiguration');
          const sc = await StoreConfiguration.findOne({ companyId }).select('teamLead').lean();
          if (sc?.teamLead && String(sc.teamLead) === String(req.user._id)) {
            canViewInvoice = true;
          }
        } catch (_) { }
      }
    }
    if (!canViewInvoice) {
      barcodes = barcodes.map((bObj) => {
        const cleaned = { ...bObj };
        if (cleaned.closeRequest && typeof cleaned.closeRequest === 'object') {
          const cr = { ...cleaned.closeRequest };
          delete cr.invoiceNumber;
          delete cr.invoiceUrl;
          delete cr.invoiceFiles;
          cleaned.closeRequest = cr;
        }
        if (Array.isArray(cleaned.documents)) {
          cleaned.documents = cleaned.documents.filter((d) => String(d?.type || '').toLowerCase().trim() !== 'invoice');
        }
        if (Array.isArray(cleaned.history)) {
          cleaned.history = cleaned.history.map((h) => (
            h && typeof h.remarks === 'string' && /with Invoice #/i.test(h.remarks)
              ? { ...h, remarks: h.remarks.replace(/\s*with Invoice #[^.]*/gi, '') }
              : h
          ));
        }
        return cleaned;
      });
    }

    // Calculate chatLocked dynamically for the current user
    let dynamicChatLocked = transaction.chatLocked;
    const isTeamLead = (transaction.teamLead?._id || transaction.teamLead)?.toString() === req.user._id.toString();
    if (req.user.role === 'employee' && !isTeamLead) {
      const activePostDispatch = ['dispatched', 'active', 'partially_returned', 'closed', 'completed'];
      if (activePostDispatch.includes(transaction.status)) {
        const hasActiveMaterial = barcodes.some(b =>
          (b.owner?._id || b.owner)?.toString() === req.user._id.toString() ||
          b.ownershipHistory?.some(h => h.user?.toString() === req.user._id.toString())
        );

        const hasTransfer = await TransferModel.exists({
          transactionId: transaction.transactionId,
          $or: [
            { toUser: req.user._id },
            { fromUser: req.user._id }
          ]
        });

        const hasActiveReturnAssignment = returns.some(r =>
          (r.returnHandler?._id || r.returnHandler)?.toString() === req.user._id.toString() &&
          r.status !== 'completed'
        );

        const isPendingDispatchHandler = (transaction.handler?._id || transaction.handler)?.toString() === req.user._id.toString() &&
          ['store_accepted', 'handler_assigned'].includes(transaction.status);

        if (!hasActiveMaterial && !hasTransfer && !hasActiveReturnAssignment && !isPendingDispatchHandler) {
          dynamicChatLocked = true;
        }
      }
    }

    const externalReceiptsRaw = await ExternalReceipt.find({ 'materials.barcode': { $in: barcodes.map(b => b.barcode) } })
      .populate('receiver', 'name fullName employeeId employeeIdCode')
      .lean();
    const externalReceipts = (externalReceiptsRaw || []).map(er => ({
      ...er,
      receiver: hydrateLeanUser(er.receiver),
    }));
    const receipts = [...internalReceipts, ...externalReceipts];

    const transactionObj = transaction.toObject();
    if (transactionObj.department) {
      const dVal = typeof transactionObj.department === 'object' ? (transactionObj.department.name || transactionObj.department._id) : String(transactionObj.department);
      transactionObj.department = { name: deptMap.get(String(dVal)) || String(dVal) };
    }

    // Auto-sync status: If all barcodes of this transaction are merged, returned, or closed:
    const activePostDispatchCheck = ['active', 'partially_returned', 'completed'];
    if (activePostDispatchCheck.includes((transactionObj.status || '').toLowerCase()) && barcodes.length > 0) {
      const hasActiveBc = barcodes.some(b => IN_FLIGHT_BARCODE_STATUSES.includes((b.status || '').toLowerCase()));
      if (!hasActiveBc) {
        transactionObj.status = 'closed';
        transactionObj.activeItems = 0;
        dynamicChatLocked = true;
        Transaction.updateOne(
          { _id: transaction._id },
          { $set: { status: 'closed', activeItems: 0, chatLocked: true, closedAt: transaction.closedAt || new Date() } }
        ).catch(err => console.warn('Could not persist auto-closed status:', err.message));
      }
    }

    // Auto-normalize any split materials that contain "+" into separate clean material entries
    if (Array.isArray(transactionObj.materials)) {
      const normalizedMaterials = [];
      transactionObj.materials.forEach((m) => {
        if (m.name && m.name.includes('+')) {
          const parts = m.name.split('+').map((s) => s.trim()).filter(Boolean);
          parts.forEach((partName, pIdx) => {
            const partBarcodes = Array.isArray(m.barcodes) && m.barcodes.length > pIdx ? [m.barcodes[pIdx]] : (m.barcodes || []);
            normalizedMaterials.push({
              ...m,
              name: partName,
              quantity: 1,
              barcodes: partBarcodes,
            });
          });
        } else {
          normalizedMaterials.push(m);
        }
      });
      transactionObj.materials = normalizedMaterials;
    }

    // Overlay live Barcode status & owner onto embedded transactionObj.materials[].barcodes
    if (Array.isArray(transactionObj.materials) && barcodes.length > 0) {
      const liveBcMap = new Map(
        barcodes.map((b) => [String(b.barcode || '').trim().toUpperCase(), b])
      );
      transactionObj.materials = transactionObj.materials.map((m) => {
        if (!Array.isArray(m.barcodes)) return m;
        return {
          ...m,
          barcodes: m.barcodes.map((bEntry) => {
            const bCode = typeof bEntry === 'string' ? bEntry : bEntry?.barcode;
            const live = bCode ? liveBcMap.get(String(bCode).trim().toUpperCase()) : null;
            if (!live) return bEntry;
            return typeof bEntry === 'object'
              ? {
                  ...bEntry,
                  status: live.status,
                  owner: live.owner || bEntry.owner,
                  customerName: bEntry.customerName || live.customerName || '',
                  printerInfo: (bEntry.printerInfo && (bEntry.printerInfo.printerType || bEntry.printerInfo.serialNumber || bEntry.printerInfo.barcode))
                    ? bEntry.printerInfo
                    : (live.printerInfo || bEntry.printerInfo),
                }
              : {
                  barcode: bCode,
                  status: live.status,
                  owner: live.owner,
                  customerName: live.customerName || '',
                  printerInfo: live.printerInfo || { printerType: '', serialNumber: '', barcode: '' },
                };
          }),
        };
      });
    }

    transactionObj.chatLocked = dynamicChatLocked;

    const { getPendingVouchersForRecord } = require('../services/tallyVoucherQueue.service');
    const pendingTallyVouchers = await getPendingVouchersForRecord({
      companyId,
      transactionObjectId: transaction._id,
      transactionIdStr: transaction.transactionId,
      barcodeList: barcodes.map((b) => b.barcode).filter(Boolean),
      sourceIds: (returns || []).map((r) => r._id).filter(Boolean),
    });
    transactionObj.pendingTallyVouchers = pendingTallyVouchers;

    res.json({
      data: transactionObj,
      transaction: transactionObj,
      barcodes,
      returns,
      receipts,
      pendingTallyVouchers
    });
  } catch (error) {
    console.error('Get transaction error:', error);
    res.status(500).json({ message: 'Server error fetching transaction.' });
  }
};

/**
 * Approve transaction (Team Lead / Management)
 */
exports.approveTransaction = async (req, res) => {
  try {
    const { id } = req.params;
    const { remarks } = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || (typeof req.user?.company === 'object' ? req.user?.company?._id : req.user?.company) || null;

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId))
      .populate('requester', 'fullName employeeId role department');

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    const userIdStr = String(req.user._id);
    const requesterIdStr = String(transaction.requester?._id || transaction.requester || '');
    const uRole = String(req.user.role || '').toLowerCase();
    const isSuperAdmin = ['super_admin', 'superadmin'].includes(uRole) || req.user.scope === 'GLOBAL';
    const isAdmin = isSuperAdmin || ['company_admin', 'admin'].includes(uRole);

    // Block self-approval (unless super_admin)
    if (requesterIdStr && requesterIdStr === userIdStr && !isSuperAdmin) {
      return res.status(403).json({ message: 'You cannot approve your own material request.' });
    }

    const previousStatus = transaction.status;
    if (!['submitted', 'tl_approved', 'mgt_approved'].includes(previousStatus)) {
      return res.status(400).json({ message: `Transaction cannot be approved from "${previousStatus}" status.` });
    }

    const txnTeamLeadId = transaction.teamLead ? String(transaction.teamLead._id || transaction.teamLead) : null;
    const txnMgtApproverId = transaction.managementApprover ? String(transaction.managementApprover._id || transaction.managementApprover) : null;
    const txnDeptId = transaction.department ? String(transaction.department._id || transaction.department) : null;
    const userDeptId = req.user.department ? String(req.user.department._id || req.user.department) : null;
    const appRoleCode = String(req.user.roleCode || '').toUpperCase().trim();
    const appDesig = String(req.user.designation || '').toLowerCase().trim();
    const appIsExec =
      !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(appRoleCode) && (
        /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(appRoleCode) ||
        (Number.isFinite(Number(req.user.roleLevel)) && Number(req.user.roleLevel) >= 1) ||
        appDesig === 'management'
      );
    const isTopAdminOverride =
      req.user.isSuperAdmin === true ||
      req.user.scope === 'GLOBAL' ||
      ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(uRole) ||
      ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(appRoleCode) ||
      (uRole === 'admin' && !appIsExec);

    const isAssignedTL = Boolean(txnTeamLeadId && txnTeamLeadId === userIdStr);
    const isSameDeptTL = !txnTeamLeadId && uRole === 'team_lead' && Boolean(txnDeptId && userDeptId && txnDeptId === userDeptId);
    const isTLUser = isAssignedTL || isSameDeptTL || isTopAdminOverride;

    const txnOptMgtApproverId = transaction.optionalManagementApprover
      ? String(transaction.optionalManagementApprover._id || transaction.optionalManagementApprover)
      : null;
    const isAssignedMgt = Boolean(
      (txnMgtApproverId && txnMgtApproverId === userIdStr) ||
      (txnOptMgtApproverId && txnOptMgtApproverId === userIdStr)
    );
    const isGenericMgtRole =
      uRole === 'management' ||
      (uRole === 'admin' && appIsExec) ||
      (uRole === 'department_admin' && (req.user.departmentAdminType === 'management' || req.user.adminType === 'management'));
    const isMgtUser = isTopAdminOverride || isAssignedMgt || (!txnMgtApproverId && isGenericMgtRole);

    const isStoreUser = await isUserAuthorizedForStore(req.user, companyId, transaction);

    const uName = req.user.fullName || req.user.name || 'Approver';

    const workflowEngine = require('../../../services/workflowEngine');
    const wfContext = await workflowEngine.getWorkflowContext('Material', transaction, req.user);
    const hasDistinctMgtApprover = Boolean(
      transaction.managementApprover &&
      (!txnTeamLeadId || String(transaction.managementApprover._id || transaction.managementApprover) !== txnTeamLeadId)
    );
    const snapshotSteps = transaction.workflowSnapshot?.numApprovalSteps;
    const numApprovalSteps = Number.isInteger(snapshotSteps) && snapshotSteps > 0
      ? snapshotSteps
      : ((wfContext && wfContext.approvalSteps && wfContext.approvalSteps.length > 0 && !hasDistinctMgtApprover)
        ? wfContext.approvalSteps.length
        : (hasDistinctMgtApprover && txnTeamLeadId ? 2 : 1));

    let newStatus;
    let approvalEntry;
    let timelineEntry;
    let updatedStore = transaction.store;
    const updatedChatMembers = Array.isArray(transaction.chatMembers) ? [...transaction.chatMembers] : [];

    if (numApprovalSteps === 1 && previousStatus === 'submitted' && (isTLUser || (isMgtUser && !txnTeamLeadId))) {
      newStatus = 'mgt_approved';
      approvalEntry = {
        user: req.user._id,
        role: req.user.role || 'approver',
        action: 'approved',
        remarks,
      };
      timelineEntry = {
        action: 'Approved',
        description: `Approved by ${uName} (1-Step Workflow Policy)`,
        user: req.user._id,
        metadata: {}
      };
    } else if (previousStatus === 'submitted' && txnTeamLeadId) {
      if (!isTLUser) {
        return res.status(403).json({ message: 'Team Lead approval is required before Management or other users can approve this request.' });
      }
      const isAlsoMgt = transaction.managementApprover && String(transaction.managementApprover._id || transaction.managementApprover) === userIdStr;
      if (isAlsoMgt) {
        newStatus = 'mgt_approved';
        approvalEntry = {
          user: req.user._id,
          role: 'management',
          action: 'approved',
          remarks: remarks ? `${remarks} (Consolidated Approval)` : 'Consolidated Manager & Management Approval',
        };
        timelineEntry = {
          action: 'Management Approved',
          description: `Consolidated Manager & Management approval by ${uName}`,
          user: req.user._id,
          metadata: {}
        };
      } else {
        newStatus = 'tl_approved';
        approvalEntry = {
          user: req.user._id,
          role: 'team_lead',
          action: 'approved',
          remarks,
        };
        timelineEntry = {
          action: 'Team Lead Approved',
          description: `Approved by ${uName}`,
          user: req.user._id,
          metadata: {}
        };
      }
    } else if (isMgtUser && (previousStatus === 'tl_approved' || (previousStatus === 'submitted' && !txnTeamLeadId))) {
      newStatus = 'mgt_approved';
      approvalEntry = {
        user: req.user._id,
        role: 'management',
        action: 'approved',
        remarks,
      };
      timelineEntry = {
        action: 'Management Approved',
        description: `Approved by Management: ${uName}`,
        user: req.user._id,
        metadata: {}
      };

      // Dynamically bind store team lead from StoreConfiguration
      const StoreConfiguration = require('../../../models/StoreConfiguration');
      const storeConfig = await StoreConfiguration.findOne({ companyId });
      
      if (storeConfig && storeConfig.teamLead) {
        updatedStore = storeConfig.teamLead;
        if (!updatedChatMembers.some((m) => String(m) === String(storeConfig.teamLead))) {
          updatedChatMembers.push(storeConfig.teamLead);
        }
      } else {
        return res.status(400).json({ message: 'Store configuration or Store Team Lead is missing. Please configure it in the admin panel before approving.' });
      }
    } else if (isStoreUser && previousStatus === 'mgt_approved') {
      newStatus = 'store_accepted';
      approvalEntry = {
        user: req.user._id,
        role: 'store',
        action: 'approved',
        remarks,
      };
      timelineEntry = {
        action: 'Store Accepted',
        description: `Accepted by Store: ${uName}`,
        user: req.user._id,
        metadata: {}
      };
    } else {
      return res.status(403).json({ message: 'You cannot approve this transaction in its current state.' });
    }

    // Atomic state transition prevents concurrent duplicate approvals or conflicting approve/reject races
    const updatedTransaction = await Transaction.findOneAndUpdate(
      { _id: transaction._id, status: previousStatus },
      {
        $set: {
          status: newStatus,
          store: updatedStore,
          chatMembers: updatedChatMembers
        },
        $push: {
          approvalChain: approvalEntry,
          timeline: timelineEntry
        }
      },
      { new: true }
    );

    if (!updatedTransaction) {
      return res.status(409).json({ message: 'Transaction status has already changed. Please refresh and try again.' });
    }

    // Notify requester strictly
    await createNotification(
      companyId, transaction.requester._id || transaction.requester,
      'request_approved',
      'Request Approved',
      `Your request ${updatedTransaction.transactionId} has been approved`,
      updatedTransaction.transactionId
    );

    // Notify ONLY the next particular approver(s) in sequence (both primary MG & optional MG when entering Management stage)
    if (newStatus === 'tl_approved' && updatedTransaction.managementApprover) {
      await createNotification(
        companyId,
        updatedTransaction.managementApprover,
        'request_pending_mgt',
        'Material Request Pending Management Approval',
        `Request ${updatedTransaction.transactionId} was approved by Team Lead and awaits your Management approval.`,
        updatedTransaction.transactionId
      );
      if (
        updatedTransaction.optionalManagementApprover &&
        String(updatedTransaction.optionalManagementApprover) !== String(updatedTransaction.managementApprover)
      ) {
        await createNotification(
          companyId,
          updatedTransaction.optionalManagementApprover,
          'request_pending_mgt',
          'Material Request Pending Management Approval (Optional)',
          `Request ${updatedTransaction.transactionId} was approved by Team Lead and is open for Management approval (either you or primary MG can approve).`,
          updatedTransaction.transactionId
        ).catch(() => {});
      }
    } else if (newStatus === 'mgt_approved' && updatedStore) {
      await createNotification(
        companyId,
        updatedStore,
        'request_pending_store',
        'Material Request Ready for Store Acceptance',
        `Request ${updatedTransaction.transactionId} has been approved by Management and is ready for Store acceptance.`,
        updatedTransaction.transactionId
      );
    }

    await AuditLog.create({
      companyId,
      action: 'APPROVE',
      entity: 'Transaction',
      entityId: updatedTransaction.transactionId,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Approved transaction ${updatedTransaction.transactionId} → ${newStatus}`,
    });

    res.json({ message: 'Transaction approved.', transaction: updatedTransaction });
  } catch (error) {
    console.error('Approve error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Reject transaction — reverts to previous approval phase or permanently rejects
 */
exports.rejectTransaction = async (req, res) => {
  try {
    const { id } = req.params;
    const reason = String(req.body?.reason || '').trim();
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    if (!reason) {
      return res.status(400).json({ message: 'Rejection reason is required.' });
    }

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    const oldStatus = transaction.status;
    const rejectableStatuses = ['submitted', 'tl_approved', 'mgt_approved', 'store_accepted'];
    if (!rejectableStatuses.includes(oldStatus)) {
      return res.status(400).json({ message: `Transaction cannot be rejected from "${oldStatus}" status.` });
    }

    const userIdStr = String(req.user._id);
    const uRole = String(req.user.role || '').toLowerCase();
    const rejRoleCode = String(req.user.roleCode || '').toUpperCase().trim();
    const rejDesig = String(req.user.designation || '').toLowerCase().trim();
    const rejIsExec =
      !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(rejRoleCode) && (
        /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(rejRoleCode) ||
        (Number.isFinite(Number(req.user.roleLevel)) && Number(req.user.roleLevel) >= 1) ||
        rejDesig === 'management'
      );
    const isSuperOrAdmin =
      req.user.isSuperAdmin === true ||
      req.user.scope === 'GLOBAL' ||
      ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(uRole) ||
      ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(rejRoleCode) ||
      (uRole === 'admin' && !rejIsExec);

    // Stage-appropriate authorization check (strictly assigned TL, or assigned MG / Optional MG)
    const txnTeamLeadId = transaction.teamLead ? String(transaction.teamLead._id || transaction.teamLead) : null;
    const txnMgtApproverId = transaction.managementApprover ? String(transaction.managementApprover._id || transaction.managementApprover) : null;
    const txnOptMgtApproverId = transaction.optionalManagementApprover ? String(transaction.optionalManagementApprover._id || transaction.optionalManagementApprover) : null;
    const txnDeptId = transaction.department ? String(transaction.department._id || transaction.department) : null;
    const userDeptId = req.user.department ? String(req.user.department._id || req.user.department) : null;
    const isTLUser = (txnTeamLeadId && txnTeamLeadId === userIdStr) || (!txnTeamLeadId && uRole === 'team_lead' && txnDeptId && userDeptId && txnDeptId === userDeptId);
    const isAssignedMgt = Boolean(
      (txnMgtApproverId && txnMgtApproverId === userIdStr) ||
      (txnOptMgtApproverId && txnOptMgtApproverId === userIdStr)
    );
    const isGenericMgtRole =
      uRole === 'management' ||
      (uRole === 'admin' && rejIsExec) ||
      (uRole === 'department_admin' && (req.user.departmentAdminType === 'management' || req.user.adminType === 'management'));
    const isMgtUser = isAssignedMgt || (!txnMgtApproverId && isGenericMgtRole);
    const isStoreUser = await isUserAuthorizedForStore(req.user, companyId, transaction);

    let isAuthorizedToReject = isSuperOrAdmin;
    if (!isAuthorizedToReject) {
      if (oldStatus === 'submitted') {
        isAuthorizedToReject = Boolean(isTLUser || (!txnTeamLeadId && isMgtUser));
      } else if (oldStatus === 'tl_approved') {
        isAuthorizedToReject = Boolean(isMgtUser);
      } else if (['mgt_approved', 'store_accepted'].includes(oldStatus)) {
        isAuthorizedToReject = Boolean(isStoreUser);
      }
    }

    if (!isAuthorizedToReject) {
      return res.status(403).json({ message: 'You are not authorized to reject this transaction at its current approval stage.' });
    }

    // Determine previous status based on current status
    const previousStatusMap = {
      'submitted': 'rejected',          // TL rejects → rejected permanently
      'tl_approved': 'rejected',        // Management rejects → rejected permanently
      'mgt_approved': 'tl_approved',    // Store rejects → back to tl_approved
      'store_accepted': 'mgt_approved', // Rejection at store accepted → back to mgt_approved
    };

    const previousStatus = previousStatusMap[oldStatus] || 'rejected';
    const isPermanentRejection = req.body.permanent === true || isSuperOrAdmin || previousStatus === 'rejected';
    const nextStatus = isPermanentRejection ? 'rejected' : previousStatus;

    const timelineDesc = isPermanentRejection
      ? `Rejected by ${req.user.fullName}: ${reason}.`
      : `Rejected by ${req.user.fullName}: ${reason}. Reverted to ${previousStatus.replace(/_/g, ' ')} stage.`;

    const updatedTransaction = await Transaction.findOneAndUpdate(
      { _id: transaction._id, status: oldStatus },
      {
        $set: {
          status: nextStatus,
          rejectionReason: reason
        },
        $push: {
          approvalChain: {
            user: req.user._id,
            role: req.user.role,
            action: 'rejected',
            remarks: reason,
          },
          timeline: {
            action: 'Request Rejected',
            description: timelineDesc,
            user: req.user._id,
            metadata: {}
          }
        }
      },
      { new: true }
    );

    if (!updatedTransaction) {
      return res.status(409).json({ message: 'Transaction status has already changed. Please refresh and try again.' });
    }

    if (isPermanentRejection) {
      await Barcode.updateMany(
        { transactionId: updatedTransaction.transactionId, ...(companyId ? { companyId } : {}) },
        { status: 'Cancelled' }
      );
    }

    const notifMessage = isPermanentRejection
      ? `Your request ${updatedTransaction.transactionId} was rejected by ${req.user.fullName}: ${reason}. You can edit and resubmit this request.`
      : `Your request ${updatedTransaction.transactionId} was rejected by ${req.user.fullName}: ${reason}. It has been reverted for re-review.`;

    await createNotification(
      companyId, updatedTransaction.requester,
      'request_rejected',
      'Request Rejected',
      notifMessage,
      updatedTransaction.transactionId
    );

    const auditDesc = isPermanentRejection
      ? `Rejected transaction ${updatedTransaction.transactionId}: ${reason}. Status updated from ${oldStatus} to rejected.`
      : `Rejected transaction ${updatedTransaction.transactionId}: ${reason}. Status reverted from ${oldStatus} to ${previousStatus}.`;

    await AuditLog.create({
      companyId,
      action: 'REJECT',
      entity: 'Transaction',
      entityId: updatedTransaction.transactionId,
      user: req.user._id,
      userName: req.user.fullName,
      description: auditDesc,
    });

    const responseMsg = isPermanentRejection
      ? `Transaction rejected successfully.`
      : `Transaction rejected and reverted to ${previousStatus.replace(/_/g, ' ')} stage.`;

    res.json({ message: responseMsg, transaction: updatedTransaction });
  } catch (error) {
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Store accepts transaction
 */
exports.storeAccept = async (req, res) => {
  try {
    const { id } = req.params;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    const authorizedStore = await isUserAuthorizedForStore(req.user, companyId, transaction);
    if (!authorizedStore) {
      return res.status(403).json({ message: 'Only authorized Store users can accept this transaction.' });
    }

    if (transaction.status !== 'mgt_approved') {
      return res.status(400).json({ message: `Transaction in "${transaction.status}" status is not ready for store acceptance. Management approval is required first.` });
    }

    const updatedTransaction = await Transaction.findOneAndUpdate(
      { _id: transaction._id, status: 'mgt_approved' },
      {
        $set: { status: 'store_accepted' },
        $addToSet: { chatMembers: req.user._id },
        $push: {
          timeline: {
            action: 'Store Accepted',
            description: `Store accepted the request. ${req.user.fullName}`,
            user: req.user._id,
            metadata: {}
          }
        }
      },
      { new: true }
    );

    if (!updatedTransaction) {
      return res.status(409).json({ message: 'Transaction has already been accepted or updated.' });
    }

    await createNotification(
      companyId, updatedTransaction.requester,
      'store_accepted',
      'Store Accepted',
      `Store has accepted your request ${updatedTransaction.transactionId}`,
      updatedTransaction.transactionId
    );

    await AuditLog.create({
      companyId,
      action: 'STORE_ACCEPT',
      entity: 'Transaction',
      entityId: updatedTransaction.transactionId,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Store accepted transaction ${updatedTransaction.transactionId}`,
    });

    res.json({ message: 'Transaction accepted by store.', transaction: updatedTransaction });
  } catch (error) {
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Assign handler
 */
exports.assignHandler = async (req, res) => {
  try {
    const { id } = req.params;
    const { handlerId, otherHandlerName, remarks, expectedDeliveryDate } = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const cleanOtherHandlerName = String(otherHandlerName || '').trim();
    const isOtherHandler =
      String(handlerId || '').trim().toUpperCase() === 'OTHER' ||
      (!handlerId && Boolean(cleanOtherHandlerName));

    if (!handlerId && !cleanOtherHandlerName) {
      return res.status(400).json({ message: 'Handler is required.' });
    }
    if (isOtherHandler && !cleanOtherHandlerName) {
      return res.status(400).json({ message: 'Please enter the external handler name.' });
    }

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    // Check authorization: authorized store user or the current assigned handler
    const isStore = await isUserAuthorizedForStore(req.user, companyId, transaction);
    const isCurrentHandler = Boolean(transaction.handler && transaction.handler.toString() === req.user._id.toString());

    if (!isStore && !isCurrentHandler) {
      return res.status(403).json({ message: 'Access denied. You are not authorized to assign handler for this transaction.' });
    }

    // External ("Other") non-employee handler: skip employee lookup & handler workflow, dispatch directly to requester
    if (isOtherHandler) {
      if (isCurrentHandler) {
        if (!transaction.handlerAccepted) {
          return res.status(400).json({ message: 'Please accept the handler assignment first before changing handler.' });
        }
        if (!['handler_assigned', 'dispatched'].includes(transaction.status)) {
          return res.status(400).json({ message: `Cannot transfer handler while transaction is in "${transaction.status}" status.` });
        }
        if (transaction.pendingHandlerTransfer && transaction.pendingHandlerTransfer.status === 'pending') {
          return res.status(400).json({ message: 'There is already a pending handler transfer request. Please wait for it to be resolved or cancel it first.' });
        }
        if (!Array.isArray(transaction.handlerHistory)) transaction.handlerHistory = [];
        if (transaction.handler && !transaction.handlerHistory.some((h) => String(h) === String(transaction.handler))) {
          transaction.handlerHistory.push(transaction.handler);
        }
      } else if (!['mgt_approved', 'store_accepted', 'ready_for_dispatch', 'handler_assigned'].includes(transaction.status)) {
        return res.status(400).json({ message: `Cannot assign handler while transaction is in "${transaction.status}" status.` });
      }

      transaction.handler = null;
      transaction.otherHandlerName = cleanOtherHandlerName;
      transaction.dispatchMethod = 'handler';
      transaction.status = 'dispatched';
      transaction.handlerAccepted = false;
      transaction.handlerStatus = 'external_dispatched';
      transaction.handlerRejected = false;
      transaction.handlerRejectReason = '';
      transaction.requesterRejected = false;
      transaction.rejectedDeliveryStatus = '';
      transaction.pendingHandlerTransfer = undefined;

      await Barcode.updateMany(
        { ...(companyId ? { companyId } : {}), transactionId: transaction.transactionId },
        { status: 'pending_acceptance' }
      );

      addTimeline(
        transaction,
        'Dispatched via External Handler',
        `External Handler: ${cleanOtherHandlerName}. Sent directly to requester.${remarks ? ` Remarks: ${remarks}` : ''}`,
        req.user._id,
        { otherHandlerName: cleanOtherHandlerName }
      );

      await transaction.save();

      if (transaction.requester) {
        await createNotification(
          companyId,
          transaction.requester,
          'material_dispatched',
          'Materials Dispatched via External Handler',
          `Your requested materials for ${transaction.transactionId} have been sent via external handler (${cleanOtherHandlerName}). Please inspect and receive materials.`,
          transaction.transactionId
        );
      }

      await AuditLog.create({
        companyId,
        action: 'ASSIGN_EXTERNAL_HANDLER',
        entity: 'Transaction',
        entityId: transaction.transactionId,
        user: req.user._id,
        userName: req.user.fullName,
        description: `Dispatched ${transaction.transactionId} to requester via external handler ${cleanOtherHandlerName}`,
      });

      return res.json({ message: `Dispatched via external handler (${cleanOtherHandlerName}) to requester.`, transaction });
    }

    const User = require('../../../models/User');
    const handlerUser = await User.findOne({ _id: handlerId, ...(companyId ? { companyId } : {}) });
    if (!handlerUser) {
      return res.status(404).json({ message: 'Selected handler user not found in this company.' });
    }
    const handlerName = handlerUser.fullName || handlerUser.name || 'Handler';

    // If a handler-to-handler transfer, ALWAYS use two-step pending flow (for employees, management, or store users acting as handler)
    if (isCurrentHandler) {
      if (!transaction.handlerAccepted) {
        return res.status(400).json({ message: 'Please accept the handler assignment first before changing handler.' });
      }
      if (!['handler_assigned', 'dispatched'].includes(transaction.status)) {
        return res.status(400).json({ message: `Cannot transfer handler while transaction is in "${transaction.status}" status.` });
      }
      // Check for existing pending transfer
      if (transaction.pendingHandlerTransfer && transaction.pendingHandlerTransfer.status === 'pending') {
        return res.status(400).json({ message: 'There is already a pending handler transfer request. Please wait for it to be resolved or cancel it first.' });
      }

      transaction.pendingHandlerTransfer = {
        toHandler: handlerId,
        fromHandler: req.user._id,
        requestedBy: req.user._id,
        requestedAt: new Date(),
        status: 'pending',
        remarks: remarks || '',
        rejectReason: '',
        resolvedAt: null,
      };

      if (!transaction.chatMembers.includes(handlerId)) {
        transaction.chatMembers.push(handlerId);
      }

      addTimeline(transaction, 'Handler Transfer Requested', `Handler transfer requested to ${handlerName}. Remarks: ${remarks || ''}`, req.user._id, { toHandlerId: handlerId });

      await transaction.save();

      const materialsStr = transaction.materials?.map(m => m.name).join(', ') || 'N/A';
      const barcodes = await Barcode.find({ ...(companyId ? { companyId } : {}), transactionId: transaction.transactionId });
      const barcodesStr = barcodes.map(b => b.barcode).join(', ') || 'N/A';

      await createNotification(
        companyId, handlerId,
        'handler_transfer_request',
        'Handler Transfer Request',
        `You have received a handler assignment request.\n\nTransaction:\n${transaction.transactionId}\n\nMaterial:\n${materialsStr}\n\nBarcode:\n${barcodesStr}\n\nCurrent Handler:\n${req.user.fullName}`,
        transaction.transactionId
      );

      await AuditLog.create({
        companyId,
        action: 'HANDLER_TRANSFER_REQUEST',
        entity: 'Transaction',
        entityId: transaction.transactionId,
        user: req.user._id,
        userName: req.user.fullName,
        description: `Handler transfer requested to ${handlerName} for ${transaction.transactionId}`,
      });

      return res.json({ message: 'Handler transfer request sent. Waiting for acceptance.', transaction, pendingTransfer: true });
    }

    // Store admin / super admin: enforce valid lifecycle statuses before assignment
    if (!['mgt_approved', 'store_accepted', 'ready_for_dispatch', 'handler_assigned'].includes(transaction.status)) {
      return res.status(400).json({ message: `Cannot assign handler while transaction is in "${transaction.status}" status.` });
    }

    transaction.handler = handlerId;
    transaction.otherHandlerName = '';
    transaction.dispatchMethod = 'handler';
    transaction.status = 'handler_assigned';
    transaction.handlerAccepted = false;
    transaction.handlerStatus = 'assigned';
    transaction.handlerRejected = false;
    transaction.handlerRejectReason = '';
    transaction.requesterRejected = false;
    transaction.rejectedDeliveryStatus = '';
    // Clear any pending transfer
    transaction.pendingHandlerTransfer = undefined;
    if (!transaction.chatMembers.includes(handlerId)) {
      transaction.chatMembers.push(handlerId);
    }

    // Reset barcodes to pending_acceptance
    await Barcode.updateMany(
      { ...(companyId ? { companyId } : {}), transactionId: transaction.transactionId },
      { status: 'pending_acceptance' }
    );

    addTimeline(transaction, 'Handler Assigned', `Handler Assigned: ${handlerName}. Remarks: ${remarks || ''}`, req.user._id, { handlerId });

    await transaction.save();

    await createNotification(
      companyId, handlerId,
      'handler_assigned',
      'Handler Assignment',
      `You have been assigned as handler for ${transaction.transactionId}`,
      transaction.transactionId
    );

    await AuditLog.create({
      companyId,
      action: 'ASSIGN_HANDLER',
      entity: 'Transaction',
      entityId: transaction.transactionId,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Assigned handler for ${transaction.transactionId}`,
    });

    res.json({ message: 'Handler assigned.', transaction });
  } catch (error) {
    console.error('Assign handler error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Cancel transaction (only before any approval)
 */
exports.cancelTransaction = async (req, res) => {
  try {
    const { id } = req.params;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    if (transaction.status !== 'submitted' && transaction.status !== 'draft') {
      return res.status(400).json({ message: 'Cannot cancel transaction after approval.' });
    }

    const requesterId = (transaction.requester?._id || transaction.requester)?.toString();
    if (requesterId !== req.user._id.toString() && req.user.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only the requester can cancel.' });
    }

    transaction.status = 'cancelled';
    addTimeline(transaction, 'Cancelled', `Cancelled by ${req.user.fullName}`, req.user._id);
    transaction.chatLocked = true;

    await transaction.save();

    // Cancel all barcodes
    await Barcode.updateMany(
      { ...(companyId ? { companyId } : {}), transactionId: transaction.transactionId },
      { status: 'Cancelled' }
    );

    res.json({ message: 'Transaction cancelled.', transaction });
  } catch (error) {
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Get pending approvals for current user
 */
exports.getPendingApprovals = async (req, res) => {
  try {
    const { department, dueToday, escalated } = req.query;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const filter = companyId ? { companyId } : {};

    const uRole = String(req.user.role || '').toLowerCase();
    const uAdminType = String(req.user.departmentAdminType || req.user.adminType || '').toLowerCase();
    const isMgt = uRole === 'management' || (uRole === 'department_admin' && uAdminType === 'management');
    const isAdmin = ['super_admin', 'admin', 'company_admin'].includes(uRole);

    if (uRole === 'team_lead') {
      filter.status = 'submitted';
      filter.department = req.user.department?._id || req.user.department;
    } else if (isMgt) {
      filter.$and = [
        {
          $or: [
            { status: 'tl_approved' },
            { status: 'submitted', teamLead: null }
          ]
        },
        {
          $or: [
            { managementApprover: req.user._id },
            { managementApprover: null }
          ]
        }
      ];
    } else if (isAdmin) {
      filter.status = { $in: ['submitted', 'tl_approved', 'mgt_approved'] };
    } else {
      filter.$or = [
        { managementApprover: req.user._id, status: 'tl_approved' },
        { optionalManagementApprover: req.user._id, status: 'tl_approved' },
        { managementApprover: req.user._id, status: 'submitted', teamLead: null },
        { optionalManagementApprover: req.user._id, status: 'submitted', teamLead: null },
        { teamLead: req.user._id, status: 'submitted' }
      ];
    }

    if (department) filter.department = department;
    if (escalated === 'true') filter.escalated = true;
    if (dueToday === 'true') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      filter.dueDate = { $gte: today, $lt: tomorrow };
    }

    const approvals = await Transaction.find(filter)
      .populate('requester', 'fullName employeeId department')
      .populate('department', 'name')
      .populate('teamLead', 'fullName')
      .sort({ dueDate: 1, createdAt: -1 });

    res.json({
      data: approvals, // Added for frontend compatibility
      approvals
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Store Action (Accept / Assign Sourcing Handler / Direct Dispatch)
 */
exports.storeAction = async (req, res) => {
  try {
    const { id } = req.params;
    const { actionType, handlerId, remarks } = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));
    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    const authorizedStore = await isUserAuthorizedForStore(req.user, companyId, transaction);
    if (!authorizedStore) {
      return res.status(403).json({ message: 'Only authorized Store users can perform store actions.' });
    }

    if (actionType === 'accept') {
      if (transaction.status !== 'mgt_approved') {
        return res.status(400).json({ message: `Transaction in "${transaction.status}" status is not ready for store acceptance.` });
      }
      transaction.status = 'store_accepted';
      addTimeline(transaction, 'Store Accepted', `Store accepted the request. ${remarks || ''}`, req.user._id);
    } else if (actionType === 'assign_handler') {
      if (!['mgt_approved', 'store_accepted', 'ready_for_dispatch'].includes(transaction.status)) {
        return res.status(400).json({ message: `Cannot assign handler while transaction is in "${transaction.status}" status.` });
      }
      if (!handlerId) {
        return res.status(400).json({ message: 'Handler is required.' });
      }
      const User = require('../../../models/User');
      const handlerUser = await User.findOne({ _id: handlerId, ...(companyId ? { companyId } : {}) });
      if (!handlerUser) {
        return res.status(404).json({ message: 'Selected handler user not found in this company.' });
      }
      const handlerName = handlerUser.fullName || handlerUser.name || 'Handler';

      transaction.handler = handlerId;
      transaction.dispatchMethod = 'handler';
      transaction.status = 'handler_assigned';
      transaction.handlerAccepted = false;
      transaction.handlerStatus = 'assigned';
      transaction.requesterRejected = false;
      transaction.rejectedDeliveryStatus = '';
      if (!transaction.chatMembers.includes(handlerId)) {
        transaction.chatMembers.push(handlerId);
      }

      // Reset barcodes to pending_acceptance
      await Barcode.updateMany(
        { transactionId: transaction.transactionId, ...(companyId ? { companyId } : {}) },
        { status: 'pending_acceptance' }
      );

      addTimeline(transaction, 'Handler Assigned', `Handler Assigned: ${handlerName}. Remarks: ${remarks || ''}`, req.user._id, { handlerId });

      await createNotification(
        companyId, handlerId,
        'handler_assigned',
        'Handler Assignment',
        `You have been assigned as handler for ${transaction.transactionId}`,
        transaction.transactionId
      );
    } else if (actionType === 'direct_dispatch') {
      if (!['mgt_approved', 'store_accepted', 'ready_for_dispatch'].includes(transaction.status)) {
        return res.status(400).json({ message: `Cannot dispatch directly from "${transaction.status}" status.` });
      }
      transaction.status = 'dispatched';
      transaction.dispatchMethod = 'direct';
      transaction.dispatchedAt = new Date();
      transaction.dispatchedBy = req.user._id;
      addTimeline(transaction, 'Dispatched', `Direct dispatch bypassed handler: ${remarks || ''}`, req.user._id);
    } else if (actionType === 'accept_rejected_return') {
      if (transaction.rejectedDeliveryStatus !== 'sent_to_store') {
        return res.status(400).json({ message: 'Invalid transaction state for store acceptance.' });
      }
      transaction.status = 'rejected';
      transaction.rejectedDeliveryStatus = 'store_accepted';
      addTimeline(transaction, 'Store Accepted Return', `Store accepted returned materials from handler. ${remarks || ''}`, req.user._id);

      // Cancel all barcodes
      await Barcode.updateMany(
        { transactionId: transaction.transactionId, ...(companyId ? { companyId } : {}) },
        { status: 'Cancelled' }
      );
    } else {
      return res.status(400).json({ message: 'Invalid store action type.' });
    }

    await transaction.save();

    await AuditLog.create({
      companyId,
      action: 'STORE_ACTION',
      entity: 'Transaction',
      entityId: transaction.transactionId,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Store action ${actionType} on transaction ${transaction.transactionId}`,
    });

    res.json({ message: 'Store action logged successfully.', transaction });
  } catch (error) {
    console.error('Store action error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Handler Action (pickup / transit confirmation)
 */
exports.handlerAction = async (req, res) => {
  try {
    const { id } = req.params;
    const { actionType, remarks } = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));
    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    // Extract safe ObjectId values handling both populated and unpopulated states
    const handlerId = transaction.handler?._id || transaction.handler;
    const toHandlerId = transaction.pendingHandlerTransfer?.toHandler?._id || transaction.pendingHandlerTransfer?.toHandler;
    const fromHandlerId = transaction.pendingHandlerTransfer?.fromHandler?._id || transaction.pendingHandlerTransfer?.fromHandler;

    const isStoreUser = await isUserAuthorizedForStore(req.user, companyId, transaction);
    const isAssignedHandler = handlerId && handlerId.toString() === req.user._id.toString();
    const isPendingToHandler = transaction.pendingHandlerTransfer?.status === 'pending' &&
      toHandlerId && toHandlerId.toString() === req.user._id.toString();

    if (!isStoreUser && !isAssignedHandler && !isPendingToHandler) {
      return res.status(403).json({ message: 'You are not authorized to perform handler actions for this transaction.' });
    }

    const recordHandlerHistory = (uid) => {
      if (!uid) return;
      const uidStr = String(uid._id || uid);
      if (!Array.isArray(transaction.handlerHistory)) transaction.handlerHistory = [];
      if (!transaction.handlerHistory.some((h) => String(h?._id || h) === uidStr)) {
        transaction.handlerHistory.push(uid._id || uid);
      }
    };

    if (actionType === 'dispatch') {
      if (transaction.status !== 'handler_assigned') {
        return res.status(400).json({ message: `Cannot dispatch from "${transaction.status}" status. Transaction must be handler_assigned.` });
      }
      if (!isAssignedHandler && !isStoreUser) {
        return res.status(403).json({ message: 'Only the assigned handler can dispatch this transaction.' });
      }
      if (isAssignedHandler && !transaction.handlerAccepted) {
        return res.status(400).json({ message: 'Please accept the handler assignment first before sending material to requester.' });
      }
      recordHandlerHistory(transaction.handler || req.user._id);
      transaction.status = 'dispatched';
      transaction.handlerStatus = 'dispatched';
      addTimeline(transaction, 'Dispatched', `Items dispatched to requester. ${remarks || ''}`, req.user._id);

      if (transaction.requester) {
        await createNotification(
          companyId, transaction.requester,
          'material_dispatched',
          'Materials Sent by Handler',
          `Your requested materials for ${transaction.transactionId} have been delivered by handler. Please inspect and fill the receiving form.`,
          transaction.transactionId
        );
      }
    } else if (actionType === 'direct_dispatch' || actionType === 'direct_to_requester') {
      if (!isStoreUser) {
        return res.status(403).json({ message: 'Only authorized Store users can dispatch directly to the requester.' });
      }
      if (!['mgt_approved', 'store_accepted', 'handler_assigned', 'ready_for_dispatch'].includes(transaction.status)) {
        return res.status(400).json({ message: `Cannot direct-dispatch from "${transaction.status}" status.` });
      }
      transaction.status = 'dispatched';
      transaction.dispatchMethod = 'direct';
      transaction.dispatchedAt = new Date();
      transaction.dispatchedBy = req.user._id;
      transaction.handler = null;
      transaction.handlerAccepted = false;
      transaction.handlerStatus = 'dispatched_direct';
      transaction.handlerRejected = false;
      transaction.handlerRejectReason = '';
      addTimeline(transaction, 'Dispatched Direct to Requester', `Store dispatched materials directly to requester. ${remarks || ''}`, req.user._id);

      if (transaction.requester) {
        await createNotification(
          companyId, transaction.requester,
          'material_dispatched',
          'Materials Dispatched Direct',
          `Your requested materials for ${transaction.transactionId} have been dispatched directly to you from store. Please inspect and receive materials.`,
          transaction.transactionId
        );
      }
    } else if (actionType === 'collect' || actionType === 'accept') {
      if (transaction.status !== 'handler_assigned') {
        return res.status(400).json({ message: `Cannot accept/collect from "${transaction.status}" status.` });
      }
      if (!isAssignedHandler && !isStoreUser) {
        return res.status(403).json({ message: 'Only the assigned handler can collect materials.' });
      }
      transaction.status = 'handler_assigned';
      transaction.handlerAccepted = true;
      transaction.handlerStatus = 'accepted';
      transaction.handlerRejected = false;
      recordHandlerHistory(transaction.handler || req.user._id);
      addTimeline(transaction, 'Handler Accepted', `Handler accepted assignment to collect materials from store. ${remarks || ''}`, req.user._id);
    } else if (actionType === 'decline' || actionType === 'reject') {
      if (transaction.status !== 'handler_assigned') {
        return res.status(400).json({ message: `Cannot decline handler assignment from "${transaction.status}" status.` });
      }
      if (!isAssignedHandler && !isStoreUser) {
        return res.status(403).json({ message: 'Only the assigned handler can decline this assignment.' });
      }
      recordHandlerHistory(transaction.handler || req.user._id);
      transaction.status = 'store_accepted';
      transaction.handler = null;
      transaction.handlerAccepted = false;
      transaction.handlerStatus = 'declined';
      transaction.handlerRejected = true;
      transaction.handlerRejectReason = remarks || 'Handler declined assignment';
      addTimeline(transaction, 'Handler Declined', `Sourcing assignment declined by handler. Reason: ${remarks || ''}`, req.user._id);

      const targetStoreId = transaction.store || null;
      if (targetStoreId) {
        await createNotification(
          companyId, targetStoreId,
          'handler_declined',
          'Handler Declined Dispatch Assignment',
          `Handler declined material dispatch for ${transaction.transactionId}. Reason: ${remarks || 'No reason provided'}. Please re-dispatch direct to requester or assign a new handler.`,
          transaction.transactionId
        );
      }
    } else if (actionType === 'send_to_store') {
      const wasRejected = transaction.timeline?.some(t =>
        t.action?.toLowerCase()?.includes('receipt rejected') ||
        t.action?.toLowerCase()?.includes('request rejected')
      );
      const isValidState = (transaction.status === 'dispatched' && transaction.rejectedDeliveryStatus === 'rejected_by_requester') ||
        (transaction.status === 'handler_assigned' && wasRejected);

      if (!isValidState) {
        return res.status(400).json({ message: 'Invalid transaction state for sending to store.' });
      }
      transaction.status = 'dispatched';
      transaction.rejectedDeliveryStatus = 'sent_to_store';
      addTimeline(transaction, 'Returned to Store', `Handler returned rejected materials to store. ${remarks || ''}`, req.user._id);
    } else if (actionType === 'accept_transfer') {
      if (!transaction.pendingHandlerTransfer || transaction.pendingHandlerTransfer.status !== 'pending') {
        return res.status(400).json({ message: 'No pending handler transfer request found.' });
      }
      if (!toHandlerId || toHandlerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: 'You are not the target of this handler transfer request.' });
      }

      const User = require('../../../models/User');
      const newHandlerUser = await User.findById(req.user._id);
      const newHandlerName = newHandlerUser ? newHandlerUser.fullName : 'Handler';

      recordHandlerHistory(fromHandlerId);
      recordHandlerHistory(req.user._id);
      transaction.handler = req.user._id;
      transaction.handlerAccepted = true;
      transaction.handlerStatus = 'accepted';
      transaction.pendingHandlerTransfer.status = 'accepted';
      transaction.pendingHandlerTransfer.resolvedAt = new Date();

      await Barcode.updateMany(
        { transactionId: transaction.transactionId, ...(companyId ? { companyId } : {}) },
        { status: 'pending_acceptance' }
      );

      addTimeline(transaction, 'Handler Transfer Accepted', `Handler transfer accepted by ${newHandlerName}. ${remarks || ''}`, req.user._id, { fromHandler: fromHandlerId, toHandler: req.user._id });

      await createNotification(
        companyId, fromHandlerId,
        'handler_transfer_accepted',
        'Handler Transfer Accepted',
        `${newHandlerName} has accepted the handler transfer for ${transaction.transactionId}. You are no longer the handler.`,
        transaction.transactionId
      );
    } else if (actionType === 'reject_transfer') {
      if (!transaction.pendingHandlerTransfer || transaction.pendingHandlerTransfer.status !== 'pending') {
        return res.status(400).json({ message: 'No pending handler transfer request found.' });
      }
      if (!toHandlerId || toHandlerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: 'You are not the target of this handler transfer request.' });
      }

      const User = require('../../../models/User');
      const rejectingUser = await User.findById(req.user._id);
      const rejectingName = rejectingUser ? rejectingUser.fullName : 'Handler';

      recordHandlerHistory(req.user._id);
      transaction.pendingHandlerTransfer.status = 'rejected';
      transaction.pendingHandlerTransfer.rejectReason = remarks || 'No reason provided';
      transaction.pendingHandlerTransfer.resolvedAt = new Date();

      addTimeline(transaction, 'Handler Transfer Rejected', `Handler transfer rejected by ${rejectingName}. Reason: ${remarks || 'No reason provided'}`, req.user._id, { fromHandler: fromHandlerId, toHandler: req.user._id });

      await createNotification(
        companyId, fromHandlerId,
        'handler_transfer_rejected',
        'Handler Assignment Rejected',
        `Handler: ${rejectingName}\nReason: ${remarks || 'No reason provided'}\n\nMaterial returned to your responsibility. Please assign another handler or deliver yourself.`,
        transaction.transactionId
      );

      if (transaction.store) {
        const fromHandlerUser = fromHandlerId ? await User.findById(fromHandlerId).select('fullName name') : null;
        const currentOwnerName = fromHandlerUser ? (fromHandlerUser.fullName || fromHandlerUser.name) : 'Current Handler';
        await createNotification(
          companyId, transaction.store,
          'handler_transfer_rejected_store',
          'Handler Transfer Rejected',
          `Handler transfer rejected by ${rejectingName}. Current owner remains ${currentOwnerName}.`,
          transaction.transactionId
        );
      }
    } else if (actionType === 'cancel_transfer') {
      if (!transaction.pendingHandlerTransfer || transaction.pendingHandlerTransfer.status !== 'pending') {
        return res.status(400).json({ message: 'No pending handler transfer request to cancel.' });
      }
      if (!fromHandlerId || fromHandlerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: 'You are not the initiator of this handler transfer request.' });
      }

      transaction.pendingHandlerTransfer.status = 'cancelled';
      transaction.pendingHandlerTransfer.rejectReason = 'Cancelled by sender';
      transaction.pendingHandlerTransfer.resolvedAt = new Date();

      addTimeline(transaction, 'Handler Transfer Cancelled', `Handler transfer request cancelled by ${req.user.fullName}.`, req.user._id);

      await createNotification(
        companyId, toHandlerId,
        'handler_transfer_cancelled',
        'Handler Transfer Cancelled',
        `Handler transfer request for ${transaction.transactionId} has been cancelled by ${req.user.fullName}.`,
        transaction.transactionId
      );
    } else {
      return res.status(400).json({ message: 'Invalid handler action type.' });
    }

    await transaction.save();

    await AuditLog.create({
      companyId,
      action: 'HANDLER_ACTION',
      entity: 'Transaction',
      entityId: transaction.transactionId,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Handler action ${actionType} on transaction ${transaction.transactionId}`,
    });

    res.json({ message: 'Handler action logged successfully.', transaction });
  } catch (error) {
    console.error('Handler action error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Physical Receiving Confirmation & Barcode Inventory Activation
 */
exports.receiveTransaction = async (req, res) => {
  try {
    const { id } = req.params;
    const { receiverGeo, materialCondition, remarks, photo, photos } = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));
    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    // Only the requester, assigned receiver, or super/company admin can confirm material receipt
    const userIdStr = String(req.user._id);
    const requesterIdStr = String(transaction.requester?._id || transaction.requester || '');
    const receiverIdStr = String(transaction.receiver?._id || transaction.receiver || '');
    const uRole = String(req.user.role || '').toLowerCase();
    const isAdmin = ['super_admin', 'superadmin', 'company_admin'].includes(uRole) || req.user.scope === 'GLOBAL';
    if (userIdStr !== requesterIdStr && userIdStr !== receiverIdStr && !isAdmin) {
      return res.status(403).json({ message: 'Only the requester or designated receiver can confirm material receipt.' });
    }

    if (['active', 'closed'].includes(transaction.status)) {
      return res.status(400).json({ message: 'Transaction has already been received.' });
    }

    if (!['dispatched', 'in_transit'].includes(transaction.status)) {
      return res.status(400).json({ message: `Transaction cannot be received while in "${transaction.status}" status. Materials must be dispatched to requester first.` });
    }

    // Validate mandatory GPS coordinates (no hardcoded fallback coordinates; reject null/empty -> 0 coercion)
    const rawLat = receiverGeo?.lat ?? receiverGeo?.latitude;
    const rawLng = receiverGeo?.lng ?? receiverGeo?.longitude;
    const hasCoords = rawLat !== null && rawLat !== undefined && rawLat !== '' && rawLng !== null && rawLng !== undefined && rawLng !== '';
    const lat = hasCoords ? Number(rawLat) : NaN;
    const lng = hasCoords ? Number(rawLng) : NaN;
    if (!receiverGeo || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ message: 'Valid GPS coordinates (lat, lng) are required to confirm material receipt.' });
    }

    const conditionStr = String(materialCondition || '').trim();
    if (!conditionStr) {
      return res.status(400).json({ message: 'Material condition is required to confirm receipt.' });
    }

    const photoUrl = String(photo || (Array.isArray(photos) && photos[0]?.url ? photos[0].url : (Array.isArray(photos) && typeof photos[0] === 'string' ? photos[0] : ''))).trim();
    if (!photoUrl) {
      return res.status(400).json({ message: 'Photo proof is required to confirm material receipt.' });
    }

    // Atomic state transition prevents duplicate concurrent receiving
    const claimed = await Transaction.findOneAndUpdate(
      { _id: transaction._id, status: { $in: ['dispatched', 'in_transit'] } },
      {
        $set: { status: 'active' },
        $push: {
          timeline: {
            action: 'Received',
            description: `Materials received in ${conditionStr} condition. ${remarks || ''}`,
            user: req.user._id,
            metadata: { gps: { lat, lng, address: receiverGeo.address || '' }, photo: photoUrl }
          }
        }
      },
      { new: true }
    );

    if (!claimed) {
      return res.status(409).json({ message: 'Transaction has already been received or updated.' });
    }

    const barcodeFilter = {
      ...(companyId ? { companyId } : {}),
      $or: [{ transactionId: claimed.transactionId }, { transaction: claimed._id }]
    };

    // Distribute barcodes: Update their owner to the transaction requester, update status to Active
    await Barcode.updateMany(
      barcodeFilter,
      {
        owner: claimed.requester,
        ownerDepartment: claimed.department,
        status: 'Active'
      }
    );

    // Also activate barcodes inside transaction materials array
    if (Array.isArray(claimed.materials)) {
      claimed.materials.forEach((m) => {
        if (Array.isArray(m.barcodes)) {
          m.barcodes.forEach((b) => {
            b.status = 'Active';
            b.owner = claimed.requester;
          });
        }
      });
      claimed.markModified('materials');
    }
    await claimed.save();

    // Add history log to each barcode
    const barcodes = await Barcode.find(barcodeFilter);
    for (const bc of barcodes) {
      bc.history.push({
        action: 'Received',
        user: req.user._id,
        remarks: remarks || `Received in ${conditionStr} condition (GPS & Photo Verified)`,
        timestamp: new Date()
      });
      bc.ownershipHistory.push({
        user: claimed.requester,
        department: claimed.department,
        action: 'received',
        remarks: `Ownership transferred via transaction ${claimed.transactionId}`
      });
      bc.photos = bc.photos || [];
      bc.photos.push({ url: photoUrl, uploadedAt: new Date() });
      bc.gps = {
        lat,
        lng,
        address: receiverGeo.address || ''
      };
      await bc.save();
    }

    await AuditLog.create({
      companyId,
      action: 'RECEIVE',
      entity: 'Transaction',
      entityId: claimed.transactionId,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Physically received transaction ${claimed.transactionId}`,
    });

    res.json({ message: 'Transaction received and barcodes activated.', transaction: claimed });
  } catch (error) {
    console.error('Receive error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Assign Management Approver for a transaction
 */
exports.assignManagementApprover = async (req, res) => {
  try {
    const { id } = req.params;
    const { managementId } = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));
    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    if (!['draft', 'submitted', 'tl_approved'].includes(transaction.status)) {
      return res.status(400).json({ message: `Cannot assign management approver while transaction is in "${transaction.status}" status.` });
    }

    const userIdStr = String(req.user._id);
    const uRole = String(req.user.role || '').toLowerCase();
    const isAdminOrMgt = ['super_admin', 'superadmin', 'company_admin', 'admin', 'management', 'department_admin'].includes(uRole) || req.user.scope === 'GLOBAL';
    const isRequester = String(transaction.requester?._id || transaction.requester || '') === userIdStr;
    const isAssignedTL = String(transaction.teamLead?._id || transaction.teamLead || '') === userIdStr;
    const isSameDeptTL = uRole === 'team_lead' && transaction.department && req.user.department &&
      String(transaction.department?._id || transaction.department) === String(req.user.department?._id || req.user.department);

    if (!isAdminOrMgt && !isRequester && !isAssignedTL && !isSameDeptTL) {
      return res.status(403).json({ message: 'You are not authorized to assign a management approver for this transaction.' });
    }

    if (!managementId) {
      return res.status(400).json({ message: 'Management approver is required.' });
    }

    const User = require('../../../models/User');
    const mgtUser = await User.findOne({ _id: managementId, ...(companyId ? { companyId } : {}) }).populate('levelRef');
    if (!mgtUser || (!['department_admin', 'admin', 'super_admin', 'company_admin', 'management'].includes(mgtUser.role) && mgtUser.effectiveLevelNumber > 4)) {
      return res.status(400).json({ message: 'Selected user is not a valid manager or management-level approver.' });
    }

    transaction.managementApprover = managementId;
    if (!transaction.chatMembers.includes(managementId)) {
      transaction.chatMembers.push(managementId);
    }

    addTimeline(transaction, 'Management Assigned', `Management approver assigned: ${mgtUser.fullName}`, req.user._id);
    await transaction.save();

    // Send notification to the assigned management user
    await createNotification(
      companyId, managementId,
      'request_created',
      'Management Approval Required',
      `You have been assigned to approve request ${transaction.transactionId}`,
      transaction.transactionId
    );

    res.json({ message: 'Management approver assigned successfully.', transaction });
  } catch (error) {
    console.error('Assign management error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Requester Rejects Material Receipt
 */
exports.rejectReceipt = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));
    if (!transaction) return res.status(404).json({ message: 'Transaction not found.' });

    // Validate that the user is the requester or receiver (or super_admin)
    const requesterId = (transaction.requester?._id || transaction.requester)?.toString();
    const receiverId = (transaction.receiver?._id || transaction.receiver)?.toString();
    const isAuthorizedRequester = requesterId === req.user._id.toString() || receiverId === req.user._id.toString();
    if (!isAuthorizedRequester && req.user.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only the requester or receiver can reject this receipt.' });
    }

    // Verify it is a direct dispatch (must have no assigned handler)
    const isDirect = !transaction.handler && (String(transaction.dispatchMethod || 'direct').toLowerCase() === 'direct' || transaction.handlerStatus === 'dispatched_direct');
    if (!isDirect) {
      return res.status(400).json({ message: 'Receipt rejection is only allowed for direct store dispatches.' });
    }

    // Must be in dispatched status
    if (transaction.status !== 'dispatched') {
      return res.status(400).json({ message: 'Transaction must be in dispatched status to reject receipt.' });
    }

    // Extract string reason if it is an object
    let rejectionStr = reason;
    if (typeof reason === 'object' && reason !== null) {
      rejectionStr = reason.remarks || reason.reason || JSON.stringify(reason);
    }

    // Set transaction status to 'rejected'
    transaction.status = 'rejected';
    transaction.requesterRejected = true;
    transaction.rejectedDeliveryStatus = 'rejected_by_requester';
    transaction.rejectionReason = rejectionStr || 'Rejected by requester upon direct delivery';

    // Add timeline entry
    addTimeline(transaction, 'Request Rejected', `Direct delivery receipt rejected by requester: ${rejectionStr || 'No remarks'}`, req.user._id);

    // Set all barcodes to 'Cancelled' in Barcode collection
    await Barcode.updateMany(
      { ...(companyId ? { companyId } : {}), transactionId: transaction.transactionId },
      { status: 'Cancelled' }
    );

    // Update barcode status inside transaction materials barcodes list as well
    transaction.materials = transaction.materials.map(m => {
      if (m.barcodes) {
        m.barcodes = m.barcodes.map(b => {
          b.status = 'Cancelled';
          return b;
        });
      }
      return m;
    });

    await transaction.save();

    res.json({ message: 'Transaction rejected successfully.', data: transaction });
  } catch (error) {
    console.error('Reject receipt error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Store dispatches/registers a transaction request (fills barcodes, assigns handler or sends direct)
 */
exports.storeDispatchTransaction = async (req, res) => {
  try {
    const { transactionId } = req.params;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const {
      receiver,
      otherReceiverName,
      documentType,
      documentNumber,
      expectedReturnDate,
      priority,
      costCenter,
      dcType,
      materials,
      dispatchMethod,
      handlerId,
      otherHandlerName,
      remarks
    } = req.body;

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(transactionId, companyId));
    if (!transaction) return res.status(404).json({ message: 'Transaction not found.' });

    const authorizedStore = await isUserAuthorizedForStore(req.user, companyId, transaction);
    if (!authorizedStore) {
      return res.status(403).json({ message: 'Only authorized Store users can dispatch materials.' });
    }

    if (!['mgt_approved', 'store_accepted', 'ready_for_dispatch'].includes(transaction.status)) {
      return res.status(400).json({ message: `Transaction in "${transaction.status}" status cannot be dispatched. Management approval is required first.` });
    }

    if (!Array.isArray(materials) || materials.length === 0) {
      return res.status(400).json({ message: 'Materials with barcodes are required for store dispatch.' });
    }

    // Build requested quantity map to prevent dispatching more than requested
    const requestedQtyMap = new Map();
    let totalRequestedQty = 0;
    for (const reqMat of (transaction.materials || [])) {
      const key = String(reqMat.name || '').trim().toLowerCase();
      const q = Number(reqMat.quantity) || 0;
      requestedQtyMap.set(key, (requestedQtyMap.get(key) || 0) + q);
      totalRequestedQty += q;
    }

    // Validate barcodes and quantities
    let totalDispatchedQty = 0;
    for (const mat of materials) {
      const reqQty = Number(mat.quantity) || 0;
      if (!mat.name || reqQty < 1) {
        return res.status(400).json({ message: 'Each material needs a valid name and quantity >= 1.' });
      }
      if (!Array.isArray(mat.barcodes) || mat.barcodes.length !== reqQty) {
        return res.status(400).json({
          message: `Material "${mat.name}" requires ${reqQty} barcode(s). Got ${mat.barcodes?.length || 0}.`,
        });
      }
      const key = String(mat.name).trim().toLowerCase();
      if (requestedQtyMap.has(key) && reqQty > requestedQtyMap.get(key)) {
        return res.status(400).json({
          message: `Cannot dispatch quantity ${reqQty} for "${mat.name}" — exceeds requested quantity (${requestedQtyMap.get(key)}).`
        });
      }
      totalDispatchedQty += reqQty;
    }

    if (totalRequestedQty > 0 && totalDispatchedQty > totalRequestedQty) {
      return res.status(400).json({
        message: `Total dispatched quantity (${totalDispatchedQty}) exceeds total requested quantity (${totalRequestedQty}).`
      });
    }

    const allBarcodes = materials.flatMap((m) => m.barcodes.map((b) => String(typeof b === 'object' ? (b.barcode || b.code || '') : b).trim())).filter(Boolean);
    const uniqueBarcodes = new Set(allBarcodes);
    if (uniqueBarcodes.size !== allBarcodes.length || allBarcodes.length !== totalDispatchedQty) {
      return res.status(400).json({ message: 'Duplicate or empty barcodes entered.' });
    }

    const existingBarcodes = await Barcode.find({ ...(companyId ? { companyId } : {}), barcode: { $in: allBarcodes } });
    const REUSABLE_STATUSES = new Set(['Returned', 'Cancelled', 'Available', 'In Store', 'in_store']);

    for (const eb of existingBarcodes) {
      if (eb.quarantined) {
        return res.status(400).json({
          message: `Barcode "${eb.barcode}" is quarantined (${eb.returnCondition || 'damaged/missing'}) and must be cleared by Store TL before re-dispatch.`,
        });
      }
      const isSameTxn = (eb.transactionId && eb.transactionId === transaction.transactionId) || (eb.transaction && eb.transaction.toString() === transaction._id.toString());
      if (!isSameTxn && !REUSABLE_STATUSES.has(eb.status)) {
        return res.status(400).json({
          message: `Barcode "${eb.barcode}" is currently "${eb.status}" under another transaction (${eb.transactionId || 'unknown'}) and cannot be dispatched.`,
        });
      }
    }

    // Save receiver and document details
    transaction.receiver = receiver || undefined;
    transaction.otherReceiverName = otherReceiverName || '';
    transaction.documentType = documentType || 'RDC';
    transaction.documentNumber = documentNumber;
    transaction.expectedReturnDate = expectedReturnDate;
    transaction.priority = priority || 'medium';
    transaction.costCenter = costCenter || '';
    transaction.dcType = dcType || 'DC-Internal';
    transaction.remarks = remarks || '';
    if (req.body.photos) {
      transaction.photos = req.body.photos;
    }

    // Update materials array inside transaction
    transaction.materials = materials.map((m) => ({
      name: m.name,
      description: m.description || '',
      quantity: Number(m.quantity) || 1,
      unit: m.unit || 'pcs',
      price: Number(m.price) || 0,
      barcodes: m.barcodes.map((bcItem) => ({
        barcode: String(typeof bcItem === 'object' ? (bcItem.barcode || bcItem.code || '') : bcItem).trim(),
        status: 'pending_acceptance',
        owner: transaction.requester,
      })),
      photos: m.photos || [],
    }));

    // Register or update each barcode inside the Barcode collection
    for (const mat of materials) {
      for (const bcItem of mat.barcodes) {
        const bcStr = String(typeof bcItem === 'object' ? (bcItem.barcode || bcItem.code || '') : bcItem).trim();
        const existingBc = existingBarcodes.find(b => b.barcode === bcStr);
        if (existingBc) {
          existingBc.transactionId = transaction.transactionId;
          existingBc.transaction = transaction._id;
          existingBc.materialName = mat.name;
          existingBc.unit = mat.unit || existingBc.unit || 'pcs';
          existingBc.price = Number(mat.price) || existingBc.price || 0;
          existingBc.customerName = transaction.customerName || '';
          existingBc.purpose = transaction.purpose || '';
          existingBc.jobCardPhoto = transaction.jobCardPhoto || (transaction.jobCardPhotos?.[0] || '');
          existingBc.jobCardPhotos = transaction.jobCardPhotos || (transaction.jobCardPhoto ? [transaction.jobCardPhoto] : []);
          existingBc.previousJobCardPhoto = transaction.previousJobCardPhoto || (transaction.previousJobCardPhotos?.[0] || '');
          existingBc.previousJobCardPhotos = transaction.previousJobCardPhotos || (transaction.previousJobCardPhoto ? [transaction.previousJobCardPhoto] : []);
          existingBc.warrantyFormPhoto = transaction.warrantyFormPhoto || (transaction.warrantyFormPhotos?.[0] || '');
          existingBc.warrantyFormPhotos = transaction.warrantyFormPhotos || (transaction.warrantyFormPhoto ? [transaction.warrantyFormPhoto] : []);
          existingBc.status = 'pending_acceptance';
          existingBc.owner = transaction.requester;
          existingBc.ownerDepartment = transaction.department;
          // Clear stale previous-lifecycle state when re-issuing a returned/cancelled barcode
          existingBc.closeRequest = undefined;
          existingBc.returnCondition = '';
          existingBc.quarantined = false;
          existingBc.quarantineClearedBy = null;
          existingBc.quarantineClearedAt = null;
          existingBc.parentBarcode = null;
          existingBc.childBarcodes = [];
          existingBc.isSplit = false;
          existingBc.isExchangeChild = false;
          existingBc.exchangeFrom = null;
          existingBc.isMerged = false;
          existingBc.mergeChildren = [];
          existingBc.transferCount = 0;
          existingBc.photos = [];
          existingBc.documents = [];
          existingBc.gps = undefined;
          existingBc.ownershipHistory = existingBc.ownershipHistory || [];
          existingBc.ownershipHistory.push({
            user: transaction.requester,
            department: transaction.department,
            action: 'dispatched',
            remarks: `Re-dispatched from store for ${transaction.transactionId} - Pending requester acceptance`,
          });
          existingBc.history = existingBc.history || [];
          existingBc.history.push({
            action: 'Dispatched from Store',
            user: req.user._id,
            remarks: remarks || 'Re-dispatched from store - Pending requester acceptance',
            metadata: { transactionId: transaction.transactionId, cycleReset: true },
          });
          await existingBc.save();
        } else {
          await Barcode.create({
            companyId,
            barcode: bcStr,
            transactionId: transaction.transactionId,
            transaction: transaction._id,
            materialName: mat.name,
            unit: mat.unit || 'pcs',
            price: Number(mat.price) || 0,
            customerName: transaction.customerName || '',
            purpose: transaction.purpose || '',
            jobCardPhoto: transaction.jobCardPhoto || '',
            jobCardPhotos: transaction.jobCardPhotos || (transaction.jobCardPhoto ? [transaction.jobCardPhoto] : []),
            previousJobCardPhoto: transaction.previousJobCardPhoto || '',
            previousJobCardPhotos: transaction.previousJobCardPhotos || (transaction.previousJobCardPhoto ? [transaction.previousJobCardPhoto] : []),
            warrantyFormPhoto: transaction.warrantyFormPhoto || '',
            warrantyFormPhotos: transaction.warrantyFormPhotos || (transaction.warrantyFormPhoto ? [transaction.warrantyFormPhoto] : []),
            status: 'pending_acceptance',
            owner: transaction.requester,
            ownerDepartment: transaction.department,
            ownershipHistory: [
              {
                user: transaction.requester,
                department: transaction.department,
                action: 'created',
                remarks: 'Dispatched from store - Pending requester acceptance',
              },
            ],
            history: [
              {
                action: 'Dispatched from Store',
                user: req.user._id,
                remarks: remarks || 'Dispatched from store - Pending requester acceptance',
              },
            ],
          });
        }
      }
    }

    // Determine status and handler: case-insensitive check for handler dispatch
    const normalizedDispatchMethod = String(dispatchMethod || 'direct').trim().toLowerCase();
    const cleanOtherHandlerName = String(otherHandlerName || '').trim();
    const isOtherHandlerDispatch =
      normalizedDispatchMethod === 'handler' &&
      (String(handlerId || '').trim().toUpperCase() === 'OTHER' || (!handlerId && Boolean(cleanOtherHandlerName)));
    if (isOtherHandlerDispatch && !cleanOtherHandlerName) {
      return res.status(400).json({ message: 'Please enter the external handler name.' });
    }
    const isHandlerDispatch = normalizedDispatchMethod === 'handler' && Boolean(handlerId) && !isOtherHandlerDispatch;
    let handlerUser = null;
    if (isHandlerDispatch) {
      const User = require('../../../models/User');
      handlerUser = await User.findOne({ _id: handlerId, ...(companyId ? { companyId } : {}) });
      if (!handlerUser) {
        return res.status(404).json({ message: 'Selected handler user not found in this company.' });
      }
    }

    transaction.dispatchMethod = (isHandlerDispatch || isOtherHandlerDispatch) ? 'handler' : 'direct';
    transaction.dispatchedAt = new Date();
    transaction.dispatchedBy = req.user._id;

    if (isHandlerDispatch) {
      transaction.status = 'handler_assigned';
      transaction.handler = handlerId;
      transaction.otherHandlerName = '';
      if (!transaction.chatMembers.includes(handlerId)) {
        transaction.chatMembers.push(handlerId);
      }
      const handlerName = handlerUser.fullName || handlerUser.name || 'Handler';
      addTimeline(transaction, 'Handler Assigned', `Handler Assigned: ${handlerName}. Remarks: Assigned handler for delivery`, req.user._id, { handlerId });
    } else if (isOtherHandlerDispatch) {
      transaction.status = 'dispatched';
      transaction.handler = null;
      transaction.otherHandlerName = cleanOtherHandlerName;
      transaction.handlerAccepted = false;
      transaction.handlerStatus = 'external_dispatched';
      addTimeline(transaction, 'Dispatched via External Handler', `Materials dispatched via external handler (${cleanOtherHandlerName}) directly to requester`, req.user._id, { otherHandlerName: cleanOtherHandlerName });
    } else {
      transaction.status = 'dispatched';
      transaction.handler = null;
      transaction.otherHandlerName = '';
      addTimeline(transaction, 'Dispatched', 'Materials dispatched direct to requester', req.user._id);
    }

    await transaction.save();

    // Create notifications (single notification per recipient)
    await createNotification(
      companyId, transaction.requester,
      'material_dispatched',
      'Materials Dispatched',
      `Your request ${transaction.transactionId} has been dispatched from store.`,
      transaction.transactionId
    );

    if (isHandlerDispatch) {
      await createNotification(
        companyId, handlerId,
        'handler_assigned',
        'Handler Job Assigned',
        `You have been assigned to deliver request ${transaction.transactionId}`,
        transaction.transactionId
      );
    }

    await AuditLog.create({
      companyId,
      action: 'DISPATCH',
      entity: 'Transaction',
      entityId: transaction.transactionId,
      user: req.user._id,
      userName: req.user.fullName,
      description: `Dispatched transaction ${transaction.transactionId} via ${transaction.dispatchMethod}`,
    });

    res.json({ message: 'Transaction dispatched successfully.', transaction });
  } catch (error) {
    console.error('Store dispatch transaction error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

/**
 * Update transaction (allows editing and resubmitting requests)
 */
exports.updateTransaction = async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;

    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId));
    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    const allowedStatuses = ['submitted', 'draft', 'rejected'];
    if (!allowedStatuses.includes(transaction.status)) {
      return res.status(400).json({
        message: `Cannot edit request. Current status is "${transaction.status.toUpperCase()}", which means it is already approved or being processed.`,
      });
    }

    if (transaction.status === 'rejected' && (transaction.requesterRejected || transaction.rejectedDeliveryStatus)) {
      return res.status(400).json({
        message: 'Cannot edit or resubmit a transaction that was rejected at delivery. Please create a new request.',
      });
    }

    const requesterId = (transaction.requester?._id || transaction.requester)?.toString();
    const uRole = String(req.user.role || '').toLowerCase();
    const isAdmin = ['super_admin', 'superadmin', 'company_admin', 'admin'].includes(uRole) || req.user.scope === 'GLOBAL';
    if (requesterId !== req.user._id.toString() && !isAdmin) {
      return res.status(403).json({ message: 'You are not authorized to edit this transaction.' });
    }

    // Validate materials payload before mutating transaction
    if (updates.materials !== undefined) {
      if (!Array.isArray(updates.materials) || updates.materials.length === 0) {
        return res.status(400).json({ message: 'At least one material is required.' });
      }
      const seenNames = new Set();
      for (const mat of updates.materials) {
        const mName = String(mat?.name || mat?.materialName || '').trim();
        const qtyNum = Number(mat?.quantity ?? mat?.qty);
        if (!mName || !Number.isFinite(qtyNum) || qtyNum < 1) {
          return res.status(400).json({ message: 'Each material needs a valid name and quantity >= 1.' });
        }
        const normKey = mName.toLowerCase();
        if (seenNames.has(normKey)) {
          return res.status(400).json({ message: `Duplicate material "${mName}" in the same request. Combine quantities into one entry.` });
        }
        seenNames.add(normKey);
      }
    }

    // Update attributes
    if (updates.receiver !== undefined) transaction.receiver = updates.receiver || undefined;
    if (updates.otherReceiverName !== undefined) transaction.otherReceiverName = updates.otherReceiverName || '';
    if (updates.documentType !== undefined) transaction.documentType = updates.documentType;
    if (updates.documentNumber !== undefined) transaction.documentNumber = updates.documentNumber;
    if (updates.expectedReturnDate !== undefined) transaction.expectedReturnDate = updates.expectedReturnDate;
    if (updates.dueDate !== undefined) transaction.dueDate = updates.dueDate;
    if (updates.costCenter !== undefined) transaction.costCenter = updates.costCenter;
    if (updates.dcType !== undefined) transaction.dcType = updates.dcType;
    if (updates.description !== undefined) transaction.description = updates.description;
    if (updates.customerName !== undefined) transaction.customerName = updates.customerName ? String(updates.customerName).trim() : '';
    if (updates.purpose !== undefined) transaction.purpose = updates.purpose ? String(updates.purpose).trim() : '';
    if (updates.printerInfo !== undefined) {
      transaction.printerInfo = {
        printerType: String(updates.printerInfo?.printerType || '').trim(),
        serialNumber: String(updates.printerInfo?.serialNumber || '').trim(),
        barcode: String(updates.printerInfo?.barcode || '').trim(),
      };
    }
    if (updates.jobCardPhotos !== undefined) {
      transaction.jobCardPhotos = Array.isArray(updates.jobCardPhotos) ? updates.jobCardPhotos.map(s => String(s).trim()).filter(Boolean) : [];
      if (updates.jobCardPhoto === undefined) {
        transaction.jobCardPhoto = transaction.jobCardPhotos[0] || '';
      }
    }
    if (updates.jobCardPhoto !== undefined) {
      transaction.jobCardPhoto = updates.jobCardPhoto ? String(updates.jobCardPhoto).trim() : '';
      if (transaction.jobCardPhoto && (!transaction.jobCardPhotos || !transaction.jobCardPhotos.length)) {
        transaction.jobCardPhotos = [transaction.jobCardPhoto];
      }
    }
    if (updates.previousJobCardPhotos !== undefined) {
      transaction.previousJobCardPhotos = Array.isArray(updates.previousJobCardPhotos) ? updates.previousJobCardPhotos.map(s => String(s).trim()).filter(Boolean) : [];
      if (updates.previousJobCardPhoto === undefined) {
        transaction.previousJobCardPhoto = transaction.previousJobCardPhotos[0] || '';
      }
    }
    if (updates.previousJobCardPhoto !== undefined) {
      transaction.previousJobCardPhoto = updates.previousJobCardPhoto ? String(updates.previousJobCardPhoto).trim() : '';
      if (transaction.previousJobCardPhoto && (!transaction.previousJobCardPhotos || !transaction.previousJobCardPhotos.length)) {
        transaction.previousJobCardPhotos = [transaction.previousJobCardPhoto];
      }
    }
    if (updates.warrantyFormPhotos !== undefined) {
      transaction.warrantyFormPhotos = Array.isArray(updates.warrantyFormPhotos) ? updates.warrantyFormPhotos.map(s => String(s).trim()).filter(Boolean) : [];
      if (updates.warrantyFormPhoto === undefined) {
        transaction.warrantyFormPhoto = transaction.warrantyFormPhotos[0] || '';
      }
    }
    if (updates.warrantyFormPhoto !== undefined) {
      transaction.warrantyFormPhoto = updates.warrantyFormPhoto ? String(updates.warrantyFormPhoto).trim() : '';
      if (transaction.warrantyFormPhoto && (!transaction.warrantyFormPhotos || !transaction.warrantyFormPhotos.length)) {
        transaction.warrantyFormPhotos = [transaction.warrantyFormPhoto];
      }
    }
    // Keep transaction.photos in sync when any proof attachment array was edited
    if (
      updates.jobCardPhotos !== undefined ||
      updates.jobCardPhoto !== undefined ||
      updates.previousJobCardPhotos !== undefined ||
      updates.previousJobCardPhoto !== undefined ||
      updates.warrantyFormPhotos !== undefined ||
      updates.warrantyFormPhoto !== undefined
    ) {
      const nonProofPhotos = (transaction.photos || []).filter((p) => {
        const addr = String(p?.metadata?.address || '');
        return !/job\s*card|warranty\s*form/i.test(addr);
      });
      transaction.photos = [
        ...nonProofPhotos,
        ...(transaction.jobCardPhotos || []).map((url) => ({ url, metadata: { address: 'Job Card Attachment' } })),
        ...(transaction.previousJobCardPhotos || []).map((url) => ({ url, metadata: { address: 'Job Card Attachment' } })),
        ...(transaction.warrantyFormPhotos || []).map((url) => ({ url, metadata: { address: 'Warranty Form Attachment' } })),
      ];
    }
    if (updates.remarks !== undefined) transaction.remarks = updates.remarks;
    // Prevent non-admin requesters from clearing or bypassing an assigned Team Lead
    if (updates.teamLeadId !== undefined) {
      if (isAdmin) {
        transaction.teamLead = updates.teamLeadId || null;
      } else if (updates.teamLeadId && mongoose.Types.ObjectId.isValid(updates.teamLeadId) && String(updates.teamLeadId) !== String(req.user._id)) {
        if (!transaction.teamLead) {
          transaction.teamLead = updates.teamLeadId;
        }
      }
    }
    if (updates.managementApproverId !== undefined) {
      if (isAdmin) {
        transaction.managementApprover = updates.managementApproverId || null;
      } else if (updates.managementApproverId && mongoose.Types.ObjectId.isValid(updates.managementApproverId)) {
        transaction.managementApprover = updates.managementApproverId;
      }
    }

    // Ensure assigned TL and Management Approver are included in chatMembers
    if (!Array.isArray(transaction.chatMembers)) transaction.chatMembers = [];
    if (transaction.teamLead && !transaction.chatMembers.some((m) => String(m) === String(transaction.teamLead))) {
      transaction.chatMembers.push(transaction.teamLead);
    }
    if (transaction.managementApprover && !transaction.chatMembers.some((m) => String(m) === String(transaction.managementApprover))) {
      transaction.chatMembers.push(transaction.managementApprover);
    }

    if (updates.materials !== undefined && Array.isArray(updates.materials)) {
      transaction.materials = updates.materials.map(m => {
        const qty = Number(m.quantity ?? m.qty) || 1;
        const normalizedUnits = Array.isArray(m.units)
          ? m.units.slice(0, qty).map((u) => ({
              customerName: String(u?.customerName || '').trim(),
              printerInfo: {
                printerType: String(u?.printerInfo?.printerType || u?.printerType || '').trim(),
                serialNumber: String(u?.printerInfo?.serialNumber || u?.serialNumber || '').trim(),
                barcode: String(u?.printerInfo?.barcode || u?.barcode || '').trim(),
              },
            }))
          : [];
        return {
          name: String(m.name || m.materialName || '').trim(),
          description: m.description || '',
          quantity: qty,
          unit: m.unit || 'pcs',
          price: Number(m.price || m.rate) || 0,
          units: normalizedUnits,
          barcodes: m.barcodes || []
        };
      });
      transaction.totalItems = transaction.materials.reduce((sum, m) => sum + (Number(m.quantity) || 1), 0);
      transaction.activeItems = transaction.materials.some(m => Array.isArray(m.barcodes) && m.barcodes.length > 0)
        ? transaction.totalItems
        : 0;
    }

    // If transaction was rejected by TL/Management, reset status to submitted so it restarts approval flow
    const wasRejected = transaction.status === 'rejected';
    if (wasRejected) {
      transaction.status = 'submitted';
      transaction.rejectionReason = '';
      transaction.approvalChain = [];
      addTimeline(transaction, 'Request Resubmitted', 'Requester edited and resubmitted the rejected request for approval', req.user._id);
    } else {
      addTimeline(transaction, 'Request Updated', 'Requester edited transaction details', req.user._id);
    }

    await transaction.save();

    if (wasRejected) {
      const nextApproverId = transaction.teamLead || transaction.managementApprover;
      const actorName = req.user.fullName || req.user.name || 'Requester';
      if (nextApproverId && String(nextApproverId) !== String(req.user._id)) {
        try {
          await createNotification(
            companyId,
            nextApproverId,
            'request_submitted',
            'Material Request Resubmitted',
            `${actorName} edited and resubmitted rejected material request ${transaction.transactionId} for your approval.`,
            transaction.transactionId
          );
        } catch (notifErr) {
          console.warn('Could not notify approver on resubmit:', notifErr.message);
        }
      }

      try {
        await AuditLog.create({
          companyId,
          action: 'REQUEST_RESUBMITTED',
          entity: 'Transaction',
          entityId: transaction.transactionId,
          user: req.user._id,
          userName: actorName,
          description: `Edited and resubmitted rejected material request ${transaction.transactionId}`,
        });
      } catch (auditErr) {
        console.warn('Could not write resubmit audit log:', auditErr.message);
      }
    }

    res.json({
      message: wasRejected ? 'Material request edited and resubmitted for approval.' : 'Transaction updated successfully.',
      transaction,
    });
  } catch (error) {
    console.error('Update transaction error:', error);
    res.status(500).json({ message: 'Server error updating transaction.' });
  }
};

exports.exportTransactionToExcel = async (req, res) => {
  try {
    const ExcelJS = require('exceljs');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(req.params.id, companyId))
      .populate('requester', 'fullName employeeId')
      .populate('receiver', 'fullName employeeId')
      .populate('handler', 'fullName employeeId')
      .populate('department', 'name code');

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Material Movement System';
    workbook.created = new Date();

    const worksheet = workbook.addWorksheet(`Challan_${transaction.transactionId}`);

    worksheet.columns = [
      { header: 'Field', key: 'field', width: 25 },
      { header: 'Value', key: 'value', width: 55 },
    ];

    // Header styling
    worksheet.getRow(1).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
    });

    worksheet.addRow({ field: 'Transaction ID', value: transaction.transactionId });
    worksheet.addRow({ field: 'Status', value: transaction.status.toUpperCase() });
    worksheet.addRow({ field: 'Document Type', value: transaction.documentType || 'N/A' });
    worksheet.addRow({ field: 'Document Number', value: transaction.documentNumber || 'N/A' });
    worksheet.addRow({ field: 'Date Created', value: new Date(transaction.createdAt).toLocaleDateString('en-IN') });
    worksheet.addRow({ field: 'Expected Return Date', value: transaction.expectedReturnDate ? new Date(transaction.expectedReturnDate).toLocaleDateString('en-IN') : 'N/A' });
    worksheet.addRow({ field: 'Cost Center', value: transaction.costCenter || 'N/A' });
    worksheet.addRow({ field: 'DC Type', value: transaction.dcType || 'N/A' });
    worksheet.addRow({ field: 'Description / Purpose', value: transaction.description || '-' });
    worksheet.addRow({ field: 'Remarks', value: transaction.remarks || '-' });

    // Sender Details
    worksheet.addRow({ field: '--- Sender / Requester Details ---', value: '' });
    worksheet.addRow({ field: 'Name', value: transaction.requester?.fullName || 'N/A' });
    worksheet.addRow({ field: 'Employee ID', value: transaction.requester?.employeeId || 'N/A' });
    worksheet.addRow({ field: 'Department', value: transaction.department?.name || 'N/A' });

    // Receiver Details
    worksheet.addRow({ field: '--- Receiver Details ---', value: '' });
    worksheet.addRow({ field: 'Name', value: transaction.receiver?.fullName || transaction.otherReceiverName || 'N/A' });
    worksheet.addRow({ field: 'Employee ID', value: transaction.receiver?.employeeId || 'N/A' });

    // Handler Details
    if (transaction.handler || transaction.otherHandlerName) {
      worksheet.addRow({ field: '--- Handler Details ---', value: '' });
      worksheet.addRow({ field: 'Name', value: transaction.handler?.fullName || transaction.otherHandlerName || 'N/A' });
      worksheet.addRow({ field: 'Employee ID', value: transaction.handler?.employeeId || (transaction.otherHandlerName ? 'External' : 'N/A') });
    }

    // Materials Breakdown
    worksheet.addRow({ field: '--- Materials Breakdown ---', value: '' });
    let grandTotal = 0;
    transaction.materials.forEach((mat, index) => {
      const price = mat.price || 0;
      const quantity = mat.quantity || 0;
      const total = price * quantity;
      grandTotal += total;

      worksheet.addRow({
        field: `Material ${index + 1}`,
        value: `${mat.name} - ${quantity} ${mat.unit} - Price: ₹${price} - Total: ₹${total}`
      });
      if (mat.description) {
        worksheet.addRow({ field: '  Description', value: mat.description });
      }
      if (mat.barcodes && mat.barcodes.length > 0) {
        const barcodesStr = mat.barcodes.map(b => b.barcode).join(', ');
        worksheet.addRow({ field: '  Barcodes', value: barcodesStr });
      }
    });

    worksheet.addRow({ field: 'Grand Total', value: `₹${grandTotal.toLocaleString('en-IN')}` });

    // Style data rows
    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        row.eachCell((cell) => {
          cell.border = { top: { style: 'thin', color: { argb: 'FFD1D5DB' } }, bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } }, left: { style: 'thin', color: { argb: 'FFD1D5DB' } }, right: { style: 'thin', color: { argb: 'FFD1D5DB' } } };
          cell.alignment = { vertical: 'middle' };
        });
      }
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=Challan_${transaction.transactionId}.xlsx`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Export transaction to excel error:', error);
    res.status(500).json({ message: 'Failed to export transaction to Excel.', error: error.message });
  }
};

exports.exportTransactionToPDF = async (req, res) => {
  try {
    const PDFDocument = require('pdfkit');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(req.params.id, companyId))
      .populate('requester', 'fullName employeeId')
      .populate('receiver', 'fullName employeeId')
      .populate('handler', 'fullName employeeId')
      .populate('department', 'name code');

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    const doc = new PDFDocument({ margin: 50 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=Challan_${transaction.transactionId}.pdf`);

    doc.pipe(res);

    // Title
    doc
      .fontSize(20)
      .text('Material Movement Challan', { align: 'center' })
      .moveDown();

    // General Details
    doc.fontSize(14).text('General Details', { underline: true });
    doc.fontSize(11).moveDown(0.5);
    doc.text(`Transaction ID: ${transaction.transactionId}`);
    doc.text(`Status: ${transaction.status.toUpperCase()}`);
    doc.text(`Document Type: ${transaction.documentType || 'N/A'}`);
    doc.text(`Document Number: ${transaction.documentNumber || 'N/A'}`);
    doc.text(`Created Date: ${new Date(transaction.createdAt).toLocaleDateString('en-IN')} ${new Date(transaction.createdAt).toLocaleTimeString('en-IN')}`);
    doc.text(`Expected Return Date: ${transaction.expectedReturnDate ? new Date(transaction.expectedReturnDate).toLocaleDateString('en-IN') : 'N/A'}`);
    doc.text(`Cost Center: ${transaction.costCenter || 'N/A'}`);
    doc.text(`DC Type: ${transaction.dcType || 'N/A'}`);
    doc.text(`Purpose: ${transaction.description || '-'}`);
    doc.text(`Remarks: ${transaction.remarks || '-'}`);
    doc.moveDown();

    // Sender & Receiver Details
    doc.fontSize(14).text('Parties Details', { underline: true });
    doc.fontSize(11).moveDown(0.5);
    doc.text(`Sender (Requester): ${transaction.requester?.fullName || 'N/A'} (Emp ID: ${transaction.requester?.employeeId || 'N/A'})`);
    doc.text(`Sender Department: ${transaction.department?.name || 'N/A'}`);
    doc.text(`Receiver: ${transaction.receiver?.fullName || transaction.otherReceiverName || 'N/A'} (Emp ID: ${transaction.receiver?.employeeId || 'N/A'})`);
    if (transaction.handler || transaction.otherHandlerName) {
      doc.text(`Handler Assigned: ${transaction.handler?.fullName || transaction.otherHandlerName || 'N/A'} (${transaction.handler ? `Emp ID: ${transaction.handler?.employeeId || 'N/A'}` : 'External'})`);
    }
    doc.moveDown();

    // Materials List
    doc.fontSize(14).text('Materials Breakdown', { underline: true });
    doc.fontSize(11).moveDown(0.5);

    let grandTotal = 0;
    if (transaction.materials && transaction.materials.length > 0) {
      transaction.materials.forEach((mat, index) => {
        const price = mat.price || 0;
        const quantity = mat.quantity || 0;
        const total = price * quantity;
        grandTotal += total;

        doc.text(`Material ${index + 1}: ${mat.name} - ${quantity} ${mat.unit} - Price: ₹${price} - Total: ₹${total}`, { bold: true });
        if (mat.description) doc.text(`  Description: ${mat.description}`);
        if (mat.barcodes && mat.barcodes.length > 0) {
          const barcodesStr = mat.barcodes.map(b => b.barcode).join(', ');
          doc.text(`  Barcodes: ${barcodesStr}`);
        }
        doc.moveDown(0.5);
      });
      doc.moveDown();
      doc.fontSize(13).text(`Grand Total: ₹${grandTotal.toLocaleString('en-IN')}`, { align: 'right' });
    } else {
      doc.text('No materials listed.');
    }

    doc.end();
  } catch (error) {
    console.error('Export transaction to pdf error:', error);
    res.status(500).json({ message: 'Failed to export transaction to PDF.', error: error.message });
  }
};

exports.deleteTransaction = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const transaction = await Transaction.findOne(getQueryByIdOrTxnId(req.params.id, companyId));

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction request not found.' });
    }

    // Only allow deletion if the request status is "submitted" (before Team Lead approval)
    if (transaction.status !== 'submitted' && transaction.status !== 'draft') {
      return res.status(400).json({
        message: `Cannot delete request. Current status is "${transaction.status.toUpperCase()}", which means it is already processed or approved.`,
      });
    }

    // Check if the current user is the owner (requester) of the transaction, or a super admin
    const requesterId = (transaction.requester?._id || transaction.requester)?.toString();
    const isOwner = requesterId === req.user._id.toString();
    const isSuperAdmin = ['super_admin', 'superadmin'].includes(String(req.user?.role || '').toLowerCase()) || req.user?.scope === 'GLOBAL';

    if (!isOwner && !isSuperAdmin) {
      return res.status(403).json({ message: 'You are not authorized to delete this transaction request.' });
    }

    // Perform deletion
    await Transaction.deleteOne({ _id: transaction._id });

    // Clean up associated barcodes (if any are linked to this transaction)
    await Barcode.deleteMany({ transaction: transaction._id });

    res.json({
      success: true,
      message: 'Transaction request deleted successfully.',
    });
  } catch (error) {
    console.error('Delete transaction error:', error);
    res.status(500).json({ message: 'Failed to delete transaction request.', error: error.message });
  }
};

/**
 * GET dynamic workflow context & feature flags for a transaction or module
 */
exports.getWorkflowContext = async (req, res) => {
  try {
    const { id } = req.params;
    const workflowEngine = require('../../../services/workflowEngine');

    let transaction = null;
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    if (id && id !== 'new') {
      transaction = await Transaction.findOne(getQueryByIdOrTxnId(id, companyId)).populate('requester');
    }
    const requester = transaction?.requester || req.user;
    const payload = transaction ? {
      amount: transaction.materials?.reduce((sum, m) => sum + (m.price || 0) * (m.quantity || 1), 0),
      documentType: transaction.documentType,
      department: transaction.department,
      status: transaction.status,
    } : (req.query || {});

    const context = await workflowEngine.getWorkflowContext('Material', payload, requester);
    return res.status(200).json({ success: true, context });
  } catch (error) {
    console.error('getWorkflowContext error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

