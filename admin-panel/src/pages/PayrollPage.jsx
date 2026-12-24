import {
  AlertTriangle,
  Building2,
  Calendar,
  CalendarOff,
  ChevronDown,
  Clock,
  Download,
  Filter,
  IndianRupee,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { useSelector } from 'react-redux';
import api from '../api/axios';
import CalendarPicker from '../components/CalendarPicker';
import SearchableDropdown from '../components/SearchableDropdown';
import PayrollTable from '../components/payroll/PayrollTable';
import PayslipPreviewModal from '../components/payroll/PayslipPreviewModal';
import {
  computeTotals,
  formatRupees,
  recalculateRowPreview,
} from '../components/payroll/payrollPreview';
import Button from '../components/ui/Button';
import Card from '../components/ui/Card';
import Spinner from '../components/ui/Spinner';

function getCurrentISTMonthValue() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value || String(new Date().getFullYear());
  const m = parts.find((p) => p.type === 'month')?.value || String(new Date().getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

const PayrollPage = () => {
  const { user } = useSelector((state) => state.auth);
  const canEditPreviousMonthRules = useMemo(() => {
    const role = (user?.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
    const roleCode = (user?.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');
    const isSuperAdmin =
      role === 'superadmin' || role === 'super_admin' || roleCode === 'TCSA1' || user?.scope === 'GLOBAL';
    const isCompanyAdmin =
      role === 'company_admin' || role === 'companyadmin' || role === 'admin' || roleCode === 'TCCA1';
    return isSuperAdmin || isCompanyAdmin;
  }, [user]);
  const [monthValue, setMonthValue] = useState(getCurrentISTMonthValue);
  const [reloadTick, setReloadTick] = useState(0);
  const [rows, setRows] = useState([]);
  const [daysOfMonth, setDaysOfMonth] = useState(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL'); // 'ALL' | 'VERIFIED' | 'NEEDS_REVIEW' | 'MISSING_BASIC' | 'PAID' | 'PAYSLIP_GENERATED'
  const [isFilterMenuOpen, setIsFilterMenuOpen] = useState(false);
  const [showMonthPicker, setShowMonthPicker] = useState(false);
  const filterMenuRef = useRef(null);
  const [generatingPayslipId, setGeneratingPayslipId] = useState(null);
  const [bulkGeneratingPayslips, setBulkGeneratingPayslips] = useState(false);
  const [downloadingPayslip, setDownloadingPayslip] = useState(false);
  const [selectedPayslipIds, setSelectedPayslipIds] = useState([]);
  const [payslipModal, setPayslipModal] = useState({
    open: false,
    payslips: [],
    employeeObjectIds: [],
  });

  const [lateSettings, setLateSettings] = useState({
    lateStartTime: '09:30',
    halfDayTime: '10:30',
    lateFlatAmount: 300,
    allowedLateMarks: 2,
    approvedLeaveMultiplier: 1,
    uninformedAbsentMultiplier: 2,
    rejectedLeaveAbsentMultiplier: 2.5,
    retentionPercentage: 10,
    enableSundayWorkPay: true,
    enableBreakDeduction: true,
    enableSameDayLeavePenalty: true,
  });
  const [isPreviousMonth, setIsPreviousMonth] = useState(false);
  const [policyInfo, setPolicyInfo] = useState(null);
  const [unlockedRowIds, setUnlockedRowIds] = useState(() => new Set());
  const unlockedRowIdsRef = useRef(new Set());
  const [lockConfirmTarget, setLockConfirmTarget] = useState(null);
  const [isRuleModalOpen, setIsRuleModalOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState({
    lateFlatAmount: '300',
    allowedLateMarks: '2',
  });
  const [savingRules, setSavingRules] = useState(false);

  const [isLeaveRuleModalOpen, setIsLeaveRuleModalOpen] = useState(false);
  const [leaveRuleForm, setLeaveRuleForm] = useState({
    approvedLeaveMultiplier: '1',
    uninformedAbsentMultiplier: '2',
    rejectedLeaveAbsentMultiplier: '2.5',
  });
  const [savingLeaveRules, setSavingLeaveRules] = useState(false);

  const [isRetentionRuleModalOpen, setIsRetentionRuleModalOpen] = useState(false);
  const [retentionRulePct, setRetentionRulePct] = useState('10');
  const [savingRetentionRule, setSavingRetentionRule] = useState(false);

  // Per-row saving/error status & revert counters
  const [rowStates, setRowStates] = useState({});
  const [revertCounters, setRevertCounters] = useState({});
  const savedRowsRef = useRef({});
  const [savedRowsSnapshot, setSavedRowsSnapshot] = useState({});

  const { year, month } = useMemo(() => {
    const [yStr, mStr] = (monthValue || '').split('-');
    const y = parseInt(yStr, 10);
    const m = parseInt(mStr, 10);
    const now = new Date();
    return {
      year: Number.isFinite(y) ? y : now.getFullYear(),
      month: Number.isFinite(m) && m >= 1 && m <= 12 ? m : now.getMonth() + 1,
    };
  }, [monthValue]);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/payroll', { params: { month, year } })
      .then((res) => {
        if (cancelled) return;
        const payload = res.data?.data || {};
        const fetchedRows = Array.isArray(payload.rows) ? payload.rows : [];

        const map = {};
        fetchedRows.forEach((r) => {
          map[r.employeeObjectId] = r;
        });
        savedRowsRef.current = map;
        setSavedRowsSnapshot(map);
        setRows(fetchedRows);
        setDaysOfMonth(payload.daysOfMonth || 30);
        setIsPreviousMonth(Boolean(payload.isPreviousMonth));
        setPolicyInfo(payload.policyInfo || null);
        unlockedRowIdsRef.current = new Set();
        setUnlockedRowIds(new Set());
        setLockConfirmTarget(null);
        if (payload.settings) {
          setLateSettings({
            lateStartTime: payload.settings.lateStartTime || '09:30',
            halfDayTime: payload.settings.halfDayTime || '10:30',
            lateFlatAmount:
              payload.settings.lateFlatAmount !== undefined
                ? Number(payload.settings.lateFlatAmount)
                : 300,
            allowedLateMarks:
              payload.settings.allowedLateMarks !== undefined
                ? Number(payload.settings.allowedLateMarks)
                : 2,
            approvedLeaveMultiplier:
              payload.settings.approvedLeaveMultiplier !== undefined
                ? Number(payload.settings.approvedLeaveMultiplier)
                : 1,
            uninformedAbsentMultiplier:
              payload.settings.uninformedAbsentMultiplier !== undefined
                ? Number(payload.settings.uninformedAbsentMultiplier)
                : 2,
            rejectedLeaveAbsentMultiplier:
              payload.settings.rejectedLeaveAbsentMultiplier !== undefined
                ? Number(payload.settings.rejectedLeaveAbsentMultiplier)
                : 2.5,
            retentionPercentage:
              payload.settings.retentionPercentage !== undefined
                ? Number(payload.settings.retentionPercentage)
                : (year < 2026 || (year === 2026 && month < 12) ? 5 : 10),
            enableSundayWorkPay: payload.settings.enableSundayWorkPay !== false,
            enableBreakDeduction: payload.settings.enableBreakDeduction !== false,
            enableSameDayLeavePenalty: payload.settings.enableSameDayLeavePenalty !== false,
          });
        }
        setRowStates({});
        setError('');
      })
      .catch((err) => {
        if (cancelled) return;
        const msg =
          err.response?.data?.message ||
          err.message ||
          'Failed to load payroll data.';
        setError(msg);
        toast.error(msg);
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [month, year, reloadTick]);

  const handleMonthChange = (e) => {
    const val = e.target.value;
    if (!val || val === monthValue) return;
    setLoading(true);
    setError('');
    setMonthValue(val);
  };

  const handleManualRefresh = () => {
    setLoading(true);
    setError('');
    setReloadTick((t) => t + 1);
  };

  // Distinct sorted departments for filter dropdown
  const departments = useMemo(() => {
    const set = new Set();
    rows.forEach((r) => {
      if (r.department && String(r.department).trim()) {
        set.add(String(r.department).trim());
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const effectiveDepartmentFilter =
    departmentFilter === 'ALL' || departments.includes(departmentFilter)
      ? departmentFilter
      : 'ALL';

  // Filtered rows (Serial Number in table is 1-based after sort/filter)
  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return rows.filter((r) => {
      if (
        effectiveDepartmentFilter !== 'ALL' &&
        (r.department || '') !== effectiveDepartmentFilter
      ) {
        return false;
      }
      if (statusFilter === 'VERIFIED' && !r.verified) {
        return false;
      }
      if (statusFilter === 'NEEDS_REVIEW' && r.verified) {
        return false;
      }
      if (statusFilter === 'MISSING_BASIC' && Number(r.basicPay) > 0) {
        return false;
      }
      if (statusFilter === 'PAID' && !r.accountsPaid) {
        return false;
      }
      if (statusFilter === 'PAYSLIP_GENERATED' && !r.payslipGenerated) {
        return false;
      }
      if (q) {
        const nameMatch = String(r.name || '').toLowerCase().includes(q);
        const idMatch = String(r.employeeId || '').toLowerCase().includes(q);
        return nameMatch || idMatch;
      }
      return true;
    });
  }, [rows, effectiveDepartmentFilter, statusFilter, searchTerm]);

  const verifiedCount = useMemo(
    () => rows.filter((r) => Boolean(r.verified)).length,
    [rows]
  );
  const allRowsVerified = rows.length > 0 && verifiedCount === rows.length;
  const missingBasicPayCount = useMemo(
    () => rows.filter((r) => !(Number(r.basicPay) > 0)).length,
    [rows]
  );
  const payslipGeneratedCount = useMemo(
    () => rows.filter((r) => Boolean(r.payslipGenerated)).length,
    [rows]
  );
  const paidCount = useMemo(
    () => rows.filter((r) => Boolean(r.accountsPaid)).length,
    [rows]
  );
  const summaryTotals = useMemo(() => computeTotals(filteredRows), [filteredRows]);
  const monthSundays = useMemo(() => {
    let count = 0;
    for (let day = 1; day <= daysOfMonth; day += 1) {
      if (new Date(Date.UTC(year, month - 1, day)).getUTCDay() === 0) count += 1;
    }
    return count;
  }, [year, month, daysOfMonth]);

  const lockedCount = useMemo(
    () => rows.filter((r) => Boolean(r.locked)).length,
    [rows]
  );

  // Instant client-side preview recalculation
  const handlePreviewChange = useCallback((employeeObjectId, patch) => {
    setRows((prev) =>
      prev.map((r) =>
        r.employeeObjectId === employeeObjectId
          ? recalculateRowPreview(r, patch, lateSettings)
          : r
      )
    );
  }, [lateSettings]);

  // Open small HR Admin confirmation box before allowing edits on a locked previous-month row
  const handleRequestUnlockRow = useCallback((row, fieldLabel = 'fields', extra = null) => {
    if (!row?.employeeObjectId) return;
    setLockConfirmTarget({
      employeeObjectId: row.employeeObjectId,
      employeeId: row.employeeId || '',
      name: row.name || 'Employee',
      fieldLabel,
      pendingVerified: extra?.pendingVerified,
    });
  }, []);

  const handleRelockRow = useCallback((employeeObjectId) => {
    const next = new Set(unlockedRowIdsRef.current);
    next.delete(employeeObjectId);
    unlockedRowIdsRef.current = next;
    setUnlockedRowIds(next);
  }, []);

  // Persist edit to /api/payroll/entry (POST avoids PATCH CORS preflight issues) and replace row with server calculation
  const handleCommitPatch = useCallback(
    async (employeeObjectId, patch, options = {}) => {
      const savedRow = savedRowsRef.current[employeeObjectId];
      const isUnlocked = unlockedRowIdsRef.current.has(employeeObjectId) || Boolean(options.confirmLockedEdit);
      if (savedRow?.locked && !isUnlocked) {
        setRows((prev) =>
          prev.map((r) =>
            r.employeeObjectId === employeeObjectId ? savedRow : r
          )
        );
        setLockConfirmTarget({
          employeeObjectId,
          employeeId: savedRow.employeeId || '',
          name: savedRow.name || 'Employee',
          fieldLabel: 'fields',
        });
        return;
      }

      setRowStates((prev) => ({ ...prev, [employeeObjectId]: 'saving' }));
      try {
        const res = await api.post('/payroll/entry', {
          employeeObjectId,
          month,
          year,
          ...patch,
          ...(isUnlocked || savedRow?.locked ? { confirmLockedEdit: true } : {}),
        });
        const serverRow = res.data?.data;
        if (serverRow) {
          savedRowsRef.current = {
            ...savedRowsRef.current,
            [employeeObjectId]: serverRow,
          };
          setSavedRowsSnapshot((prev) => ({
            ...prev,
            [employeeObjectId]: serverRow,
          }));
          setRows((prev) =>
            prev.map((r) =>
              r.employeeObjectId === employeeObjectId ? serverRow : r
            )
          );
          // If HR unverified a previously unlocked row, remove it from unlockedRowIds (it's no longer locked)
          if (!serverRow.locked && unlockedRowIdsRef.current.has(employeeObjectId)) {
            const next = new Set(unlockedRowIdsRef.current);
            next.delete(employeeObjectId);
            unlockedRowIdsRef.current = next;
            setUnlockedRowIds(next);
          }
        }
        setRowStates((prev) => {
          const next = { ...prev };
          delete next[employeeObjectId];
          return next;
        });
      } catch (err) {
        const isLockedErr =
          err.response?.status === 409 &&
          (err.response?.data?.code === 'PAYROLL_ROW_LOCKED' || err.response?.data?.requiresConfirmation);
        const msg =
          err.response?.data?.message ||
          err.message ||
          'Failed to save payroll change.';

        // Revert row to last server-confirmed snapshot
        const lastSaved = savedRowsRef.current[employeeObjectId];
        if (lastSaved) {
          setRows((prev) =>
            prev.map((r) =>
              r.employeeObjectId === employeeObjectId ? lastSaved : r
            )
          );
        }
        setRevertCounters((prev) => ({
          ...prev,
          [employeeObjectId]: (prev[employeeObjectId] || 0) + 1,
        }));

        if (isLockedErr && lastSaved) {
          setRowStates((prev) => {
            const next = { ...prev };
            delete next[employeeObjectId];
            return next;
          });
          setLockConfirmTarget({
            employeeObjectId,
            employeeId: lastSaved.employeeId || '',
            name: lastSaved.name || 'Employee',
            fieldLabel: 'fields',
          });
          return;
        }

        toast.error(msg);
        setRowStates((prev) => ({ ...prev, [employeeObjectId]: 'error' }));
        setTimeout(() => {
          setRowStates((prev) => {
            if (prev[employeeObjectId] !== 'error') return prev;
            const next = { ...prev };
            delete next[employeeObjectId];
            return next;
          });
        }, 3000);
      }
    },
    [month, year]
  );

  const handleConfirmUnlockRow = useCallback(() => {
    if (!lockConfirmTarget) return;
    const { employeeObjectId, name, pendingVerified } = lockConfirmTarget;
    const next = new Set(unlockedRowIdsRef.current);
    next.add(employeeObjectId);
    unlockedRowIdsRef.current = next;
    setUnlockedRowIds(next);
    setLockConfirmTarget(null);

    if (pendingVerified !== undefined) {
      handlePreviewChange(employeeObjectId, { verified: pendingVerified });
      handleCommitPatch(employeeObjectId, { verified: pendingVerified }, { confirmLockedEdit: true });
    } else {
      toast.success(`Unlocked ${name} for editing.`);
    }
  }, [lockConfirmTarget, handlePreviewChange, handleCommitPatch]);

  const handleGeneratePayslip = useCallback(
    async (row) => {
      const id = row?.employeeObjectId;
      if (!id) return;
      try {
        setGeneratingPayslipId(id);
        const res = await api.post('/payroll/payslip/generate', {
          employeeObjectId: id,
          month,
          year,
        });
        const updatedRow = res.data?.data?.row;
        const payslip = res.data?.data?.payslip;
        if (updatedRow) {
          setRows((prev) =>
            prev.map((r) => (r.employeeObjectId === id ? updatedRow : r))
          );
          setSavedRowsSnapshot((prev) => ({
            ...prev,
            [id]: updatedRow,
          }));
        }
        if (payslip) {
          setPayslipModal({
            open: true,
            payslips: [payslip],
            employeeObjectIds: [id],
          });
        }
      } catch (err) {
        toast.error(err?.response?.data?.message || 'Failed to generate payslip.');
      } finally {
        setGeneratingPayslipId(null);
      }
    },
    [month, year]
  );

  const handleTogglePayslipSelect = useCallback((id) => {
    setSelectedPayslipIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }, []);

  const handleToggleSelectAllPaid = useCallback((paidIds) => {
    setSelectedPayslipIds((prev) => {
      const prevSet = new Set(prev);
      const allSelected = paidIds.length > 0 && paidIds.every((id) => prevSet.has(id));
      if (allSelected) {
        const paidSet = new Set(paidIds);
        return prev.filter((id) => !paidSet.has(id));
      }
      return [...new Set([...prev, ...paidIds])];
    });
  }, []);

  const handleBulkGeneratePayslips = useCallback(async () => {
    if (selectedPayslipIds.length === 0) return;
    try {
      setBulkGeneratingPayslips(true);
      const res = await api.post('/payroll/payslip/bulk-generate', {
        employeeObjectIds: selectedPayslipIds,
        month,
        year,
      });
      const updatedRows = res.data?.data?.rows || [];
      const payslips = res.data?.data?.payslips || [];
      if (updatedRows.length > 0) {
        const byId = new Map(updatedRows.map((r) => [r.employeeObjectId, r]));
        setRows((prev) => prev.map((r) => byId.get(r.employeeObjectId) || r));
        setSavedRowsSnapshot((prev) => {
          const next = { ...prev };
          updatedRows.forEach((r) => {
            next[r.employeeObjectId] = r;
          });
          return next;
        });
      }
      if (payslips.length > 0) {
        setPayslipModal({
          open: true,
          payslips,
          employeeObjectIds: updatedRows.map((r) => r.employeeObjectId),
        });
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to generate selected payslips.');
    } finally {
      setBulkGeneratingPayslips(false);
    }
  }, [selectedPayslipIds, month, year]);

  const handleDownloadPayslipPdf = useCallback(
    async (explicitIds = null) => {
      const ids = Array.isArray(explicitIds) && explicitIds.length > 0
        ? explicitIds
        : payslipModal.employeeObjectIds;
      if (!ids || ids.length === 0) return;
      try {
        setDownloadingPayslip(true);
        const rowMap = new Map(rows.map((r) => [r.employeeObjectId, r]));
        const modalPayslipMap = new Map(
          (payslipModal.payslips || []).map((p, i) => [payslipModal.employeeObjectIds?.[i], p])
        );
        const monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
          Math.max(0, Math.min(11, Number(month) - 1))
        ];
        const fallbackPeriod = `${monthShort}-${String(year).slice(-2).padStart(2, '0')}`;

        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i];
          const res = await api.get('/payroll/payslip/pdf', {
            params: { employeeObjectId: id, month, year },
            responseType: 'blob',
          });
          const blob = new Blob([res.data], { type: 'application/pdf' });
          const rowInfo = rowMap.get(id);
          const slipInfo = modalPayslipMap.get(id);
          const empName =
            String(
              slipInfo?.employee?.name ||
                rowInfo?.name ||
                slipInfo?.employee?.employeeId ||
                rowInfo?.employeeId ||
                'Employee'
            )
              .trim()
              .replace(/[^a-zA-Z0-9_-]+/g, '_')
              .replace(/^_+|_+$/g, '') || 'Employee';
          const period = slipInfo?.periodLabel || fallbackPeriod;
          const filename = `Payslip_${empName}_${period}.pdf`;

          const url = window.URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => window.URL.revokeObjectURL(url), 1000);

          if (i < ids.length - 1) {
            await new Promise((r) => setTimeout(r, 200));
          }
        }

        const idSet = new Set(ids);
        setRows((prev) =>
          prev.map((r) => (idSet.has(r.employeeObjectId) ? { ...r, payslipGenerated: true } : r))
        );
        toast.success(
          ids.length > 1
            ? `Downloaded ${ids.length} separate payslip PDFs.`
            : 'Payslip PDF downloaded.'
        );
      } catch (err) {
        toast.error(err?.response?.data?.message || 'Failed to download payslip PDF.');
      } finally {
        setDownloadingPayslip(false);
      }
    },
    [payslipModal, rows, month, year]
  );

  const handleExportExcel = async () => {
    if (!allRowsVerified) {
      toast.error(
        `Please verify all employees before exporting (${verifiedCount}/${rows.length} verified).`
      );
      return;
    }
    try {
      setExporting(true);
      const res = await api.get('/payroll/export', {
        params: { month, year },
        responseType: 'blob',
      });

      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      const paddedMonth = String(month).padStart(2, '0');
      link.href = url;
      link.setAttribute('download', `Payroll_${year}-${paddedMonth}.xlsx`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      toast.success(`Exported Payroll_${year}-${paddedMonth}.xlsx`);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to export payroll Excel.');
    } finally {
      setExporting(false);
    }
  };

  const openRuleModal = () => {
    setRuleForm({
      lateFlatAmount: String(lateSettings.lateFlatAmount ?? 300),
      allowedLateMarks: String(lateSettings.allowedLateMarks ?? 2),
    });
    setIsRuleModalOpen(true);
  };

  const handleSaveLateRules = async (e) => {
    e.preventDefault();
    const flatNum = Number(ruleForm.lateFlatAmount);
    const allowedNum = Number(ruleForm.allowedLateMarks);
    if (!Number.isFinite(flatNum) || flatNum < 0) {
      toast.error('Late flat amount must be 0 or greater.');
      return;
    }
    if (!Number.isFinite(allowedNum) || allowedNum < 0 || !Number.isInteger(allowedNum)) {
      toast.error('Allowed late marks must be a whole number (0 or greater).');
      return;
    }

    try {
      setSavingRules(true);
      const res = await api.post('/payroll/settings', {
        lateFlatAmount: flatNum,
        allowedLateMarks: allowedNum,
        ...(isPreviousMonth ? { month, year } : {}),
      });
      const saved = res.data?.data || {
        lateFlatAmount: flatNum,
        allowedLateMarks: allowedNum,
      };
      setLateSettings((prev) => ({ ...prev, ...saved }));
      setIsRuleModalOpen(false);
      toast.success('Late-mark rules updated.');
      setLoading(true);
      setReloadTick((t) => t + 1);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update late-mark rules.');
    } finally {
      setSavingRules(false);
    }
  };

  const openLeaveRuleModal = () => {
    setLeaveRuleForm({
      approvedLeaveMultiplier: String(lateSettings.approvedLeaveMultiplier ?? 1),
      uninformedAbsentMultiplier: String(lateSettings.uninformedAbsentMultiplier ?? 2),
      rejectedLeaveAbsentMultiplier: String(lateSettings.rejectedLeaveAbsentMultiplier ?? 2.5),
    });
    setIsLeaveRuleModalOpen(true);
  };

  const handleSaveLeaveRules = async (e) => {
    e.preventDefault();
    const appM = Number(leaveRuleForm.approvedLeaveMultiplier);
    const uninfM = Number(leaveRuleForm.uninformedAbsentMultiplier);
    const rejM = Number(leaveRuleForm.rejectedLeaveAbsentMultiplier);
    if (
      !Number.isFinite(appM) || appM < 0 ||
      !Number.isFinite(uninfM) || uninfM < 0 ||
      !Number.isFinite(rejM) || rejM < 0
    ) {
      toast.error('All leave/absent deduction multipliers must be 0 or greater.');
      return;
    }

    try {
      setSavingLeaveRules(true);
      const res = await api.post('/payroll/settings', {
        approvedLeaveMultiplier: appM,
        uninformedAbsentMultiplier: uninfM,
        rejectedLeaveAbsentMultiplier: rejM,
        ...(isPreviousMonth ? { month, year } : {}),
      });
      const saved = res.data?.data || {
        approvedLeaveMultiplier: appM,
        uninformedAbsentMultiplier: uninfM,
        rejectedLeaveAbsentMultiplier: rejM,
      };
      setLateSettings((prev) => ({ ...prev, ...saved }));
      setIsLeaveRuleModalOpen(false);
      toast.success('Leave deduction rules updated.');
      setLoading(true);
      setReloadTick((t) => t + 1);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update leave rules.');
    } finally {
      setSavingLeaveRules(false);
    }
  };

  const openRetentionRuleModal = () => {
    setRetentionRulePct(String(lateSettings.retentionPercentage ?? 10));
    setIsRetentionRuleModalOpen(true);
  };

  const handleSaveRetentionRule = async (e) => {
    e.preventDefault();
    const pct = Number(retentionRulePct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      toast.error('Retention percentage must be between 0 and 100.');
      return;
    }

    try {
      setSavingRetentionRule(true);
      const res = await api.post('/payroll/settings', {
        retentionPercentage: pct,
        ...(isPreviousMonth ? { month, year } : {}),
      });
      const saved = res.data?.data || { retentionPercentage: pct };
      setLateSettings((prev) => ({ ...prev, ...saved }));
      setIsRetentionRuleModalOpen(false);
      toast.success(`Retention rule updated to ${saved.retentionPercentage ?? pct}%.`);
      setLoading(true);
      setReloadTick((t) => t + 1);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update retention rule.');
    } finally {
      setSavingRetentionRule(false);
    }
  };

  const monthDisplayLabel = useMemo(() => {
    const d = new Date(Date.UTC(year, month - 1, 1));
    return d.toLocaleDateString('en-IN', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }, [month, year]);

  return (
    <div className="space-y-4 animate-fade-up pb-2 min-w-0 max-w-full">
      {/* 1. Top Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-md shadow-indigo-100 shrink-0">
            <IndianRupee size={22} />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight leading-tight">
              Payroll
            </h1>
            <p className="text-xs font-medium text-slate-500 mt-0.5">
              {monthDisplayLabel} · {daysOfMonth} calendar days · {monthSundays} Sundays
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <Button
            variant="outline"
            size="sm"
            icon={RefreshCw}
            onClick={handleManualRefresh}
            disabled={loading}
            title="Refresh payroll"
          >
            Refresh
          </Button>

          <Button
            variant="primary"
            size="sm"
            icon={Download}
            loading={exporting}
            disabled={loading || rows.length === 0 || !allRowsVerified}
            onClick={handleExportExcel}
            title={
              !allRowsVerified && rows.length > 0
                ? `Verify all employees (${verifiedCount}/${rows.length}) to enable Excel export`
                : 'Export payroll to Excel'
            }
          >
            Export to Excel
          </Button>
        </div>
      </div>

      {/* 2. KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5">
        {/* Total Net Pay */}
        <div className="bg-white rounded-2xl border border-slate-200/90 px-4 py-3.5 shadow-xs">
          <p className="text-[11px] font-semibold text-slate-500">Total net pay</p>
          <p
            className={`text-2xl font-extrabold tracking-tight mt-1 tabular-nums ${
              summaryTotals.netPay < 0 ? 'text-rose-600' : 'text-slate-900'
            }`}
          >
            ₹{formatRupees(summaryTotals.netPay)}
          </p>
          <p className="text-[11px] font-medium text-slate-500 mt-1 tabular-nums">
            {filteredRows.length === rows.length
              ? `for ${rows.length} ${rows.length === 1 ? 'employee' : 'employees'}`
              : `for ${filteredRows.length} of ${rows.length} employees shown`}
          </p>
        </div>

        {/* Verified */}
        <div className="bg-white rounded-2xl border border-slate-200/90 px-4 py-3.5 shadow-xs">
          <p className="text-[11px] font-semibold text-slate-500">Verified</p>
          <p
            className={`text-2xl font-extrabold tracking-tight mt-1 tabular-nums ${
              allRowsVerified ? 'text-emerald-700' : 'text-slate-900'
            }`}
          >
            {verifiedCount} / {rows.length}
          </p>
          <p
            className={`text-[11px] font-medium mt-1 tabular-nums ${
              allRowsVerified ? 'text-emerald-600' : 'text-slate-500'
            }`}
          >
            {rows.length === 0
              ? 'No employees loaded'
              : allRowsVerified
              ? isPreviousMonth
                ? `All ${lockedCount} verified & locked — ready to export`
                : 'All verified — ready to export'
              : isPreviousMonth && lockedCount > 0
              ? `${lockedCount} locked · ${rows.length - verifiedCount} still need review`
              : `${rows.length - verifiedCount} still need review`}
          </p>
        </div>

        {/* Total Deductions */}
        <div className="bg-white rounded-2xl border border-slate-200/90 px-4 py-3.5 shadow-xs">
          <p className="text-[11px] font-semibold text-slate-500">Total deductions</p>
          <p className="text-2xl font-extrabold tracking-tight text-slate-900 mt-1 tabular-nums">
            ₹{formatRupees(summaryTotals.leaveDeduction + (summaryTotals.halfDayDeduction || 0) + summaryTotals.lateDeduction + (summaryTotals.otherDeduction || 0))}
          </p>
          <p className="text-[11px] font-medium text-slate-500 mt-1 tabular-nums">
            Leave ₹{formatRupees(summaryTotals.leaveDeduction)} · Half ₹{formatRupees(summaryTotals.halfDayDeduction || 0)} · Late ₹{formatRupees(summaryTotals.lateDeduction)} · Other ₹{formatRupees(summaryTotals.otherDeduction || 0)}
          </p>
        </div>

        {/* Basic Pay Missing */}
        <button
          type="button"
          onClick={() =>
            setStatusFilter((prev) =>
              prev === 'MISSING_BASIC' ? 'ALL' : 'MISSING_BASIC'
            )
          }
          className={`text-left rounded-2xl border px-4 py-3.5 shadow-xs transition-all cursor-pointer ${
            missingBasicPayCount > 0
              ? statusFilter === 'MISSING_BASIC'
                ? 'bg-rose-100/80 border-rose-400 ring-2 ring-rose-300/60'
                : 'bg-rose-50/70 border-rose-200/90 hover:border-rose-300'
              : 'bg-emerald-50/50 border-emerald-200/80'
          }`}
        >
          <p
            className={`text-[11px] font-semibold ${
              missingBasicPayCount > 0 ? 'text-rose-700' : 'text-emerald-700'
            }`}
          >
            Basic Pay missing
          </p>
          <p
            className={`text-2xl font-extrabold tracking-tight mt-1 tabular-nums ${
              missingBasicPayCount > 0 ? 'text-rose-800' : 'text-emerald-800'
            }`}
          >
            {missingBasicPayCount} {missingBasicPayCount === 1 ? 'employee' : 'employees'}
          </p>
          <p
            className={`text-[11px] font-medium mt-1 ${
              missingBasicPayCount > 0 ? 'text-rose-600' : 'text-emerald-600'
            }`}
          >
            {missingBasicPayCount > 0
              ? 'Net pay shows ₹0 until filled'
              : 'All employees have Basic Pay'}
          </p>
        </button>

        {/* Payslips Generated */}
        <button
          type="button"
          onClick={() =>
            setStatusFilter((prev) =>
              prev === 'PAYSLIP_GENERATED' ? 'ALL' : 'PAYSLIP_GENERATED'
            )
          }
          className={`text-left rounded-2xl border px-4 py-3.5 shadow-xs transition-all cursor-pointer ${
            statusFilter === 'PAYSLIP_GENERATED'
              ? 'bg-indigo-100/80 border-indigo-400 ring-2 ring-indigo-300/60'
              : 'bg-indigo-50/50 border-indigo-200/80 hover:border-indigo-300'
          }`}
        >
          <p className="text-[11px] font-semibold text-indigo-700">
            Payslips generated
          </p>
          <p className="text-2xl font-extrabold tracking-tight mt-1 tabular-nums text-indigo-900">
            {payslipGeneratedCount} / {rows.length}
          </p>
          <p className="text-[11px] font-medium mt-1 text-indigo-600">
            {paidCount === 0
              ? 'Waiting for Accounts payment'
              : `${paidCount} paid by Accounts`}
          </p>
        </button>
      </div>

      {/* Previous Month Policy Preservation & Verified Salary Lock Notice */}
      {isPreviousMonth && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-2.5 rounded-2xl bg-emerald-50/90 border border-emerald-200 text-emerald-950 text-xs font-medium shadow-xs">
          <div className="flex items-start sm:items-center gap-2.5">
            <ShieldCheck size={16} className="text-emerald-700 shrink-0 mt-0.5 sm:mt-0" />
            <span className="leading-relaxed">
              <strong className="font-bold">Previous Month Protection ({monthDisplayLabel}):</strong>{' '}
              Salaries follow the <strong className="font-bold">{policyInfo?.isPreviousRules ? 'previous payroll rules' : 'rules active for that month'}</strong> (new policies do not affect previous months).{' '}
              Verified rows (<strong className="font-bold">{lockedCount}/{rows.length}</strong>) are <strong className="font-bold">locked</strong> — HR Admin confirmation is required before changing any field.
            </span>
          </div>
        </div>
      )}

      {/* 3. Rules Banners */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-amber-50/85 border border-amber-200/85 text-amber-950 text-xs font-medium shadow-xs">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
            <Clock size={15} className="text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
            <span className="leading-relaxed">
              <strong className="font-bold">Late-mark rule:</strong>{' '}
              <strong className="font-bold">{lateSettings.allowedLateMarks ?? 0}</strong> free/month ·{' '}
              {Number(lateSettings.allowedLateMarks ?? 0) > 0 ? 'Extra ' : ''}
              <strong className="font-bold">Late</strong> = ₹{formatRupees(lateSettings.lateFlatAmount)} flat ·{' '}
              <strong className="font-bold">Half Day</strong> = Half-day pay
              {lateSettings.enableSundayWorkPay !== false ? (
                <>
                  {' '}· <strong className="font-bold">Sunday</strong>: 5–8h = ½ day, 8h+ = Full day
                </>
              ) : null}
            </span>
          </div>
          {isPreviousMonth && !canEditPreviousMonthRules ? (
            <span
              title="Previous month rules can only be changed by Super Admin or Company Admin."
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-100/80 text-amber-900 border border-amber-300/80 text-[11px] font-bold shrink-0 select-none"
            >
              <Lock size={11} />
              Previous rules
            </span>
          ) : (
            <button
              type="button"
              onClick={openRuleModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold transition-colors cursor-pointer shrink-0 shadow-2xs"
            >
              <Pencil size={12} />
              Edit
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-indigo-50/80 border border-indigo-200/85 text-indigo-950 text-xs font-medium shadow-xs">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
            <CalendarOff size={15} className="text-indigo-600 shrink-0 mt-0.5 sm:mt-0" />
            <span className="leading-relaxed">
              <strong className="font-bold">Leave rule:</strong> Approved ={' '}
              <strong className="font-bold">{lateSettings.approvedLeaveMultiplier}×</strong> · Absent (no leave) ={' '}
              <strong className="font-bold">{lateSettings.uninformedAbsentMultiplier}×</strong> · Rejected leave ={' '}
              <strong className="font-bold">{lateSettings.rejectedLeaveAbsentMultiplier}×</strong> day pay
            </span>
          </div>
          {isPreviousMonth && !canEditPreviousMonthRules ? (
            <span
              title="Previous month rules can only be changed by Super Admin or Company Admin."
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-100/80 text-indigo-900 border border-indigo-300/80 text-[11px] font-bold shrink-0 select-none"
            >
              <Lock size={11} />
              Previous rules
            </span>
          ) : (
            <button
              type="button"
              onClick={openLeaveRuleModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-100 text-indigo-900 border border-indigo-300 text-[11px] font-bold transition-colors cursor-pointer shrink-0 shadow-2xs"
            >
              <Pencil size={12} />
              Edit
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-emerald-50/80 border border-emerald-200/85 text-emerald-950 text-xs font-medium shadow-xs">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
            <ShieldCheck size={15} className="text-emerald-600 shrink-0 mt-0.5 sm:mt-0" />
            <span className="leading-relaxed">
              <strong className="font-bold">Retention rule:</strong>{' '}
              <strong className="font-bold">{lateSettings.retentionPercentage ?? 10}%</strong> of Basic Pay (Training &amp; Probation only)
            </span>
          </div>
          {isPreviousMonth && !canEditPreviousMonthRules ? (
            <span
              title="Previous month rules can only be changed by Super Admin or Company Admin."
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-100/80 text-emerald-900 border border-emerald-300/80 text-[11px] font-bold shrink-0 select-none"
            >
              <Lock size={11} />
              Previous rules
            </span>
          ) : (
            <button
              type="button"
              onClick={openRetentionRuleModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-emerald-100 text-emerald-900 border border-emerald-300 text-[11px] font-bold transition-colors cursor-pointer shrink-0 shadow-2xs"
            >
              <Pencil size={12} />
              Edit
            </button>
          )}
        </div>
      </div>

      {/* 4. Filter & Quick-Status Toolbar */}
      <div className="bg-white rounded-2xl border border-slate-200/90 px-4 py-3 shadow-xs flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 min-w-0">
          {/* Month + Year Picker (Custom CalendarPicker) */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setShowMonthPicker((o) => !o)}
              aria-label="Select payroll month and year"
              className="w-full sm:w-44 h-9 px-3 flex items-center justify-between gap-2 text-xs font-bold text-slate-800 bg-slate-50 hover:bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            >
              <span className="flex items-center gap-2 truncate">
                <Calendar size={15} className="text-indigo-600 shrink-0" />
                <span className="truncate">{monthDisplayLabel}</span>
              </span>
              <ChevronDown size={13} className={`text-slate-400 shrink-0 transition-transform ${showMonthPicker ? 'rotate-180' : ''}`} />
            </button>

            {showMonthPicker && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setShowMonthPicker(false)}
                />
                <div className="absolute top-full left-0 mt-1.5 z-50 bg-white rounded-3xl shadow-2xl border border-slate-200">
                  <CalendarPicker
                    mode="month"
                    selectedDate={`${monthValue}-01`}
                    onSelect={(ym) => {
                      handleMonthChange({ target: { value: ym } });
                      setShowMonthPicker(false);
                    }}
                    onClose={() => setShowMonthPicker(false)}
                  />
                </div>
              </>
            )}
          </div>

          {/* Search Box */}
          <div className="relative w-full sm:w-64">
            <Search
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search name or employee ID..."
              className="w-full h-9 pl-9 pr-8 text-xs font-medium text-slate-800 bg-slate-50 focus:bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Department Filter (SearchableDropdown) */}
          <div className="w-full sm:w-52">
            <SearchableDropdown
              options={departments}
              value={effectiveDepartmentFilter}
              onChange={setDepartmentFilter}
              placeholder="All Departments"
              searchPlaceholder="Search department..."
              allOption={{ label: 'All Departments', value: 'ALL' }}
              icon={Building2}
            />
          </div>
        </div>

        {/* Status Filter Dropdown + Active Chip + Showing Count */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="relative" ref={filterMenuRef}>
            <button
              type="button"
              onClick={() => setIsFilterMenuOpen((o) => !o)}
              className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                statusFilter !== 'ALL'
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-slate-50 hover:bg-white text-slate-700 border-slate-200'
              }`}
            >
              <Filter size={13} />
              <span>
                {statusFilter === 'VERIFIED'
                  ? '✓ Verified'
                  : statusFilter === 'NEEDS_REVIEW'
                  ? '• Needs review'
                  : statusFilter === 'MISSING_BASIC'
                  ? '! Basic Pay missing'
                  : statusFilter === 'PAID'
                  ? '₹ Paid'
                  : statusFilter === 'PAYSLIP_GENERATED'
                  ? '✓ Payslip generated'
                  : 'Filters'}
              </span>
              <ChevronDown size={13} className={`transition-transform ${isFilterMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            {isFilterMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setIsFilterMenuOpen(false)}
                />
                <div className="absolute right-0 mt-1.5 w-60 bg-white rounded-2xl border border-slate-200 shadow-xl py-1.5 z-50">
                  {[
                    { key: 'ALL', label: 'All employees', count: rows.length, dot: 'bg-slate-400' },
                    { key: 'VERIFIED', label: '✓ Verified', count: verifiedCount, dot: 'bg-emerald-500' },
                    { key: 'NEEDS_REVIEW', label: '• Needs review', count: rows.length - verifiedCount, dot: 'bg-amber-500' },
                    { key: 'MISSING_BASIC', label: '! Basic Pay missing', count: missingBasicPayCount, dot: 'bg-rose-500' },
                    { key: 'PAID', label: '₹ Paid (ready for payslip)', count: paidCount, dot: 'bg-teal-500' },
                    { key: 'PAYSLIP_GENERATED', label: '✓ Payslip generated', count: payslipGeneratedCount, dot: 'bg-indigo-500' },
                  ].map((opt) => {
                    const active = statusFilter === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setStatusFilter(opt.key);
                          setIsFilterMenuOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-3.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                          active
                            ? 'bg-indigo-50 text-indigo-900 font-bold'
                            : 'text-slate-700 hover:bg-slate-50 font-semibold'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full ${opt.dot}`} />
                          <span>{opt.label}</span>
                        </span>
                        <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10.5px] font-bold tabular-nums">
                          {opt.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {(searchTerm || effectiveDepartmentFilter !== 'ALL' || statusFilter !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm('');
                setDepartmentFilter('ALL');
                setStatusFilter('ALL');
              }}
              className="inline-flex items-center gap-1 h-9 px-2.5 rounded-xl text-[11px] font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/80 transition-colors cursor-pointer"
            >
              <X size={12} />
              Clear
            </button>
          )}

          {rows.length > 0 && (
            <span className="text-xs font-semibold text-slate-500 whitespace-nowrap tabular-nums pl-1">
              Showing {filteredRows.length} of {rows.length}
            </span>
          )}
        </div>
      </div>

      {/* Main Content States */}
      {loading ? (
        <Card>
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <Spinner size="lg" />
            <p className="text-xs font-semibold text-slate-500">
              Loading payroll for {monthDisplayLabel}...
            </p>
          </div>
        </Card>
      ) : error ? (
        <Card>
          <div className="flex flex-col items-center justify-center py-16 text-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center">
              <AlertTriangle size={24} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Unable to load payroll</h3>
              <p className="text-xs text-slate-500 mt-1 max-w-md">{error}</p>
            </div>
            <Button variant="primary" size="sm" icon={RefreshCw} onClick={handleManualRefresh}>
              Retry
            </Button>
          </div>
        </Card>
      ) : rows.length === 0 ? (
        <Card>
          <div className="flex flex-col items-center justify-center py-16 text-center gap-2.5">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
              <Users size={24} />
            </div>
            <h3 className="text-sm font-bold text-slate-800">
              No employees for this month
            </h3>
            <p className="text-xs text-slate-500 max-w-sm">
              No active or employed staff records matched {monthDisplayLabel}.
            </p>
          </div>
        </Card>
      ) : filteredRows.length === 0 ? (
        <Card>
          <div className="flex flex-col items-center justify-center py-14 text-center gap-2">
            <Search size={22} className="text-slate-400" />
            <h3 className="text-sm font-bold text-slate-800">
              No matching employees
            </h3>
            <p className="text-xs text-slate-500">
              No employees matched your search or department filter.
            </p>
          </div>
        </Card>
      ) : (
        <>
          {selectedPayslipIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-950 shadow-xs">
              <div className="text-xs font-bold">
                {selectedPayslipIds.length} paid {selectedPayslipIds.length === 1 ? 'employee' : 'employees'} selected for payslip
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleBulkGeneratePayslips}
                  disabled={bulkGeneratingPayslips || downloadingPayslip}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-all cursor-pointer disabled:opacity-60"
                >
                  {bulkGeneratingPayslips ? 'Generating...' : `Generate & View (${selectedPayslipIds.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadPayslipPdf(selectedPayslipIds)}
                  disabled={bulkGeneratingPayslips || downloadingPayslip}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-all cursor-pointer disabled:opacity-60"
                >
                  <Download size={13} />
                  {downloadingPayslip ? 'Downloading...' : `Download PDF (${selectedPayslipIds.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPayslipIds([])}
                  className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-indigo-100 transition-colors cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          <PayrollTable
            rows={filteredRows}
            lateSettings={lateSettings}
            savedRowsMap={savedRowsSnapshot}
            rowStates={rowStates}
            revertCounters={revertCounters}
            unlockedRowIds={unlockedRowIds}
            onRequestUnlockRow={handleRequestUnlockRow}
            onRelockRow={handleRelockRow}
            onPreviewChange={handlePreviewChange}
            onCommitPatch={handleCommitPatch}
            onGeneratePayslip={handleGeneratePayslip}
            generatingPayslipId={generatingPayslipId}
            selectedPayslipIds={selectedPayslipIds}
            onTogglePayslipSelect={handleTogglePayslipSelect}
            onToggleSelectAllPaid={handleToggleSelectAllPaid}
          />
          <p className="text-[11px] font-medium text-slate-500 px-1">
            Edits save automatically per row. Set every employee&apos;s <strong className="font-semibold text-slate-700">Status</strong> to <strong className="font-semibold text-emerald-700">✓ Verified</strong> to unlock Excel export.
          </p>
        </>
      )}

      {/* Payslip View-Only Preview & PDF Download Modal */}
      <PayslipPreviewModal
        open={payslipModal.open}
        payslips={payslipModal.payslips}
        downloading={downloadingPayslip}
        onDownload={() => handleDownloadPayslipPdf()}
        onClose={() => setPayslipModal({ open: false, payslips: [], employeeObjectIds: [] })}
      />

      {/* Edit Late-Mark Rules Modal */}
      {isRuleModalOpen && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md max-h-[90vh] overflow-y-auto animate-fade-up">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                  <Clock size={18} />
                </div>
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">
                    Edit Late-Mark Rules
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    {isPreviousMonth
                      ? `Applies to ${monthDisplayLabel} only (Super Admin / Company Admin)`
                      : 'Applies from current month onward (previous months keep previous rules)'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsRuleModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveLateRules} noValidate className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Allowed Late Marks per Month (Free)
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={ruleForm.allowedLateMarks}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, allowedLateMarks: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-50 focus:bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Subtracted from the employee&apos;s monthly total late marks; only remaining late marks are charged.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Flat Late-Mark Deduction (₹)
                </label>
                <input
                  type="number"
                  step="any"
                  value={ruleForm.lateFlatAmount}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, lateFlatAmount: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-50 focus:bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsRuleModalOpen(false)}
                  disabled={savingRules}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={savingRules}
                >
                  Save Rules
                </Button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Edit Leave Rules Modal */}
      {isLeaveRuleModalOpen && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md max-h-[90vh] overflow-y-auto animate-fade-up">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <CalendarOff size={18} />
                </div>
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">
                    Edit Leave &amp; Absent Rules
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    {isPreviousMonth
                      ? `Applies to ${monthDisplayLabel} only (Super Admin / Company Admin)`
                      : 'Applies from current month onward (previous months keep previous rules)'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsLeaveRuleModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveLeaveRules} noValidate className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Approved Leave Deduction (days pay per leave day)
                </label>
                <input
                  type="number"
                  step="any"
                  value={leaveRuleForm.approvedLeaveMultiplier}
                  onChange={(e) =>
                    setLeaveRuleForm((prev) => ({
                      ...prev,
                      approvedLeaveMultiplier: e.target.value,
                    }))
                  }
                  className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-50 focus:bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Default: 1 day pay deduction when leave is applied &amp; approved.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Absent Without Leave / Approval (days pay per absent)
                </label>
                <input
                  type="number"
                  step="any"
                  value={leaveRuleForm.uninformedAbsentMultiplier}
                  onChange={(e) =>
                    setLeaveRuleForm((prev) => ({
                      ...prev,
                      uninformedAbsentMultiplier: e.target.value,
                    }))
                  }
                  className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-50 focus:bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Default: 2 days pay deduction for 1 uninformed absent day.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Absent With Rejected Leave (days pay per absent)
                </label>
                <input
                  type="number"
                  step="any"
                  value={leaveRuleForm.rejectedLeaveAbsentMultiplier}
                  onChange={(e) =>
                    setLeaveRuleForm((prev) => ({
                      ...prev,
                      rejectedLeaveAbsentMultiplier: e.target.value,
                    }))
                  }
                  className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-50 focus:bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Default: 2.5 days pay deduction when leave was rejected &amp; employee is absent.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsLeaveRuleModalOpen(false)}
                  disabled={savingLeaveRules}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={savingLeaveRules}
                >
                  Save Rules
                </Button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
      {/* Edit Retention Rule Modal */}
      {isRetentionRuleModalOpen && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md max-h-[90vh] overflow-y-auto animate-fade-up">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <ShieldCheck size={18} />
                </div>
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">
                    Edit Retention Rule
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    {isPreviousMonth
                      ? `Applies to ${monthDisplayLabel} only (Super Admin / Company Admin)`
                      : 'Applies from current month onward (previous months keep previous rules)'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsRetentionRuleModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveRetentionRule} noValidate className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Retention Percentage (% of Basic Pay)
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  value={retentionRulePct}
                  onChange={(e) => setRetentionRulePct(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-50 focus:bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Applies to Training &amp; Probation employees when Working Days &gt; 0. Permanent employees have ₹0 retention.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsRetentionRuleModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={savingRetentionRule}
                >
                  Save Rule
                </Button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Small HR Admin Confirmation Box before editing a Locked Previous-Month Salary */}
      {lockConfirmTarget && createPortal(
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
          onClick={() => setLockConfirmTarget(null)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-sm p-5 animate-fade-up space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center shrink-0">
                <Lock size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-extrabold text-slate-900 leading-snug">
                  Confirm Edit Locked Salary
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Salary for <strong className="font-bold text-slate-900">{lockConfirmTarget.name}</strong>
                  {lockConfirmTarget.employeeId ? ` (${lockConfirmTarget.employeeId})` : ''} is{' '}
                  <strong className="font-bold text-emerald-700">Verified &amp; Locked</strong> for{' '}
                  <strong className="font-bold text-slate-800">{monthDisplayLabel}</strong>.
                </p>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Do you want to change <strong className="font-semibold text-slate-800">{lockConfirmTarget.fieldLabel || 'fields'}</strong>? Click <strong className="font-bold text-indigo-700">OK</strong> to unlock.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setLockConfirmTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleConfirmUnlockRow}
              >
                OK
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default PayrollPage;
