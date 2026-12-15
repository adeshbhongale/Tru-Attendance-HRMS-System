import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  DownloadCloud,
  GitCompare,
  Loader2,
  RefreshCw,
  Search,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axios';

const getSyncStorageKey = () => {
  const companyId = localStorage.getItem('selectedCompanyId') || 'default';
  return `tally_product_sync_last_${companyId}`;
};

const loadSavedSyncSnapshot = () => {
  try {
    const raw = localStorage.getItem(getSyncStorageKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.connected && parsed.summary) return parsed;
  } catch {
    // ignore storage errors
  }
  return null;
};

const saveSyncSnapshot = (data) => {
  if (!data?.connected || !data?.summary) return;
  const key = getSyncStorageKey();
  const payload = {
    connected: true,
    companyName: data.companyName || '',
    tallyUrl: data.tallyUrl || '',
    checkedAt: data.checkedAt || new Date().toISOString(),
    lastSyncedAt: data.lastSyncedAt || null,
    summary: data.summary,
    stockGroups: data.stockGroups || [],
    onlyInTally: data.onlyInTally || [],
    modified: data.modified || [],
    onlyInErp: data.onlyInErp || [],
  };
  try {
    localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // Fallback if large diff lists exceed localStorage quota — persist summary & timestamps
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          ...payload,
          stockGroups: [],
          onlyInTally: [],
          modified: [],
          onlyInErp: [],
        })
      );
    } catch {
      // ignore quota errors
    }
  }
};

const formatSyncTimestamp = (iso) => {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const now = new Date();
  const isToday = dt.toDateString() === now.toDateString();
  const timeStr = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (isToday) return timeStr;
  const dateStr = dt.toLocaleDateString([], { day: '2-digit', month: 'short' });
  return `${dateStr}, ${timeStr}`;
};

