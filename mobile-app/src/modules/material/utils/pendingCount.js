import AsyncStorage from '@react-native-async-storage/async-storage';
import materialApi from '../api/materialApi';

const CACHE_KEY_PREFIX = '@material_pending_count_';

const getUserIdStr = (u) =>
  String(u?._id || u?.id || u?.user?._id || u?.user?.id || '').trim();

const extractArray = (res) => {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (Array.isArray(res.data)) return res.data;
  if (Array.isArray(res.employees)) return res.employees;
  if (Array.isArray(res.requests)) return res.requests;
  if (Array.isArray(res.transfers)) return res.transfers;
  if (res.data && Array.isArray(res.data.data)) return res.data.data;
  if (res.data && Array.isArray(res.data.employees)) return res.data.employees;
  if (res.data && Array.isArray(res.data.requests)) return res.data.requests;
  if (res.data && Array.isArray(res.data.transfers)) return res.data.transfers;
  return [];
};

export const saveCachedPendingCount = async (userId, count) => {
  try {
    if (!userId) return;
    await AsyncStorage.setItem(`${CACHE_KEY_PREFIX}${userId}`, String(Number(count) || 0));
  } catch (_) {}
};

export const getCachedPendingCount = async (userId) => {
  try {
    if (!userId) return null;
    const raw = await AsyncStorage.getItem(`${CACHE_KEY_PREFIX}${userId}`);
    if (raw === null || raw === undefined) return null;
    const n = parseInt(raw, 10);
    return Number.isNaN(n) ? null : n;
  } catch (_) {
    return null;
  }
};

/**
 * Computes the live count of Pending Material Requests visible to the current user,
 * matching PendingTransactionsScreen's Pending Actions tab rules.
 */
