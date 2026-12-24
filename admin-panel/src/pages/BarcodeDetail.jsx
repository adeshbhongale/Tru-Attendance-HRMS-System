import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  FileText,
  RefreshCw
} from 'lucide-react';
import { useState } from 'react';
import { useSelector } from 'react-redux';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../api/axios';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import { getViewableProofUrl, isPdfProof, openProofDocument, resolveProofUrl } from '../utils/proofUrl';

const getCleanUserRemarks = (str) => {
  if (!str) return 'N/A';
  if (typeof str !== 'string') {
    if (typeof str === 'object') {
      return str.text || str.remarks || str.note || str.reason || JSON.stringify(str);
    }
    return String(str);
  }
  let clean = str;
  if (clean.startsWith("Remarks: ")) {
    clean = clean.replace("Remarks: ", "");
  }
  const attachmentIdx = clean.indexOf(" | Attachment:");
  if (attachmentIdx !== -1) {
    clean = clean.substring(0, attachmentIdx);
  }
  return clean.trim();
};

const formatUser = (user, fallback = 'System') => {
  if (!user) return fallback;
  if (typeof user === 'string') {
    const trimmed = user.trim();
    if (!trimmed) return fallback;
    if (/^[0-9a-fA-F]{24}$/.test(trimmed)) return fallback;
    return trimmed;
  }
  if (typeof user === 'object') {
    const fullName = user.fullName || user.name;
    if (fullName && typeof fullName === 'string' && !/^[0-9a-fA-F]{24}$/.test(fullName.trim())) {
      return fullName.trim();
    }
    const combined = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
    if (combined) return combined;
    if (user.employeeIdCode && typeof user.employeeIdCode === 'string') return user.employeeIdCode.trim();
    if (user.employeeId && typeof user.employeeId === 'string') return user.employeeId.trim();
    if (user.email && typeof user.email === 'string') return user.email.trim();
    if (user.username && typeof user.username === 'string') return user.username.trim();
    return fallback;
  }
  return String(user);
};

const formatDate = (val) => {
  if (!val) return 'N/A';
  const d = new Date(val);
  return isNaN(d.getTime()) ? 'N/A' : d.toLocaleString();
};

const formatRemarks = (remarks) => {
  if (!remarks) return '';
  if (typeof remarks === 'string') return remarks;
  if (typeof remarks === 'object') {
    return remarks.text || remarks.remarks || remarks.note || remarks.reason || JSON.stringify(remarks);
  }
  return String(remarks);
};

