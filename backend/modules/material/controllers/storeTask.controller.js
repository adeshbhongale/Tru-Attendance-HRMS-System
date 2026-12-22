const mongoose = require('mongoose');
const StoreTask = require('../models/StoreTask');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const Transaction = require('../models/Transaction');
const Return = require('../models/Return');
const Barcode = require('../models/Barcode');
const ActivityLog = require('../models/ActivityLog');
const AuditLog = require('../models/AuditLog');
const { createTallyGodownTransfer } = require('./tally.controller');
const { getStoreTallyConfig } = require('../services/tallyConfig.service');
const {
  PENDING_SYNC_VOUCHER_MARKER,
  enqueuePendingVoucher,
  executeOrQueueVoucher,
} = require('../services/tallyVoucherQueue.service');
const ErrorResponse = require('../../../utils/errorResponse');
const Notification = require('../../../models/Notification');
const { emitToUser } = require('../../../config/socket');

const { notifyMaterialUser } = require('../services/materialNotification.service');

const sendNotification = async (companyId, userId, type, title, message, transactionId) => {
  return notifyMaterialUser({
    companyId,
    userId,
    type,
    title,
    message,
    transactionId,
  });
};

// @desc    Get task by transaction ID
// @route   GET /api/v1/material/store-tasks/transaction/:txnId
// @access  Private
exports.getTaskByTransaction = async (req, res, next) => {
  try {
    const mongoose = require('mongoose');
    let txnId = req.params.txnId;
    let targetTxnObjectId = null;

    const companyId = req.user?.companyId || req.tenant?.companyId || null;
    const companyQuery = companyId ? { companyId } : {};
    let taskTypeParam = (req.query.taskType || '').toUpperCase().trim();
    let taskTypeQuery = taskTypeParam ? { taskType: taskTypeParam } : {};

    if (mongoose.isValidObjectId(txnId)) {
      targetTxnObjectId = txnId;
      if (!taskTypeParam) {
        const txnDoc = await Transaction.findOne({ _id: txnId, ...companyQuery }).select('status');
        if (txnDoc) {
          if (txnDoc.status === 'ready_for_return_checklist') {
            taskTypeQuery = { taskType: 'RETURN' };
          } else if (txnDoc.status === 'ready_for_dispatch_checklist') {
            taskTypeQuery = { taskType: 'DISPATCH' };
          }
        }
      }
    } else {
      const txnDoc = await Transaction.findOne({
        ...companyQuery,
        transactionId: txnId
      }).select('_id status');
      if (txnDoc) {
        targetTxnObjectId = txnDoc._id;
        if (!taskTypeParam) {
          if (txnDoc.status === 'ready_for_return_checklist') {
            taskTypeQuery = { taskType: 'RETURN' };
          } else if (txnDoc.status === 'ready_for_dispatch_checklist') {
            taskTypeQuery = { taskType: 'DISPATCH' };
          }
        }
      }
    }

    let storeTask = null;

    // 1. If looking for a Return task and txnId or query has returnId
    const directReturnId = req.query.returnId || (taskTypeParam === 'RETURN' && mongoose.isValidObjectId(txnId) ? txnId : null);
    if (directReturnId && mongoose.isValidObjectId(directReturnId)) {
      storeTask = await StoreTask.findOne({
        $or: [{ returnId: directReturnId }, { returnIds: directReturnId }],
        ...companyQuery
      })
      .sort({ updatedAt: -1 })
      .populate('assignedTo', 'fullName name employeeId role')
      .populate({
        path: 'transactionId',
        populate: [
          { path: 'requester', select: 'fullName name employeeId department' },
          { path: 'handler', select: 'fullName name employeeId' },
          { path: 'store', select: 'fullName name employeeId' },
        ]
      })
      .populate({
        path: 'returnId',
        populate: [
          { path: 'fromUser', select: 'fullName name employeeId department' },
          { path: 'returnHandler', select: 'fullName name employeeId' },
        ]
      })
      .populate({
        path: 'returnIds',
        populate: [
          { path: 'fromUser', select: 'fullName name employeeId department' },
          { path: 'returnHandler', select: 'fullName name employeeId' },
        ]
      });
    }

    // 2. Query by targetTxnObjectId matching taskType if requested, newest first
    if (!storeTask && targetTxnObjectId) {
      storeTask = await StoreTask.findOne({
        transactionId: targetTxnObjectId,
        ...taskTypeQuery,
        ...companyQuery
      })
      .sort({ updatedAt: -1 })
      .populate('assignedTo', 'fullName name employeeId role')
      .populate({
        path: 'transactionId',
        populate: [
          { path: 'requester', select: 'fullName name employeeId department' },
          { path: 'handler', select: 'fullName name employeeId' },
          { path: 'store', select: 'fullName name employeeId' },
        ]
      })
      .populate({
        path: 'returnId',
        populate: [
          { path: 'fromUser', select: 'fullName name employeeId department' },
          { path: 'returnHandler', select: 'fullName name employeeId' },
        ]
      })
      .populate({
        path: 'returnIds',
        populate: [
          { path: 'fromUser', select: 'fullName name employeeId department' },
          { path: 'returnHandler', select: 'fullName name employeeId' },
        ]
      });
    }

    // 3. Fallback: If not found by transactionId, check if txnId matches returnId or returnIds
    if (!storeTask) {
      const queryList = [];
      if (mongoose.isValidObjectId(txnId)) {
        queryList.push({ returnId: txnId }, { returnIds: txnId });
      }

      const retDoc = await Return.findOne({
        $or: [
          { transactionId: txnId },
          { bulkReturnId: txnId },
          { barcode: txnId },
          ...(mongoose.isValidObjectId(txnId) ? [{ _id: txnId }] : [])
        ]
      });

      if (retDoc) {
        queryList.push({ returnId: retDoc._id }, { returnIds: retDoc._id });
        if (retDoc.transactionId && !taskTypeParam) {
          const pTxn = await Transaction.findOne({ transactionId: retDoc.transactionId });
          if (pTxn) queryList.push({ transactionId: pTxn._id });
        }
      }

      if (queryList.length > 0) {
        storeTask = await StoreTask.findOne({
          $or: queryList,
          ...taskTypeQuery,
          ...companyQuery
        })
        .sort({ updatedAt: -1 })
        .populate('assignedTo', 'fullName name employeeId role')
        .populate({
          path: 'transactionId',
          populate: [
            { path: 'requester', select: 'fullName name employeeId department' },
            { path: 'handler', select: 'fullName name employeeId' },
            { path: 'store', select: 'fullName name employeeId' },
          ]
        })
        .populate({
          path: 'returnId',
          populate: [
            { path: 'fromUser', select: 'fullName name employeeId department' },
            { path: 'returnHandler', select: 'fullName name employeeId' },
          ]
        })
        .populate({
          path: 'returnIds',
          populate: [
            { path: 'fromUser', select: 'fullName name employeeId department' },
            { path: 'returnHandler', select: 'fullName name employeeId' },
          ]
        });
      }
    }

    if (!storeTask) {
      return res.status(200).json({ success: true, data: null });
    }

    res.status(200).json({ success: true, data: storeTask });
  } catch (error) {
    next(error);
  }
};

const getStoreAuthContext = async (user, companyId) => {
  const uRole = String(user?.role || '').toLowerCase().trim();
  const uRoleNorm = uRole.replace(/[-_ ]/g, '');
  const uRoleCode = String(user?.roleCode || '').toUpperCase().trim();
  const uAdminType = String(user?.departmentAdminType || user?.adminType || '').toLowerCase().trim();
  const userIdStr = String(user?._id || user?.id || '');

  const isAdmin =
    ['super_admin', 'superadmin', 'company_admin', 'admin', 'tcsa1'].includes(uRole) ||
    ['superadmin', 'companyadmin', 'admin'].includes(uRoleNorm) ||
    ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'ADMIN'].includes(uRoleCode) ||
    user?.isSuperAdmin === true ||
    user?.isAdmin === true ||
    user?.scope === 'GLOBAL';

  const storeConfig = companyId ? await StoreConfiguration.findOne({ companyId }) : null;
  const cfgTlId = storeConfig?.teamLead
    ? String(typeof storeConfig.teamLead === 'object' ? (storeConfig.teamLead._id || storeConfig.teamLead.id) : storeConfig.teamLead)
    : '';
  const isConfiguredStoreTL = Boolean(cfgTlId && cfgTlId === userIdStr);
  const isConfiguredStoreEmp = Array.isArray(storeConfig?.employees) && storeConfig.employees.some(
    (e) => String(typeof e === 'object' ? (e._id || e.id) : e) === userIdStr
  );
  const isStoreRole =
    ['store', 'store_admin', 'store_manager', 'tcstr1'].includes(uRole) ||
    ['storeadmin', 'storemanager'].includes(uRoleNorm) ||
    ['STORE_ADMIN', 'TCSTR1', 'TCST7A'].includes(uRoleCode) ||
    (uRole === 'department_admin' && uAdminType === 'store');

  return {
    storeConfig,
    isAdmin,
    isConfiguredStoreTL,
    isConfiguredStoreEmp,
    isStoreRole,
    isStoreUser: isAdmin || isConfiguredStoreTL || isConfiguredStoreEmp || isStoreRole,
    isStoreTLOrAdmin: isAdmin || isConfiguredStoreTL || isStoreRole
  };
};