export const fetchLivePendingRequestsCount = async () => {
  try {
    const userStr = await AsyncStorage.getItem('user');
    const currentUser = userStr ? JSON.parse(userStr) : null;
    if (!currentUser) return 0;

    const [
      txnRes,
      transferRes,
      splitRes,
      returnRes,
      closeRes,
      exchangeRes,
      mergeRes,
      storeEmpRes,
    ] = await Promise.all([
      materialApi.getTransactions().catch(() => ({ data: [] })),
      materialApi.getAllTransfers().catch(() => ({ data: [] })),
      materialApi.getAllSplits().catch(() => ({ data: [] })),
      materialApi.getAllReturns().catch(() => ({ data: [] })),
      materialApi.getAllCloseRequests().catch(() => ({ data: [] })),
      materialApi.getAllExchanges().catch(() => ({ data: [] })),
      materialApi.getAllMerges().catch(() => ({ data: [] })),
      materialApi.getStoreEmployees().catch(() => ({})),
    ]);

    const txns = extractArray(txnRes);
    const transfers = extractArray(transferRes);
    const splits = extractArray(splitRes);
    const returns = extractArray(returnRes);
    const closeRequests = extractArray(closeRes);
    const exchanges = extractArray(exchangeRes);
    const merges = extractArray(mergeRes);

    const storeData = (storeEmpRes && storeEmpRes.data) || storeEmpRes || {};
    const storeUsers = Array.isArray(storeData) ? storeData : (storeData.employees || []);
    const storeTeamLead = !Array.isArray(storeData) ? (storeData.teamLead || null) : null;

    const role = String(currentUser?.role || currentUser?.user?.role || '').toLowerCase();
    const userId = getUserIdStr(currentUser);
    const userEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
    const adminType = String(
      currentUser?.adminType || currentUser?.departmentAdminType || currentUser?.user?.adminType || currentUser?.user?.departmentAdminType || ''
    ).toLowerCase();
    const roleCode = String(currentUser?.roleCode || currentUser?.user?.roleCode || '').toUpperCase();
    const currentUserName = String(currentUser?.name || currentUser?.fullName || currentUser?.user?.name || currentUser?.user?.fullName || '').toLowerCase().trim();
    const scope = String(currentUser?.scope || currentUser?.user?.scope || '').toUpperCase();

    const isSuperOrCompanyAdmin =
      ['super_admin', 'superadmin', 'company_admin', 'companyadmin', 'tcsa1', 'tcca1'].includes(role) ||
      ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(roleCode) ||
      scope === 'GLOBAL' ||
      currentUser?.isSuperAdmin === true;

    const storeTlId = storeTeamLead
      ? String(typeof storeTeamLead === 'object' ? (storeTeamLead._id || storeTeamLead.id || '') : storeTeamLead)
      : '';
    const isStoreTeamLead = Boolean(userId && storeTlId && storeTlId === userId);
    const isStore =
      !currentUserName.includes('gokul') && (
        isStoreTeamLead ||
        ['store', 'store_admin', 'store_manager', 'store_team_lead', 'warehouse'].includes(role) ||
        (role === 'department_admin' && ['store', 'warehouse'].includes(adminType)) ||
        ['TCSTR1', 'TCST7A', 'STORE_ADMIN'].includes(roleCode) ||
        isSuperOrCompanyAdmin
      );

    const isTL = !isStore && !isStoreTeamLead && (
      role === 'team_lead' ||
      role === 'tl' ||
      adminType === 'team_lead' ||
      Boolean(currentUser?.isTeamLead || currentUser?.user?.isTeamLead) ||
      roleCode === 'TCTL1' ||
      (roleCode.includes('TL') && !roleCode.startsWith('TCST'))
    );

    const isMgt =
      ['management', 'admin'].includes(role) ||
      (role === 'department_admin' && adminType === 'management') ||
      adminType === 'management' ||
      isSuperOrCompanyAdmin;

    const isAcc =
      ['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(role) ||
      (role === 'department_admin' && ['accounts', 'account', 'finance'].includes(adminType)) ||
      ['ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(roleCode) ||
      isSuperOrCompanyAdmin;

    const isPureMgt = (role === 'management' || role === 'admin' || adminType === 'management' || isMgt) && !isStore && !isSuperOrCompanyAdmin;

    let count = 0;

    // 1. Material Requests
    txns.forEach((t) => {
      const status = t.status;
      const senderId = String(typeof t.requester === 'object' ? (t.requester?._id || t.requester?.id || '') : (t.requester || ''));
      const senderEmpId = String(typeof t.requester === 'object' ? (t.requester?.employeeId || '') : '');
      const receiverId = String(typeof t.receiver === 'object' ? (t.receiver?._id || t.receiver?.id || '') : (t.receiver || ''));
      const receiverEmpId = String(typeof t.receiver === 'object' ? (t.receiver?.employeeId || '') : '');
      const handlerId = String(typeof t.handler === 'object' ? (t.handler?._id || t.handler?.id || '') : (t.handler || ''));
      const handlerEmpId = String(typeof t.handler === 'object' ? (t.handler?.employeeId || '') : '');
      const tlId = String(typeof t.teamLead === 'object' ? (t.teamLead?._id || t.teamLead?.id || '') : (t.teamLead || ''));
      const mgtId = String(typeof t.managementApprover === 'object' ? (t.managementApprover?._id || t.managementApprover?.id || '') : (t.managementApprover || ''));
      const optMgtId = String(typeof t.optionalManagementApprover === 'object' ? (t.optionalManagementApprover?._id || t.optionalManagementApprover?.id || '') : (t.optionalManagementApprover || ''));

      const isSender = Boolean((userId && senderId && userId === senderId) || (userEmpId && senderId && userEmpId === senderId) || (userEmpId && senderEmpId && userEmpId === senderEmpId));
      const isReceiver = Boolean((userId && receiverId && userId === receiverId) || (userEmpId && receiverId && userEmpId === receiverId) || (userEmpId && receiverEmpId && userEmpId === receiverEmpId));
      const isHandler = Boolean((userId && handlerId && userId === handlerId) || (userEmpId && handlerId && userEmpId === handlerId) || (userEmpId && handlerEmpId && userEmpId === handlerEmpId));
      const isAssignedTL = Boolean(userId && tlId && userId === tlId);
      const isAssignedMgt = Boolean((userId && mgtId && userId === mgtId) || (userId && optMgtId && userId === optMgtId));

      const storeFields = [t.store, t.storeAdmin, t.assignedStoreUser, t.assignedTo].filter(Boolean);
      const assignedStoreIds = storeFields.map((f) => String(typeof f === 'object' ? (f._id || f.id || '') : f));
      const isAssignedStoreStaff = !currentUserName.includes('gokul') && assignedStoreIds.includes(userId);
      const isExplicitlyAssignedToSomeoneElse = assignedStoreIds.length > 0 && !assignedStoreIds.includes(userId) && !isStoreTeamLead;

      if (status === 'submitted') {
        if (isSender) return;
        if (isSuperOrCompanyAdmin) { count += 1; return; }
        if (tlId) {
          if (isAssignedTL) count += 1;
          return;
        }
        if (mgtId && isAssignedMgt) { count += 1; return; }
        if (isTL) {
          const userDept = currentUser?.department || currentUser?.user?.department;
          const userDeptId = String(typeof userDept === 'object' ? (userDept?._id || userDept?.id || '') : (userDept || ''));
          const userDeptName = String(typeof userDept === 'object' ? (userDept?.name || userDept?.departmentName || '') : '').toLowerCase();
          const txnDept = t.department;
          const txnDeptId = String(typeof txnDept === 'object' ? (txnDept?._id || txnDept?.id || '') : (txnDept || ''));
          const txnDeptName = String(typeof txnDept === 'object' ? (txnDept?.name || txnDept?.departmentName || '') : '').toLowerCase();
          const sameDept = Boolean((userDeptId && txnDeptId && userDeptId === txnDeptId) || (userDeptName && txnDeptName && userDeptName === txnDeptName));
          if (sameDept) count += 1;
        }
        return;
      }
      if (status === 'tl_approved') {
        if (isSender) return;
        if (isSuperOrCompanyAdmin) { count += 1; return; }
        if (mgtId) {
          if (isAssignedMgt) count += 1;
          return;
        }
        if (isMgt) count += 1;
        return;
      }
      if (['mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(status)) {
        if (isSender) return;
        if (isPureMgt) return;
        if (['ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(status)) {
          if (isStoreTeamLead || isStore || isSuperOrCompanyAdmin) count += 1;
          return;
        }
        if (isStoreTeamLead || isStore || isAssignedStoreStaff || isSuperOrCompanyAdmin) count += 1;
        return;
      }
      if (['dispatched', 'handler_assigned', 'in_transit', 'store_accepted'].includes(status)) {
        const toH = String(typeof t.pendingHandlerTransfer?.toHandler === 'object' ? (t.pendingHandlerTransfer?.toHandler?._id || t.pendingHandlerTransfer?.toHandler?.id || '') : (t.pendingHandlerTransfer?.toHandler || ''));
        const isPendingToHandler = t.pendingHandlerTransfer?.status === 'pending' && Boolean(userId && toH && userId === toH);
        if (isPendingToHandler) { count += 1; return; }
        if (isHandler && ['store_accepted', 'handler_assigned', 'collected'].includes(status)) { count += 1; return; }
        if (isPureMgt && !isSender && !isReceiver) return;
        if ((isSender || isReceiver || isSuperOrCompanyAdmin) && ['dispatched', 'in_transit'].includes(status)) { count += 1; return; }
        if ((isStore || isAssignedStoreStaff) && (status === 'store_accepted' || t.handlerRejected || t.handlerStatus === 'declined' || t.handlerStatus === 'rejected') && !isHandler) {
          if (!isExplicitlyAssignedToSomeoneElse || isSuperOrCompanyAdmin) count += 1;
        }
      }
    });

    // 2. Transfers
    transfers.forEach((tr) => {
      if (!['pending', 'approved'].includes(tr.status)) return;
      const fromId = String(typeof tr.fromUser === 'object' ? (tr.fromUser?._id || tr.fromUser?.id || '') : (tr.fromUser || ''));
      const toId = String(typeof tr.toUser === 'object' ? (tr.toUser?._id || tr.toUser?.id || '') : (tr.toUser || ''));
      const mgmtId = String(typeof tr.managementApprover === 'object' ? (tr.managementApprover?._id || tr.managementApprover?.id || '') : (tr.managementApprover || ''));
      if (userId && fromId && userId === fromId) return;
      if (tr.requiresApproval && tr.status === 'pending') {
        if ((userId && mgmtId && userId === mgmtId) || isSuperOrCompanyAdmin) count += 1;
        return;
      }
      if (userId && toId && userId === toId) count += 1;
    });

    // 3. Splits
    splits.forEach((s) => {
      const sStatus = String(s.status || '').toLowerCase().trim();
      if (!['pending', 'submitted', 'initiated', 'store_accepted'].includes(sStatus)) return;
      const reqId = String(typeof (s.requester || s.requestedBy) === 'object' ? ((s.requester || s.requestedBy)?._id || (s.requester || s.requestedBy)?.id || '') : (s.requester || s.requestedBy || ''));
      const isRequester = Boolean(userId && reqId && userId === reqId);
      if (isRequester) return;
      if (isPureMgt) return;
      if (isStore || isSuperOrCompanyAdmin) count += 1;
    });

    // 4. Returns (grouped like PendingTransactionsScreen)
    const seenReturnGroups = new Set();
    returns.forEach((r) => {
      if (!['pending', 'initiated', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist'].includes(r.status)) return;
      const fromId = String(typeof r.fromUser === 'object' ? (r.fromUser?._id || r.fromUser?.id || '') : (r.fromUser || ''));
      const handlerId = String(typeof r.returnHandler === 'object' ? (r.returnHandler?._id || r.returnHandler?.id || '') : (r.returnHandler || ''));
      const toRetH = String(typeof r.pendingHandlerTransfer?.toHandler === 'object' ? (r.pendingHandlerTransfer?.toHandler?._id || r.pendingHandlerTransfer?.toHandler?.id || '') : (r.pendingHandlerTransfer?.toHandler || ''));
      const isRequester = Boolean(userId && fromId && userId === fromId);
      const isRetHandler = Boolean(userId && handlerId && userId === handlerId);
      const isPendingRetTo = r.pendingHandlerTransfer?.status === 'pending' && Boolean(userId && toRetH && userId === toRetH);
      const isExternalReturnHandler = Boolean(r.otherHandlerName) && !handlerId;
      const isHandlerFlow = !isExternalReturnHandler && (r.returnMethod === 'handler' || (r.returnMethod !== 'direct' && Boolean(handlerId)) || ['handler_assigned', 'collected'].includes(r.status));
      const isRetHandlerActionable = isRetHandler && ['pending', 'initiated', 'handler_assigned', 'collected'].includes(r.status);

      if (isRequester && !isRetHandlerActionable && !isPendingRetTo) return;
      if (isPureMgt && !isRetHandlerActionable && !isPendingRetTo) return;
      if (isHandlerFlow && !['store_received', 'ready_for_return_checklist'].includes(r.status) && !isRetHandlerActionable && !isPendingRetTo) return;
      if (!(isStore || isSuperOrCompanyAdmin || isRetHandlerActionable || isPendingRetTo)) return;

      const handlerGroupToken = handlerId || (r.otherHandlerName ? `ext_${String(r.otherHandlerName).trim().toLowerCase()}` : 'direct');
      const groupKey = r.bulkReturnId
        ? `BULK_${r.bulkReturnId}_${r.status}`
        : `RET_${fromId}_${handlerGroupToken}_${r.transactionId || 'tx'}_${r.status}_${(r.createdAt || '').slice(0, 16)}`;
      if (!seenReturnGroups.has(groupKey)) {
        seenReturnGroups.add(groupKey);
        count += 1;
      }
    });

    // 5. Close Requests (DC Internal / DC FOC / Invoice)
    closeRequests.forEach((cr) => {
      if (!['pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(cr.status)) return;
      const reqId = String(typeof cr.requester === 'object' ? (cr.requester?._id || cr.requester?.id || '') : (cr.requester || ''));
      const tlId = String(typeof cr.teamLead === 'object' ? (cr.teamLead?._id || cr.teamLead?.id || '') : (cr.teamLead || ''));
      const mgtId = String(typeof cr.managementApprover === 'object' ? (cr.managementApprover?._id || cr.managementApprover?.id || '') : (cr.managementApprover || ''));
      const optMgtId = String(typeof cr.optionalManagementApprover === 'object' ? (cr.optionalManagementApprover?._id || cr.optionalManagementApprover?.id || '') : (cr.optionalManagementApprover || ''));
      const isRequester = Boolean(userId && reqId && userId === reqId);
      if (isRequester) return;
      const isAssignedTL = Boolean(
        (userId && tlId && userId === tlId) ||
        (!tlId && cr.requester && String(cr.requester.reportsTo?._id || cr.requester.reportsTo || cr.requester.reportingTo?._id || cr.requester.reportingTo || '') === userId)
      );
      const isAssignedMgt = Boolean((userId && mgtId && userId === mgtId) || (userId && optMgtId && userId === optMgtId));

      if (cr.status === 'pending') {
        if (isSuperOrCompanyAdmin) { count += 1; return; }
        if (cr.documentType === 'DC Internal') {
          if (isPureMgt) return;
          if (tlId) {
            if (isAssignedTL) count += 1;
            return;
          }
          const reqDept = String(typeof cr.requester === 'object' ? (cr.requester?.department?.name || cr.requester?.department?._id || cr.requester?.department || '') : (cr.requester?.department || '')).toLowerCase().trim();
          const myDept = String(currentUser?.department?.name || currentUser?.department?._id || currentUser?.department || currentUser?.user?.department?.name || currentUser?.user?.department?._id || currentUser?.user?.department || '').toLowerCase().trim();
          const isSameDept = Boolean(reqDept && myDept && reqDept === myDept);
          if (isAssignedTL || (isTL && isSameDept)) count += 1;
        } else if (['DC FOC', 'Invoice'].includes(cr.documentType) && (isAssignedMgt || (!mgtId && isMgt))) {
          count += 1;
        }
      } else if (cr.status === 'pending_accounts_approval') {
        if (isSuperOrCompanyAdmin || (isAcc && !isPureMgt)) count += 1;
      } else if (cr.status === 'pending_store_acceptance') {
        if (isSuperOrCompanyAdmin || (isStore && !isPureMgt)) count += 1;
      }
    });

    // 6. Exchanges
    exchanges.forEach((ex) => {
      if (!['pending', 'store_accepted'].includes(String(ex.status || '').toLowerCase())) return;
      const reqId = String(typeof ex.requester === 'object' ? (ex.requester?._id || ex.requester?.id || '') : (ex.requester || ''));
      const isRequester = Boolean(userId && reqId && userId === reqId);
      if (isRequester) return;
      if (isPureMgt) return;
      if (isStore || isSuperOrCompanyAdmin) count += 1;
    });

    // 7. Merges
    merges.forEach((m) => {
      if (!['pending', 'store_accepted'].includes(String(m.status || '').toLowerCase())) return;
      const reqId = String(typeof m.requester === 'object' ? (m.requester?._id || m.requester?.id || '') : (m.requester || ''));
      const isRequester = Boolean(userId && reqId && userId === reqId);
      if (isRequester) return;
      if (isPureMgt) return;
      if (isStore || isSuperOrCompanyAdmin) count += 1;
    });

    await saveCachedPendingCount(userId, count);
    return count;
  } catch (_) {
    return 0;
  }
};
