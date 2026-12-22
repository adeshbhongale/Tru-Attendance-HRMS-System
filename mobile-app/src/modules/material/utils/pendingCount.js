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
      materialApi.getPendingCloseRequests().catch(() => ({ data: [] })),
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
      ['super_admin', 'superadmin', 'company_admin', 'tcsa1', 'tcca1'].includes(role) ||
      ['TCSA1', 'TCCA1'].includes(roleCode) ||
      scope === 'GLOBAL' ||
      currentUser?.isSuperAdmin === true;

    const isTL =
      role === 'team_lead' ||
      role === 'tl' ||
      adminType === 'team_lead' ||
      Boolean(currentUser?.isTeamLead || currentUser?.user?.isTeamLead) ||
      roleCode === 'TCTL1' ||
      roleCode.includes('TL') ||
      currentUserName.includes('prathmesh');

    const isMgt =
      ['management', 'admin', 'department_admin'].includes(role) ||
      adminType === 'management' ||
      roleCode.startsWith('TCMN') ||
      isSuperOrCompanyAdmin;

    const isAcc =
      ['accounts', 'account_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(role) ||
      (role === 'department_admin' && ['accounts', 'account', 'finance'].includes(adminType)) ||
      ['ACCOUNT_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(roleCode) ||
      isSuperOrCompanyAdmin;

    const storeTlId = storeTeamLead
      ? String(typeof storeTeamLead === 'object' ? (storeTeamLead._id || storeTeamLead.id || '') : storeTeamLead)
      : '';
    const isStoreTeamLead = Boolean(userId && storeTlId && storeTlId === userId);
    const isInStoreTeam = storeUsers.some((u) => String(u?._id || u?.id || '') === userId);
    const isStore =
      isStoreTeamLead ||
      isInStoreTeam ||
      ['store', 'store_admin', 'store_team_lead', 'warehouse'].includes(role) ||
      (role === 'department_admin' && ['store', 'warehouse'].includes(adminType)) ||
      roleCode === 'TCSTR1' ||
      roleCode.startsWith('TCST') ||
      isSuperOrCompanyAdmin;

    const isPureMgt = (role === 'management' || role === 'admin' || adminType === 'management' || isMgt) && !isStore && !isSuperOrCompanyAdmin;

    let count = 0;

    // 1. Material Requests
    txns.forEach((t) => {
      const status = t.status;
      const senderId = String(typeof t.requester === 'object' ? (t.requester?._id || t.requester?.id || '') : (t.requester || ''));
      const receiverId = String(typeof t.receiver === 'object' ? (t.receiver?._id || t.receiver?.id || '') : (t.receiver || ''));
      const handlerId = String(typeof t.handler === 'object' ? (t.handler?._id || t.handler?.id || '') : (t.handler || ''));
      const tlId = String(typeof t.teamLead === 'object' ? (t.teamLead?._id || t.teamLead?.id || '') : (t.teamLead || ''));
      const mgtId = String(typeof t.managementApprover === 'object' ? (t.managementApprover?._id || t.managementApprover?.id || '') : (t.managementApprover || ''));

      const isSender = Boolean(userId && senderId && userId === senderId);
      const isReceiver = Boolean(userId && receiverId && userId === receiverId);
      const isHandler = Boolean(userId && handlerId && userId === handlerId);
      const isAssignedTL = Boolean(userId && tlId && userId === tlId);
      const isAssignedMgt = Boolean(userId && mgtId && userId === mgtId);

      const storeFields = [t.store, t.storeAdmin, t.assignedStoreUser, t.assignedTo].filter(Boolean);
      const assignedStoreIds = storeFields.map((f) => String(typeof f === 'object' ? (f._id || f.id || '') : f));
      const isExplicitlyAssignedToSomeoneElse = assignedStoreIds.length > 0 && !assignedStoreIds.includes(userId) && !isStoreTeamLead;

      if (status === 'submitted') {
        if (isSender || isAssignedTL) { count += 1; return; }
        if (isTL) {
          const userDept = currentUser?.department || currentUser?.user?.department;
          const userDeptId = String(typeof userDept === 'object' ? (userDept?._id || userDept?.id || '') : (userDept || ''));
          const userDeptName = String(typeof userDept === 'object' ? (userDept?.name || userDept?.departmentName || '') : '').toLowerCase();
          const txnDept = t.department;
          const txnDeptId = String(typeof txnDept === 'object' ? (txnDept?._id || txnDept?.id || '') : (txnDept || ''));
          const txnDeptName = String(typeof txnDept === 'object' ? (txnDept?.name || txnDept?.departmentName || '') : '').toLowerCase();
          const sameDept = !txnDeptId || (userDeptId && txnDeptId && userDeptId === txnDeptId) || (userDeptName && txnDeptName && userDeptName === txnDeptName);
          if (sameDept) count += 1;
        }
        return;
      }
      if (status === 'tl_approved') {
        if (isSender || isMgt || isAssignedMgt) count += 1;
        return;
      }
      if (['mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(status)) {
        if (isPureMgt && !isSender) return;
        if (isStoreTeamLead || isStore || assignedStoreIds.includes(userId) || isSender || isSuperOrCompanyAdmin) count += 1;
        return;
      }
      if (['dispatched', 'handler_assigned', 'in_transit', 'store_accepted'].includes(status)) {
        const toH = String(typeof t.pendingHandlerTransfer?.toHandler === 'object' ? (t.pendingHandlerTransfer?.toHandler?._id || t.pendingHandlerTransfer?.toHandler?.id || '') : (t.pendingHandlerTransfer?.toHandler || ''));
        const fromH = String(typeof t.pendingHandlerTransfer?.fromHandler === 'object' ? (t.pendingHandlerTransfer?.fromHandler?._id || t.pendingHandlerTransfer?.fromHandler?.id || '') : (t.pendingHandlerTransfer?.fromHandler || ''));
        const isPendingTransferParty = t.pendingHandlerTransfer?.status === 'pending' && (userId === toH || userId === fromH);
        if (isPendingTransferParty || isHandler) { count += 1; return; }
        if (isPureMgt && !isSender && !isReceiver) return;
        if ((isSender || isReceiver || isSuperOrCompanyAdmin) && ['dispatched', 'in_transit'].includes(status)) { count += 1; return; }
        if ((isStore || assignedStoreIds.includes(userId)) && (status === 'store_accepted' || t.handlerRejected || t.handlerStatus === 'declined' || t.handlerStatus === 'rejected') && !isHandler) {
          if (!isExplicitlyAssignedToSomeoneElse || isSuperOrCompanyAdmin) count += 1;
        }
      }
    });

    // 2. Transfers
    transfers.forEach((tr) => {
      if (!['pending', 'approved'].includes(tr.status)) return;
      const toId = String(typeof tr.toUser === 'object' ? (tr.toUser?._id || tr.toUser?.id || '') : (tr.toUser || ''));
      const mgmtId = String(typeof tr.managementApprover === 'object' ? (tr.managementApprover?._id || tr.managementApprover?.id || '') : (tr.managementApprover || ''));
      if (tr.requiresApproval && tr.status === 'pending') {
        if (userId === mgmtId || role === 'super_admin') count += 1;
        return;
      }
      if (userId === toId) count += 1;
    });

    // 3. Splits
    splits.forEach((s) => {
      const sStatus = String(s.status || '').toLowerCase().trim();
      if (!['pending', 'submitted', 'initiated', 'store_accepted'].includes(sStatus)) return;
      const reqId = String(typeof (s.requester || s.requestedBy) === 'object' ? ((s.requester || s.requestedBy)?._id || (s.requester || s.requestedBy)?.id || '') : (s.requester || s.requestedBy || ''));
      const isRequester = Boolean(userId && reqId && userId === reqId);
      if (isPureMgt && !isRequester) return;
      if (isStore || isSuperOrCompanyAdmin || isRequester) count += 1;
    });

    // 4. Returns (grouped like PendingTransactionsScreen)
    const seenReturnGroups = new Set();
    returns.forEach((r) => {
      if (!['pending', 'initiated', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist'].includes(r.status)) return;
      const fromId = String(typeof r.fromUser === 'object' ? (r.fromUser?._id || r.fromUser?.id || '') : (r.fromUser || ''));
      const handlerId = String(typeof r.returnHandler === 'object' ? (r.returnHandler?._id || r.returnHandler?.id || '') : (r.returnHandler || ''));
      const toRetH = String(typeof r.pendingHandlerTransfer?.toHandler === 'object' ? (r.pendingHandlerTransfer?.toHandler?._id || r.pendingHandlerTransfer?.toHandler?.id || '') : (r.pendingHandlerTransfer?.toHandler || ''));
      const fromRetH = String(typeof r.pendingHandlerTransfer?.fromHandler === 'object' ? (r.pendingHandlerTransfer?.fromHandler?._id || r.pendingHandlerTransfer?.fromHandler?.id || '') : (r.pendingHandlerTransfer?.fromHandler || ''));
      const isRequester = Boolean(userId && fromId && userId === fromId);
      const isRetHandler = Boolean(userId && handlerId && userId === handlerId);
      const isPendingRetParty = r.pendingHandlerTransfer?.status === 'pending' && (userId === toRetH || userId === fromRetH);
      const isExternalReturnHandler = Boolean(r.otherHandlerName) && !handlerId;
      const isHandlerFlow = !isExternalReturnHandler && (r.returnMethod === 'handler' || Boolean(handlerId) || ['handler_assigned', 'collected'].includes(r.status));

      if (isPureMgt && !isRequester && !isRetHandler && !isPendingRetParty) return;
      if (isHandlerFlow && !['store_received', 'ready_for_return_checklist'].includes(r.status) && !isRetHandler && !isPendingRetParty && !isRequester) return;
      if (!(isStore || isSuperOrCompanyAdmin || isRequester || isRetHandler || isPendingRetParty)) return;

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
      const isRequester = Boolean(userId && reqId && userId === reqId);
      const isAssignedTL = Boolean(userId && tlId && userId === tlId);
      const isAssignedMgt = Boolean(userId && mgtId && userId === mgtId);

      if (cr.status === 'pending') {
        if (cr.documentType === 'DC Internal' && (isRequester || isAssignedTL || isTL || isSuperOrCompanyAdmin)) count += 1;
        else if (['DC FOC', 'Invoice'].includes(cr.documentType) && (isRequester || isAssignedMgt || (!mgtId && isMgt) || isSuperOrCompanyAdmin)) count += 1;
      } else if (cr.status === 'pending_accounts_approval') {
        if (isRequester || isAcc || isSuperOrCompanyAdmin) count += 1;
      } else if (cr.status === 'pending_store_acceptance') {
        if (isPureMgt && !isRequester) return;
        if (isRequester || isStore || isSuperOrCompanyAdmin) count += 1;
      }
    });

    // 6. Exchanges
    exchanges.forEach((ex) => {
      if (!['pending', 'store_accepted'].includes(String(ex.status || '').toLowerCase())) return;
      const reqId = String(typeof ex.requester === 'object' ? (ex.requester?._id || ex.requester?.id || '') : (ex.requester || ''));
      const isRequester = Boolean(userId && reqId && userId === reqId);
      if (isPureMgt && !isRequester) return;
      if (isStore || isSuperOrCompanyAdmin || isRequester) count += 1;
    });

    // 7. Merges
    merges.forEach((m) => {
      if (!['pending', 'store_accepted'].includes(String(m.status || '').toLowerCase())) return;
      const reqId = String(typeof m.requester === 'object' ? (m.requester?._id || m.requester?.id || '') : (m.requester || ''));
      const isRequester = Boolean(userId && reqId && userId === reqId);
      if (isPureMgt && !isRequester) return;
      if (isStore || isSuperOrCompanyAdmin || isRequester) count += 1;
    });

    await saveCachedPendingCount(userId, count);
    return count;
  } catch (_) {
    return 0;
  }
};