// @desc    Assign / Escalate a task
// @route   POST /api/v1/material/store-tasks/escalate
// @access  Private (Store TL)
exports.escalateTask = async (req, res, next) => {
  try {
    const { transactionId, taskType, returnId, returnIds, assignedTo } = req.body;
    const mongoose = require('mongoose');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId ? { companyId } : {};

    const auth = await getStoreAuthContext(req.user, companyId);
    if (!auth.isStoreUser) {
      return next(new ErrorResponse('Not authorized. Only Store users can escalate or assign store tasks.', 403));
    }

    if (!assignedTo || !mongoose.isValidObjectId(assignedTo)) {
      return next(new ErrorResponse('Valid assignedTo store user ID is required.', 400));
    }

    const normalizedTaskType = String(taskType || 'DISPATCH').toUpperCase().trim();

    // Resolve Transaction ObjectId if provided (tenant-scoped)
    let targetTxn = null;
    if (transactionId) {
      if (mongoose.isValidObjectId(transactionId)) {
        targetTxn = await Transaction.findOne({ _id: transactionId, ...companyQuery });
      }
      if (!targetTxn) {
        targetTxn = await Transaction.findOne({ transactionId: String(transactionId), ...companyQuery });
      }
    }

    // Only bind returnId/returnIds for RETURN tasks — never pollute DISPATCH tasks with a transaction ID
    const retIds = normalizedTaskType === 'RETURN'
      ? ((Array.isArray(returnIds) && returnIds.length > 0) ? returnIds : (returnId ? [returnId] : []))
          .filter((id) => mongoose.isValidObjectId(id))
      : [];

    if (normalizedTaskType === 'RETURN') {
      if (retIds.length === 0) {
        return next(new ErrorResponse('At least one valid return request ID is required to escalate a return task.', 400));
      }
      const targetReturns = await Return.find({
        _id: { $in: retIds },
        status: { $nin: ['completed', 'rejected', 'cancelled'] },
        ...companyQuery,
      }).select('barcode status returnMethod returnHandler otherHandlerName').lean();
      if (targetReturns.length === 0) {
        return next(new ErrorResponse('No active return requests found for this return task.', 400));
      }
      const undeliveredHandlerRet = targetReturns.find(
        (r) =>
          !(Boolean(r.otherHandlerName) && !r.returnHandler) &&
          (r.returnMethod === 'handler' || Boolean(r.returnHandler) || ['handler_assigned', 'collected'].includes(r.status)) &&
          !['store_received', 'ready_for_return_checklist', 'submitted_for_check'].includes(r.status)
      );
      if (undeliveredHandlerRet) {
        return next(
          new ErrorResponse(
            `Cannot process return for barcode ${undeliveredHandlerRet.barcode || ''}: handler must accept and return the material to Store first (current status: ${undeliveredHandlerRet.status}).`,
            400
          )
        );
      }
    }

    if (!targetTxn && retIds.length > 0) {
      const rDoc = await Return.findOne({ _id: retIds[0], ...companyQuery });
      if (rDoc && rDoc.transactionId) {
        targetTxn = await Transaction.findOne({ transactionId: rDoc.transactionId, ...companyQuery });
      }
    }

    if (normalizedTaskType === 'DISPATCH') {
      if (!targetTxn) {
        return next(new ErrorResponse('Associated transaction not found.', 404));
      }
      if (!['mgt_approved', 'store_accepted', 'ready_for_dispatch'].includes(targetTxn.status)) {
        return next(new ErrorResponse(`Cannot escalate dispatch task while transaction is in "${targetTxn.status}" status. Management approval is required first.`, 400));
      }
    }

    const resolvedTxnObjId = targetTxn ? targetTxn._id : (mongoose.isValidObjectId(transactionId) ? transactionId : null);
    const openTaskStatuses = ['PENDING_MANAGER', 'MANAGER_PROCESSING', 'ESCALATED', 'EMPLOYEE_PROCESSING', 'SENT_BACK'];

    // Find any existing open StoreTask for this exact Dispatch/Return so re-escalation replaces it cleanly (no stale task left for previous employee)
    const openTaskMatch = normalizedTaskType === 'RETURN'
      ? {
          ...companyQuery,
          taskType: 'RETURN',
          status: { $in: openTaskStatuses },
          $or: [{ returnId: { $in: retIds } }, { returnIds: { $in: retIds } }],
        }
      : {
          ...companyQuery,
          taskType: 'DISPATCH',
          transactionId: resolvedTxnObjId,
          status: { $in: openTaskStatuses },
        };

    const existingOpenTasks = await StoreTask.find(openTaskMatch).sort({ updatedAt: -1 });
    let previousAssignedTo = null;
    let storeTask = null;

    if (existingOpenTasks.length > 0) {
      storeTask = existingOpenTasks[0];
      previousAssignedTo = storeTask.assignedTo ? String(storeTask.assignedTo) : null;
      storeTask.assignedTo = assignedTo;
      storeTask.assignedBy = req.user._id;
      storeTask.status = 'ESCALATED';
      storeTask.escalated = true;
      storeTask.assignedAt = new Date();
      if (resolvedTxnObjId) storeTask.transactionId = resolvedTxnObjId;
      if (normalizedTaskType === 'RETURN' && retIds.length > 0) {
        storeTask.returnId = retIds[0];
        storeTask.returnIds = retIds;
      }
      await storeTask.save();

      // Remove any older duplicate open StoreTask rows for this same task so old assignees never retain visibility
      if (existingOpenTasks.length > 1) {
        const extraIds = existingOpenTasks.slice(1).map((t) => t._id);
        await StoreTask.deleteMany({ _id: { $in: extraIds } });
      }
    } else {
      storeTask = await StoreTask.create({
        companyId,
        transactionId: resolvedTxnObjId,
        taskType: normalizedTaskType,
        returnId: retIds.length > 0 ? retIds[0] : null,
        returnIds: retIds,
        assignedTo,
        assignedBy: req.user._id,
        status: 'ESCALATED',
        escalated: true,
      });
    }

    // Also capture previous assignedStoreUser on parent doc if no open task existed yet
    if (!previousAssignedTo && normalizedTaskType === 'DISPATCH' && targetTxn?.assignedStoreUser) {
      previousAssignedTo = String(targetTxn.assignedStoreUser);
    }

    // Update Transaction and/or Return to mark the assigned store user
    if (normalizedTaskType === 'DISPATCH' && targetTxn) {
      await Transaction.updateOne(
        { _id: targetTxn._id, ...companyQuery },
        { $set: { assignedStoreUser: assignedTo } }
      );
    } else if (normalizedTaskType === 'RETURN') {
      if (retIds.length > 0) {
        await Return.updateMany(
          { _id: { $in: retIds }, ...companyQuery },
          { $set: { assignedStoreUser: assignedTo } }
        );
        const sampleRet = await Return.findOne({ _id: retIds[0], ...companyQuery });
        if (sampleRet && sampleRet.bulkReturnId) {
          await Return.updateMany(
            { bulkReturnId: sampleRet.bulkReturnId, ...companyQuery },
            { $set: { assignedStoreUser: assignedTo } }
          );
        }
      }
      if (targetTxn) {
        await Return.updateMany(
          { transactionId: targetTxn.transactionId, ...companyQuery },
          { $set: { assignedStoreUser: assignedTo } }
        );
        await Transaction.updateOne(
          { _id: targetTxn._id, ...companyQuery },
          { $set: { assignedStoreUser: assignedTo } }
        );
      }
    }

    const tlName = req.user.fullName || req.user.name || 'Store Team Lead';
    const txnRef = targetTxn?.transactionId || (retIds.length > 0 ? `${retIds.length} return item(s)` : 'Material Request');
    const taskLabel = normalizedTaskType === 'RETURN' ? 'Store Return Inspection' : 'Store Material Dispatch';

    // Notify previous store employee if task was reassigned away from them
    if (
      previousAssignedTo &&
      previousAssignedTo !== String(assignedTo) &&
      previousAssignedTo !== String(req.user._id)
    ) {
      try {
        await sendNotification(
          companyId,
          previousAssignedTo,
          'store_task_reassigned',
          `${taskLabel} Reassigned`,
          `${tlName} reassigned ${taskLabel} for ${txnRef} to another store team member. No further action is needed from you.`,
          targetTxn?.transactionId || null
        );
      } catch (prevNotifErr) {
        console.warn('escalateTask previous-assignee notification warning:', prevNotifErr.message);
      }
    }

    // Notify the newly assigned store employee when Store TL escalates a task to them
    if (String(assignedTo) !== String(req.user._id)) {
      try {
        await sendNotification(
          companyId,
          assignedTo,
          'store_task_assigned',
          `New ${taskLabel} Assigned`,
          `${tlName} escalated ${taskLabel} for ${txnRef} to you. Please open Pending Requests to process it.`,
          targetTxn?.transactionId || null
        );
      } catch (notifErr) {
        console.warn('escalateTask notification warning:', notifErr.message);
      }
    }

    res.status(200).json({ success: true, data: storeTask });
  } catch (error) {
    next(error);
  }
};

