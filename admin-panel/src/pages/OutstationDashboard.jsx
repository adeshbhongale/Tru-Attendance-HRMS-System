import {
  Building2,
  Check,
  ChevronDown,
  Clock,
  Layers,
  Loader2,
  MapPin,
  Navigation,
  Power,
  RefreshCw,
  Save,
  Search,
  Settings2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSelector } from 'react-redux';
import api from '../api/axios';

const AVP_EXCLUDE_RE = /(^|[\s_\-/])(avp|assistant[\s_\-]*vice[\s_\-]*president|associate[\s_\-]*vice[\s_\-]*president|asst\.?[\s_\-]*vp|asst\.?[\s_\-]*vice[\s_\-]*president)($|[\s_\-/])/i;
const DEFAULT_EXEMPT_RE = /(^|[\s_\-/])(vp|vice[\s_\-]*president|ceo|chief[\s_\-]*executive[\s_\-]*officer|bod|board[\s_\-]*of[\s_\-]*directors?)($|[\s_\-/])/i;

const formatDistance = (distanceKm, distanceMeters) => {
  if (distanceMeters === null || distanceMeters === undefined) return '—';
  if (distanceMeters < 1000) return `${distanceMeters} m`;
  return `${Number(distanceKm).toFixed(1)} km`;
};