const TallyProductSyncBox = ({ erpCount = 0, onSynced }) => {
  const [initialSnapshot] = useState(() => loadSavedSyncSnapshot());
  const [diffData, setDiffData] = useState(initialSnapshot);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [hidden, setHidden] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('new'); // new | modified | onlyErp
  const [modalSearch, setModalSearch] = useState('');
  const [modalCategory, setModalCategory] = useState('All');
  const [selectedNew, setSelectedNew] = useState(
    () => new Set((initialSnapshot?.onlyInTally || []).map((i) => i.guid))
  );
  const [selectedMod, setSelectedMod] = useState(
    () => new Set((initialSnapshot?.modified || []).map((i) => i.guid))
  );

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchDiff = useCallback(async (showToast = false, useCache = false, syncedAtOverride = null) => {
    try {
      setLoading(true);
      const res = await api.get(useCache ? '/products/tally-sync/diff?cached=1' : '/products/tally-sync/diff');
      if (!isMountedRef.current) return;
      const data = res.data;
      setDiffData((prev) => {
        const merged = {
          ...data,
          lastSyncedAt: syncedAtOverride || prev?.lastSyncedAt || null,
        };
        if (merged.connected) {
          saveSyncSnapshot(merged);
        }
        return merged;
      });
      setSelectedNew(new Set((data.onlyInTally || []).map((i) => i.guid)));
      setSelectedMod(new Set((data.modified || []).map((i) => i.guid)));
      if (showToast) {
        if (data.connected) {
          toast.success(`Tally checked (${data.companyName || 'Connected'})`);
        } else {
          toast.error('Tally is not reachable right now');
        }
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err.response?.status === 403 || err.response?.status === 401) {
        setHidden(true);
        return;
      }
      setDiffData((prev) => ({
        ...(prev || {}),
        connected: false,
        error: err.response?.data?.message || 'Unable to check Tally product sync status',
      }));
      if (showToast) {
        toast.error(err.response?.data?.message || 'Failed to check Tally diff');
      }
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, []);

  const openModalOn = (tab) => {
    setActiveTab(tab);
    setModalSearch('');
    setModalCategory('All');
    setModalOpen(true);
  };

  const handleSync = async ({ syncAll = false } = {}) => {
    const importGuids = syncAll ? [] : Array.from(selectedNew);
    const updateGuids = syncAll ? [] : Array.from(selectedMod);
    if (!syncAll && importGuids.length === 0 && updateGuids.length === 0) {
      toast.error('Select at least one product to sync');
      return;
    }

    try {
      setSyncing(true);
      const payload = syncAll
        ? { syncAll: true, companyName: diffData?.companyName || '' }
        : { importGuids, updateGuids, companyName: diffData?.companyName || '' };
      const res = await api.post('/products/tally-sync/apply', payload);
      const { imported = 0, updated = 0, errors = [] } = res.data || {};
      if (errors.length > 0) {
        toast.error(`Synced with ${errors.length} error(s): imported ${imported}, updated ${updated}`);
      } else {
        toast.success(`Tally product sync done: ${imported} imported, ${updated} updated`);
      }
      const syncedAt = new Date().toISOString();
      await fetchDiff(false, true, syncedAt);
      if (typeof onSynced === 'function') {
        onSynced();
      }
      setModalOpen(false);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Tally product sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const toggleSet = (setter, guid) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(guid)) next.delete(guid);
      else next.add(guid);
      return next;
    });
  };

  const modalCategories = useMemo(() => {
    const set = new Set();
    (diffData?.stockGroups || []).forEach((g) => set.add(g.category));
    (diffData?.onlyInTally || []).forEach((i) => i.category && set.add(i.category));
    (diffData?.modified || []).forEach((i) => i.category && set.add(i.category));
    (diffData?.onlyInErp || []).forEach((i) => i.category && set.add(i.category));
    return ['All', ...Array.from(set).sort((a, b) => a.localeCompare(b))];
  }, [diffData]);

  const filteredNew = useMemo(() => {
    const q = modalSearch.trim().toLowerCase();
    return (diffData?.onlyInTally || []).filter((i) => {
      if (modalCategory !== 'All' && i.category !== modalCategory) return false;
      if (!q) return true;
      return `${i.name} ${i.category} ${i.subCategory} ${i.stockCategory || ''} ${i.partNo} ${i.alias || ''} ${i.hsnCode} ${i.hsnDescription || ''} ${i.hsnSource || ''} ${i.gstSource || ''} ${i.taxabilityType || ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [diffData, modalSearch, modalCategory]);

  const filteredMod = useMemo(() => {
    const q = modalSearch.trim().toLowerCase();
    return (diffData?.modified || []).filter((i) => {
      if (modalCategory !== 'All' && i.category !== modalCategory) return false;
      if (!q) return true;
      return `${i.erpName} ${i.tallyName} ${i.category} ${i.subCategory}`.toLowerCase().includes(q);
    });
  }, [diffData, modalSearch, modalCategory]);

  const filteredErpOnly = useMemo(() => {
    const q = modalSearch.trim().toLowerCase();
    return (diffData?.onlyInErp || []).filter((i) => {
      if (modalCategory !== 'All' && (i.category || '') !== modalCategory) return false;
      if (!q) return true;
      return `${i.name} ${i.category} ${i.subCategory} ${i.partNo}`.toLowerCase().includes(q);
    });
  }, [diffData, modalSearch, modalCategory]);

  if (hidden) return null;

  const summary = diffData?.summary || {
    tallyTotal: 0,
    erpTotal: erpCount,
    inSync: 0,
    onlyInTally: 0,
    modified: 0,
    onlyInErp: 0,
  };
  const pendingCount = summary.onlyInTally + summary.modified;
  const hasChecked = diffData !== null;
  const connected = Boolean(diffData?.connected);

  return (
    <>
      <div className="bg-white px-5 py-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
              !hasChecked
                ? 'bg-indigo-50 text-indigo-600 border-indigo-100'
                : connected
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
                  : 'bg-amber-50 text-amber-700 border-amber-200/80'
            }`}
          >
            {!hasChecked || connected ? <GitCompare className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
          </div>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-extrabold text-slate-800">Tally Stock Sync</span>
              {!hasChecked ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200/70 text-slate-600">
                  {loading ? 'Checking Tally...' : 'Click Check to Sync'}
                </span>
              ) : connected ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  {diffData?.companyName || 'Connected'}
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                  {loading ? 'Checking Tally...' : 'Tally Offline'}
                </span>
              )}
              {diffData?.checkedAt && (
                <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
                  Checked {formatSyncTimestamp(diffData.checkedAt)}
                </span>
              )}
              {diffData?.lastSyncedAt && (
                <span className="text-[11px] font-semibold text-emerald-600 whitespace-nowrap">
                  • Synced {formatSyncTimestamp(diffData.lastSyncedAt)}
                </span>
              )}
            </div>

            {!hasChecked ? (
              <p className="text-[11px] font-medium text-slate-500">
                ERP Products: <strong className="text-slate-800">{erpCount}</strong> • Click <strong>Check</strong> to compare with Tally on demand.
              </p>
            ) : connected ? (
              <div className="flex items-center gap-2 flex-wrap text-[11px]">
                <span className="font-semibold text-slate-500 whitespace-nowrap">
                  Tally: <strong className="text-slate-800">{summary.tallyTotal}</strong> • ERP:{' '}
                  <strong className="text-slate-800">{summary.erpTotal}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => openModalOn('new')}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition-colors whitespace-nowrap ${
                    summary.onlyInTally > 0
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                      : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  +{summary.onlyInTally} New in Tally
                </button>
                <button
                  type="button"
                  onClick={() => openModalOn('modified')}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition-colors whitespace-nowrap ${
                    summary.modified > 0
                      ? 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
                      : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  ~{summary.modified} Modified
                </button>
                <button
                  type="button"
                  onClick={() => openModalOn('onlyErp')}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition-colors whitespace-nowrap ${
                    summary.onlyInErp > 0
                      ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                      : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {summary.onlyInErp} Only in ERP
                </button>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 whitespace-nowrap">
                  <CheckCircle2 className="w-3 h-3" /> {summary.inSync} In Sync
                </span>
              </div>
            ) : (
              <p className="text-[11px] font-medium text-amber-700">
                {diffData?.error || 'Start Tally Prime on port 9000 to compare stock items.'}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap xl:flex-nowrap">
          <button
            type="button"
            disabled={loading || syncing}
            onClick={() => fetchDiff(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300/80 font-bold text-xs rounded-xl transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Check
          </button>

          {connected && (
            <>
              <button
                type="button"
                disabled={loading || syncing}
                onClick={() => openModalOn(summary.onlyInTally > 0 ? 'new' : summary.modified > 0 ? 'modified' : 'onlyErp')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold text-xs rounded-xl transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Database className="w-3.5 h-3.5" />
                View Diff
              </button>

              {pendingCount > 0 && (
                <button
                  type="button"
                  disabled={loading || syncing}
                  onClick={() => handleSync({ syncAll: true })}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <DownloadCloud className="w-3.5 h-3.5" />}
                  Sync All ({pendingCount})
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-4xl max-h-[85vh] rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <GitCompare className="w-5 h-5 text-indigo-600" />
                  Tally Stock Items vs ERP Product Master
                </h2>
                <p className="text-xs font-semibold text-slate-500 mt-0.5">
                  Company: {diffData?.companyName || 'Tally'} • Exact Tally Stock Group hierarchy (preserves ERP images & models)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-6 py-3 bg-slate-50 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setActiveTab('new')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                    activeTab === 'new'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  New in Tally ({summary.onlyInTally})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('modified')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                    activeTab === 'modified'
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Modified ({summary.modified})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('onlyErp')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                    activeTab === 'onlyErp'
                      ? 'bg-slate-800 text-white shadow-sm'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Only in ERP ({summary.onlyInErp})
                </button>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={modalCategory}
                  onChange={(e) => setModalCategory(e.target.value)}
                  className="px-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none"
                >
                  {modalCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat === 'All' ? 'All Stock Groups' : cat}
                    </option>
                  ))}
                </select>
                <div className="relative w-full sm:w-52">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={modalSearch}
                    onChange={(e) => setModalSearch(e.target.value)}
                    placeholder="Filter items..."
                    className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
              {activeTab === 'new' && (
                <>
                  {filteredNew.length === 0 ? (
                    <p className="text-center py-12 text-xs font-bold text-slate-400">
                      No new stock items in Tally.
                    </p>
                  ) : (
                    <>
                      <div className="flex items-center justify-between pb-2 border-b border-slate-100 text-xs font-bold text-slate-600">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={filteredNew.length > 0 && filteredNew.every((c) => selectedNew.has(c.guid))}
                            onChange={(e) => {
                              setSelectedNew((prev) => {
                                const next = new Set(prev);
                                filteredNew.forEach((c) =>
                                  e.target.checked ? next.add(c.guid) : next.delete(c.guid)
                                );
                                return next;
                              });
                            }}
                          />
                          Select all visible ({filteredNew.length})
                        </label>
                        <span className="text-[11px] text-slate-400">
                          {selectedNew.size} selected for import
                        </span>
                      </div>
                      {filteredNew.map((item) => (
                        <label
                          key={item.guid}
                          className="flex items-start gap-3 p-3 rounded-2xl border border-slate-200/80 hover:bg-emerald-50/40 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={selectedNew.has(item.guid)}
                            onChange={() => toggleSet(setSelectedNew, item.guid)}
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="text-xs font-extrabold text-slate-900">{item.name}</span>
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                                {item.category}
                                {item.subCategory ? ` › ${item.subCategory}` : ''}
                              </span>
                            </div>
                            <div className="text-[11px] font-semibold text-slate-500 mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                              <span>Unit: {item.uom}{item.additionalUnits ? ` / ${item.additionalUnits}` : ''}</span>
                              {item.partNo && <span>Part No: {item.partNo}</span>}
                              {item.alias && <span>Alias: {item.alias}</span>}
                              {item.gstApplicable && <span>GST: {item.gstApplicable}</span>}
                              {item.hsnCode && (
                                <span>
                                  HSN: {item.hsnCode}
                                  {item.hsnSource ? ` (${item.hsnSource})` : ''}
                                </span>
                              )}
                              {Number(item.gstRate) > 0 && (
                                <span>
                                  Rate: {item.gstRate}% ({item.taxabilityType || 'Taxable'})
                                  {item.gstSource ? ` [${item.gstSource}]` : ''}
                                </span>
                              )}
                              {item.typeOfSupply && <span>{item.typeOfSupply}</span>}
                              {item.rateOfDuty && <span>Duty: {item.rateOfDuty}</span>}
                              {item.isBatchWise && <span>Batch</span>}
                              {item.trackMfgDate && <span>Mfg Date</span>}
                              {item.useExpiryDates && <span>Expiry</span>}
                              {item.autoFillQtyOutward && (
                                <span>Auto Fill Outward{item.itemQty ? ` (${item.itemQty})` : ''}</span>
                              )}
                              {item.openingQty && (
                                <span>
                                  Open: {item.openingQty}
                                  {item.openingRate ? ` @ ${item.openingRate}` : ''}
                                  {Number(item.openingValue) > 0 ? ` = ${Number(item.openingValue).toFixed(2)}` : ''}
                                </span>
                              )}
                              {item.closingStock && (
                                <span>
                                  Close: {item.closingStock}
                                  {item.closingRate ? ` @ ${item.closingRate}` : ''}
                                  {Number(item.closingValue) > 0 ? ` = ${Number(item.closingValue).toFixed(2)}` : ''}
                                </span>
                              )}
                              {item.standardCost && <span>Std Cost: {item.standardCost}</span>}
                              {item.standardPrice && <span>Std Price: {item.standardPrice}</span>}
                              {item.mrpRate && <span>MRP: {item.mrpRate}</span>}
                            </div>
                          </div>
                        </label>
                      ))}
                    </>
                  )}
                </>
              )}

              {activeTab === 'modified' && (
                <>
                  {filteredMod.length === 0 ? (
                    <p className="text-center py-12 text-xs font-bold text-slate-400">
                      No field differences between matched items.
                    </p>
                  ) : (
                    <>
                      <div className="flex items-center justify-between pb-2 border-b border-slate-100 text-xs font-bold text-slate-600">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={filteredMod.length > 0 && filteredMod.every((c) => selectedMod.has(c.guid))}
                            onChange={(e) => {
                              setSelectedMod((prev) => {
                                const next = new Set(prev);
                                filteredMod.forEach((c) =>
                                  e.target.checked ? next.add(c.guid) : next.delete(c.guid)
                                );
                                return next;
                              });
                            }}
                          />
                          Select all visible ({filteredMod.length})
                        </label>
                        <span className="text-[11px] text-slate-400">
                          {selectedMod.size} selected for update
                        </span>
                      </div>
                      {filteredMod.map((m) => (
                        <label
                          key={m.guid}
                          className="flex items-start gap-3 p-3.5 rounded-2xl border border-amber-200/80 bg-amber-50/20 hover:bg-amber-50/50 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={selectedMod.has(m.guid)}
                            onChange={() => toggleSet(setSelectedMod, m.guid)}
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-extrabold text-slate-900">{m.erpName}</span>
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                                {m.category}
                                {m.subCategory ? ` › ${m.subCategory}` : ''}
                              </span>
                            </div>
                            <div className="mt-2 space-y-1">
                              {m.changes.map((ch) => (
                                <div
                                  key={ch.field}
                                  className="text-[11px] font-semibold flex items-center gap-1.5 flex-wrap"
                                >
                                  <span className="text-slate-500 font-bold min-w-[96px]">{ch.label}:</span>
                                  <span className="px-2 py-0.5 rounded bg-red-50 text-red-700 line-through">
                                    {ch.erpValue}
                                  </span>
                                  <ArrowRight className="w-3 h-3 text-slate-400" />
                                  <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold">
                                    {ch.tallyValue}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </label>
                      ))}
                    </>
                  )}
                </>
              )}

              {activeTab === 'onlyErp' && (
                <>
                  {filteredErpOnly.length === 0 ? (
                    <p className="text-center py-12 text-xs font-bold text-slate-400">
                      Every ERP product exists in Tally.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 text-[11px] font-semibold text-slate-600">
                        <AlertTriangle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        These items exist in ERP but were not matched in Tally Stock Items (read-only in one-way sync).
                      </div>
                      {filteredErpOnly.map((item) => (
                        <div
                          key={item._id}
                          className="p-3 rounded-2xl border border-slate-200/80 flex items-center justify-between gap-2 flex-wrap"
                        >
                          <div>
                            <span className="text-xs font-extrabold text-slate-900">{item.name}</span>
                            <div className="text-[11px] font-semibold text-slate-500 mt-0.5 flex gap-3">
                              {item.category && (
                                <span>
                                  {item.category}
                                  {item.subCategory ? ` › ${item.subCategory}` : ''}
                                </span>
                              )}
                              {item.partNo && <span>Part No: {item.partNo}</span>}
                              {item.uom && <span>Unit: {item.uom}</span>}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-3 flex-wrap">
              <span className="text-xs font-bold text-slate-600">
                Selected: <strong className="text-emerald-700">{selectedNew.size} new</strong> •{' '}
                <strong className="text-amber-700">{selectedMod.size} updates</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 bg-white border border-slate-200 text-slate-700 font-bold text-xs rounded-xl hover:bg-slate-100"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={syncing || (selectedNew.size === 0 && selectedMod.size === 0)}
                  onClick={() => handleSync({ syncAll: false })}
                  className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl shadow-sm disabled:opacity-50"
                >
                  {syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <DownloadCloud className="w-3.5 h-3.5" />}
                  Sync Selected from Tally
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default TallyProductSyncBox;