// @desc    Submit task for check
// @route   POST /api/v1/material/store-tasks/:id/submit
// @access  Private (Store Employee / TL)
exports.submitTaskForCheck = async (req, res, next) => {
  try {
    const mongoose = require('mongoose');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId ? { companyId } : {};

    const auth = await getStoreAuthContext(req.user, companyId);
    if (!auth.isStoreUser) {
      return next(new ErrorResponse('Not authorized. Only Store users can submit tasks for final checklist.', 403));
    }

    const { checklistData } = req.body;
    const storeTask = await StoreTask.findOne({ _id: req.params.id, ...companyQuery });

    if (!storeTask) return next(new ErrorResponse('Task not found', 404));

    // Prevent a previously assigned store employee from submitting after Store TL reassigned the task
    if (
      !auth.isStoreTLOrAdmin &&
      storeTask.assignedTo &&
      String(storeTask.assignedTo) !== String(req.user._id)
    ) {
      return next(new ErrorResponse('This store task has been reassigned to another store team member.', 403));
    }

    if (!['PENDING_MANAGER', 'MANAGER_PROCESSING', 'ESCALATED', 'EMPLOYEE_PROCESSING', 'SENT_BACK'].includes(storeTask.status)) {
      return next(new ErrorResponse(`Task cannot be submitted for check from status "${storeTask.status}".`, 400));
    }

    const TransactionModel = require('../models/Transaction');
    const ReturnModel = require('../models/Return');

    if (storeTask.taskType === 'DISPATCH') {
      const formMaterials = checklistData?.materials;
      if (!Array.isArray(formMaterials) || formMaterials.length === 0) {
        return next(new ErrorResponse('Mandatory dispatch materials and barcodes are required before submitting for final checklist.', 400));
      }

      const txnQuery = mongoose.isValidObjectId(storeTask.transactionId)
        ? { _id: storeTask.transactionId, ...companyQuery }
        : { transactionId: storeTask.transactionId, ...companyQuery };
      const parentTxn = await TransactionModel.findOne(txnQuery);
      if (!parentTxn) {
        return next(new ErrorResponse('Associated transaction not found.', 404));
      }
      if (!['mgt_approved', 'store_accepted', 'ready_for_dispatch', 'ready_for_dispatch_checklist'].includes(parentTxn.status)) {
        return next(new ErrorResponse(`Transaction in "${parentTxn.status}" status is not eligible for dispatch checklist submission.`, 400));
      }

      // Build requested quantity map from parent transaction
      const requestedQtyMap = new Map();
      let totalRequestedQty = 0;
      for (const reqMat of (parentTxn.materials || [])) {
        const key = String(reqMat.name || '').trim().toLowerCase();
        const q = Number(reqMat.quantity) || 0;
        requestedQtyMap.set(key, (requestedQtyMap.get(key) || 0) + q);
        totalRequestedQty += q;
      }

      const allBarcodes = [];
      let totalDispatchedQty = 0;
      for (const mat of formMaterials) {
        const matName = String(mat?.name || '').trim();
        const qty = Number(mat?.quantity);
        if (!matName || !Number.isFinite(qty) || qty < 1) {
          return next(new ErrorResponse('Each dispatched material must have a valid name and quantity >= 1.', 400));
        }
        const rawBarcodes = Array.isArray(mat.barcodes) ? mat.barcodes : [];
        const cleanedBarcodes = rawBarcodes
          .map((bc) => (typeof bc === 'string' ? bc.trim() : String(bc?.barcode || bc?.code || '').trim()))
          .filter(Boolean);

        if (cleanedBarcodes.length !== qty) {
          return next(new ErrorResponse(`Material "${matName}" requires ${qty} barcode(s). Got ${cleanedBarcodes.length}.`, 400));
        }

        const key = matName.toLowerCase();
        if (requestedQtyMap.has(key) && qty > requestedQtyMap.get(key)) {
          return next(new ErrorResponse(`Cannot dispatch quantity ${qty} for "${matName}" — exceeds requested quantity (${requestedQtyMap.get(key)}).`, 400));
        }
        totalDispatchedQty += qty;
        allBarcodes.push(...cleanedBarcodes);
      }

      if (totalRequestedQty > 0 && totalDispatchedQty > totalRequestedQty) {
        return next(new ErrorResponse(`Total dispatched quantity (${totalDispatchedQty}) exceeds total requested quantity (${totalRequestedQty}).`, 400));
      }

      if (new Set(allBarcodes).size !== allBarcodes.length) {
        return next(new ErrorResponse('Duplicate barcodes are not allowed in dispatch submission.', 400));
      }

      // Prevent allocating barcodes currently active or in-flight under another transaction
      const existingBarcodes = await Barcode.find({ ...companyQuery, barcode: { $in: allBarcodes } }).lean();
      const REUSABLE_STATUSES = new Set(['Returned', 'Cancelled', 'Available', 'In Store', 'in_store']);
      for (const eb of existingBarcodes) {
        if (eb.quarantined) {
          return next(new ErrorResponse(`Barcode "${eb.barcode}" is quarantined (${eb.returnCondition || 'damaged/missing'}) and must be inspected and cleared by Store TL before re-dispatch.`, 400));
        }
        const isSameTxn = (eb.transactionId && eb.transactionId === parentTxn.transactionId) ||
          (eb.transaction && String(eb.transaction) === String(parentTxn._id));
        if (!isSameTxn && !REUSABLE_STATUSES.has(eb.status)) {
          return next(new ErrorResponse(`Barcode "${eb.barcode}" is currently "${eb.status}" under another transaction (${eb.transactionId || 'unknown'}) and cannot be allocated.`, 400));
        }
      }
    }

    storeTask.status = 'SUBMITTED_FOR_CHECK';
    storeTask.checklistData = checklistData;
    await storeTask.save();

    if (storeTask.taskType === 'RETURN') {
      // Update Return documents to 'ready_for_return_checklist'
      const retIdList = storeTask.returnIds && storeTask.returnIds.length > 0
        ? storeTask.returnIds
        : (storeTask.returnId ? [storeTask.returnId] : []);

      let bulkRetId = null;
      if (retIdList.length > 0) {
        const sampleRet = await ReturnModel.findOne({ _id: retIdList[0], ...companyQuery });
        bulkRetId = sampleRet?.bulkReturnId || null;
      }
      const retFilter = bulkRetId
        ? { bulkReturnId: bulkRetId, ...companyQuery }
        : (retIdList.length > 0 ? { _id: { $in: retIdList }, ...companyQuery } : null);

      if (retFilter) {
        const updateRes = await ReturnModel.updateMany(
          { ...retFilter, status: { $nin: ['completed', 'rejected', 'cancelled'] } },
          { 
            $set: { 
              status: 'ready_for_return_checklist',
              ...(storeTask.assignedTo ? { assignedStoreUser: storeTask.assignedTo } : (req.user?._id ? { assignedStoreUser: req.user._id } : {}))
            } 
          }
        );

        if (storeTask.transactionId && (updateRes.matchedCount || 0) > 0) {
          await TransactionModel.updateOne(
            {
              _id: storeTask.transactionId,
              status: { $in: ['active', 'partially_returned', 'ready_for_return_checklist'] },
              ...companyQuery,
            },
            { 
              $set: { 
                status: 'ready_for_return_checklist',
                ...(storeTask.assignedTo ? { assignedStoreUser: storeTask.assignedTo } : (req.user?._id ? { assignedStoreUser: req.user._id } : {}))
              } 
            }
          );
        }
      }
    } else {
      // Dispatch task: update Transaction to 'ready_for_dispatch_checklist'
      const query = mongoose.isValidObjectId(storeTask.transactionId)
        ? { _id: storeTask.transactionId, ...companyQuery }
        : { transactionId: storeTask.transactionId, ...companyQuery };
      
      await TransactionModel.updateOne(
        query,
        { 
          $set: { 
            status: 'ready_for_dispatch_checklist',
            ...(storeTask.assignedTo ? { assignedStoreUser: storeTask.assignedTo } : (req.user?._id ? { assignedStoreUser: req.user._id } : {}))
          } 
        }
      );
    }

    res.status(200).json({ success: true, data: storeTask });
  } catch (error) {
    next(error);
  }
};