export default function BarcodeDetail() {
  const { barcode } = useParams();
  const navigate = useNavigate();
  const reduxUser = useSelector((state) => state.auth?.user);
  const userData = reduxUser || (() => {
    try { return JSON.parse(localStorage.getItem('user') || '{}'); } catch { return {}; }
  })();

  const [exportDropdownOpen, setExportDropdownOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const handleExport = async (format) => {
    setExportDropdownOpen(false);
    setExporting(true);
    try {
      const response = await api.get(`/barcodes/${barcode}/export/${format}`, {
        responseType: 'blob'
      });
      const fileExtension = format === 'excel' ? 'xlsx' : 'pdf';
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `Barcode_${barcode}.${fileExtension}`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Error exporting barcode:', err);
    } finally {
      setExporting(false);
    }
  };

  const [syncingVoucherId, setSyncingVoucherId] = useState(null);
  const [syncFeedback, setSyncFeedback] = useState(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['barcodeDetail', barcode],
    queryFn: async () => {
      const { data } = await api.get(`/barcodes/${barcode}`);
      return data;
    }
  });

  const bc = data?.barcode;
  const exchanges = data?.exchanges || [];
  const pendingTallyVouchers = Array.isArray(data?.pendingTallyVouchers) ? data.pendingTallyVouchers : [];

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
      await refetch();
    } catch (err) {
      setSyncFeedback({
        type: 'error',
        text: err.response?.data?.message || err.message || 'Failed to sync Tally voucher.',
      });
    } finally {
      setSyncingVoucherId(null);
    }
  };

  const filteredHistory = bc?.history?.filter(log => {
    const actionLower = (log.action || '').toLowerCase();
    if (['exchanged', 'barcode exchanged', 'exchange requested'].includes(actionLower)) {
      return false;
    }
    return true;
  }) || [];

  const timelineHistory = [...filteredHistory];
  const curBarcode = (barcode || '').trim().toUpperCase();

  exchanges.forEach(ex => {
    const oldBc = (ex.oldBarcode || '').trim().toUpperCase();
    const newBc = (ex.newBarcode || '').trim().toUpperCase();

    if (ex.status === 'pending') {
      timelineHistory.push({
        action: 'Barcode Exchange Requested',
        user: ex.requester,
        timestamp: ex.createdAt,
        remarks: getCleanUserRemarks(ex.warrantyReason)
      });
    } else if (ex.status === 'approved') {
      if (curBarcode === oldBc) {
        timelineHistory.push({
          action: 'Barcode Exchange Completed (Old Barcode Closed)',
          user: ex.approvedBy || { fullName: 'Store Admin' },
          timestamp: ex.approvedAt || ex.updatedAt,
          remarks: `Old barcode ${ex.oldBarcode} exchanged for new barcode ${ex.newBarcode || 'Pending'} under warranty.`
        });
      } else if (curBarcode === newBc) {
        timelineHistory.push({
          action: 'Barcode Exchange Completed (Replacement Active)',
          user: ex.approvedBy || { fullName: 'Store Admin' },
          timestamp: ex.approvedAt || ex.updatedAt,
          remarks: `New replacement barcode ${ex.newBarcode} activated for old barcode ${ex.oldBarcode} under warranty.`
        });
      } else {
        timelineHistory.push({
          action: 'Barcode Exchange Completed',
          user: ex.approvedBy || { fullName: 'Store Admin' },
          timestamp: ex.approvedAt || ex.updatedAt,
          remarks: `Barcode ${ex.oldBarcode} exchanged for ${ex.newBarcode || 'Replacement'} under warranty.`
        });
      }
    } else if (ex.status === 'rejected') {
      timelineHistory.push({
        action: 'Barcode Exchange Rejected',
        user: ex.approvedBy || { fullName: 'Store Admin' },
        timestamp: ex.updatedAt,
        remarks: `Exchange request for old barcode ${ex.oldBarcode} was rejected by store.`
      });
    }
  });

  timelineHistory.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto pb-16 relative">
      {/* Page Title & Navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="flex flex-col">
          <div className="flex items-center gap-1.5 text-xs text-slate-400 font-semibold mb-1">
            <span>Barcodes Audit</span>
            <ChevronRight className="w-3 h-3" />
            <span className="text-indigo-600 font-bold font-mono">{barcode}</span>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => navigate(-1)} className="p-1 -ml-1">
              <ArrowLeft className="w-5 h-5" />
            </Button>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 leading-none m-0 font-mono">
              Barcode Serial: {barcode}
            </h1>
          </div>
        </div>

        {/* Super Admin Control Panel */}
        <div className="grid grid-cols-2 gap-2 w-full sm:flex sm:items-center sm:gap-2 sm:w-auto">
          {bc && (
            <div className="relative w-full sm:w-auto">
              <Button
                variant="outline"
                size="sm"
                className="w-full sm:w-auto font-extrabold text-xs"
                onClick={() => setExportDropdownOpen(!exportDropdownOpen)}
              >
                Export <ChevronDown className="w-3.5 h-3.5 ml-1 inline-block" />
              </Button>
              {exportDropdownOpen && (
                <div className="absolute right-0 mt-1.5 w-40 bg-white border border-slate-200 rounded-xl shadow-lg z-50 py-1.5 text-xs text-left">
                  <button
                    onClick={() => handleExport('excel')}
                    disabled={exporting}
                    className="w-full text-left block px-4 py-2 text-slate-700 hover:bg-slate-50 font-bold"
                  >
                    Export to Excel
                  </button>
                  <button
                    onClick={() => handleExport('pdf')}
                    disabled={exporting}
                    className="w-full text-left block px-4 py-2 text-slate-700 hover:bg-slate-50 font-bold"
                  >
                    Export to PDF
                  </button>
                </div>
              )}
            </div>
          )}
          <Button size="sm" onClick={() => navigate(`/barcodes/${barcode}/view-all`)}>
            View All Assets
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex flex-col items-center justify-center min-h-[300px] bg-white border border-slate-200 rounded-3xl p-8 shadow-xs">
          <div className="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-indigo-600 mb-3" />
          <p className="text-xs font-semibold text-slate-500 tracking-wider">
            Fetching barcode audit details...
          </p>
        </div>
      ) : error || !bc ? (
        <div className="p-5 bg-rose-50 border border-rose-200 rounded-3xl text-rose-600 text-xs font-bold flex items-center gap-3">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <div>
            <p className="font-bold">Error loading barcode details</p>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Offline Tally Voucher Pending Sync Banner (ONLY shown when offline voucher not yet created) */}
          {pendingTallyVouchers.length > 0 && (() => {
            const uRole = String(userData?.role || '').toLowerCase();
            const uCode = String(userData?.roleCode || '').toUpperCase();
            const uDesig = String(userData?.designation || '').toLowerCase();
            const isExecUser = !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(uCode) && uDesig === 'management';
            const canSyncTally =
              userData?.scope === 'GLOBAL' ||
              ['super_admin', 'superadmin', 'company_admin', 'store', 'store_admin', 'store_manager', 'store_team_lead'].includes(uRole) ||
              (uRole === 'admin' && !isExecUser) ||
              ['TCSA1', 'TCCA1', 'TCSTR1', 'TCST7A', 'STORE_ADMIN'].includes(uCode) ||
              (uRole === 'department_admin' && String(userData?.departmentAdminType || '').toLowerCase() === 'store');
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
                        {!canSyncTally && (
                          <span className="text-amber-800 font-medium">
                            — Voucher not created, ask Store to sync.
                          </span>
                        )}
                      </div>
                      {canSyncTally && (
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

          {/* Main Info Box */}
          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs grid grid-cols-2 md:grid-cols-4 gap-6">
            <div>
              <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Material Name</span>
              <span className="font-extrabold text-slate-800 text-xs">{bc.materialName || bc.material?.name || 'N/A'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Serial Number</span>
              <span className="font-extrabold text-slate-800 text-xs font-mono">{bc.barcode}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Current Owner</span>
              <span className="font-extrabold text-slate-800 text-xs">
                {(() => {
                  const approvedCustomerClose =
                    (bc.closeRequest?.status === 'approved' && ['DC FOC', 'Invoice'].includes(bc.closeRequest.documentType) ? bc.closeRequest : null) ||
                    (Array.isArray(data?.closeRequests) ? data.closeRequests.find((c) => c?.status === 'approved' && ['DC FOC', 'Invoice'].includes(c.documentType)) : null);
                  if (approvedCustomerClose) {
                    return approvedCustomerClose.customerName || bc.customerName || bc.transaction?.customerName || data?.customerName || 'Customer';
                  }
                  return formatUser(bc.owner, 'Store Warehouse');
                })()}
              </span>
            </div>
            {(bc.customerName || bc.transaction?.customerName || data?.customerName) && (
              <div>
                <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Customer Name</span>
                <span className="font-extrabold text-indigo-700 text-xs">{bc.customerName || bc.transaction?.customerName || data?.customerName}</span>
              </div>
            )}
            {(() => {
              const pInfo = (bc.printerInfo && (bc.printerInfo.printerType || bc.printerInfo.serialNumber || bc.printerInfo.barcode))
                ? bc.printerInfo
                : (bc.transaction?.printerInfo || null);
              if (!pInfo || (!pInfo.printerType && !pInfo.serialNumber && !pInfo.barcode)) return null;
              return (
                <>
                  {pInfo.printerType && (
                    <div>
                      <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Type of Printer</span>
                      <span className="font-extrabold text-slate-800 text-xs">{pInfo.printerType}</span>
                    </div>
                  )}
                  {pInfo.serialNumber && (
                    <div>
                      <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Printer Serial No.</span>
                      <span className="font-extrabold text-slate-800 text-xs font-mono">{pInfo.serialNumber}</span>
                    </div>
                  )}
                  {pInfo.barcode && (
                    <div>
                      <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Printer Barcode</span>
                      <span className="font-extrabold text-slate-800 text-xs font-mono">{pInfo.barcode}</span>
                    </div>
                  )}
                </>
              );
            })()}
            {(bc.purpose || bc.transaction?.purpose || data?.purpose) && (
              <div>
                <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Purpose</span>
                <span className="font-extrabold text-indigo-700 text-xs bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                  {bc.purpose || bc.transaction?.purpose || data?.purpose}
                </span>
              </div>
            )}
            <div>
              <span className="text-[10px] text-slate-400 font-extrabold tracking-wider block mb-1">Status</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={bc.status === 'Active' ? 'success' : 'primary'}>{String(bc.status || 'Active')}</Badge>
                {pendingTallyVouchers.length > 0 && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-800 border border-amber-300">
                    Tally Pending Sync
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Attached Documents & Job Cards */}
          {(() => {
            const seenUrls = new Set();
            const collectBcDocs = (list, category, titleBase, accent = 'indigo') => {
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
                const label = `${titleBase}${arr.length > 1 ? ` #${idx + 1}` : ''}`;
                const docName = (typeof entry === 'object' && entry.name) ? String(entry.name).trim() : label;
                const isPdf = isPdfProof({ url: resolved, name: docName, type: typeof entry === 'object' ? entry.type : '' }) || /\/raw\/upload\//i.test(resolved);
                out.push({ url: resolved, name: docName, label, category, accent, isPdf });
              });
              return out;
            };

            const jcDocs = collectBcDocs(
              (bc.jobCardPhotos?.length ? bc.jobCardPhotos : bc.transaction?.jobCardPhotos?.length ? bc.transaction.jobCardPhotos : [bc.jobCardPhoto || bc.transaction?.jobCardPhoto]),
              'Document',
              'Job Card',
              'indigo'
            );
            const pjcDocs = collectBcDocs(
              (bc.previousJobCardPhotos?.length ? bc.previousJobCardPhotos : bc.transaction?.previousJobCardPhotos?.length ? bc.transaction.previousJobCardPhotos : [bc.previousJobCardPhoto || bc.transaction?.previousJobCardPhoto]),
              'Warranty Document',
              'Prev. Job Card',
              'indigo'
            );
            const wfDocs = collectBcDocs(
              (bc.warrantyFormPhotos?.length ? bc.warrantyFormPhotos : bc.transaction?.warrantyFormPhotos?.length ? bc.transaction.warrantyFormPhotos : [bc.warrantyFormPhoto || bc.transaction?.warrantyFormPhoto]),
              'Warranty Document',
              'Warranty Form',
              'amber'
            );
            const otherDocs = collectBcDocs(
              Array.isArray(bc.documents) ? bc.documents : [],
              'Attachment',
              'Document',
              'slate'
            );
            const allBcDocs = [...jcDocs, ...pjcDocs, ...wfDocs, ...otherDocs];
            if (allBcDocs.length === 0) return null;

            return (
              <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs space-y-4">
                <h3 className="text-sm font-bold text-slate-900">Attached Documents & Job Cards</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {allBcDocs.map((doc, idx) => (
                    <div
                      key={`bcdoc-${idx}`}
                      className={`p-3 rounded-2xl border flex items-center gap-3 ${doc.accent === 'amber' ? 'bg-amber-50/50 border-amber-200' : 'bg-slate-50 border-slate-200'}`}
                    >
                      {doc.isPdf ? (
                        <a
                          href={getViewableProofUrl(doc.url, doc.name)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => openProofDocument(doc.url, doc.name, e)}
                          className="w-14 h-14 rounded-xl border border-rose-200 bg-rose-50 flex flex-col items-center justify-center shrink-0 shadow-xs"
                        >
                          <FileText className="w-5 h-5 text-rose-600" />
                          <span className="text-[9px] font-extrabold text-rose-700 mt-0.5">PDF</span>
                        </a>
                      ) : (
                        <a
                          href={getViewableProofUrl(doc.url, doc.name)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => openProofDocument(doc.url, doc.name, e)}
                          className="shrink-0"
                        >
                          <img
                            src={doc.url}
                            alt={doc.name}
                            className="w-14 h-14 rounded-xl object-cover border border-slate-200 shadow-sm"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                              const fallbackEl = e.currentTarget.nextElementSibling;
                              if (fallbackEl) fallbackEl.style.display = 'flex';
                            }}
                          />
                          <div style={{ display: 'none' }} className="w-14 h-14 rounded-xl border border-slate-200 bg-slate-100 flex-col items-center justify-center">
                            <FileText className="w-5 h-5 text-indigo-600" />
                          </div>
                        </a>
                      )}
                      <div className="flex-1 min-w-0">
                        <span className={`text-[10px] font-bold block ${doc.accent === 'amber' ? 'text-amber-600' : 'text-indigo-600'}`}>
                          {doc.category}
                        </span>
                        <p className="text-xs font-extrabold text-slate-800 truncate m-0" title={doc.name}>
                          {doc.category === 'Attachment' ? doc.name : doc.label}
                        </p>
                        <a
                          href={getViewableProofUrl(doc.url, doc.name)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => openProofDocument(doc.url, doc.name, e)}
                          className={`text-[10px] font-extrabold hover:underline ${doc.accent === 'amber' ? 'text-amber-600' : 'text-indigo-600'}`}
                        >
                          {doc.isPdf ? 'Open PDF ↗' : 'View Full Photo ↗'}
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Audit History Timeline */}
          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs">
            <h3 className="text-sm font-bold text-slate-900 mb-4">Lifecycle Audit History</h3>
            <div className="space-y-4">
              {timelineHistory.map((item, idx) => (
                <div key={idx} className="flex gap-4 items-start border-b border-slate-100 pb-3">
                  <div className="w-2.5 h-2.5 rounded-full bg-indigo-600 mt-1 shrink-0" />
                  <div className="flex-1 text-xs">
                    <p className="font-bold text-slate-800">{typeof item.action === 'string' ? item.action : String(item.action || 'Audit Log')}</p>
                    <p className="text-[10px] text-slate-400">
                      By: {formatUser(item.user)} • {formatDate(item.timestamp)}
                    </p>
                    {item.remarks && (
                      <p className="text-slate-500 mt-1">"{formatRemarks(item.remarks)}"</p>
                    )}
                  </div>
                </div>
              ))}
              {timelineHistory.length === 0 && (
                <p className="text-xs text-slate-400 text-center py-6">No historical logs recorded for this barcode.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