const formatTimeAgo = (iso) => {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const diffMin = Math.floor((Date.now() - dt.getTime()) / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

const formatDateTimeIST = (iso) => {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
};

const getTodayISTYMD = () => {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (_) {}
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const getCurrentISTTimeHHMM = () => {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const h = parts.find((p) => p.type === 'hour')?.value || '10';
    const m = parts.find((p) => p.type === 'minute')?.value || '00';
    return `${h === '24' ? '00' : h}:${m}`;
  } catch (_) {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }
};

const hhmmToMinutes = (hhmm, fallback = 600) => {
  const m = String(hhmm || '').trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
};

const formatHHMM12h = (hhmm) => {
  const m = String(hhmm || '').trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) return hhmm || '';
  const hh = Number(m[1]);
  const mm = m[2];
  const period = hh >= 12 ? 'PM' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${mm} ${period}`;
};

const addDaysYMD = (ymd, days) => {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + (Number(days) || 0)));
  return dt.toISOString().slice(0, 10);
};

const diffDaysYMD = (fromYmd, toYmd) => {
  if (!fromYmd || !toYmd) return 0;
  const [y1, m1, d1] = fromYmd.split('-').map(Number);
  const [y2, m2, d2] = toYmd.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
};

const formatYMDDisplay = (ymd) => {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd || '';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
};

const getInitials = (name = '') => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'E';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const OutstationDashboard = () => {
  const { user } = useSelector((state) => state.auth || {});
  const userRole = String(user?.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const userRoleCode = String(user?.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');
  const isSuperAdmin =
    userRole === 'superadmin' ||
    userRole === 'super_admin' ||
    userRoleCode === 'TCSA1' ||
    Boolean(user?.isSuperAdmin) ||
    user?.scope === 'GLOBAL';
  const isCompanyAdmin =
    isSuperAdmin ||
    userRole === 'company_admin' ||
    userRole === 'companyadmin' ||
    userRole === 'admin' ||
    userRoleCode === 'TCCA1';

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [employees, setEmployees] = useState([]);
  const [summary, setSummary] = useState({ totalEmployees: 0, outstationCount: 0, normalCount: 0, thresholdKm: 150 });
  const [canManageStatus, setCanManageStatus] = useState(isCompanyAdmin);
  const [canEditRules, setCanEditRules] = useState(isCompanyAdmin);
  const [availableLevels, setAvailableLevels] = useState([]);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL'); // 'ALL' | 'OUTSTATION' | 'NORMAL'
  const [deptFilter, setDeptFilter] = useState('ALL');

  // Rules panel state (Company Admin & Super Admin only)
  const [showRulesPanel, setShowRulesPanel] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [togglingGate, setTogglingGate] = useState(false);
  const [outstationEnabled, setOutstationEnabled] = useState(true);
  const [requestKmInput, setRequestKmInput] = useState('50');
  const [kmInput, setKmInput] = useState('150');
  const [cutoffInput, setCutoffInput] = useState('14:00');
  const [cutoffLabel, setCutoffLabel] = useState('2:00 PM');
  const [afterCutoffInput, setAfterCutoffInput] = useState('200');
  const [returnCutoffInput, setReturnCutoffInput] = useState('10:00');
  const [returnCutoffLabel, setReturnCutoffLabel] = useState('10:00 AM');
  const [graceDaysInput, setGraceDaysInput] = useState('2');
  const [nearRadiusInput, setNearRadiusInput] = useState('2000');
  const [exemptLevelIds, setExemptLevelIds] = useState([]);
  const [levelsOpen, setLevelsOpen] = useState(false);
  const levelsRef = useRef(null);

  // Persisted rules snapshot (used by KPI card and confirmation modals so unsaved draft edits never leak into previews)
  const [savedRules, setSavedRules] = useState({
    requestDistanceKm: 50,
    distanceThresholdKm: 150,
    cutoffTime: '14:00',
    cutoffLabel: '2:00 PM',
    afterCutoffFoodLimit: 200,
    returnZeroFoodCutoffTime: '10:00',
    returnZeroFoodCutoffLabel: '10:00 AM',
    postCloseClaimDays: 2,
  });

  // Status Change Confirmation Modal
  const [statusModal, setStatusModal] = useState(null); // { employee, targetStatus }
  const [effectiveDateInput, setEffectiveDateInput] = useState(getTodayISTYMD);
  const [effectiveTimeInput, setEffectiveTimeInput] = useState(getCurrentISTTimeHHMM);
  const [cutoffChoice, setCutoffChoice] = useState('AUTO'); // 'AUTO' | 'BEFORE' | 'AFTER'
  const [updatingStatusId, setUpdatingStatusId] = useState(null);

  const loadDashboard = useCallback(async (isManualRefresh = false, signal) => {
    try {
      if (isManualRefresh) setRefreshing(true);
      else setLoading(true);
      const res = await api.get('/expense/outstation/dashboard', signal ? { signal } : {});
      if (signal?.aborted) return;
      const d = res?.data?.data || {};
      setEmployees(Array.isArray(d.employees) ? d.employees : []);
      setSummary(d.summary || { totalEmployees: 0, outstationCount: 0, normalCount: 0, thresholdKm: 150 });
      setCanManageStatus(Boolean(d.canManageStatus));
      setCanEditRules(Boolean(d.canEditRules));
      const lvls = Array.isArray(d.availableLevels) ? d.availableLevels : [];
      setAvailableLevels(lvls);

      const r = d.rules || {};
      setOutstationEnabled(r.enabled !== false);
      setRequestKmInput(String(r.requestDistanceKm ?? 50));
      setKmInput(String(r.distanceThresholdKm ?? 150));
      setCutoffInput(String(r.cutoffTime || '14:00'));
      setCutoffLabel(String(r.cutoffLabel || '2:00 PM'));
      setAfterCutoffInput(String(r.afterCutoffFoodLimit ?? 200));
      setReturnCutoffInput(String(r.returnZeroFoodCutoffTime || '10:00'));
      setReturnCutoffLabel(String(r.returnZeroFoodCutoffLabel || '10:00 AM'));
      setGraceDaysInput(String(r.postCloseClaimDays ?? 2));
      setNearRadiusInput(String(r.nearWorkplaceRadiusMeters ?? 2000));
      setSavedRules({
        requestDistanceKm: r.requestDistanceKm ?? 50,
        distanceThresholdKm: r.distanceThresholdKm ?? 150,
        cutoffTime: String(r.cutoffTime || '14:00'),
        cutoffLabel: String(r.cutoffLabel || '2:00 PM'),
        afterCutoffFoodLimit: r.afterCutoffFoodLimit ?? 200,
        returnZeroFoodCutoffTime: String(r.returnZeroFoodCutoffTime || '10:00'),
        returnZeroFoodCutoffLabel: String(r.returnZeroFoodCutoffLabel || '10:00 AM'),
        postCloseClaimDays: r.postCloseClaimDays ?? 2,
      });
      const exArr = Array.isArray(r.exemptLevels) ? r.exemptLevels : [];
      const exIds = exArr
        .map((e) => {
          const id = e?.levelId || e?._id || (typeof e === 'string' ? e : '');
          if (id && lvls.some((l) => String(l._id) === String(id))) return String(id);
          const nm = String(e?.name || '').trim().toLowerCase();
          const byNm = nm ? lvls.find((l) => String(l.name || '').trim().toLowerCase() === nm) : null;
          return byNm ? String(byNm._id) : null;
        })
        .filter(Boolean);
      setExemptLevelIds([...new Set(exIds)]);
    } catch (err) {
      if (err?.code === 'ERR_CANCELED' || signal?.aborted) return;
      toast.error(err?.response?.data?.message || 'Failed to load Outstation Dashboard');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadDashboard(false, controller.signal);
    return () => controller.abort();
  }, [loadDashboard]);

  useEffect(() => {
    const onDocClick = (e) => {
      if (levelsRef.current && !levelsRef.current.contains(e.target)) {
        setLevelsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const departments = useMemo(() => {
    const set = new Set();
    employees.forEach((e) => {
      if (e.department && String(e.department).trim()) set.add(String(e.department).trim());
    });
    return Array.from(set).sort();
  }, [employees]);

  const filteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return employees.filter((e) => {
      if (statusFilter !== 'ALL' && e.status !== statusFilter) return false;
      if (deptFilter !== 'ALL' && e.department !== deptFilter) return false;
      if (!q) return true;
      return (
        String(e.name || '').toLowerCase().includes(q) ||
        String(e.employeeIdCode || '').toLowerCase().includes(q) ||
        String(e.department || '').toLowerCase().includes(q) ||
        String(e.designation || '').toLowerCase().includes(q) ||
        String(e.levelName || '').toLowerCase().includes(q) ||
        String(e.workingPlace?.name || '').toLowerCase().includes(q) ||
        String(e.currentLocation?.address || '').toLowerCase().includes(q)
      );
    });
  }, [employees, searchQuery, statusFilter, deptFilter]);

  const toggleExemptLevel = (levelId) => {
    const idStr = String(levelId);
    setExemptLevelIds((prev) => (prev.includes(idStr) ? prev.filter((x) => x !== idStr) : [...prev, idStr]));
  };

  const selectDefaultVpCeoBod = () => {
    const defaults = availableLevels
      .filter((l) => !AVP_EXCLUDE_RE.test(String(l.name || '')) && DEFAULT_EXEMPT_RE.test(String(l.name || '')))
      .map((l) => String(l._id));
    setExemptLevelIds(defaults);
  };

  const handleToggleOutstationGate = async () => {
    if (!canEditRules || togglingGate || loading) return;
    const nextVal = !outstationEnabled;
    try {
      setTogglingGate(true);
      const res = await api.put('/expense/claim-control', {
        outstationRules: { enabled: nextVal },
      });
      const resolved = res?.data?.data?.outstationRules?.enabled !== false;
      setOutstationEnabled(resolved);
      toast.success(
        resolved
          ? 'Outstation Food & Lodging rules turned ON'
          : 'Outstation Food & Lodging rules turned OFF'
      );
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update Outstation gate status');
    } finally {
      setTogglingGate(false);
    }
  };

  const handleSaveRules = async (e) => {
    if (e) e.preventDefault();
    if (!canEditRules || savingRules) return;

    const reqKmStr = String(requestKmInput ?? '').trim();
    const kmStr = String(kmInput ?? '').trim();
    const afterStr = String(afterCutoffInput ?? '').trim();
    const graceStr = String(graceDaysInput ?? '').trim();
    const nearStr = String(nearRadiusInput ?? '').trim();

    if (!reqKmStr || !Number.isFinite(Number(reqKmStr)) || Number(reqKmStr) < 1 || Number(reqKmStr) > 2000) {
      toast.error('Outstation request distance must be between 1 and 2000 km.');
      return;
    }
    if (!kmStr || !Number.isFinite(Number(kmStr)) || Number(kmStr) < 1 || Number(kmStr) > 2000) {
      toast.error('Outstation distance limit must be between 1 and 2000 km.');
      return;
    }
    if (Number(reqKmStr) > Number(kmStr)) {
      toast.error(`Request distance (${reqKmStr} km) cannot be greater than Outstation distance (${kmStr} km).`);
      return;
    }
    if (!afterStr || !Number.isFinite(Number(afterStr)) || Number(afterStr) < 0 || Number(afterStr) > 100000) {
      toast.error('After-cutoff food limit must be 0 or higher.');
      return;
    }
    if (!graceStr || !/^\d+$/.test(graceStr) || Number(graceStr) < 0 || Number(graceStr) > 30) {
      toast.error('Claim window after close must be a whole number (0 to 30 days).');
      return;
    }
    if (!nearStr || !Number.isFinite(Number(nearStr)) || Number(nearStr) < 100 || Number(nearStr) > 50000) {
      toast.error('Near-workplace radius must be between 100 m and 50,000 m.');
      return;
    }

    try {
      setSavingRules(true);
      const exemptPayload = exemptLevelIds
        .map((id) => availableLevels.find((l) => String(l._id) === String(id)))
        .filter(Boolean)
        .map((l) => ({ levelId: l._id, name: l.name, levelNumber: l.levelNumber }));

      const res = await api.put('/expense/claim-control', {
        outstationRules: {
          enabled: outstationEnabled,
          requestDistanceKm: Number(reqKmStr),
          distanceThresholdKm: Number(kmStr),
          cutoffTime: cutoffInput || '14:00',
          afterCutoffFoodLimit: Number(afterStr),
          returnZeroFoodCutoffTime: returnCutoffInput || '10:00',
          postCloseClaimDays: Number(graceStr),
          nearWorkplaceRadiusMeters: Math.round(Number(nearStr)),
          exemptLevels: exemptPayload,
        },
      });
      const saved = res?.data?.data?.outstationRules || {};
      setCutoffLabel(saved.cutoffLabel || cutoffLabel);
      setReturnCutoffLabel(saved.returnZeroFoodCutoffLabel || returnCutoffLabel);
      setSavedRules({
        requestDistanceKm: saved.requestDistanceKm ?? Number(reqKmStr),
        distanceThresholdKm: saved.distanceThresholdKm ?? Number(kmStr),
        cutoffTime: String(saved.cutoffTime || cutoffInput || '14:00'),
        cutoffLabel: String(saved.cutoffLabel || cutoffLabel),
        afterCutoffFoodLimit: saved.afterCutoffFoodLimit ?? Number(afterStr),
        returnZeroFoodCutoffTime: String(saved.returnZeroFoodCutoffTime || returnCutoffInput || '10:00'),
        returnZeroFoodCutoffLabel: String(saved.returnZeroFoodCutoffLabel || returnCutoffLabel),
        postCloseClaimDays: saved.postCloseClaimDays ?? Number(graceStr),
      });
      setLevelsOpen(false);
      toast.success('Outstation rules updated successfully.');
      loadDashboard(true);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update Outstation rules');
    } finally {
      setSavingRules(false);
    }
  };

  const openChangeStatusModal = (emp, targetStatus) => {
    setCutoffChoice('AUTO');
    setEffectiveDateInput(getTodayISTYMD());
    setEffectiveTimeInput(getCurrentISTTimeHHMM());
    setStatusModal({ employee: emp, targetStatus });
  };

  const handleConfirmStatusChange = async () => {
    if (!statusModal?.employee || !canManageStatus) return;
    const { employee, targetStatus } = statusModal;
    const todayYmd = getTodayISTYMD();
    if (!effectiveDateInput || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDateInput)) {
      toast.error('Please select a valid date.');
      return;
    }
    if (effectiveDateInput > todayYmd) {
      toast.error('Date cannot be in the future.');
      return;
    }
    if (
      targetStatus === 'NORMAL' &&
      (!effectiveTimeInput || !/^([01]?\d|2[0-3]):([0-5]\d)$/.test(effectiveTimeInput))
    ) {
      toast.error('Please select a valid return time.');
      return;
    }
    if (
      targetStatus === 'NORMAL' &&
      employee.activeSession?.startedDateIST &&
      effectiveDateInput < employee.activeSession.startedDateIST
    ) {
      toast.error(`Close date cannot be earlier than Outstation start date (${employee.activeSession.startedDateIST}).`);
      return;
    }
    try {
      setUpdatingStatusId(employee.employeeId);
      const payload = { status: targetStatus, effectiveDate: effectiveDateInput };
      if (targetStatus === 'OUTSTATION' && cutoffChoice !== 'AUTO') {
        payload.startedAfterCutoff = cutoffChoice === 'AFTER';
      }
      if (targetStatus === 'NORMAL') {
        payload.effectiveTime = effectiveTimeInput;
      }
      await api.put(`/expense/outstation/employees/${employee.employeeId}/status`, payload);
      toast.success(
        targetStatus === 'OUTSTATION'
          ? `${employee.name} marked as Outstation from ${formatYMDDisplay(effectiveDateInput)}`
          : `${employee.name} set to Normal effective ${formatYMDDisplay(effectiveDateInput)} at ${formatHHMM12h(effectiveTimeInput)}`
      );
      setStatusModal(null);
      loadDashboard(true);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update employee status');
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const selectedExemptLevels = availableLevels.filter((l) => exemptLevelIds.includes(String(l._id)));

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-[1440px] mx-auto space-y-6">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-purple-600 to-indigo-600 text-white flex items-center justify-center shadow-md shadow-purple-200 shrink-0">
            <Navigation size={22} />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight m-0">
              Outstation Dashboard
            </h1>
            <p className="text-xs font-semibold text-slate-500 m-0 mt-0.5">
              Live employee Outstation &amp; Normal status, current location, and distance from assigned working place (BOD excluded).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canEditRules && (
            <>
              <button
                type="button"
                disabled={loading || togglingGate}
                onClick={handleToggleOutstationGate}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-extrabold transition-all cursor-pointer shadow-xs disabled:opacity-50 ${
                  outstationEnabled
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'bg-rose-600 hover:bg-rose-700 text-white'
                }`}
                title="Turn Outstation Food & Lodging rules ON or OFF (Company Admin & Super Admin only)"
              >
                {togglingGate ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
                <span>{outstationEnabled ? 'Outstation Rules: ON' : 'Outstation Rules: OFF'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowRulesPanel((v) => !v)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-extrabold border transition-all cursor-pointer ${
                  showRulesPanel
                    ? 'bg-purple-600 text-white border-purple-600 shadow-sm'
                    : 'bg-white text-purple-700 border-purple-200 hover:bg-purple-50'
                }`}
              >
                <Settings2 size={15} />
                <span>{showRulesPanel ? 'Hide Outstation Rules' : 'Edit Outstation Rules'}</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => loadDashboard(true)}
            disabled={refreshing || loading}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-extrabold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-all cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-3xl border border-slate-200/80 p-4 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-extrabold text-slate-400 uppercase tracking-wider m-0">Total Employees</p>
            <p className="text-2xl font-black text-slate-900 mt-1 mb-0">{summary.totalEmployees}</p>
            <p className="text-[10px] font-bold text-slate-400 mt-0.5 m-0">Active staff (BOD excluded)</p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-700 flex items-center justify-center">
            <Users size={20} />
          </div>
        </div>

        <div className="bg-white rounded-3xl border border-purple-200/80 p-4 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-extrabold text-purple-500 uppercase tracking-wider m-0">Outstation Active</p>
            <p className="text-2xl font-black text-purple-700 mt-1 mb-0">{summary.outstationCount}</p>
            <p className="text-[10px] font-bold text-purple-400 mt-0.5 m-0">Food &amp; Lodging unlocked</p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center">
            <Navigation size={20} />
          </div>
        </div>

        <div className="bg-white rounded-3xl border border-emerald-200/80 p-4 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-extrabold text-emerald-600 uppercase tracking-wider m-0">Normal Status</p>
            <p className="text-2xl font-black text-emerald-700 mt-1 mb-0">{summary.normalCount}</p>
            <p className="text-[10px] font-bold text-emerald-500 mt-0.5 m-0">At / near base workplace</p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <UserCheck size={20} />
          </div>
        </div>

        <div className="bg-white rounded-3xl border border-indigo-200/80 p-4 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-extrabold text-indigo-500 uppercase tracking-wider m-0">Active Policy Rule</p>
            <p className="text-sm font-black text-indigo-900 mt-1 mb-0">
              Req ≥ {savedRules.requestDistanceKm} km · Auto ≥ {savedRules.distanceThresholdKm} km
            </p>
            <p className="text-[10px] font-bold text-slate-500 mt-0.5 m-0">
              After {savedRules.cutoffLabel}: ₹{savedRules.afterCutoffFoodLimit} · Return &lt; {savedRules.returnZeroFoodCutoffLabel}: ₹0 · {savedRules.postCloseClaimDays}d window
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <MapPin size={20} />
          </div>
        </div>
      </div>

      {/* Collapsible Outstation Rules Editor (Super Admin & Company Admin ONLY) */}
      {canEditRules && showRulesPanel && (
        <form
          onSubmit={handleSaveRules}
          className="bg-white rounded-3xl border border-purple-200 p-5 shadow-sm space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-black text-slate-900">Outstation Food &amp; Lodging Rules</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-purple-50 text-purple-700 border border-purple-200">
                  Company Admin &amp; Super Admin Only
                </span>
              </div>
              <p className="text-[11px] font-semibold text-slate-500 m-0 mt-0.5">
                Full Day Food Limit is automatically picked from each employee&apos;s Level + Location entitlement.
              </p>
            </div>
            <button
              type="button"
              disabled={loading || togglingGate}
              onClick={handleToggleOutstationGate}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all cursor-pointer disabled:opacity-50 ${
                outstationEnabled
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-rose-600 hover:bg-rose-700 text-white'
              }`}
            >
              {togglingGate ? <Loader2 size={13} className="animate-spin" /> : <Power size={13} />}
              <span>{outstationEnabled ? 'Outstation Gate: ON' : 'Outstation Gate: OFF'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[10px] font-extrabold text-slate-600 mb-1">Request Distance (km)</label>
              <input
                type="number"
                min="1"
                max="2000"
                step="1"
                value={requestKmInput}
                onChange={(e) => setRequestKmInput(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-extrabold text-slate-600 mb-1">Outstation Distance (km)</label>
              <input
                type="number"
                min="1"
                max="2000"
                step="1"
                value={kmInput}
                onChange={(e) => setKmInput(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-extrabold text-slate-600 mb-1">
                <span className="inline-flex items-center gap-1"><Clock size={11} /> Start Cutoff (IST)</span>
              </label>
              <input
                type="time"
                value={cutoffInput}
                onChange={(e) => setCutoffInput(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-extrabold text-slate-600 mb-1">After-Cutoff Food Limit (₹)</label>
              <input
                type="number"
                min="0"
                max="100000"
                step="1"
                value={afterCutoffInput}
                onChange={(e) => setAfterCutoffInput(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-extrabold text-slate-600 mb-1">
                <span className="inline-flex items-center gap-1"><Clock size={11} /> Return Cutoff (₹0 Food)</span>
              </label>
              <input
                type="time"
                value={returnCutoffInput}
                onChange={(e) => setReturnCutoffInput(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-extrabold text-slate-600 mb-1">Claim Window (Days)</label>
              <input
                type="number"
                min="0"
                max="30"
                step="1"
                value={graceDaysInput}
                onChange={(e) => setGraceDaysInput(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-extrabold text-slate-600 mb-1">Near-Workplace Radius (m)</label>
              <input
                type="number"
                min="100"
                max="50000"
                step="100"
                value={nearRadiusInput}
                onChange={(e) => setNearRadiusInput(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="relative flex flex-wrap items-center gap-2" ref={levelsRef}>
              <div className="flex items-center gap-1.5">
                <Layers size={15} className="text-purple-600 shrink-0" />
                <span className="text-[11px] font-extrabold text-slate-800">Exempt Levels:</span>
              </div>

              <button
                type="button"
                onClick={() => setLevelsOpen((v) => !v)}
                className="inline-flex items-center justify-between gap-2 min-w-[200px] max-w-[280px] bg-slate-50 hover:bg-white border border-slate-200 hover:border-purple-400 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-700 transition-all cursor-pointer"
              >
                <span className="truncate">
                  {selectedExemptLevels.length === 0
                    ? 'None (apply to all)'
                    : selectedExemptLevels.map((l) => l.name).join(', ')}
                </span>
                <ChevronDown size={14} className={`text-slate-400 shrink-0 transition-transform ${levelsOpen ? 'rotate-180' : ''}`} />
              </button>

              {selectedExemptLevels.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  {selectedExemptLevels.map((lvl) => (
                    <span
                      key={lvl._id}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-extrabold"
                    >
                      <span>{lvl.name}</span>
                      <button type="button" onClick={() => toggleExemptLevel(lvl._id)} className="hover:text-rose-600 cursor-pointer">
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {levelsOpen && (
                <div className="absolute left-0 top-full mt-2 z-50 w-72 bg-white border border-slate-200 rounded-2xl shadow-xl p-2.5 space-y-2">
                  <div className="flex items-center justify-between px-1 pb-1.5 border-b border-slate-100">
                    <span className="text-[10px] font-extrabold text-slate-500">Choose Exempt Levels</span>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={selectDefaultVpCeoBod} className="text-[10px] font-extrabold text-purple-600 hover:text-purple-800 cursor-pointer">
                        VP/CEO/BOD
                      </button>
                      <button type="button" onClick={() => setExemptLevelIds([])} className="text-[10px] font-extrabold text-rose-500 hover:text-rose-700 cursor-pointer">
                        Clear
                      </button>
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-1 pr-0.5">
                    {availableLevels.map((lvl) => {
                      const checked = exemptLevelIds.includes(String(lvl._id));
                      return (
                        <button
                          key={lvl._id}
                          type="button"
                          onClick={() => toggleExemptLevel(lvl._id)}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-xs font-bold cursor-pointer ${
                            checked ? 'bg-purple-50 text-purple-900 border border-purple-200' : 'hover:bg-slate-50 text-slate-700 border border-transparent'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${checked ? 'bg-purple-600 border-purple-600 text-white' : 'bg-white border-slate-300'}`}>
                              {checked && <Check size={11} strokeWidth={3} />}
                            </span>
                            <span className="truncate">{lvl.name}</span>
                          </div>
                          {lvl.levelNumber != null && <span className="text-[10px] font-extrabold text-slate-400">L{lvl.levelNumber}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={savingRules}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-extrabold text-xs shadow-sm transition-all cursor-pointer disabled:opacity-50"
            >
              {savingRules ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>Save Outstation Rules</span>
            </button>
          </div>
        </form>
      )}

      {/* Search & Filter Toolbar + Data Table Card */}
      <div className="bg-white rounded-3xl border border-slate-200/90 shadow-sm overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Status Filter Pills */}
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'ALL', label: `All (${summary.totalEmployees})` },
              { id: 'OUTSTATION', label: `Outstation (${summary.outstationCount})` },
              { id: 'NORMAL', label: `Normal (${summary.normalCount})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                  statusFilter === tab.id
                    ? tab.id === 'OUTSTATION'
                      ? 'bg-purple-600 text-white shadow-xs'
                      : tab.id === 'NORMAL'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'bg-slate-900 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Search & Department Filter */}
          <div className="flex flex-wrap items-center gap-2.5">
            {departments.length > 0 && (
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-purple-500 cursor-pointer"
              >
                <option value="ALL">All Departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            )}

            <div className="relative flex-1 sm:w-72">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search employee, location, workplace..."
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-3 py-2 text-xs font-semibold text-slate-800 placeholder:text-slate-400 outline-none focus:bg-white focus:border-purple-500 transition-all"
              />
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-400">
              <Loader2 size={28} className="animate-spin text-purple-600" />
              <span className="text-xs font-bold">Loading employee outstation status...</span>
            </div>
          ) : filteredEmployees.length === 0 ? (
            <div className="py-16 text-center text-slate-400 space-y-1">
              <p className="text-sm font-extrabold text-slate-600 m-0">No employees match the current filter</p>
              <p className="text-xs font-semibold m-0">Try clearing the search or switching status filter.</p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-extrabold text-slate-500 uppercase tracking-wider">
                  <th className="py-3.5 px-5">Employee</th>
                  <th className="py-3.5 px-4">Working Place</th>
                  <th className="py-3.5 px-4">Current Location</th>
                  <th className="py-3.5 px-4 text-right">Distance from Working Place</th>
                  <th className="py-3.5 px-4">Status</th>
                  {canManageStatus && <th className="py-3.5 px-5 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredEmployees.map((emp) => {
                  const isOut = emp.status === 'OUTSTATION';
                  const autoDistKm = summary.thresholdKm || Number(kmInput) || 150;
                  const reqDistKm = summary.requestDistanceKm || Number(requestKmInput) || 50;
                  const isBeyondThreshold = emp.distanceKm !== null && emp.distanceKm >= autoDistKm;
                  const isInRequestZone = !isBeyondThreshold && emp.distanceKm !== null && emp.distanceKm >= reqDistKm;
                  const isBusy = updatingStatusId === emp.employeeId;

                  return (
                    <tr key={emp.employeeId} className="hover:bg-slate-50/80 transition-colors">
                      {/* Employee */}
                      <td className="py-3.5 px-5">
                        <div className="flex items-center gap-3">
                          <div
                            className={`w-9 h-9 rounded-xl font-black text-xs flex items-center justify-center shrink-0 ${
                              isOut
                                ? 'bg-purple-100 text-purple-700 border border-purple-200'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                            }`}
                          >
                            {getInitials(emp.name)}
                          </div>
                          <div className="min-w-0">
                            <div className="font-extrabold text-slate-900 truncate max-w-[200px]">
                              {emp.name}
                            </div>
                            <div className="text-[11px] font-semibold text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                              {emp.employeeIdCode && <span className="font-mono text-slate-600">{emp.employeeIdCode}</span>}
                              {emp.department && <span>· {emp.department}</span>}
                              {(emp.levelName || emp.designation) && (
                                <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[10px] font-bold">
                                  {emp.levelName || emp.designation}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Working Place */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-start gap-1.5 max-w-[200px]">
                          <Building2 size={14} className="text-slate-400 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <div className="font-bold text-slate-800 truncate">
                              {emp.workingPlace?.name || 'Not assigned'}
                            </div>
                            {emp.workingPlace?.address && (
                              <div className="text-[10px] font-medium text-slate-400 truncate" title={emp.workingPlace.address}>
                                {emp.workingPlace.address}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Current Location */}
                      <td className="py-3.5 px-4">
                        {emp.currentLocation ? (
                          <div className="flex items-start gap-1.5 max-w-[280px]">
                            <MapPin size={14} className={`shrink-0 mt-0.5 ${isOut ? 'text-purple-500' : 'text-emerald-500'}`} />
                            <div className="min-w-0">
                              <div
                                className="font-semibold text-slate-800 line-clamp-2 leading-snug"
                                title={emp.currentLocation.address}
                              >
                                {emp.currentLocation.address}
                              </div>
                              {emp.currentLocation.updatedAt && (
                                <div className="text-[10px] font-semibold text-slate-400 mt-0.5">
                                  Updated {formatTimeAgo(emp.currentLocation.updatedAt)}
                                </div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11px] font-semibold text-slate-400 italic">No location recorded</span>
                        )}
                      </td>

                      {/* Distance from Working Place */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <span
                          className={`inline-flex items-center justify-end px-2.5 py-1 rounded-lg font-extrabold text-xs tabular-nums ${
                            emp.distanceMeters === null
                              ? 'text-slate-400 bg-slate-50'
                              : isBeyondThreshold
                                ? 'bg-purple-50 text-purple-700 border border-purple-200'
                                : isInRequestZone
                                  ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                  : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {formatDistance(emp.distanceKm, emp.distanceMeters)}
                        </span>
                      </td>

                      {/* Status */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {isOut ? (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-purple-100 text-purple-800 border border-purple-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-purple-600" />
                              Outstation
                            </span>
                            {emp.activeSession?.startedAt && (
                              <div className="text-[10px] font-semibold text-slate-500">
                                Since {formatDateTimeIST(emp.activeSession.startedAt)}
                                {emp.activeSession.startedAfterCutoff && (
                                  <span className="ml-1 text-amber-700 font-bold">(After {cutoffLabel})</span>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              Normal
                            </span>
                            {emp.latestClosedSession?.closedAt && (
                              <div className="text-[10px] font-semibold text-slate-500">
                                Since {formatDateTimeIST(emp.latestClosedSession.closedAt)}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Action (Super Admin & Company Admin only) */}
                      {canManageStatus && (
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          {isOut ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openChangeStatusModal(emp, 'NORMAL')}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-extrabold bg-slate-100 hover:bg-emerald-600 text-slate-700 hover:text-white border border-slate-200 hover:border-emerald-600 transition-all cursor-pointer disabled:opacity-50"
                            >
                              {isBusy && <Loader2 size={12} className="animate-spin" />}
                              <span>Set Normal</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openChangeStatusModal(emp, 'OUTSTATION')}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-extrabold bg-purple-50 hover:bg-purple-600 text-purple-700 hover:text-white border border-purple-200 hover:border-purple-600 transition-all cursor-pointer disabled:opacity-50"
                            >
                              {isBusy && <Loader2 size={12} className="animate-spin" />}
                              <span>Mark Outstation</span>
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Status Change Confirmation Modal (Super Admin & Company Admin) */}
      {statusModal && (
        <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-black text-slate-900 m-0">
                  {statusModal.targetStatus === 'OUTSTATION' ? 'Mark Employee as Outstation' : 'Set Employee Status to Normal'}
                </h3>
                <p className="text-xs font-semibold text-slate-500 mt-1 mb-0">
                  {statusModal.employee.name} {statusModal.employee.employeeIdCode ? `(${statusModal.employee.employeeIdCode})` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStatusModal(null)}
                className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* Effective Date (+ Return Time when setting Normal) */}
            {statusModal.targetStatus === 'OUTSTATION' ? (
              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold text-slate-700">
                  Outstation Effective From Date
                </label>
                <input
                  type="date"
                  value={effectiveDateInput}
                  max={getTodayISTYMD()}
                  onChange={(e) => setEffectiveDateInput(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 px-3.5 py-2.5 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
                />
                <p className="text-[11px] font-semibold text-slate-500 m-0">
                  Outstation food &amp; lodging rules will apply from this date onward.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-extrabold text-slate-700">
                      Normal / Return Date
                    </label>
                    <input
                      type="date"
                      value={effectiveDateInput}
                      min={statusModal.employee.activeSession?.startedDateIST || ''}
                      max={getTodayISTYMD()}
                      onChange={(e) => setEffectiveDateInput(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 px-3 py-2.5 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-extrabold text-slate-700">
                      Return Time (IST)
                    </label>
                    <input
                      type="time"
                      value={effectiveTimeInput}
                      onChange={(e) => setEffectiveTimeInput(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 px-3 py-2.5 rounded-xl text-xs font-extrabold text-slate-800 outline-none focus:bg-white focus:border-purple-500"
                    />
                  </div>
                </div>
                <p className="text-[11px] font-semibold text-slate-500 m-0">
                  Return time checks the {savedRules.returnZeroFoodCutoffLabel} ₹0-food cutoff for {formatYMDDisplay(effectiveDateInput) || 'the selected date'}, and the claim countdown starts from this date.
                </p>
              </div>
            )}

            {statusModal.targetStatus === 'OUTSTATION' ? (
              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-slate-600 m-0">
                  Choose Day 1 ({formatYMDDisplay(effectiveDateInput) || 'selected date'}) food limit rule:
                </p>
                <div className="space-y-2">
                  {[
                    { id: 'AUTO', title: 'Auto (Use Current IST Time)', desc: `Before ${savedRules.cutoffLabel} = Full location limit · After ${savedRules.cutoffLabel} = ₹${savedRules.afterCutoffFoodLimit}` },
                    { id: 'BEFORE', title: `Full Day Food Limit (Before ${savedRules.cutoffLabel})`, desc: 'Employee gets their full location-based daily food limit on Day 1.' },
                    { id: 'AFTER', title: `After-Cutoff Limit (₹${savedRules.afterCutoffFoodLimit})`, desc: `Apply the reduced ₹${savedRules.afterCutoffFoodLimit} Day 1 food limit.` },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCutoffChoice(opt.id)}
                      className={`w-full text-left p-3 rounded-2xl border transition-all cursor-pointer ${
                        cutoffChoice === opt.id
                          ? 'bg-purple-50 border-purple-400'
                          : 'bg-slate-50 border-slate-200 hover:bg-white'
                      }`}
                    >
                      <div className="text-xs font-extrabold text-slate-900">{opt.title}</div>
                      <div className="text-[11px] font-semibold text-slate-500 mt-0.5">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (() => {
              const hasValidDate = /^\d{4}-\d{2}-\d{2}$/.test(effectiveDateInput || '');
              if (!hasValidDate) {
                return (
                  <div className="p-3 rounded-2xl border bg-slate-50 border-slate-200 text-xs font-semibold text-slate-600">
                    Select a valid Return Date to preview the return cutoff and claim window.
                  </div>
                );
              }
              const todayYmd = getTodayISTYMD();
              const graceDaysNum = Number(savedRules.postCloseClaimDays) || 0;
              const deadlineYmd = addDaysYMD(effectiveDateInput, graceDaysNum);
              const daysLeft = diffDaysYMD(todayYmd, deadlineYmd);
              const isBackdated = effectiveDateInput < todayYmd;
              const isBeforeReturnCutoff =
                hhmmToMinutes(effectiveTimeInput, 600) < hhmmToMinutes(savedRules.returnZeroFoodCutoffTime || '10:00', 600);
              return (
                <div className="space-y-2.5">
                  <div className={`p-3 rounded-2xl border text-xs ${
                    isBeforeReturnCutoff
                      ? 'bg-rose-50 border-rose-200 text-rose-800'
                      : 'bg-blue-50 border-blue-200 text-blue-900'
                  }`}>
                    {isBeforeReturnCutoff ? (
                      <p className="font-bold m-0">
                        Return time ({formatHHMM12h(effectiveTimeInput)}) is before {savedRules.returnZeroFoodCutoffLabel} → Food limit for {formatYMDDisplay(effectiveDateInput)} will be <strong>₹0</strong>.
                      </p>
                    ) : (
                      <p className="font-bold m-0">
                        Return time ({formatHHMM12h(effectiveTimeInput)}) is at/after {savedRules.returnZeroFoodCutoffLabel} → Normal location Food limit applies for {formatYMDDisplay(effectiveDateInput)}.
                      </p>
                    )}
                  </div>
                  <div className={`p-3.5 rounded-2xl border text-xs space-y-1 ${
                    daysLeft < 0
                      ? 'bg-rose-50 border-rose-200 text-rose-800'
                      : isBackdated
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  }`}>
                    {daysLeft < 0 ? (
                      <p className="font-bold m-0">
                        Claim window ended on {formatYMDDisplay(deadlineYmd)}. Food &amp; Lodging will hide immediately for this employee.
                      </p>
                    ) : daysLeft === 0 ? (
                      <p className="font-bold m-0">
                        Last day today ({formatYMDDisplay(deadlineYmd)}). Employee will see a countdown showing today is their last day to submit Food &amp; Lodging claims.
                      </p>
                    ) : (
                      <p className="font-bold m-0">
                        Employee will see a countdown: <strong>{daysLeft} day{daysLeft === 1 ? '' : 's'} left</strong> to submit Food &amp; Lodging claims (until {formatYMDDisplay(deadlineYmd)}).
                      </p>
                    )}
                  </div>
                </div>
              );
            })()}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setStatusModal(null)}
                className="px-4 py-2 rounded-xl text-xs font-extrabold bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={updatingStatusId === statusModal.employee.employeeId}
                onClick={handleConfirmStatusChange}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold text-white shadow-sm cursor-pointer disabled:opacity-50 ${
                  statusModal.targetStatus === 'OUTSTATION'
                    ? 'bg-purple-600 hover:bg-purple-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {updatingStatusId === statusModal.employee.employeeId && <Loader2 size={13} className="animate-spin" />}
                <span>{statusModal.targetStatus === 'OUTSTATION' ? 'Confirm Outstation' : 'Confirm Normal'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default OutstationDashboard;