// @desc    Approve task
// @route   POST /api/v1/material/store-tasks/:id/approve
// @access  Private (Store TL)
exports.approveTask = async (req, res, next) => {
  const companyId = req.tenant?.companyId || req.user?.companyId || null;
  const companyQuery = companyId ? { companyId } : {};
  let claimedTaskId = null;
  let postedVoucherForRecovery = null;

  try {
    const auth = await getStoreAuthContext(req.user, companyId);
    if (!auth.isStoreTLOrAdmin) {
      return next(new ErrorResponse('Not authorized. Only the configured Store Team Lead can approve the final checklist.', 403));
    }

    // Atomic claim: prevents double approval and concurrent duplicate Tally vouchers
    const storeTask = await StoreTask.findOneAndUpdate(
      {
        _id: req.params.id,
        ...companyQuery,
        status: 'SUBMITTED_FOR_CHECK',
        tallyOperationState: { $ne: 'posting' }
      },
      {
        $set: {
          tallyOperationState: 'posting',
          processingLockAt: new Date(),
          ...(req.body?.checklistResponses !== undefined ? { checklistResponses: req.body.checklistResponses } : {})
        }
      },
      { new: true }
    )
      .populate({
        path: 'transactionId',
        populate: { path: 'requester', select: 'fullName name employeeId department' }
      })
      .populate({
        path: 'returnId',
        populate: { path: 'fromUser', select: 'fullName name employeeId department' }
      });

    if (!storeTask) {
      const existing = await StoreTask.findOne({ _id: req.params.id, ...companyQuery }).select('status tallyOperationState');
      if (!existing) return next(new ErrorResponse('Task not found', 404));
      if (existing.status === 'APPROVED') {
        return next(new ErrorResponse('This task has already been approved.', 400));
      }
      if (existing.tallyOperationState === 'posting') {
        return next(new ErrorResponse('This task is currently being processed. Please wait.', 409));
      }
      return next(new ErrorResponse(`Task cannot be approved from status "${existing.status}". It must be submitted for check first.`, 400));
    }

    claimedTaskId = storeTask._id;
    postedVoucherForRecovery = storeTask.tallyVoucherNumber || null;

    const txn = storeTask.transactionId;
    if (storeTask.taskType === 'DISPATCH' && !txn) {
      await StoreTask.updateOne({ _id: storeTask._id }, { $set: { tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'none' } });
      return next(new ErrorResponse('Associated transaction not found', 404));
    }

    const tallyCfg = await getStoreTallyConfig(companyId);
    const defaultStoreGodown = tallyCfg?.tallyGodownName || process.env.TALLY_STORE_GODOWN || 'GOKUL SHIRGAON';
    let tallyVoucherNumber = null;
    let tallySyncPending = false;
    let tallyPendingReason = '';

    if (storeTask.taskType === 'DISPATCH') {
      const chkData = storeTask.checklistData || {};
      const dispatchMethod = chkData.dispatchMethod || 'direct';
      const handlerId = chkData.handlerId;
      const otherHandlerName = String(chkData.otherHandlerName || '').trim();
      const formMaterials = chkData.materials;
      const receiverId = chkData.receiver;
      const docPhotos = chkData.photos;
      const expectedReturnDate = chkData.expectedReturnDate;
      const remarks = chkData.remarks;
      const documentType = chkData.documentType;

      const isOtherHandlerDispatch =
        (dispatchMethod === 'handler' || dispatchMethod === 'HANDLER') &&
        (String(handlerId || '').trim().toUpperCase() === 'OTHER' || (!handlerId && Boolean(otherHandlerName)));
      if (isOtherHandlerDispatch && !otherHandlerName) {
        await StoreTask.updateOne({ _id: storeTask._id }, { $set: { tallyOperationState: 'failed', tallyLastError: 'Missing external handler name' } });
        return next(new ErrorResponse('External handler name is required when "Other" handler is selected.', 400));
      }
      const isHandlerDispatch = (dispatchMethod === 'handler' || dispatchMethod === 'HANDLER') && Boolean(handlerId) && !isOtherHandlerDispatch;

      // Validate checklist materials & barcode conflict BEFORE posting to Tally
      if (!Array.isArray(formMaterials) || formMaterials.length === 0) {
        await StoreTask.updateOne({ _id: storeTask._id }, { $set: { tallyOperationState: 'failed', tallyLastError: 'Missing dispatch materials' } });
        return next(new ErrorResponse('Dispatch checklist materials are missing. Send back task for correction.', 400));
      }

      const allBarcodes = [];
      for (const mat of formMaterials) {
        const cleaned = (mat.barcodes || [])
          .map((bc) => (typeof bc === 'string' ? bc.trim() : String(bc?.barcode || bc?.code || '').trim()))
          .filter(Boolean);
        if (cleaned.length !== (Number(mat.quantity) || 1)) {
          await StoreTask.updateOne({ _id: storeTask._id }, { $set: { tallyOperationState: 'failed', tallyLastError: 'Barcode count mismatch' } });
          return next(new ErrorResponse(`Material "${mat.name}" barcode count does not match quantity.`, 400));
        }
        allBarcodes.push(...cleaned);
      }

      const existingBcs = await Barcode.find({ ...companyQuery, barcode: { $in: allBarcodes } });
      const REUSABLE_STATUSES = new Set(['Returned', 'Cancelled', 'Available', 'In Store', 'in_store']);
      for (const eb of existingBcs) {
        if (eb.quarantined) {
          await StoreTask.updateOne({ _id: storeTask._id }, { $set: { tallyOperationState: 'failed', tallyLastError: `Barcode ${eb.barcode} quarantined` } });
          return next(new ErrorResponse(`Barcode "${eb.barcode}" is quarantined (${eb.returnCondition || 'damaged/missing'}) and must be cleared by Store TL before re-dispatch.`, 400));
        }
        const isSameTxn = (eb.transactionId && eb.transactionId === txn.transactionId) ||
          (eb.transaction && String(eb.transaction) === String(txn._id));
        if (!isSameTxn && !REUSABLE_STATUSES.has(eb.status)) {
          await StoreTask.updateOne({ _id: storeTask._id }, { $set: { tallyOperationState: 'failed', tallyLastError: `Barcode ${eb.barcode} conflict` } });
          return next(new ErrorResponse(`Barcode "${eb.barcode}" is currently "${eb.status}" under transaction ${eb.transactionId || 'unknown'}.`, 400));
        }
      }

      const origTxnMaterials = Array.isArray(txn.materials) ? txn.materials : [];
      const fallbackPrinterInfo = {
        printerType: String(txn.printerInfo?.printerType || '').trim(),
        serialNumber: String(txn.printerInfo?.serialNumber || '').trim(),
        barcode: String(txn.printerInfo?.barcode || '').trim(),
      };

      const mappedMaterials = formMaterials.map((m, mIdx) => {
        const matNameNorm = String(m.name || '').trim().toLowerCase();
        const origMat = origTxnMaterials.find((om) => String(om?.name || '').trim().toLowerCase() === matNameNorm)
          || origTxnMaterials[mIdx]
          || null;
        const sourceUnits = (Array.isArray(m.units) && m.units.length > 0)
          ? m.units
          : (Array.isArray(origMat?.units) ? origMat.units : []);
        const normalizedUnits = sourceUnits.map((u) => ({
          customerName: String(u?.customerName || '').trim(),
          printerInfo: {
            printerType: String(u?.printerInfo?.printerType || u?.printerType || '').trim(),
            serialNumber: String(u?.printerInfo?.serialNumber || u?.serialNumber || '').trim(),
            barcode: String(u?.printerInfo?.barcode || u?.barcode || '').trim(),
          },
        }));

        return {
          name: m.name,
          description: m.description || '',
          quantity: Number(m.quantity) || 1,
          unit: m.unit || 'pcs',
          price: Number(m.price) || 0,
          units: normalizedUnits,
          barcodes: (m.barcodes || []).map((bcStr, bcIdx) => {
            const unitMeta = normalizedUnits[bcIdx] || null;
            const resolvedUnitCust = String(
              (typeof bcStr === 'object' && bcStr?.customerName) ||
              unitMeta?.customerName ||
              txn.customerName ||
              ''
            ).trim();
            const rawUnitPrinter = (typeof bcStr === 'object' && bcStr?.printerInfo) || unitMeta?.printerInfo || null;
            const hasUnitPrinter = Boolean(rawUnitPrinter && (rawUnitPrinter.printerType || rawUnitPrinter.serialNumber || rawUnitPrinter.barcode));
            const resolvedUnitPrinter = hasUnitPrinter
              ? {
                  printerType: String(rawUnitPrinter.printerType || '').trim(),
                  serialNumber: String(rawUnitPrinter.serialNumber || '').trim(),
                  barcode: String(rawUnitPrinter.barcode || '').trim(),
                }
              : fallbackPrinterInfo;
            return {
              barcode: typeof bcStr === 'string' ? bcStr.trim() : String(bcStr.barcode || bcStr.code || '').trim(),
              status: 'pending_acceptance',
              owner: txn.requester?._id || txn.requester,
              customerName: resolvedUnitCust,
              printerInfo: resolvedUnitPrinter,
            };
          }),
          photos: m.photos || [],
        };
      });

      // Resolve Godown names
      const sourceGodown = defaultStoreGodown;
      const requesterName = txn.requester?.fullName || txn.requester?.name || 'Main Location';
      const destGodown = txn.requesterGodownName || requesterName;
      const voucherDate = new Date();

      // Online-First + Offline Queue ("Pending Sync") + Idempotent Crash Recovery
      let rawVoucher = storeTask.tallyVoucherNumber || txn.tallyVoucherNumber || null;
      let tallyState = storeTask.tallyOperationState === 'pending_sync' ? 'pending_sync' : 'posted';
      if (!rawVoucher) {
        const dispatchPayload = {
          narrationId: txn.transactionId,
          flowType: 'transfer',
          isDispatch: true,
          sourceGodown,
          destinationGodown: destGodown,
          materials: mappedMaterials,
          voucherDate,
          companyId,
        };
        const queueRes = await executeOrQueueVoucher({
          companyId,
          idempotencyKey: `dispatch:${storeTask._id}`,
          voucherType: 'GODOWN_TRANSFER',
          flowLabel: `Material Dispatch (${txn.transactionId})`,
          payload: dispatchPayload,
          sourceModel: 'StoreTask',
          sourceId: storeTask._id,
          relatedTransactionId: txn._id,
          queuedBy: req.user?._id,
          executeFn: () =>
            createTallyGodownTransfer(
              txn.transactionId,
              'transfer',
              sourceGodown,
              destGodown,
              mappedMaterials,
              voucherDate,
              companyId,
              { isDispatch: true }
            ),
        });

        if (!queueRes.ok) {
          console.warn('Tally dispatch voucher creation failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
          try {
            await enqueuePendingVoucher({
              companyId,
              idempotencyKey: `dispatch:${storeTask._id}`,
              voucherType: 'GODOWN_TRANSFER',
              flowLabel: `Material Dispatch (${txn.transactionId})`,
              payload: dispatchPayload,
              sourceModel: 'StoreTask',
              sourceId: storeTask._id,
              relatedTransactionId: txn._id,
              queuedBy: req.user?._id,
              reason: queueRes.error || 'Tally voucher creation failed — queued as Pending Sync',
            });
          } catch (qErr) {
            console.warn('Could not enqueue fallback dispatch voucher:', qErr.message);
          }
          rawVoucher = PENDING_SYNC_VOUCHER_MARKER;
          tallyState = 'pending_sync';
          tallySyncPending = true;
          tallyPendingReason = queueRes.error || 'Tally offline / voucher queued in Pending Sync';
        } else {
          rawVoucher = queueRes.voucherNumber;
          tallyState = queueRes.pendingSync ? 'pending_sync' : 'posted';
          tallySyncPending = Boolean(queueRes.pendingSync);
          if (queueRes.pendingSync) {
            tallyPendingReason = queueRes.reason || 'Queued as Pending Sync (Tally offline)';
          }
        }

        // Persist confirmed voucher (or PENDING-SYNC marker) immediately for crash recovery
        postedVoucherForRecovery = rawVoucher;
        await StoreTask.updateOne(
          { _id: storeTask._id },
          {
            $set: {
              tallyVoucherNumber: rawVoucher,
              tallyOperationState: tallyState,
              tallyLastError: tallySyncPending ? (tallyPendingReason || 'Queued as Pending Sync (Tally offline)') : '',
            },
          }
        );
      } else if (rawVoucher === PENDING_SYNC_VOUCHER_MARKER) {
        tallySyncPending = true;
      }

      tallyVoucherNumber = rawVoucher;
      storeTask.tallyVoucherNumber = tallyVoucherNumber;

      // Now safely commit DB state (materials, barcodes, transaction)
      txn.materials = mappedMaterials;
      if (receiverId) txn.receiver = receiverId;
      if (Array.isArray(docPhotos) && docPhotos.length > 0) {
        txn.photos = docPhotos
          .map((p) => (typeof p === 'string' ? { url: p } : (p && p.url ? p : null)))
          .filter(Boolean);
      }
      if (expectedReturnDate) txn.expectedReturnDate = expectedReturnDate;
      if (documentType) txn.documentType = documentType;
      if (remarks) txn.remarks = remarks;

      for (const mat of mappedMaterials) {
        for (const bc of (mat.barcodes || [])) {
          const bcStr = typeof bc === 'string' ? bc.trim() : String(bc.barcode || bc.code || '').trim();
          if (!bcStr) continue;
          const unitCustomerName = String((typeof bc === 'object' && bc.customerName) || txn.customerName || '').trim();
          const unitPrinterInfo = (typeof bc === 'object' && bc.printerInfo)
            ? {
                printerType: String(bc.printerInfo.printerType || '').trim(),
                serialNumber: String(bc.printerInfo.serialNumber || '').trim(),
                barcode: String(bc.printerInfo.barcode || '').trim(),
              }
            : fallbackPrinterInfo;
          const existingBc = await Barcode.findOne({ ...companyQuery, barcode: bcStr });
          if (existingBc) {
            existingBc.transactionId = txn.transactionId;
            existingBc.transaction = txn._id;
            existingBc.materialName = mat.name;
            existingBc.unit = mat.unit || existingBc.unit || 'pcs';
            existingBc.price = Number(mat.price) || existingBc.price || 0;
            existingBc.customerName = unitCustomerName;
            existingBc.printerInfo = unitPrinterInfo;
            existingBc.purpose = txn.purpose || '';
            existingBc.jobCardPhoto = txn.jobCardPhoto || (txn.jobCardPhotos?.[0] || '');
            existingBc.jobCardPhotos = txn.jobCardPhotos || (txn.jobCardPhoto ? [txn.jobCardPhoto] : []);
            existingBc.previousJobCardPhoto = txn.previousJobCardPhoto || (txn.previousJobCardPhotos?.[0] || '');
            existingBc.previousJobCardPhotos = txn.previousJobCardPhotos || (txn.previousJobCardPhoto ? [txn.previousJobCardPhoto] : []);
            existingBc.warrantyFormPhoto = txn.warrantyFormPhoto || (txn.warrantyFormPhotos?.[0] || '');
            existingBc.warrantyFormPhotos = txn.warrantyFormPhotos || (txn.warrantyFormPhoto ? [txn.warrantyFormPhoto] : []);
            existingBc.status = 'pending_acceptance';
            existingBc.owner = txn.requester?._id || txn.requester;
            existingBc.ownerDepartment = txn.department;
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
              user: txn.requester?._id || txn.requester,
              department: txn.department,
              action: 'dispatched',
              remarks: `Dispatched from store for ${txn.transactionId} - Pending requester acceptance`,
            });
            existingBc.history = existingBc.history || [];
            existingBc.history.push({
              action: 'Dispatched from Store',
              user: req.user._id,
              remarks: `Dispatched from store via TL Final Checklist approval - Voucher ${tallyVoucherNumber}`,
              metadata: { transactionId: txn.transactionId, cycleReset: true },
            });
            await existingBc.save();
          } else {
            await Barcode.create({
              companyId,
              barcode: bcStr,
              transactionId: txn.transactionId,
              transaction: txn._id,
              materialName: mat.name,
              unit: mat.unit || 'pcs',
              price: Number(mat.price) || 0,
              customerName: unitCustomerName,
              printerInfo: unitPrinterInfo,
              purpose: txn.purpose || '',
              jobCardPhoto: txn.jobCardPhoto || (txn.jobCardPhotos?.[0] || ''),
              jobCardPhotos: txn.jobCardPhotos || (txn.jobCardPhoto ? [txn.jobCardPhoto] : []),
              previousJobCardPhoto: txn.previousJobCardPhoto || (txn.previousJobCardPhotos?.[0] || ''),
              previousJobCardPhotos: txn.previousJobCardPhotos || (txn.previousJobCardPhoto ? [txn.previousJobCardPhoto] : []),
              warrantyFormPhoto: txn.warrantyFormPhoto || (txn.warrantyFormPhotos?.[0] || ''),
              warrantyFormPhotos: txn.warrantyFormPhotos || (txn.warrantyFormPhoto ? [txn.warrantyFormPhoto] : []),
              status: 'pending_acceptance',
              owner: txn.requester?._id || txn.requester,
              ownerDepartment: txn.department,
              ownershipHistory: [
                {
                  user: txn.requester?._id || txn.requester,
                  department: txn.department,
                  action: 'created',
                  remarks: 'Dispatched from store - Pending requester acceptance',
                },
              ],
              history: [
                {
                  action: 'Dispatched from Store',
                  user: req.user._id,
                  remarks: `Dispatched from store via TL Final Checklist approval - Voucher ${tallyVoucherNumber}`,
                },
              ],
            });
          }
        }
      }

      // Update Transaction status, dispatch timestamp, voucher number, and history timeline
      if (isHandlerDispatch) {
        txn.status = 'handler_assigned';
        txn.handler = handlerId;
        txn.otherHandlerName = '';
        txn.dispatchMethod = 'handler';
        txn.handlerAccepted = false;
        txn.handlerStatus = 'assigned';
        if (!txn.chatMembers) txn.chatMembers = [];
        if (!txn.chatMembers.includes(handlerId)) {
          txn.chatMembers.push(handlerId);
        }
      } else if (isOtherHandlerDispatch) {
        txn.status = 'dispatched';
        txn.handler = null;
        txn.otherHandlerName = otherHandlerName;
        txn.dispatchMethod = 'handler';
        txn.handlerAccepted = false;
        txn.handlerStatus = 'external_dispatched';
      } else {
        txn.status = 'dispatched';
        txn.handler = null;
        txn.otherHandlerName = '';
        txn.dispatchMethod = 'direct';
        txn.handlerStatus = 'dispatched_direct';
      }

      txn.dispatchedAt = new Date();
      txn.dispatchedBy = req.user._id;
      txn.tallyVoucherNumber = tallyVoucherNumber;
      txn.tallyStatus = tallySyncPending ? 'pending_sync' : 'synced';

      txn.timeline = txn.timeline || [];
      txn.timeline.push({
        action: isHandlerDispatch
          ? 'Assigned Handler for Dispatch'
          : (isOtherHandlerDispatch ? 'Store Dispatched via External Handler' : 'Store Dispatched Materials'),
        description: `Final checklist verified and approved by Team Lead ${req.user.fullName || req.user.name || 'Store TL'}. Materials ${
          isHandlerDispatch
            ? 'assigned to handler'
            : (isOtherHandlerDispatch ? `dispatched via external handler (${otherHandlerName}) to requester` : 'dispatched direct to requester')
        } from store warehouse (${sourceGodown} -> ${destGodown}). ${tallySyncPending ? 'Tally offline — voucher queued in Pending Sync.' : `Voucher: ${tallyVoucherNumber}.`}`,
        user: req.user._id,
        timestamp: new Date(),
        metadata: {
          tallyVoucherNumber,
          tallySyncPending,
          sourceGodown,
          destGodown,
          storeTaskId: storeTask._id,
          dispatchMethod: (isHandlerDispatch || isOtherHandlerDispatch) ? 'handler' : 'direct',
          ...(isOtherHandlerDispatch ? { otherHandlerName } : {})
        }
      });
      await txn.save();

      // Notifications
      if (!isHandlerDispatch && txn.requester) {
        const requesterId = txn.requester?._id || txn.requester;
        await sendNotification(
          companyId,
          requesterId,
          'material_dispatched',
          isOtherHandlerDispatch ? 'Materials Dispatched via External Handler' : 'Materials Dispatched Direct',
          isOtherHandlerDispatch
            ? `Your requested materials for ${txn.transactionId} have been dispatched via external handler (${otherHandlerName}). Please inspect and receive materials.`
            : `Your requested materials for ${txn.transactionId} have been dispatched directly to you from store. Please inspect and receive materials.`,
          txn.transactionId
        );
      } else if (isHandlerDispatch && handlerId) {
        await sendNotification(
          companyId,
          handlerId,
          'handler_assigned',
          'Handler Job Assigned',
          `You have been assigned to deliver materials for request ${txn.transactionId}`,
          txn.transactionId
        );
      }

      try {
        await AuditLog.create({
          companyId,
          action: 'STORE_DISPATCH',
          entity: 'Transaction',
          entityId: txn.transactionId,
          user: req.user._id,
          userName: req.user.fullName || req.user.name || 'Store Team Lead',
          description: `Store warehouse dispatched materials for requisition ${txn.transactionId} (${sourceGodown} -> ${destGodown}). Tally Voucher: ${tallyVoucherNumber}.`,
          after: {
            status: txn.status,
            dispatchMethod: txn.dispatchMethod,
            tallyVoucherNumber,
            dispatchedAt: txn.dispatchedAt,
            storeTaskId: storeTask._id
          }
        });
      } catch (auditErr) {
        console.warn('AuditLog creation warning in approveTask:', auditErr.message);
      }

    } else if (storeTask.taskType === 'RETURN') {
      const retIdList = storeTask.returnIds && storeTask.returnIds.length > 0
        ? storeTask.returnIds
        : (storeTask.returnId ? [storeTask.returnId] : []);

      let allReturns = await Return.find({ _id: { $in: retIdList }, status: { $nin: ['completed', 'rejected', 'cancelled'] }, ...companyQuery }).populate('fromUser', 'fullName name');
      if (allReturns.length > 0 && allReturns[0].bulkReturnId) {
        const siblingPending = await Return.find({
          bulkReturnId: allReturns[0].bulkReturnId,
          status: { $nin: ['completed', 'rejected', 'cancelled'] },
          ...companyQuery,
        }).populate('fromUser', 'fullName name');
        if (siblingPending.length > 0) allReturns = siblingPending;
      }

      if (allReturns.length === 0) {
        await StoreTask.updateOne(
          { _id: storeTask._id },
          { $set: { tallyOperationState: 'failed', tallyLastError: 'No pending return records found for this task.' } }
        );
        return next(new ErrorResponse('No pending return records found for this return task. Cannot approve empty return.', 400));
      }

      if (allReturns.length > 0) {
        const barcodesToReturn = allReturns.map(r => r.barcode).filter(Boolean);
        const destGodown = defaultStoreGodown;
        const voucherDate = new Date();

        // Group returns by fromUser so each employee's Tally godown is debited accurately (supports single & multi-employee bulk returns)
        const ownerGroups = {};
        for (const retItem of allReturns) {
          const ownerIdStr = String(retItem.fromUser?._id || retItem.fromUser || 'unknown');
          if (!ownerGroups[ownerIdStr]) {
            ownerGroups[ownerIdStr] = {
              sourceGodown: retItem.fromUser?.fullName || retItem.fromUser?.name || 'Main Location',
              materials: [],
              returns: [],
            };
          }
          const bcDoc = await Barcode.findOne({ barcode: retItem.barcode, ...companyQuery });
          ownerGroups[ownerIdStr].materials.push({
            name: bcDoc?.materialName || 'Returned Material',
            quantity: 1,
            unit: bcDoc?.unit || 'pcs',
            price: bcDoc?.price || 0,
            barcodes: [retItem.barcode],
          });
          ownerGroups[ownerIdStr].returns.push(retItem);
        }

        const ownerEntries = Object.entries(ownerGroups);
        const voucherByOwner = {};
        const allPostedVouchers = [];

        for (const [ownerKey, group] of ownerEntries) {
          let groupVoucher =
            group.returns.find(r => r.tallyVoucherNumber)?.tallyVoucherNumber ||
            (ownerEntries.length === 1 ? storeTask.tallyVoucherNumber : null) ||
            null;

          if (!groupVoucher) {
            const returnNarrationId = group.returns[0]?.bulkReturnId || group.returns[0]?.transactionId || String(storeTask._id);
            const idempKey = ownerEntries.length === 1
              ? `return_task:${storeTask._id}`
              : `return_task:${storeTask._id}:${ownerKey}`;
            const returnPayload = {
              narrationId: returnNarrationId,
              flowType: 'return',
              sourceGodown: group.sourceGodown,
              destinationGodown: destGodown,
              materials: group.materials,
              voucherDate,
              companyId,
            };
            const queueRes = await executeOrQueueVoucher({
              companyId,
              idempotencyKey: idempKey,
              voucherType: 'GODOWN_TRANSFER',
              flowLabel: `Material Return (${returnNarrationId})`,
              payload: returnPayload,
              sourceModel: 'StoreTask',
              sourceId: storeTask._id,
              sourceIds: group.returns.map((r) => r._id),
              relatedTransactionId: storeTask.transactionId?._id || storeTask.transactionId || null,
              queuedBy: req.user?._id,
              executeFn: () =>
                createTallyGodownTransfer(
                  returnNarrationId,
                  'return',
                  group.sourceGodown,
                  destGodown,
                  group.materials,
                  voucherDate,
                  companyId
                ),
            });

            if (!queueRes.ok) {
              console.warn('Tally return voucher creation failed — queuing as Pending Sync and proceeding forward:', queueRes.error);
              try {
                await enqueuePendingVoucher({
                  companyId,
                  idempotencyKey: idempKey,
                  voucherType: 'GODOWN_TRANSFER',
                  flowLabel: `Material Return (${returnNarrationId})`,
                  payload: returnPayload,
                  sourceModel: 'StoreTask',
                  sourceId: storeTask._id,
                  sourceIds: group.returns.map((r) => r._id),
                  relatedTransactionId: storeTask.transactionId?._id || storeTask.transactionId || null,
                  queuedBy: req.user?._id,
                  reason: queueRes.error || 'Tally return voucher failed — queued as Pending Sync',
                });
              } catch (qErr) {
                console.warn('Could not enqueue fallback return voucher:', qErr.message);
              }
              groupVoucher = PENDING_SYNC_VOUCHER_MARKER;
              tallySyncPending = true;
              tallyPendingReason = queueRes.error || 'Tally offline / voucher queued in Pending Sync';
            } else {
              groupVoucher = queueRes.voucherNumber;
              if (queueRes.pendingSync) {
                tallySyncPending = true;
                tallyPendingReason = queueRes.reason || 'Queued as Pending Sync (Tally offline)';
              }
            }

            // Persist voucher immediately on the group's Return docs & StoreTask for crash recovery
            postedVoucherForRecovery = groupVoucher;
            const groupOpState = (groupVoucher === PENDING_SYNC_VOUCHER_MARKER || queueRes.pendingSync) ? 'pending_sync' : 'posted';
            await Return.updateMany(
              { _id: { $in: group.returns.map((r) => r._id) }, ...companyQuery },
              { $set: { tallyVoucherNumber: groupVoucher, tallyOperationState: groupOpState } }
            );
            await StoreTask.updateOne(
              { _id: storeTask._id },
              {
                $set: {
                  tallyVoucherNumber: allPostedVouchers[0] || groupVoucher,
                  tallyOperationState: tallySyncPending ? 'pending_sync' : 'posted',
                  tallyLastError: tallySyncPending ? (tallyPendingReason || 'Queued as Pending Sync (Tally offline)') : '',
                },
              }
            );
          } else if (groupVoucher === PENDING_SYNC_VOUCHER_MARKER) {
            tallySyncPending = true;
          }

          voucherByOwner[ownerKey] = groupVoucher;
          allPostedVouchers.push(groupVoucher);
        }

        const sourceGodown = ownerEntries.map(([, g]) => g.sourceGodown).join(', ');
        tallyVoucherNumber = allPostedVouchers[0] || null;
        storeTask.tallyVoucherNumber = tallyVoucherNumber;

        // Update each barcode with history and ownership
        const ExchangeRequest = require('../models/ExchangeRequest');
        for (const r of allReturns) {
          const rOwnerKey = String(r.fromUser?._id || r.fromUser || 'unknown');
          const retVoucher = voucherByOwner[rOwnerKey] || tallyVoucherNumber;
          const bc = await Barcode.findOne({ barcode: r.barcode, ...companyQuery });
          if (bc) {
            const condLower = String(r.condition || 'good').trim().toLowerCase();
            const isDamagedOrMissing = ['damaged', 'needs_repair', 'defective', 'missing', 'lost'].includes(condLower);
            bc.status = 'Returned';
            bc.owner = req.user._id;
            bc.returnCondition = r.condition || 'good';
            bc.quarantined = isDamagedOrMissing;
            bc.history = bc.history || [];
            bc.history.push({
              action: isDamagedOrMissing ? 'Returned to Store (Quarantined)' : 'Returned to Store (TL Approved)',
              user: req.user._id,
              remarks: `Final checklist verified and approved by ${req.user.fullName || req.user.name || 'Store TL'}. Condition: ${r.condition || 'good'}.${isDamagedOrMissing ? ' Quarantined pending Store inspection.' : ''} Voucher: ${retVoucher}`,
              timestamp: new Date()
            });
            bc.ownershipHistory = bc.ownershipHistory || [];
            bc.ownershipHistory.push({
              user: req.user._id,
              action: 'returned',
              remarks: `Returned to store. Voucher: ${retVoucher}`,
            });
            await bc.save();

            await ExchangeRequest.findOneAndUpdate(
              { ...companyQuery, oldBarcode: bc.barcode, status: 'approved' },
              { returnStatus: 'accepted_by_store' }
            );
          }

          await Return.updateOne(
            { _id: r._id, ...companyQuery },
            {
              $set: {
                status: 'completed',
                tallyVoucherNumber: retVoucher,
                tallyOperationState: retVoucher === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted',
              },
            }
          );
        }

        // Group returned barcodes by their actual owning Transaction so cross-transaction bulk returns
        // update each Transaction accurately without overcounting returnedItems or overwriting dispatch tallyVoucherNumber
        const returnedBcDocs = await Barcode.find({ barcode: { $in: barcodesToReturn }, ...companyQuery })
          .select('barcode transaction transactionId')
          .lean();
        const txnLookupIds = new Set();
        const txnLookupCodes = new Set();
        const barcodesByTxnKey = new Map();
        for (const bDoc of returnedBcDocs) {
          if (bDoc.transaction) {
            const k = `id:${bDoc.transaction.toString()}`;
            txnLookupIds.add(bDoc.transaction.toString());
            if (!barcodesByTxnKey.has(k)) barcodesByTxnKey.set(k, new Set());
            barcodesByTxnKey.get(k).add(bDoc.barcode);
          }
          if (bDoc.transactionId) {
            const k = `code:${bDoc.transactionId}`;
            txnLookupCodes.add(bDoc.transactionId);
            if (!barcodesByTxnKey.has(k)) barcodesByTxnKey.set(k, new Set());
            barcodesByTxnKey.get(k).add(bDoc.barcode);
          }
        }
        if (storeTask.transactionId) {
          txnLookupIds.add(String(storeTask.transactionId._id || storeTask.transactionId));
        }
        for (const rDoc of allReturns) {
          if (rDoc.transactionId) {
            if (mongoose.isValidObjectId(rDoc.transactionId)) {
              txnLookupIds.add(String(rDoc.transactionId));
            } else {
              txnLookupCodes.add(String(rDoc.transactionId));
            }
          }
        }

        const txnOrClauses = [];
        if (txnLookupIds.size > 0) txnOrClauses.push({ _id: { $in: [...txnLookupIds] } });
        if (txnLookupCodes.size > 0) txnOrClauses.push({ transactionId: { $in: [...txnLookupCodes] } });

        const affectedTxns = txnOrClauses.length > 0
          ? await Transaction.find({ $or: txnOrClauses, ...companyQuery })
          : [];

        for (const txnDoc of affectedTxns) {
          const matchedSet = new Set([
            ...(barcodesByTxnKey.get(`id:${txnDoc._id.toString()}`) || []),
            ...(barcodesByTxnKey.get(`code:${txnDoc.transactionId}`) || []),
          ]);
          const fallbackMatch = matchedSet.size === 0 ? new Set(barcodesToReturn) : matchedSet;

          txnDoc.materials = (txnDoc.materials || []).map(m => {
            if (m.barcodes) {
              m.barcodes = m.barcodes.map(b => {
                const bStr = typeof b === 'string' ? b : (b.barcode || b._id?.toString());
                if (fallbackMatch.has(bStr)) {
                  b.status = 'Returned';
                }
                return b;
              });
            }
            return m;
          });

          // Exact returnedItems count from this transaction's own barcodes (never overcounts cross-transaction returns)
          const actualReturnedCount = await Barcode.countDocuments({
            $or: [{ transaction: txnDoc._id }, { transactionId: txnDoc.transactionId }],
            status: 'Returned',
            ...companyQuery,
          });
          txnDoc.returnedItems = actualReturnedCount;

          const remainingActiveCount = await Barcode.countDocuments({
            $or: [{ transaction: txnDoc._id }, { transactionId: txnDoc.transactionId }],
            status: {
              $in: [
                'Active', 'issued', 'pending_acceptance',
                'Transfer Pending', 'Return Pending', 'Exchange Pending',
                'Split Pending', 'Close Pending', 'Merge Pending'
              ]
            },
            ...companyQuery,
          });

          if (remainingActiveCount === 0) {
            txnDoc.status = 'closed';
            txnDoc.activeItems = 0;
            txnDoc.closedAt = new Date();
            txnDoc.closedBy = req.user._id;
            txnDoc.chatLocked = true;
          } else {
            txnDoc.status = 'partially_returned';
            txnDoc.activeItems = remainingActiveCount;
          }
          // Preserve the original dispatch tallyVoucherNumber; only populate if previously empty
          if (tallyVoucherNumber && !txnDoc.tallyVoucherNumber) {
            txnDoc.tallyVoucherNumber = tallyVoucherNumber;
          }
          await txnDoc.save();
        }

        try {
          const sourceGodownSummary = ownerEntries.map(([, g]) => g.sourceGodown).join(', ');
          await AuditLog.create({
            companyId,
            action: 'RETURN_COMPLETED',
            entity: 'Return',
            entityId: allReturns.map(r => r.barcode).join(', '),
            user: req.user._id,
            userName: req.user.fullName || req.user.name || 'Store Team Lead',
            description: `Store return verified and completed for barcode(s) ${allReturns.map(r => r.barcode).join(', ')} (${sourceGodownSummary} -> ${destGodown}). Voucher: ${tallyVoucherNumber}.`,
            after: {
              status: 'completed',
              tallyVoucherNumber,
              storeTaskId: storeTask._id
            }
          });
        } catch (auditErr) {
          console.warn('AuditLog creation warning for return in approveTask:', auditErr.message);
        }
      }
    }

    storeTask.status = 'APPROVED';
    storeTask.tallyOperationState = tallySyncPending ? 'pending_sync' : 'posted';
    storeTask.completedAt = new Date();
    await storeTask.save();

    res.status(200).json({
      success: true,
      data: storeTask,
      tallyVoucherNumber: tallyVoucherNumber || null,
      voucherNumber: tallyVoucherNumber || null,
      tallySyncStatus: tallySyncPending ? 'Pending Sync' : 'Synced',
      pendingSync: tallySyncPending,
      tallyPendingReason: tallySyncPending ? (tallyPendingReason || 'Tally offline — queued in Pending Sync') : '',
    });
  } catch (error) {
    if (claimedTaskId) {
      await StoreTask.updateOne(
        { _id: claimedTaskId, status: 'SUBMITTED_FOR_CHECK' },
        {
          $set: {
            tallyOperationState: postedVoucherForRecovery ? (postedVoucherForRecovery === PENDING_SYNC_VOUCHER_MARKER ? 'pending_sync' : 'posted') : 'failed',
            tallyLastError: error.message
          }
        }
      ).catch(() => {});
    }
    next(error);
  }
};

