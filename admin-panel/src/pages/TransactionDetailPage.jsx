import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  FileText,
  RefreshCw
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../api/axios';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Card from '../components/ui/Card';
import Spinner from '../components/ui/Spinner';
import useActiveRole from '../hooks/useActiveRole';
import { getViewableProofUrl, isPdfProof, openProofDocument, resolveProofUrl } from '../utils/proofUrl';

// Import sub modals

const TransactionDetailPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const reduxUser = useSelector((state) => state.auth?.user);
  const user = reduxUser || (() => {
    try { return JSON.parse(localStorage.getItem('user') || '{}'); } catch { return {}; }
  })();
  const activeRole = useActiveRole();

  const [loading, setLoading] = useState(true);
  const [txn, setTxn] = useState(null);
  const [barcodes, setBarcodes] = useState([]);
  const [returnsList, setReturnsList] = useState([]);
  const [receiptsList, setReceiptsList] = useState([]);
  const [exchangeRequests, setExchangeRequests] = useState([]);
  const [pendingTallyVouchers, setPendingTallyVouchers] = useState([]);
  const [syncingVoucherId, setSyncingVoucherId] = useState(null);
  const [syncFeedback, setSyncFeedback] = useState(null);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('materials');

  // Modals / Action Forms
  const [employees, setEmployees] = useState([]);

  // Store action modal
  const [storeModal, setStoreModal] = useState(false);
  const [storeActionType, setStoreActionType] = useState('assign_handler');
  const [handlerId, setHandlerId] = useState('');
  const [otherHandlerName, setOtherHandlerName] = useState('');
  const [storeRemarks, setStoreRemarks] = useState('');
  const [handlers, setHandlers] = useState([]);

  // Reject Modal
  const [rejectModal, setRejectModal] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [rejectSubmitting, setRejectSubmitting] = useState(false);

  const fetchData = async () => {
    setLoading(true);
    try {
      const txnRes = await api.get(`/material/transactions/${id}`).catch(() => api.get(`/transactions/${id}`));
      const txnData = txnRes.data?.transaction || txnRes.data?.data || txnRes.data;
      setTxn(txnData);
      setReturnsList(txnRes.data?.returns || []);
      setReceiptsList(txnRes.data?.receipts || []);
      setPendingTallyVouchers(
        Array.isArray(txnRes.data?.pendingTallyVouchers)
          ? txnRes.data.pendingTallyVouchers
          : (Array.isArray(txnData?.pendingTallyVouchers) ? txnData.pendingTallyVouchers : [])
      );

      const bcRes = await api.get(`/material/barcodes/transaction/${txnData.transactionId || id}`)
        .catch(() => api.get(`/barcodes/transaction/${txnData.transactionId || id}`))
        .catch(() => ({ data: { barcodes: [] } }));
      let bcs = bcRes.data?.barcodes || bcRes.data?.data || [];

      // Fallback to embedded barcodes if not returned as separate docs
      if ((!bcs || bcs.length === 0) && txnData?.materials) {
        const embedded = [];
        txnData.materials.forEach(m => {
          if (Array.isArray(m.barcodes)) {
            m.barcodes.forEach(b => {
              if (typeof b === 'string') {
                embedded.push({
                  _id: b,
                  barcode: b,
                  materialName: m.name || m.materialName || 'Material Item',
                  status: txnData.status === 'closed' ? 'Closed' : 'Active',
                  owner: txnData.requester
                });
              } else if (b && (b.barcode || b.code)) {
                embedded.push({
                  _id: b._id || b.barcode || b.code,
                  barcode: b.barcode || b.code,
                  materialName: m.name || m.materialName || 'Material Item',
                  status: b.status || (txnData.status === 'closed' ? 'Closed' : 'Active'),
                  owner: b.owner || txnData.requester
                });
              }
            });
          }
        });
        if (embedded.length > 0) bcs = embedded;
      }
      setBarcodes(bcs);

      try {
        const exRes = await api.get(`/material/barcodes/exchange-requests/transaction/${txnData.transactionId}`)
          .catch(() => api.get(`/barcodes/exchange-requests/transaction/${txnData.transactionId}`));
        setExchangeRequests(exRes.data?.data || []);
      } catch (exErr) {
        console.error('Failed to load exchange requests:', exErr);
      }
    } catch (err) {
      console.error(err);
      setError('Failed to load transaction details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();

    api.get('/employees?limit=1000&allDepartments=true').then(res => {
      const empList = res.data.employees || res.data.data || [];
      setEmployees(empList.map(e => ({ value: e._id, label: `${e.fullName} (${e.employeeId})` })));
      const handlerList = empList.filter(h =>
        h._id !== user?._id &&
        h.role !== 'super_admin' &&
        !(h.role === 'department_admin' && h.departmentAdminType === 'store')
      );
      setHandlers(handlerList.map(h => ({ value: h._id, label: `${h.fullName} (${h.employeeId})` })));
    }).catch(err => console.error(err));
  }, [id]);

  const handleBarcodeClick = (barcodeStr) => {
    navigate(`/barcodes/${barcodeStr}`);
  };

  // Approvals
  const handleApprovalAction = async (statusType) => {
    if (statusType === 'reject') {
      setRejectModal(true);
      return;
    }
    if (confirm(`Are you sure you want to approve this transaction?`)) {
      try {
        await api.put(`/transactions/${id}/approve`, {
          remarks: 'Approved by Approver Authority'
        });
        alert('Transaction approved successfully.');
        fetchData();
      } catch (err) {
        alert(err.response?.data?.message || 'Approval action failed.');
      }
    }
  };

  const handleConfirmReject = async (e) => {
    e.preventDefault();
    if (!rejectionReason.trim()) {
      alert('Rejection reason is required.');
      return;
    }
    try {
      await api.put(`/transactions/${id}/reject`, { reason: rejectionReason.trim(), permanent: true });
      alert('Transaction rejected successfully.');
      setRejectModal(false);
      setRejectionReason('');
      fetchData();
    } catch (err) {
      alert(err.response?.data?.message || 'Rejection failed.');
    }
  };

  const handleDeleteRequest = async () => {
    if (window.confirm('Are you sure you want to delete this material request? This action is permanent.')) {
      try {
        await api.delete(`/transactions/${id}`);
        alert('Material request deleted successfully.');
        navigate('/material-movement-dashboard');
      } catch (err) {
        alert(err.response?.data?.message || 'Failed to delete transaction request.');
      }
    }
  };

  const handleStoreAcceptReady = async () => {
    if (confirm('Mark this request as Ready (Accepted by Store)?')) {
      try {
        await api.put(`/transactions/${id}/store-accept`);
        alert('Transaction accepted by store successfully.');
        fetchData();
      } catch (err) {
        alert(err.response?.data?.message || 'Failed to accept transaction.');
      }
    }
  };

  const handleStoreAction = async (e) => {
    e.preventDefault();
    try {
      if (storeActionType === 'accept') {
        await api.put(`/transactions/${id}/store-accept`, {
          remarks: storeRemarks
        });
        alert('Transaction accepted by store successfully.');
      } else {
        if (handlerId === 'OTHER' && !otherHandlerName.trim()) {
          alert('Please enter the external handler name.');
          return;
        }
        await api.put(`/transactions/${id}/assign-handler`, {
          handlerId,
          otherHandlerName: handlerId === 'OTHER' ? otherHandlerName.trim() : undefined,
          remarks: storeRemarks
        });
        alert(
          handlerId === 'OTHER'
            ? `Dispatched via external handler (${otherHandlerName.trim()}) directly to requester.`
            : 'Sourcing handler assigned successfully.'
        );
      }
      setStoreModal(false);
      setStoreRemarks('');
      setHandlerId('');
      setOtherHandlerName('');
      fetchData();
    } catch (err) {
      alert(err.response?.data?.message || 'Store action failed.');
    }
  };

  const getUserDisplayName = (u, defaultFallback = 'System') => {
    if (!u) return defaultFallback;
    if (typeof u === 'string') return u;
    if (typeof u === 'object') {
      return u.fullName || u.name || u.employeeId || u.email || defaultFallback;
    }
    return String(u);
  };

  // Construct unified historical timeline
  const buildUnifiedTimeline = () => {
    if (!txn) return [];
    const timelineList = [];

    // 1. Transaction base timeline
    if (txn.createdAt) {
      timelineList.push({
        action: 'Transaction Request Created',
        by: getUserDisplayName(txn.requester, 'Requester'),
        timestamp: txn.createdAt,
        remarks: txn.remarks || 'Initiated material movement request',
        status: 'COMPLETED',
        badgeChar: 'C'
      });
    }

    if (txn.approvalChain) {
      txn.approvalChain.forEach(app => {
        timelineList.push({
          action: `${app.role === 'team_lead' ? 'Team Lead' : 'Management'} ${app.action === 'approved' ? 'Approved' : 'Rejected'}`,
          by: getUserDisplayName(app.user, app.role === 'team_lead' ? 'Team Lead' : 'Management'),
          timestamp: app.timestamp,
          remarks: app.remarks || '',
          status: app.action === 'approved' ? 'COMPLETED' : 'REJECTED',
          badgeChar: 'A'
        });
      });
    }

    if (txn.dispatchedAt) {
      timelineList.push({
        action: 'Store Dispatched Materials',
        by: txn.handler
          ? getUserDisplayName(txn.handler, 'Store Handler')
          : (txn.otherHandlerName ? `${txn.otherHandlerName} (External)` : 'Store Handler'),
        timestamp: txn.dispatchedAt,
        remarks: 'Dispatched from store warehouse',
        status: 'COMPLETED',
        badgeChar: 'D'
      });
    }

    if (txn.receivedAt) {
      timelineList.push({
        action: 'Requester Received & Verified Materials',
        by: getUserDisplayName(txn.requester, 'Requester'),
        timestamp: txn.receivedAt,
        remarks: 'Physical material received with geo-verification',
        status: 'COMPLETED',
        badgeChar: 'R'
      });
    }

    // 2. Barcode logs
    barcodes.forEach(bc => {
      if (bc.history) {
        bc.history.forEach(log => {
          timelineList.push({
            action: `${log.action} (${bc.barcode})`,
            by: getUserDisplayName(log.user, 'System'),
            timestamp: log.timestamp || log.assignedAt || bc.createdAt,
            remarks: log.remarks || '',
            status: log.action.toLowerCase().includes('reject') ? 'REJECTED' : 'COMPLETED',
            badgeChar: 'B'
          });
        });
      }
    });

    timelineList.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    return timelineList;
  };

  const handleSyncPendingVoucher = async (pv) => {
    if (!pv?._id || syncingVoucherId) return;
    setSyncingVoucherId(pv._id);
    setSyncFeedback(null);
    try {
      const res = await api.post(`/tally/pending-sync/${pv._id}/retry`);
      const syncedDoc = res.data?.data;
      if (syncedDoc && syncedDoc.status === 'Synced') {
        setSyncFeedback({
          type: 'success',
          text: `${pv.voucherTypeLabel || 'Tally Voucher'} synced successfully (Voucher #${syncedDoc.tallyVoucherNumber || 'Synced'}).`,
        });
      } else {
        setSyncFeedback({
          type: 'warning',
          text: res.data?.message || syncedDoc?.lastError || 'Tally is still offline or unreachable. Voucher remains in Pending Sync.',
        });
      }
      await fetchData();
    } catch (err) {
      setSyncFeedback({
        type: 'error',
        text: err.response?.data?.message || err.message || 'Failed to sync Tally voucher.',
      });
    } finally {
      setSyncingVoucherId(null);
    }
  };

  if (loading) {
    return (
      <div className="h-[60vh] w-full flex flex-col items-center justify-center gap-3">
        <Spinner size="lg" />
        <p className="text-xs font-bold text-slate-600 tracking-wider">
          Retrieving secure movement transaction...
        </p>
      </div>
    );
  }

  if (error || !txn) {
    return (
      <div className="p-6 bg-rose-50 border border-rose-200 rounded-2xl text-sm text-rose-600 font-bold text-center">
        {error || 'Transaction details not found.'}
      </div>
    );
  }

  const isSender = txn.requester?._id === user?._id || txn.requester === user?._id;
  const isSuperAdmin = ['super_admin', 'superadmin'].includes(activeRole.role) || user?.scope === 'GLOBAL' || String(user?.roleCode || '').toUpperCase() === 'TCSA1';
  const isAdmin = isSuperAdmin || ['company_admin', 'companyadmin', 'admin'].includes(activeRole.role);
  const canDelete = ['submitted', 'draft'].includes(String(txn.status || '').toLowerCase()) && (isSender || isSuperAdmin);
  const isStore = isAdmin
    || ['store_admin', 'store', 'store_manager'].includes(activeRole.role)
    || (activeRole.role === 'department_admin' && activeRole.adminType === 'store');
  const canApprove = (
    isAdmin ||
    (activeRole.role === 'team_lead' && txn.status === 'submitted') ||
    (activeRole.role === 'department_admin' && activeRole.adminType === 'management' && ['submitted', 'tl_approved'].includes(txn.status))
  ) && (!isSender || isAdmin) && ['submitted', 'tl_approved'].includes(txn.status);

  const unifiedTimeline = buildUnifiedTimeline();

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto pb-16 relative">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="flex flex-col">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 font-bold mb-1">
            <span>Material Transactions</span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            <span className="text-indigo-600 font-bold font-mono">{txn.transactionId}</span>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => navigate(-1)} className="p-1 -ml-1">
              <ArrowLeft className="w-5 h-5" />
            </Button>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 leading-none m-0 font-mono">
              Voucher: {txn.transactionId}
            </h1>
          </div>
        </div>

        {/* Dynamic Context Actions & Super Admin Operations */}
        <div className="flex items-center gap-3 self-start sm:self-center flex-wrap">
          <Badge variant={String(txn.status || '').toLowerCase() === 'rejected' ? 'danger' : String(txn.status || '').toLowerCase() === 'completed' ? 'success' : 'primary'}>
            {typeof txn.status === 'string' ? txn.status.toUpperCase() : 'ACTIVE'}
          </Badge>

          {canApprove && (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="danger" onClick={() => handleApprovalAction('reject')}>
                Reject Request
              </Button>
              <Button size="sm" variant="success" onClick={() => handleApprovalAction('approve')}>
                Approve Request
              </Button>
            </div>
          )}

          {isStore && ['tl_approved', 'mgt_approved', 'submitted'].includes(txn.status) && (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={handleStoreAcceptReady}>
                Accept Sourcing
              </Button>
              <Button size="sm" onClick={() => { setStoreActionType('assign_handler'); setStoreModal(true); }}>
                Assign Handler
              </Button>
            </div>
          )}

          {canDelete && (
            <Button size="sm" variant="danger" onClick={handleDeleteRequest}>
              Delete Voucher
            </Button>
          )}
        </div>
      </div>

      {/* Offline Tally Voucher Pending Sync Banner (ONLY shown when offline voucher not yet created) */}
      {Array.isArray(pendingTallyVouchers) && pendingTallyVouchers.length > 0 && (() => {
        const uRole = String(user?.role || '').toLowerCase();
        const uCode = String(user?.roleCode || '').toUpperCase();
        const uDesig = String(user?.designation || '').toLowerCase();
        const isExecUser = !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(uCode) && uDesig === 'management';
        const canTriggerSync = Boolean(
          isStore ||
          isAdmin ||
          user?.scope === 'GLOBAL' ||
          ['super_admin', 'superadmin', 'company_admin', 'store', 'store_admin', 'store_manager', 'store_team_lead'].includes(uRole) ||
          (uRole === 'admin' && !isExecUser) ||
          ['TCSA1', 'TCCA1', 'TCSTR1', 'TCST7A', 'STORE_ADMIN'].includes(uCode) ||
          (uRole === 'department_admin' && ['store', 'warehouse'].includes(String(user?.departmentAdminType || user?.adminType || '').toLowerCase()))
        );
        return (
          <div className="bg-amber-50 border border-amber-300 rounded-xl px-3 py-2 space-y-1.5">
            {syncFeedback && (
              <div className={`text-[11px] font-bold px-2 py-1 rounded-lg border ${syncFeedback.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : syncFeedback.type === 'error' ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-white border-amber-200 text-amber-800'}`}>
                {syncFeedback.text}
              </div>
            )}
            {pendingTallyVouchers.map((pv) => {
              const isSyncingThis = syncingVoucherId === pv._id;
              return (
                <div key={pv._id} className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span className="font-extrabold text-amber-900">Tally Pending Sync</span>
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[10px]">
                      {pv.voucherTypeLabel || pv.voucherType}
                    </span>
                    {!canTriggerSync && (
                      <span className="text-amber-800 font-medium">
                        — Voucher not created, ask Store to sync.
                      </span>
                    )}
                  </div>
                  {canTriggerSync && (
                    <button
                      type="button"
                      disabled={Boolean(syncingVoucherId)}
                      onClick={() => handleSyncPendingVoucher(pv)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-[11px] font-extrabold cursor-pointer shrink-0"
                    >
                      <RefreshCw className={`w-3 h-3 ${isSyncingThis ? 'animate-spin' : ''}`} />
                      <span>{isSyncingThis ? 'Syncing' : 'Sync Now'}</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* Comprehensive Voucher Summary Card */}
      <Card title="Voucher Summary">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-6 text-xs">
          <div>
            <span className="text-xs font-semibold text-slate-500 block mb-1">Requester</span>
            <span className="font-extrabold text-slate-900 text-sm block">
              {txn.requester?.fullName || txn.requester?.name || txn.requester?.email || (typeof txn.requester === 'string' ? txn.requester : 'N/A')}
            </span>
          </div>
          {txn.purpose && (
            <div>
              <span className="text-xs font-semibold text-slate-500 block mb-1">Purpose</span>
              <span className="font-extrabold text-blue-600 text-sm block">
                {txn.purpose}
              </span>
            </div>
          )}
          <div>
            <span className="text-xs font-semibold text-slate-500 block mb-1">Department</span>
            <span className="font-extrabold text-slate-900 text-sm block">
              {txn.department?.name || txn.requester?.department?.name || (typeof txn.department === 'string' ? txn.department : 'N/A')}
            </span>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-500 block mb-1">Team Lead</span>
            <span className="font-extrabold text-slate-900 text-sm block">
              {txn.teamLead?.fullName || txn.teamLead?.name || (typeof txn.teamLead === 'string' ? txn.teamLead : 'Approving Authority')}
            </span>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-500 block mb-1">Management Approver</span>
            <span className="font-extrabold text-slate-900 text-sm block">
              {txn.managementApprover?.fullName || txn.managementApprover?.name || (typeof txn.managementApprover === 'string' ? txn.managementApprover : 'N/A')}
            </span>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-500 block mb-1">Store / Warehouse</span>
            <span className="font-extrabold text-slate-900 text-sm block">
              {txn.storeAdmin?.fullName || txn.store?.name || txn.store?.fullName || (typeof txn.store === 'string' ? txn.store : 'Store Warehouse')}
            </span>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-500 block mb-1">Sourcing Handler</span>
            <span className="font-extrabold text-slate-900 text-sm block">
              {txn.handler?.fullName || txn.handler?.name || (typeof txn.handler === 'string' ? txn.handler : (txn.otherHandlerName ? `${txn.otherHandlerName} (External)` : 'N/A'))}
            </span>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-500 block mb-1">Document Type</span>
            <span className="font-extrabold text-indigo-600 text-sm block">
              {typeof txn.documentType === 'string' ? txn.documentType : (txn.documentType?.name || 'RDC')}
            </span>
          </div>
          <div>
            <span className="text-xs font-semibold text-slate-500 block mb-1">Created Date</span>
            <span className="font-extrabold text-slate-900 text-sm block">{new Date(txn.createdAt).toLocaleString('en-IN')}</span>
          </div>
        </div>
      </Card>

      {/* Request Attachments & Job Cards Card */}
      {(() => {
        const seenUrls = new Set();
        const extractValidDocs = (list, defaultTitle) => {
          const out = [];
          (list || []).forEach((entry, idx, arr) => {
            if (!entry) return;
            const rawUrl = typeof entry === 'string'
              ? entry
              : (entry.url || entry.uri || entry.secure_url || entry.fileUrl || entry.path || '');
            const trimmed = String(rawUrl || '').trim();
            if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed.toUpperCase() === 'N/A' || trimmed === '[object Object]') return;
            if (!/^(https?:\/\/|\/|uploads\/|data:)/i.test(trimmed)) return;
            const resolved = resolveProofUrl(trimmed);
            if (!resolved || seenUrls.has(resolved)) return;
            seenUrls.add(resolved);
            const fallbackName = `${defaultTitle}${arr.length > 1 ? ` #${idx + 1}` : ''}`;
            const docName = (typeof entry === 'object' && entry.name) ? String(entry.name).trim() : fallbackName;
            const isPdf = isPdfProof({ url: resolved, name: docName, type: typeof entry === 'object' ? entry.type : '' }) || /\/raw\/upload\//i.test(resolved);
            out.push({ url: resolved, name: docName, title: fallbackName, isPdf });
          });
          return out;
        };

        const jcList = extractValidDocs(
          [...(Array.isArray(txn.jobCardPhotos) ? txn.jobCardPhotos : []), txn.jobCardPhoto],
          'Job Card Document'
        );
        const pjcList = extractValidDocs(
          [...(Array.isArray(txn.previousJobCardPhotos) ? txn.previousJobCardPhotos : []), txn.previousJobCardPhoto],
          'Prev. Job Card'
        );
        const wfList = extractValidDocs(
          [...(Array.isArray(txn.warrantyFormPhotos) ? txn.warrantyFormPhotos : []), txn.warrantyFormPhoto],
          'Warranty Form'
        );
        const extraDocs = extractValidDocs(
          [...(Array.isArray(txn.documents) ? txn.documents : [])],
          'Document'
        );
        const allAttached = [...jcList, ...pjcList, ...wfList, ...extraDocs];
        if (allAttached.length === 0) return null;

        return (
          <Card title="Attached Documents & Job Cards">
            <div className="flex flex-wrap gap-5 text-xs">
              {allAttached.map((doc, idx) => (
                <div key={`att-${idx}`} className="flex flex-col items-start gap-2 w-32">
                  <span className="text-xs font-semibold text-slate-500 truncate w-full" title={doc.name}>
                    {doc.title}
                  </span>
                  {doc.isPdf ? (
                    <a
                      href={getViewableProofUrl(doc.url, doc.name)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => openProofDocument(doc.url, doc.name, e)}
                      className="w-28 h-28 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100/70 flex flex-col items-center justify-center gap-1.5 p-2 text-center shadow-xs hover:shadow-md transition-all"
                    >
                      <FileText className="w-8 h-8 text-rose-600" />
                      <span className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-extrabold">PDF</span>
                      <span className="text-[10px] font-bold text-rose-700 truncate w-full">Open Document ↗</span>
                    </a>
                  ) : (
                    <a
                      href={getViewableProofUrl(doc.url, doc.name)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => openProofDocument(doc.url, doc.name, e)}
                      className="group block relative overflow-hidden rounded-xl border border-slate-200 bg-slate-50 shadow-xs hover:shadow-md transition-all w-28 h-28"
                    >
                      <img
                        src={doc.url}
                        alt={doc.name}
                        className="w-28 h-28 object-cover group-hover:scale-105 transition-transform"
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                          const fallbackEl = e.currentTarget.nextElementSibling;
                          if (fallbackEl) fallbackEl.style.display = 'flex';
                        }}
                      />
                      <div style={{ display: 'none' }} className="w-28 h-28 flex-col items-center justify-center gap-1 p-2 text-slate-600 bg-slate-100">
                        <FileText className="w-7 h-7 text-indigo-600" />
                        <span className="text-[10px] font-bold text-center">Open File ↗</span>
                      </div>
                      <span className="absolute bottom-0 inset-x-0 bg-slate-900/70 text-white text-[10px] font-bold text-center py-1">View Full</span>
                    </a>
                  )}
                </div>
              ))}
            </div>
          </Card>
        );
      })()}

      {/* Tabs Navigation Bar */}
      <div className="flex border-b border-slate-200 gap-6 overflow-x-auto select-none no-scrollbar">
        {[
          { id: 'materials', label: 'Materials & Barcodes' },
          { id: 'timeline', label: 'Timeline' },
          { id: 'transfers', label: 'Transfers' },
          { id: 'returns', label: 'Returns' }
        ].map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`pb-2.5 text-xs font-extrabold tracking-wider border-b-2 transition-all cursor-pointer whitespace-nowrap ${activeTab === tab.id
                ? 'border-indigo-600 text-indigo-600 font-bold'
                : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB CONTENT */}
      {activeTab === 'materials' && (
        <Card title="Materials & Barcodes">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr className="text-xs font-semibold text-slate-600 tracking-wide">
                  <th className="py-3.5 px-4">Barcode Serial</th>
                  <th className="py-3.5 px-4">Material</th>
                  <th className="py-3.5 px-4">Owner</th>
                  <th className="py-3.5 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-semibold text-slate-800">
                {barcodes.map((b) => (
                  <tr key={b._id || b.barcode} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-4">
                      <span
                        onClick={() => handleBarcodeClick(b.barcode)}
                        className="font-bold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer font-mono"
                      >
                        {b.barcode}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-900 font-bold">{b.materialName}</td>
                    <td className="py-3.5 px-4 text-slate-700 font-semibold">{b.owner?.fullName || b.owner?.name || 'Stores'}</td>
                    <td className="py-3.5 px-4">
                      <Badge variant={b.status === 'Active' ? 'success' : 'primary'}>{b.status}</Badge>
                    </td>
                  </tr>
                ))}
                {barcodes.length === 0 && (
                  <tr>
                    <td colSpan="4" className="py-8 text-center text-slate-500 font-semibold">No barcodes registered under this transaction.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {activeTab === 'timeline' && (
        <Card title="Transaction History Timeline">
          <div className="space-y-4">
            {unifiedTimeline.map((item, idx) => (
              <div key={idx} className="flex gap-4 items-start border-b border-slate-100 pb-3.5">
                <div className="w-7 h-7 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-600 flex items-center justify-center font-bold text-xs shrink-0">
                  {item.badgeChar}
                </div>
                <div className="flex-1 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold text-slate-900 text-sm">{item.action}</span>
                    <Badge variant={item.status === 'REJECTED' ? 'danger' : 'success'}>{item.status}</Badge>
                  </div>
                  <p className="text-slate-500 font-semibold text-[11px] mt-0.5">
                    By: {item.by} • {new Date(item.timestamp).toLocaleString('en-IN')}
                  </p>
                  {item.remarks && (
                    <p className="text-slate-600 font-medium mt-1 bg-slate-50 p-2 rounded-lg border border-slate-100">
                      "{item.remarks}"
                    </p>
                  )}
                </div>
              </div>
            ))}
            {unifiedTimeline.length === 0 && (
              <p className="text-xs text-slate-400 text-center py-6">No historical timeline entries found for this transaction.</p>
            )}
          </div>
        </Card>
      )}

      {activeTab === 'transfers' && (
        <Card title="Internal Transfers Log">
          <div className="space-y-3 text-xs">
            {barcodes.filter(b => b.history?.some(h => h.action.toLowerCase().includes('transfer'))).length === 0 ? (
              <p className="text-slate-400 py-6 text-center">No internal barcode transfers have occurred for this transaction.</p>
            ) : (
              barcodes.filter(b => b.history?.some(h => h.action.toLowerCase().includes('transfer'))).map(bc => (
                <div key={bc.barcode} className="p-4 border border-slate-200 bg-slate-50 rounded-xl">
                  <span className="font-mono font-bold text-indigo-600">{bc.barcode}</span>
                  <div className="mt-2 pl-3 border-l-2 border-slate-300 space-y-1.5">
                    {bc.history.filter(h => h.action.toLowerCase().includes('transfer')).map((h, i) => (
                      <div key={i} className="text-slate-700 font-semibold">
                        <span className="font-bold text-slate-900">{h.action}</span> - {h.remarks}
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>
      )}

      {activeTab === 'returns' && (
        <Card title="Returns Log">
          <div className="space-y-3 text-xs">
            {barcodes.filter(b => b.status === 'Returned' || b.status === 'Return Requested').length === 0 ? (
              <p className="text-slate-400 py-6 text-center">No returns recorded for this transaction.</p>
            ) : (
              barcodes.filter(b => b.status === 'Returned' || b.status === 'Return Requested').map(bc => (
                <div
                  key={bc.barcode}
                  onClick={() => handleBarcodeClick(bc.barcode)}
                  className="p-4 border border-slate-200 bg-slate-50 rounded-xl flex items-center justify-between gap-4 hover:bg-slate-100 cursor-pointer transition-colors"
                >
                  <div>
                    <span className="font-mono font-bold text-indigo-600">{bc.barcode}</span>
                    <h4 className="font-bold text-slate-900 mt-1">{bc.materialName}</h4>
                  </div>
                  <Badge variant={bc.status === 'Returned' ? 'primary' : 'warning'}>
                    {bc.status.toUpperCase()}
                  </Badge>
                </div>
              ))
            )}
          </div>
        </Card>
      )}

      {/* Reject Request Modal */}
      {rejectModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 p-6 rounded-2xl w-full max-w-md shadow-xl">
            <h3 className="text-lg font-bold text-slate-900 mb-3">Reject Material Request</h3>
            <form onSubmit={handleConfirmReject} className="flex flex-col gap-4 text-xs">
              <div>
                <label className="block text-slate-700 font-bold mb-1">Rejection Reason *</label>
                <textarea
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  rows="3"
                  required
                  placeholder="Enter clear reason for rejection..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 font-semibold"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" type="button" onClick={() => setRejectModal(false)}>Cancel</Button>
                <Button variant="danger" type="submit">Confirm Reject</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Store Handler Assign Modal */}
      {storeModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 p-6 rounded-2xl w-full max-w-md shadow-xl">
            <h3 className="text-lg font-bold text-slate-900 mb-4">Assign Handler / Accept Store</h3>
            <form onSubmit={handleStoreAction} className="flex flex-col gap-4 text-xs">
              <div>
                <label className="block text-slate-700 font-bold mb-1">Select Handler</label>
                <select
                  value={handlerId}
                  onChange={(e) => {
                    setHandlerId(e.target.value);
                    if (e.target.value !== 'OTHER') setOtherHandlerName('');
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 font-semibold"
                >
                  <option value="">Select Employee...</option>
                  <option value="OTHER">Other (External Handler — Direct to Requester)</option>
                  {handlers.map(h => (
                    <option key={h.value} value={h.value}>{h.label}</option>
                  ))}
                </select>
              </div>
              {handlerId === 'OTHER' && (
                <div>
                  <label className="block text-slate-700 font-bold mb-1">External Handler Name *</label>
                  <input
                    type="text"
                    value={otherHandlerName}
                    onChange={(e) => setOtherHandlerName(e.target.value)}
                    required
                    placeholder="Enter external handler name..."
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 font-semibold"
                  />
                </div>
              )}
              <div>
                <label className="block text-slate-700 font-bold mb-1">Remarks</label>
                <textarea
                  value={storeRemarks}
                  onChange={(e) => setStoreRemarks(e.target.value)}
                  rows="3"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-slate-900 font-semibold"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" onClick={() => setStoreModal(false)}>Cancel</Button>
                <Button variant="primary" type="submit">Confirm Store Action</Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default TransactionDetailPage;