// @desc    Send back task
// @route   POST /api/v1/material/store-tasks/:id/send-back
// @access  Private (Store TL)
exports.sendBackTask = async (req, res, next) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId ? { companyId } : {};

    const storeTask = await StoreTask.findOne({ _id: req.params.id, ...companyQuery });
    if (!storeTask) return next(new ErrorResponse('Task not found', 404));

    const auth = await getStoreAuthContext(req.user, companyId);
    if (!auth.isStoreTLOrAdmin) {
      return next(new ErrorResponse('Not authorized. Only the configured Store Team Lead can send back the checklist.', 403));
    }

    if (storeTask.status !== 'SUBMITTED_FOR_CHECK') {
      return next(new ErrorResponse(`Task cannot be sent back from status "${storeTask.status}".`, 400));
    }

    const reason = (req.body.reason || '').trim();
    if (!reason) {
      return next(new ErrorResponse('A reason is required when sending back a task.', 400));
    }
    const tlName = req.user.fullName || req.user.name || 'Store Team Lead';

    // 1. Update StoreTask status and reason
    storeTask.status = 'ESCALATED'; // Send back to employee
    storeTask.sendBackReason = reason;
    await storeTask.save();

    // 2. Revert Transaction.status back to 'mgt_approved' (for dispatch) or 'active' (for return)
    const mongoose = require('mongoose');
    let txn = null;
    if (storeTask.transactionId) {
      const txnQuery = mongoose.isValidObjectId(storeTask.transactionId)
        ? { _id: storeTask.transactionId, ...companyQuery }
        : { transactionId: storeTask.transactionId, ...companyQuery };
      txn = await Transaction.findOne(txnQuery);
    }

    if (storeTask.taskType === 'RETURN') {
      const retIdList = storeTask.returnIds && storeTask.returnIds.length > 0
        ? storeTask.returnIds
        : (storeTask.returnId ? [storeTask.returnId] : []);
      let bulkRetId = null;
      if (retIdList.length > 0) {
        const sampleRet = await Return.findOne({ _id: retIdList[0], ...companyQuery });
        bulkRetId = sampleRet?.bulkReturnId || null;
      }
      const orConditions = [];
      if (bulkRetId) orConditions.push({ bulkReturnId: bulkRetId });
      if (retIdList.length > 0) orConditions.push({ _id: { $in: retIdList } });
      orConditions.push({ storeTaskId: storeTask._id });
      if (storeTask.transactionId) {
        orConditions.push({ transactionId: storeTask.transactionId, status: { $in: ['ready_for_return_checklist', 'submitted_for_check'] } });
      }
      if (txn && txn.transactionId) {
        orConditions.push({ transactionId: txn.transactionId, status: { $in: ['ready_for_return_checklist', 'submitted_for_check'] } });
      }
      if (txn && txn._id) {
        orConditions.push({ transactionId: String(txn._id), status: { $in: ['ready_for_return_checklist', 'submitted_for_check'] } });
      }
      const retQuery = orConditions.length > 0 ? { $or: orConditions, ...companyQuery } : null;
      if (retQuery) {
        await Return.updateMany(
          retQuery,
          { 
            $set: { 
              status: 'pending', 
              remarks: reason || 'Sent back by Store TL for correction' 
            },
            $push: {
              timeline: {
                action: 'Return Task Sent Back by Team Lead',
                description: `Return task sent back by Team Lead ${tlName} for corrections: "${reason}"`,
                user: req.user._id,
                timestamp: new Date(),
                metadata: {
                  reason,
                  storeTaskId: storeTask._id,
                  sentBackBy: tlName
                }
              }
            }
          }
        );
      }

      if (txn) {
        txn.status = 'active';
        txn.timeline = txn.timeline || [];
        txn.timeline.push({
          action: 'Return Task Sent Back by Team Lead',
          description: `Return task sent back by Team Lead ${tlName} for corrections: "${reason}"`,
          user: req.user._id,
          timestamp: new Date(),
          metadata: {
            reason,
            storeTaskId: storeTask._id,
            sentBackBy: tlName
          }
        });
        await txn.save();
      } else if (storeTask.transactionId) {
        const tId = storeTask.transactionId;
        const txnFilter = mongoose.isValidObjectId(tId) ? { _id: tId, ...companyQuery } : { transactionId: tId, ...companyQuery };
        await Transaction.updateOne(txnFilter, { $set: { status: 'active' } });
      }
    } else if (txn) {
      txn.status = 'mgt_approved';
      txn.storeRemark = reason;

      txn.timeline = txn.timeline || [];
      txn.timeline.push({
        action: 'Task Sent Back by Team Lead',
        description: `Task sent back by Team Lead ${tlName} for corrections: "${reason}"`,
        user: req.user._id,
        timestamp: new Date(),
        metadata: {
          reason,
          storeTaskId: storeTask._id,
          sentBackBy: tlName
        }
      });
      await txn.save();

      try {
        await AuditLog.create({
          companyId,
          action: 'STORE_TASK_SENT_BACK',
          entity: 'Transaction',
          entityId: txn.transactionId,
          user: req.user._id,
          userName: tlName,
          description: `Store task for requisition ${txn.transactionId} sent back by Team Lead ${tlName} for corrections: "${reason}"`,
          after: {
            status: 'mgt_approved',
            reason,
            storeTaskId: storeTask._id
          }
        });
      } catch (auditErr) {
        console.warn('AuditLog creation warning in sendBackTask:', auditErr.message);
      }
    }

    res.status(200).json({ success: true, data: storeTask });
  } catch (error) {
    next(error);
  }
};

exports.getStoreEmployees = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const storeConfig = await StoreConfiguration.findOne({ companyId })
      .populate('employees', '_id id name fullName email role')
      .populate('teamLead', '_id id name fullName email role');
      
    if (!storeConfig) {
      return res.json({ success: true, data: { teamLead: null, employees: [] } });
    }
    return res.json({ success: true, data: { teamLead: storeConfig.teamLead, employees: storeConfig.employees || [] } });
  } catch (error) {
    console.error('getStoreEmployees error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

// @desc    Get task by task ID
// @route   GET /api/v1/material/store-tasks/:id
// @access  Private
exports.getStoreTaskById = async (req, res, next) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const companyQuery = companyId ? { companyId } : {};

    const storeTask = await StoreTask.findOne({ _id: req.params.id, ...companyQuery })
      .populate('assignedTo', 'fullName name employeeId role')
      .populate('transactionId')
      .populate('returnId')
      .populate('returnIds');

    if (!storeTask) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }

    res.status(200).json({ success: true, data: storeTask });
  } catch (error) {
    next(error);
  }
};