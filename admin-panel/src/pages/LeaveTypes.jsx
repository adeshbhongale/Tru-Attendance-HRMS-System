import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft, ChevronRight,
  Download,
  Edit2,
  FileText,
  Loader2,
  Plus,
  Save,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSelector } from 'react-redux';
import api from '../api/axios';

const SCOPE_TYPES = [
  { value: 'company', label: 'Company default' },
  { value: 'employee', label: 'Employee (Individual)' },
  { value: 'role', label: 'Role (roleCode)' },
  { value: 'level', label: 'Level' },
  { value: 'grade', label: 'Grade' },
  { value: 'department', label: 'Department' },
];

const DAYS_OF_WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const isCasualType = (lt) => {
  if (!lt) return false;
  const code = String(lt.code || '').trim().toUpperCase();
  const name = String(lt.name || '').trim().toLowerCase();
  return code === 'CL' || name === 'casual leave' || name === 'casual';
};

const resolveMaxAdvance = (lt, pol) => {
  if (pol && typeof pol.maxAdvanceDays === 'number') return pol.maxAdvanceDays;
  if (lt && typeof lt.maxAdvanceDays === 'number') return lt.maxAdvanceDays;
  return isCasualType(lt) ? 7 : 0;
};

const LeaveTypes = () => {
  const { user } = useSelector((state) => state.auth || {});
  const userRole = (user?.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const userRoleCode = (user?.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');
  const deptAdminType = (user?.departmentAdminType || user?.adminType || '').trim().toLowerCase();
  const canManageLeaveBenefits =
    userRole === 'superadmin' ||
    userRole === 'super_admin' ||
    userRoleCode === 'TCSA1' ||
    user?.scope === 'GLOBAL' ||
    userRole === 'company_admin' ||
    userRole === 'companyadmin' ||
    userRole === 'admin' ||
    userRoleCode === 'TCCA1' ||
    userRole === 'hr_admin' ||
    userRole === 'hr' ||
    userRoleCode === 'HR_ADMIN' ||
    userRoleCode === 'HR' ||
    userRoleCode === 'TCSF2A' ||
    deptAdminType === 'hr';

  const [leaveTypes, setLeaveTypes] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [meta, setMeta] = useState({ levels: [], grades: [], departments: [], roles: [], employees: [], leaveYearCycle: 'APRIL_MARCH', activeYearWindow: null, activeHalfWindow: null });
  const [savingCycle, setSavingCycle] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Type Modal State
  const [showModal, setShowModal] = useState(false);
  const [editingType, setEditingType] = useState(null);
  const [activeTab, setActiveTab] = useState('type'); // 'type' | 'policy'

  // Rule Sub-Modal State
  const [ruleModal, setRuleModal] = useState({ open: false, policy: null, rule: null });
  const [deleteConfirm, setDeleteConfirm] = useState({ show: false, id: null, type: 'type' });

  // Pagination & Search
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 8;
  const [searchQuery, setSearchQuery] = useState('');

  // Dropdown States
  const [limitTypeDropdownOpen, setLimitTypeDropdownOpen] = useState(false);
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false);
  const [periodDropdownOpen, setPeriodDropdownOpen] = useState(false);
  const [ruleScopeDropdownOpen, setRuleScopeDropdownOpen] = useState(false);
  const [targetDropdownOpen, setTargetDropdownOpen] = useState(false);

  const limitTypeDropdownRef = useRef(null);
  const statusDropdownRef = useRef(null);
  const periodDropdownRef = useRef(null);
  const ruleScopeDropdownRef = useRef(null);
  const targetDropdownRef = useRef(null);

  // Type Form State
  const [formData, setFormData] = useState({
    name: '',
    code: '',
    sequenceOrder: 1,
    hasLimit: true,
    limit: 12,
    limitType: 'Yearly',
    allowedDurations: ['Full Day', 'Half Day', 'Multiple Days'],
    allowedDays: [],
    isPaid: false,
    applicableForLeaveBenefits: false,
    maxAdvanceDays: 0,
    status: 'active'
  });

  // Policy Extra Options (Period Window, Carry Forward & Dynamic Policy Rules — available for ALL leave types)
  const [policyFormData, setPolicyFormData] = useState({
    periodType: 'YEARLY',
    carryForward: false,
    maxCarryForward: 0,
    sandwichRule: false,
    minServiceMonths: 0,
    halfYearCaps: { enabled: false, h1Max: 4, h2Max: 3 },
    cannotClubWith: [],
    maxAnnualUsage: '',
    encashmentMinYears: 0,
    isBirthdayLeave: false,
    allowSameDay: true,
    allowedDays: [],
    maxAdvanceDays: 0,
    sequenceOrder: 1
  });

  // Multi-select Rule Form State
  const [ruleForm, setRuleForm] = useState({
    scopeType: 'company',
    selectedTargets: [], // Array of { id, code, label }
    hasLimit: true,
    days: 12,
    allowedDays: [],
  });
  const [targetSearchQuery, setTargetSearchQuery] = useState('');

  const fetchAllData = async () => {
    try {
      setLoading(true);
      const [typesRes, policiesRes, metaRes] = await Promise.all([
        api.get('/leave-types'),
        api.get('/leave/admin/policies'),
        api.get('/leave/admin/policies/meta').catch(() => ({ data: { data: {} } }))
      ]);

      setLeaveTypes(typesRes.data.data || []);
      setPolicies(policiesRes.data.data || []);
      if (metaRes.data?.data) {
        setMeta(metaRes.data.data);
      }
    } catch (err) {
      toast.error('Failed to load leave types & policies');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAllData();
  }, []);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (limitTypeDropdownRef.current && !limitTypeDropdownRef.current.contains(e.target)) setLimitTypeDropdownOpen(false);
      if (statusDropdownRef.current && !statusDropdownRef.current.contains(e.target)) setStatusDropdownOpen(false);
      if (periodDropdownRef.current && !periodDropdownRef.current.contains(e.target)) setPeriodDropdownOpen(false);
      if (ruleScopeDropdownRef.current && !ruleScopeDropdownRef.current.contains(e.target)) setRuleScopeDropdownOpen(false);
      if (targetDropdownRef.current && !targetDropdownRef.current.contains(e.target)) setTargetDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const policyByType = (typeId) => policies.find((p) => p.leaveTypeRef === typeId);

  const toggleAllowedDay = (day) => {
    if (day === 'All') {
      setFormData(prev => ({ ...prev, allowedDays: [] }));
      setPolicyFormData(prev => ({ ...prev, allowedDays: [] }));
      return;
    }
    const current = (formData.allowedDays || []).filter(d => d && d !== 'All');
    const exists = current.includes(day);
    const updated = exists ? current.filter(d => d !== day) : [...current, day];
    const normalized = updated.length >= 7 ? [] : updated;
    setFormData(prev => ({ ...prev, allowedDays: normalized }));
    setPolicyFormData(prev => ({ ...prev, allowedDays: normalized }));
  };

  const handleOpenModal = (type = null) => {
    if (type) {
      setEditingType(type);
      const existingPol = policyByType(type._id);
      const effectiveAllowedDays = (existingPol?.allowedDays && existingPol.allowedDays.length > 0)
        ? existingPol.allowedDays.filter(d => d && d !== 'All')
        : (Array.isArray(type.allowedDays) ? type.allowedDays.filter(d => d && d !== 'All') : []);
      const effectiveMaxAdvance = resolveMaxAdvance(type, existingPol);
      const effectiveSeq = Number(type.sequenceOrder || existingPol?.sequenceOrder || 1);

      setFormData({
        name: type.name,
        code: type.code,
        sequenceOrder: effectiveSeq,
        hasLimit: type.hasLimit !== false,
        limit: type.hasLimit === false ? 0 : (type.limit ?? 12),
        limitType: type.limitType || 'Yearly',
        allowedDurations: type.allowedDurations && type.allowedDurations.length > 0 ? type.allowedDurations : ['Full Day', 'Half Day', 'Multiple Days'],
        allowedDays: effectiveAllowedDays,
        isPaid: Boolean(type.isPaid),
        applicableForLeaveBenefits: Boolean(type.applicableForLeaveBenefits),
        maxAdvanceDays: effectiveMaxAdvance,
        status: type.status || 'active'
      });

      const mapLimitTypeToPeriod = (ltVal) => {
        if (ltVal === 'Monthly') return 'MONTHLY';
        if (ltVal === 'Quarterly') return 'QUARTERLY';
        if (ltVal === 'Half-Quarter') return 'HALF_YEARLY';
        return 'YEARLY';
      };

      if (existingPol) {
        setPolicyFormData({
          periodType: existingPol.periodType || mapLimitTypeToPeriod(type.limitType),
          carryForward: !!existingPol.carryForward,
          maxCarryForward: existingPol.maxCarryForward || 0,
          sandwichRule: Boolean(existingPol.sandwichRule),
          minServiceMonths: Number(existingPol.minServiceMonths) || 0,
          halfYearCaps: {
            enabled: Boolean(existingPol.halfYearCaps?.enabled),
            h1Max: Number(existingPol.halfYearCaps?.h1Max) || 4,
            h2Max: Number(existingPol.halfYearCaps?.h2Max) || 3,
          },
          cannotClubWith: Array.isArray(existingPol.cannotClubWith) ? existingPol.cannotClubWith : [],
          maxAnnualUsage: existingPol.maxAnnualUsage > 0 ? existingPol.maxAnnualUsage : '',
          encashmentMinYears: Number(existingPol.encashmentMinYears) || 0,
          isBirthdayLeave: Boolean(existingPol.isBirthdayLeave),
          allowSameDay: existingPol.allowSameDay !== false,
          allowedDays: effectiveAllowedDays,
          maxAdvanceDays: effectiveMaxAdvance,
          sequenceOrder: effectiveSeq
        });
      } else {
        setPolicyFormData({
          periodType: mapLimitTypeToPeriod(type.limitType),
          carryForward: false,
          maxCarryForward: 0,
          sandwichRule: false,
          minServiceMonths: 0,
          halfYearCaps: { enabled: false, h1Max: 4, h2Max: 3 },
          cannotClubWith: [],
          maxAnnualUsage: '',
          encashmentMinYears: 0,
          isBirthdayLeave: false,
          allowSameDay: true,
          allowedDays: effectiveAllowedDays,
          maxAdvanceDays: effectiveMaxAdvance,
          sequenceOrder: effectiveSeq
        });
      }
      setActiveTab('type');
    } else {
      setEditingType(null);
      const nextSeq = (leaveTypes?.length || 0) + 1;
      setFormData({
        name: '',
        code: '',
        sequenceOrder: nextSeq,
        hasLimit: true,
        limit: 12,
        limitType: 'Yearly',
        allowedDurations: ['Full Day', 'Half Day', 'Multiple Days'],
        allowedDays: [],
        isPaid: false,
        applicableForLeaveBenefits: false,
        maxAdvanceDays: 0,
        status: 'active'
      });
      setPolicyFormData({
        periodType: 'YEARLY',
        carryForward: false,
        maxCarryForward: 0,
        sandwichRule: false,
        minServiceMonths: 0,
        halfYearCaps: { enabled: false, h1Max: 4, h2Max: 3 },
        cannotClubWith: [],
        maxAnnualUsage: '',
        encashmentMinYears: 0,
        isBirthdayLeave: false,
        allowSameDay: true,
        allowedDays: [],
        maxAdvanceDays: 0,
        sequenceOrder: nextSeq
      });
      setActiveTab('type');
    }
    setShowModal(true);
  };

  const handleSequenceChange = async (lt, newOrder) => {
    const seq = Math.max(1, Number(newOrder) || 1);
    try {
      setSaving(true);
      await api.put(`/leave-types/${lt._id}`, { sequenceOrder: seq });
      toast.success(`${lt.name} set to #${seq}${seq === 1 ? ' (Default in Mobile Leave Form)' : ''}`);
      await fetchAllData();
    } catch (err) {
      toast.error('Failed to update leave sequence');
    } finally {
      setSaving(false);
    }
  };

  const handlePayTypeChange = async (lt, nextVal) => {
    const nextIsPaid = nextVal === 'paid';
    setLeaveTypes(prev =>
      prev.map(item => (item._id === lt._id ? { ...item, isPaid: nextIsPaid } : item))
    );
    try {
      await api.put(`/leave-types/${lt._id}`, { isPaid: nextIsPaid });
      toast.success(`${lt.name} marked as ${nextIsPaid ? 'Paid' : 'Unpaid'}`);
    } catch (err) {
      setLeaveTypes(prev =>
        prev.map(item => (item._id === lt._id ? { ...item, isPaid: !nextIsPaid } : item))
      );
      toast.error('Failed to update leave pay type');
    }
  };

  const handleLeaveBenefitsToggle = async (lt) => {
    if (!canManageLeaveBenefits) return;
    const nextVal = !lt.applicableForLeaveBenefits;
    setLeaveTypes(prev =>
      prev.map(item => (item._id === lt._id ? { ...item, applicableForLeaveBenefits: nextVal } : item))
    );
    try {
      await api.put(`/leave-types/${lt._id}`, { applicableForLeaveBenefits: nextVal });
      toast.success(`${lt.name} ${nextVal ? 'marked applicable' : 'removed'} for Leave Benefits`);
    } catch (err) {
      setLeaveTypes(prev =>
        prev.map(item => (item._id === lt._id ? { ...item, applicableForLeaveBenefits: !nextVal } : item))
      );
      toast.error(err.response?.data?.message || 'Failed to update leave benefits setting');
    }
  };

  const handleSaveTypeAndPolicy = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      let savedType = null;
      let createdPolicy = null;

      const cleanAllowedDays = (formData.allowedDays || []).filter(d => d && d !== 'All');
      const cleanMaxAdvanceDays = Math.max(0, Number(formData.maxAdvanceDays ?? policyFormData.maxAdvanceDays) || 0);
      const seqNum = Math.max(1, Number(formData.sequenceOrder) || 1);
      const payload = {
        ...formData,
        sequenceOrder: seqNum,
        allowedDays: cleanAllowedDays,
        maxAdvanceDays: cleanMaxAdvanceDays,
        limit: formData.hasLimit ? Number(formData.limit) : 0,
        periodType: policyFormData.periodType,
        carryForward: policyFormData.carryForward,
        maxCarryForward: Number(policyFormData.maxCarryForward) || 0
      };
      if (canManageLeaveBenefits) {
        payload.applicableForLeaveBenefits = Boolean(formData.applicableForLeaveBenefits);
      } else {
        delete payload.applicableForLeaveBenefits;
      }

      if (editingType) {
        const res = await api.put(`/leave-types/${editingType._id}`, payload);
        savedType = res.data.data;
        createdPolicy = res.data.policy;
        toast.success('Leave type updated');
      } else {
        const res = await api.post('/leave-types', payload);
        savedType = res.data.data;
        createdPolicy = res.data.policy;
        toast.success('Leave type created!');
      }

      // Sync policy settings including Carry Forward, Dynamic Policy Rules, Allowed Days, Advance Limit & Sequence
      if (savedType) {
        const policyPayload = {
          periodType: policyFormData.periodType,
          carryForward: policyFormData.carryForward,
          maxCarryForward: Number(policyFormData.maxCarryForward) || 0,
          sandwichRule: Boolean(policyFormData.sandwichRule),
          minServiceMonths: Math.max(0, Number(policyFormData.minServiceMonths) || 0),
          halfYearCaps: {
            enabled: Boolean(policyFormData.halfYearCaps?.enabled),
            h1Max: Math.max(0, Number(policyFormData.halfYearCaps?.h1Max) || 0),
            h2Max: Math.max(0, Number(policyFormData.halfYearCaps?.h2Max) || 0),
          },
          cannotClubWith: Array.isArray(policyFormData.cannotClubWith) ? policyFormData.cannotClubWith : [],
          maxAnnualUsage: policyFormData.maxAnnualUsage === '' ? null : Number(policyFormData.maxAnnualUsage),
          encashmentMinYears: Math.max(0, Number(policyFormData.encashmentMinYears) || 0),
          isBirthdayLeave: Boolean(policyFormData.isBirthdayLeave),
          allowSameDay: policyFormData.allowSameDay !== false,
          allowedDays: cleanAllowedDays,
          maxAdvanceDays: cleanMaxAdvanceDays,
          sequenceOrder: seqNum,
          name: `${savedType.name} Policy`
        };
        let existingPol = createdPolicy || policyByType(savedType._id);
        if (existingPol) {
          await api.put(`/leave/admin/policies/${existingPol._id}`, policyPayload);
        } else {
          try {
            await api.post('/leave/admin/policies', {
              leaveTypeRef: savedType._id,
              ...policyPayload,
            });
          } catch (_) {
            // Already handled by auto-creation
          }
        }
      }

      await fetchAllData();

      if (!editingType && savedType) {
        setEditingType(savedType);
        setActiveTab('policy');
      } else {
        setShowModal(false);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save leave type');
    } finally {
      setSaving(false);
    }
  };

  // Direct save handler for Tab 2 Policy Carry Forward & Allowed Days settings
  const handleSavePolicySettingsOnly = async () => {
    if (!editingType) return;
    const existingPol = policyByType(editingType._id);
    if (!existingPol) return;
    try {
      setSaving(true);
      const cleanAllowedDays = (policyFormData.allowedDays || []).filter(d => d && d !== 'All');
      const cleanMaxAdvanceDays = Math.max(0, Number(policyFormData.maxAdvanceDays ?? formData.maxAdvanceDays) || 0);
      const seqNum = Math.max(1, Number(policyFormData.sequenceOrder || formData.sequenceOrder) || 1);
      await Promise.all([
        api.put(`/leave/admin/policies/${existingPol._id}`, {
          periodType: policyFormData.periodType,
          carryForward: policyFormData.carryForward,
          maxCarryForward: Number(policyFormData.maxCarryForward) || 0,
          sandwichRule: Boolean(policyFormData.sandwichRule),
          minServiceMonths: Math.max(0, Number(policyFormData.minServiceMonths) || 0),
          halfYearCaps: {
            enabled: Boolean(policyFormData.halfYearCaps?.enabled),
            h1Max: Math.max(0, Number(policyFormData.halfYearCaps?.h1Max) || 0),
            h2Max: Math.max(0, Number(policyFormData.halfYearCaps?.h2Max) || 0),
          },
          cannotClubWith: Array.isArray(policyFormData.cannotClubWith) ? policyFormData.cannotClubWith : [],
          maxAnnualUsage: policyFormData.maxAnnualUsage === '' ? null : Number(policyFormData.maxAnnualUsage),
          encashmentMinYears: Math.max(0, Number(policyFormData.encashmentMinYears) || 0),
          isBirthdayLeave: Boolean(policyFormData.isBirthdayLeave),
          allowSameDay: policyFormData.allowSameDay !== false,
          allowedDays: cleanAllowedDays,
          maxAdvanceDays: cleanMaxAdvanceDays,
          sequenceOrder: seqNum,
        }),
        api.put(`/leave-types/${editingType._id}`, {
          limitType: policyFormData.periodType === 'MONTHLY' ? 'Monthly' : policyFormData.periodType === 'QUARTERLY' ? 'Quarterly' : policyFormData.periodType === 'HALF_YEARLY' ? 'Half-Quarter' : 'Yearly',
          periodType: policyFormData.periodType,
          allowedDays: cleanAllowedDays,
          maxAdvanceDays: cleanMaxAdvanceDays,
          sequenceOrder: seqNum,
        }),
      ]);
      toast.success('Policy settings updated!');
      await fetchAllData();
    } catch (err) {
      toast.error('Failed to update policy settings');
    } finally {
      setSaving(false);
    }
  };

  // Rule Management Handlers
  const handleOpenRuleModal = (policy, rule = null) => {
    if (!policy) {
      toast.error('Please save leave type details first to configure scope rules');
      return;
    }
    setRuleModal({ open: true, policy, rule });
    setTargetSearchQuery('');

    if (rule) {
      let targetLabel = rule.scopeCode || rule.scopeRef || 'Rule Target';
      if (rule.scopeType === 'level' && meta.levels) {
        const lvl = meta.levels.find(l => (l._id && rule.scopeRef && l._id.toString() === rule.scopeRef.toString()) || l.name === rule.scopeCode || String(l.levelNumber) === String(rule.scopeCode));
        if (lvl) {
          targetLabel = lvl.levelNumber ? `Level ${lvl.levelNumber} (${lvl.name})` : (lvl.name || rule.scopeCode);
        } else if (rule.scopeCode) {
          targetLabel = rule.scopeCode;
        }
      } else if (rule.scopeType === 'grade' && meta.grades) {
        const grd = meta.grades.find(g => (g._id && rule.scopeRef && g._id.toString() === rule.scopeRef.toString()) || g.code === rule.scopeCode);
        if (grd) {
          targetLabel = `Grade ${(grd.code || grd.name || '').toUpperCase()}`;
        } else if (rule.scopeCode) {
          targetLabel = `Grade ${rule.scopeCode}`;
        }
      } else if (rule.scopeType === 'employee' && meta.employees) {
        const emp = meta.employees.find(e => e._id === rule.scopeRef);
        if (emp) targetLabel = `${emp.name} (${emp.email || ''})`;
      }

      setRuleForm({
        scopeType: rule.scopeType,
        selectedTargets: [{ id: rule.scopeRef || null, code: rule.scopeCode || null, label: targetLabel }],
        hasLimit: rule.hasLimit !== false,
        days: rule.hasLimit === false ? 0 : (rule.days ?? 12),
        allowedDays: Array.isArray(rule.allowedDays) && rule.allowedDays.length > 0
          ? rule.allowedDays.filter(d => d && d !== 'All')
          : (policyFormData.allowedDays || []),
      });
    } else {
      setRuleForm({
        scopeType: 'company',
        selectedTargets: [],
        hasLimit: formData.hasLimit !== false,
        days: formData.hasLimit === false ? 0 : (formData.limit || 12),
        allowedDays: policyFormData.allowedDays || [],
      });
    }
  };

  // Target list generator based on selected scope type
  const availableTargetOptions = useMemo(() => {
    if (ruleForm.scopeType === 'company') return [];

    const EXCLUDED_ADMIN_ROLES = [
      'SUPER_ADMIN', 'SUPERADMIN', 'TCSA1',
      'COMPANY_ADMIN', 'COMPANYADMIN', 'TCCA1', 'ADMIN',
      'HR', 'HR_ADMIN',
      'STORE', 'STORE_ADMIN', 'STORE_MANAGER',
      'ACCOUNTS', 'ACCOUNTS_ADMIN', 'ACCOUNT_ADMIN', 'FINANCE',
      'MANAGEMENT', 'DEPARTMENT_ADMIN'
    ];

    if (ruleForm.scopeType === 'employee') {
      return (meta.employees || [])
        .filter(e => {
          const uRole = (e.role || '').toUpperCase();
          const uRoleCode = (e.roleCode || '').toUpperCase();
          return !EXCLUDED_ADMIN_ROLES.includes(uRole) && !EXCLUDED_ADMIN_ROLES.includes(uRoleCode);
        })
        .map(e => ({
          id: e._id,
          code: null,
          label: `${e.name} (${e.email || e.phone || 'Emp'})`
        }));
    }

    if (ruleForm.scopeType === 'role') {
      const defaultRoles = ['EMPLOYEE', 'DEVELOPER', 'TRAINEE', 'TEAM_LEAD', 'MANAGER', 'STAFF', 'WORKER'];
      const rawRoles = meta.roles && meta.roles.length > 0 ? meta.roles : defaultRoles;
      return rawRoles
        .map(r => {
          const code = (typeof r === 'string' ? r : (r.code || r.name || '')).toUpperCase();
          return { id: typeof r === 'object' ? r._id : null, code, label: code };
        })
        .filter(opt => opt.code && !EXCLUDED_ADMIN_ROLES.includes(opt.code));
    }

    if (ruleForm.scopeType === 'level') {
      const ADMIN_LEVEL_KEYWORDS = ['BOD', 'BOARD', 'DIRECTOR', 'EXECUTIVE', 'SUPER ADMIN', 'COMPANY ADMIN', 'ADMIN', 'HR', 'OWNER', 'CHAIRMAN', 'CEO'];
      return (meta.levels || [])
        .filter(l => {
          const nameUpper = (l.name || '').toUpperCase();
          const codeUpper = String(l.levelNumber || '').toUpperCase();
          return !ADMIN_LEVEL_KEYWORDS.some(kw => nameUpper.includes(kw) || codeUpper.includes(kw));
        })
        .map(l => ({
          id: l._id,
          code: String(l.levelNumber || l.name || ''),
          label: l.levelNumber ? `Level ${l.levelNumber} (${l.name})` : l.name
        }));
    }

    if (ruleForm.scopeType === 'grade') {
      const ADMIN_GRADE_KEYWORDS = ['SUPER', 'ADMIN', 'BOD', 'EXEC', 'HR', 'DIRECTOR'];
      return (meta.grades || [])
        .filter(g => {
          const nameUpper = (g.name || '').toUpperCase();
          const codeUpper = (g.code || '').toUpperCase();
          return !ADMIN_GRADE_KEYWORDS.some(kw => nameUpper.includes(kw) || codeUpper.includes(kw));
        })
        .map(g => ({
          id: g._id,
          code: (g.code || g.name || '').toUpperCase(),
          label: `Grade ${(g.code || g.name || '').toUpperCase()}`
        }));
    }

    if (ruleForm.scopeType === 'department') {
      return (meta.departments || []).map(d => ({
        id: null,
        code: (d.code || d.name).toUpperCase(),
        label: `${d.name} (${(d.code || d.name).toUpperCase()})`
      }));
    }

    return [];
  }, [ruleForm.scopeType, meta]);

  const filteredTargetOptions = useMemo(() => {
    if (!targetSearchQuery.trim()) return availableTargetOptions;
    return availableTargetOptions.filter(opt =>
      opt.label.toLowerCase().includes(targetSearchQuery.toLowerCase())
    );
  }, [availableTargetOptions, targetSearchQuery]);

  const toggleTargetSelection = (target) => {
    const key = target.id || target.code;
    setRuleForm(prev => {
      const exists = prev.selectedTargets.some(t => (t.id || t.code) === key);
      if (exists) {
        return { ...prev, selectedTargets: prev.selectedTargets.filter(t => (t.id || t.code) !== key) };
      } else {
        return { ...prev, selectedTargets: [...prev.selectedTargets, target] };
      }
    });
  };

  const handleSelectAllTargets = () => {
    setRuleForm(prev => ({ ...prev, selectedTargets: [...availableTargetOptions] }));
  };

  const handleClearAllTargets = () => {
    setRuleForm(prev => ({ ...prev, selectedTargets: [] }));
  };

  const handleSaveRule = async (e) => {
    e.preventDefault();
    if (!ruleModal.policy) return;
    try {
      setSaving(true);

      const isRuleLimited = ruleForm.hasLimit !== false;
      const ruleDays = isRuleLimited ? Number(ruleForm.days || 0) : 0;
      const ruleAllowedDays = (ruleForm.allowedDays || []).filter(d => d && d !== 'All');

      if (ruleForm.scopeType === 'company') {
        const payload = {
          scopeType: 'company',
          scopeCode: '_default',
          hasLimit: isRuleLimited,
          days: ruleDays,
          allowedDays: ruleAllowedDays,
        };
        if (ruleModal.rule) {
          await api.put(`/leave/admin/policies/${ruleModal.policy._id}/rules/${ruleModal.rule._id}`, payload);
        } else {
          await api.post(`/leave/admin/policies/${ruleModal.policy._id}/rules`, payload);
        }
        setFormData(prev => ({ ...prev, allowedDays: ruleAllowedDays }));
        setPolicyFormData(prev => ({ ...prev, allowedDays: ruleAllowedDays }));
        toast.success('Company default rule updated');
      } else {
        if (!ruleForm.selectedTargets || ruleForm.selectedTargets.length === 0) {
          toast.error('Please select at least one target option');
          setSaving(false);
          return;
        }

        let count = 0;
        const existingRules = ruleModal.policy.rules || [];

        for (let i = 0; i < ruleForm.selectedTargets.length; i++) {
          const target = ruleForm.selectedTargets[i];
          const payload = {
            scopeType: ruleForm.scopeType,
            scopeRef: target.id || undefined,
            scopeCode: target.code || undefined,
            hasLimit: isRuleLimited,
            days: ruleDays,
            allowedDays: ruleAllowedDays,
          };

          if (i === 0 && ruleModal.rule) {
            // Update the primary rule being edited
            await api.put(`/leave/admin/policies/${ruleModal.policy._id}/rules/${ruleModal.rule._id}`, payload);
            count++;
          } else {
            // Check if a rule for this target scope already exists
            const matchRule = existingRules.find(r =>
              r.scopeType === ruleForm.scopeType &&
              ((r.scopeRef && target.id && r.scopeRef.toString() === target.id.toString()) ||
                (r.scopeCode && target.code && r.scopeCode.toUpperCase() === target.code.toUpperCase()))
            );

            if (matchRule) {
              await api.put(`/leave/admin/policies/${ruleModal.policy._id}/rules/${matchRule._id}`, payload);
              count++;
            } else {
              try {
                await api.post(`/leave/admin/policies/${ruleModal.policy._id}/rules`, payload);
                count++;
              } catch (err) {
                console.error('Save target rule error:', err);
              }
            }
          }
        }
        toast.success(`Applied entitlement rule to ${count} target(s)`);
      }

      setRuleModal({ open: false, policy: null, rule: null });
      await fetchAllData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save rule');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRule = async (policyId, ruleId) => {
    try {
      setSaving(true);
      await api.delete(`/leave/admin/policies/${policyId}/rules/${ruleId}`);
      toast.success('Scope rule deleted');
      await fetchAllData();
    } catch (err) {
      toast.error('Failed to delete rule');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!deleteConfirm.id) return;
    try {
      setSaving(true);
      await api.delete(`/leave-types/${deleteConfirm.id}`);
      toast.success('Leave type deleted');
      await fetchAllData();
      setDeleteConfirm({ show: false, id: null, type: 'type' });
    } catch (err) {
      toast.error('Failed to delete');
    } finally {
      setSaving(false);
    }
  };

  const filteredLeaveTypes = useMemo(() => {
    return [...leaveTypes]
      .sort((a, b) => (a.sequenceOrder || 999) - (b.sequenceOrder || 999))
      .filter(lt =>
        (lt.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (lt.code || '').toLowerCase().includes(searchQuery.toLowerCase())
      );
  }, [leaveTypes, searchQuery]);

  const totalPages = Math.ceil(filteredLeaveTypes.length / itemsPerPage);
  const paginatedData = filteredLeaveTypes.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const exportToCSV = () => {
    const headers = ['Name', 'Code', 'Pay Type', 'Leave Benefits', 'Limit', 'Period Type', 'Carry Forward', 'Max Carry Forward', 'Rules Count', 'Status'];
    const data = filteredLeaveTypes.map(lt => {
      const pol = policyByType(lt._id);
      return [
        lt.name,
        lt.code,
        lt.isPaid ? 'Paid' : 'Unpaid',
        lt.applicableForLeaveBenefits ? 'Applicable' : 'Standard',
        lt.hasLimit === false ? 'No Limit' : lt.limit,
        pol?.periodType || lt.limitType,
        pol?.carryForward ? 'Yes' : 'No',
        pol?.maxCarryForward || 0,
        pol?.rules?.length || 0,
        lt.status
      ];
    });
    const csvContent = [headers, ...data].map(e => e.join(",")).join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", "leave_types_and_policies.csv");
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-96">
        <Loader2 className="animate-spin text-indigo-600" size={40} />
      </div>
    );
  }

  return (
    <>
      <div className="space-y-6 md:space-y-8 animate-fade-up">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <h2 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight m-0">Leave Types & Policies</h2>
            <p className="text-slate-600 font-bold text-[13px] mt-2">Manage leave types, entitlement periods, carry forward rules, and target scope rules</p>
          </div>
          <div className="flex items-center gap-3 w-full md:w-auto">
            <button
              onClick={exportToCSV}
              className="flex items-center justify-center gap-2 bg-white text-slate-600 border border-slate-200 px-4 py-3 rounded-2xl font-bold text-sm hover:bg-slate-50 transition-all active:scale-95 shadow-sm"
            >
              <Download size={18} />
              Export CSV
            </button>
            <button
              className="flex flex-1 md:flex-none items-center justify-center gap-2 bg-indigo-600 text-white px-6 py-3 rounded-2xl font-bold text-sm shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all active:scale-95"
              onClick={() => handleOpenModal()}
            >
              <Plus size={18} />
              Add Leave Type
            </button>
          </div>
        </div>

        {/* Company Leave Year Cycle Indicator & Switcher */}
        {(() => {
          const isAprilMarch = (meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC';
          const handleSwitchCycle = async (nextCycle) => {
            if (savingCycle || (meta.leaveYearCycle || 'APRIL_MARCH') === nextCycle) return;
            try {
              setSavingCycle(true);
              const res = await api.put('/leave/admin/year-cycle', { leaveYearCycle: nextCycle });
              const d = res.data?.data || {};
              setMeta((prev) => ({
                ...prev,
                leaveYearCycle: d.leaveYearCycle || nextCycle,
                activeYearWindow: d.activeYearWindow || prev.activeYearWindow,
                activeHalfWindow: d.activeHalfWindow || prev.activeHalfWindow,
              }));
              toast.success(
                nextCycle === 'APRIL_MARCH'
                  ? 'Company Leave Year set to April – March (Fiscal Year)'
                  : 'Company Leave Year set to January – December (Calendar Year)'
              );
            } catch (err) {
              toast.error(err.response?.data?.message || 'Failed to update leave year cycle');
            } finally {
              setSavingCycle(false);
            }
          };
          return (
            <div className="bg-white rounded-3xl border border-indigo-100 shadow-sm px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-extrabold tracking-widest text-indigo-600">Company Leave Year</span>
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${isAprilMarch ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                    {isAprilMarch ? 'April – March (Fiscal Year)' : 'January – December (Calendar Year)'}
                  </span>
                </div>
                <p className="text-xs font-bold text-slate-500 mt-1 m-0">
                  Active Year: <span className="text-slate-800">{meta.activeYearWindow?.label || (isAprilMarch ? 'Apr – Mar' : 'Jan – Dec')}</span>
                  {' · '}
                  Active Half-Quarter: <span className="text-slate-800">{meta.activeHalfWindow?.label || (isAprilMarch ? 'Apr–Sep / Oct–Mar' : 'Jan–Jun / Jul–Dec')}</span>
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={savingCycle}
                  onClick={() => handleSwitchCycle('APRIL_MARCH')}
                  className={`px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all ${isAprilMarch ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'}`}
                >
                  April – March
                </button>
                <button
                  type="button"
                  disabled={savingCycle}
                  onClick={() => handleSwitchCycle('JAN_DEC')}
                  className={`px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all ${!isAprilMarch ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'}`}
                >
                  Jan – Dec
                </button>
              </div>
            </div>
          );
        })()}

        <div className="bg-white rounded-[2.5rem] border border-slate-100 shadow-xl overflow-hidden">
          <div className="p-6 border-b border-slate-50">
            <div className="relative max-w-md">
              <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Search leave types or codes..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-slate-50 border border-slate-100 pl-12 pr-4 py-3 rounded-2xl text-sm font-bold text-slate-700 outline-none focus:bg-white focus:border-indigo-100 transition-all shadow-sm"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse border border-slate-200">
              <thead>
                <tr className="bg-slate-50/30">
                  <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200 text-center">SEQUENCE (MOBILE)</th>
                  <th className="px-6 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200 text-center">LEAVE NAME & CODE</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">STANDARD LIMIT</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">PAY TYPE</th>
                  <th className="px-4 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">LEAVE BENEFITS</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">PERIOD TYPE</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">CARRY FORWARD</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">POLICY RULES</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">STATUS</th>
                  <th className="px-6 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200 text-center">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {paginatedData.map((lt, idx) => {
                  const pol = policyByType(lt._id);
                  const rulesCount = pol?.rules?.length || 0;
                  const seqNum = Number(lt.sequenceOrder || pol?.sequenceOrder || idx + 1);
                  const maxSeq = Math.max(leaveTypes.length, seqNum);
                  return (
                    <tr key={lt._id} className="hover:bg-slate-50/50 transition-colors group">
                      <td className="px-4 py-5 text-center border border-slate-200">
                        <div className="flex flex-col items-center gap-1">
                          <select
                            value={seqNum}
                            disabled={saving}
                            onChange={(e) => handleSequenceChange(lt, e.target.value)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border outline-none cursor-pointer transition-all ${seqNum === 1 ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300'}`}
                            title="Mobile App Sequence (1 = Default Selected in Apply Leave Form)"
                          >
                            {Array.from({ length: maxSeq }, (_, i) => i + 1).map((n) => (
                              <option key={n} value={n} className="bg-white text-slate-800 font-bold">
                                #{n}
                              </option>
                            ))}
                          </select>
                          {seqNum === 1 && (
                            <span className="px-2 py-0.5 rounded-full text-[9px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Default in App
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-5 border border-slate-200">
                        <div className="flex items-center justify-center gap-4">
                          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                            <FileText size={20} />
                          </div>
                          <div className="text-left">
                            <p className="text-sm font-bold text-slate-900">{lt.name}</p>
                            <p className="text-xs font-bold text-indigo-600 tracking-wider">{lt.code}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-bold border ${lt.hasLimit === false ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-700 border-slate-200'}`}>
                          {lt.hasLimit === false ? 'No Limit' : `${lt.limit} Days`}
                        </span>
                      </td>
                      <td className="px-4 py-5 text-center border border-slate-200">
                        <select
                          value={lt.isPaid ? 'paid' : 'unpaid'}
                          disabled={saving}
                          aria-label={`Pay type for ${lt.name}`}
                          onChange={(e) => handlePayTypeChange(lt, e.target.value)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border outline-none cursor-pointer transition-all ${
                            lt.isPaid
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:border-emerald-300'
                              : 'bg-amber-50 text-amber-800 border-amber-200 hover:border-amber-300'
                          }`}
                        >
                          <option value="paid" className="bg-white text-slate-800 font-bold">Paid</option>
                          <option value="unpaid" className="bg-white text-slate-800 font-bold">Unpaid</option>
                        </select>
                      </td>
                      <td className="px-4 py-5 text-center border border-slate-200">
                        {canManageLeaveBenefits ? (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={Boolean(lt.applicableForLeaveBenefits)}
                            aria-label={`Leave benefits applicability for ${lt.name}`}
                            disabled={saving}
                            onClick={() => handleLeaveBenefitsToggle(lt)}
                            title={
                              lt.applicableForLeaveBenefits
                                ? 'Applicable for Leave Benefits (shown when employee Leave Benefits toggle is ON)'
                                : 'Not restricted to Leave Benefits (standard leave type)'
                            }
                            className={`inline-flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer disabled:opacity-60 ${
                              lt.applicableForLeaveBenefits
                                ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:border-indigo-300'
                                : 'bg-slate-50 text-slate-500 border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <span>{lt.applicableForLeaveBenefits ? 'ON' : 'OFF'}</span>
                            <span
                              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                                lt.applicableForLeaveBenefits ? 'bg-indigo-600' : 'bg-slate-300'
                              }`}
                            >
                              <span
                                className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                                  lt.applicableForLeaveBenefits ? 'translate-x-3.5' : 'translate-x-0.5'
                                }`}
                              />
                            </span>
                          </button>
                        ) : (
                          <span
                            title="Only Company Admin, Super Admin, or HR Admin can change Leave Benefits applicability"
                            className={`px-2.5 py-1 rounded-full text-[10px] font-bold border ${
                              lt.applicableForLeaveBenefits
                                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                : 'bg-slate-50 text-slate-400 border-slate-200'
                            }`}
                          >
                            {lt.applicableForLeaveBenefits ? 'Applicable' : 'Standard'}
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        {(() => {
                          const pt = pol?.periodType || (lt.limitType === 'Monthly' ? 'MONTHLY' : lt.limitType === 'Quarterly' ? 'QUARTERLY' : lt.limitType === 'Half-Quarter' ? 'HALF_YEARLY' : 'YEARLY');
                          const isAM = (meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC';
                          const label = pt === 'HALF_YEARLY'
                            ? (isAM ? 'HALF-QUARTER (Apr–Sep / Oct–Mar)' : 'HALF-QUARTER (Jan–Jun / Jul–Dec)')
                            : pt === 'FISCAL_YEAR'
                              ? 'FISCAL YEAR (Apr–Mar)'
                              : pt === 'YEARLY'
                                ? (isAM ? 'YEARLY (Apr–Mar)' : 'YEARLY (Jan–Dec)')
                                : pt === 'QUARTERLY'
                                  ? (isAM ? 'QUARTERLY (Apr–Mar)' : 'QUARTERLY (Jan–Dec)')
                                  : pt;
                          return (
                            <div className="flex flex-col items-center gap-1">
                              <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold tracking-wider ${pt === 'MONTHLY' ? 'bg-indigo-50 text-indigo-600' : pt === 'HALF_YEARLY' ? 'bg-emerald-50 text-emerald-700' : pt === 'QUARTERLY' ? 'bg-violet-50 text-violet-600' : 'bg-amber-50 text-amber-700'}`}>
                                {label}
                              </span>
                              {pol?.halfYearCaps?.enabled && (
                                <span className="text-[10px] font-bold text-slate-500">
                                  H1: {pol.halfYearCaps.h1Max} · H2: {pol.halfYearCaps.h2Max}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold border ${pol?.carryForward ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200'}`}>
                          {pol?.carryForward ? `Max ${pol.maxCarryForward || 0} Days` : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <div className="flex flex-col items-center gap-1">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold border ${rulesCount > 0 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-500 border-slate-200'}`}>
                            {rulesCount > 0 ? `${rulesCount} Custom Rule${rulesCount > 1 ? 's' : ''}` : 'Default Company Rule'}
                          </span>
                          {(() => {
                            const ad = (pol?.allowedDays?.length ? pol.allowedDays : lt.allowedDays) || [];
                            const validAd = ad.filter(d => d && d !== 'All');
                            const maxAdv = resolveMaxAdvance(lt, pol);
                            return (
                              <>
                                {validAd.length > 0 && validAd.length < 7 && (
                                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-600 border border-indigo-200">
                                    Only: {validAd.join(', ')}
                                  </span>
                                )}
                                {maxAdv > 0 && (
                                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                    Max {maxAdv}d Advance
                                  </span>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <span className={`px-3 py-1 rounded-full text-[10px] font-bold tracking-wider border ${lt.status === 'active'
                          ? 'bg-indigo-50 text-indigo-600 border-indigo-100'
                          : 'bg-rose-50 text-rose-600 border-rose-100'
                          }`}>
                          {(lt.status || 'active').toUpperCase()}
                        </span>
                      </td>
                      <td className="px-6 py-5 border border-slate-200">
                        <div className="flex justify-center gap-2">
                          <button
                            onClick={() => handleOpenModal(lt)}
                            title="Edit Type & Policy Rules"
                            className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-600 hover:bg-indigo-600 hover:text-white transition-all text-xs font-bold shadow-sm"
                          >
                            <Edit2 size={13} />
                            <span>Edit & Rules</span>
                          </button>
                          <button
                            onClick={() => setDeleteConfirm({ show: true, id: lt._id, type: 'type' })}
                            className="p-2 rounded-xl bg-slate-50 text-slate-400 hover:bg-rose-600 hover:text-white transition-all shadow-sm"
                            title="Delete Leave Type"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredLeaveTypes.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-6 py-12 text-center text-slate-400 font-bold text-sm">
                      No leave types configured yet. Click "Add Leave Type" to get started.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="p-6 border-t border-slate-50 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-400">
                Page {currentPage} of {totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="p-2 rounded-xl border border-slate-200 text-slate-600 disabled:opacity-30 disabled:cursor-not-allowed hover:bg-slate-50"
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="p-2 rounded-xl border border-slate-200 text-slate-600 disabled:opacity-30 disabled:cursor-not-allowed hover:bg-slate-50"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Unified Type & Policy Modal */}
      <AnimatePresence>
        {showModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-[2.5rem] p-6 md:p-8 max-w-2xl w-full shadow-2xl space-y-6 max-h-[90vh] overflow-y-auto no-scrollbar"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                <div>
                  <h3 className="text-xl font-bold text-slate-900 m-0">
                    {editingType ? `Configure ${editingType.name}` : 'Add New Leave Type'}
                  </h3>
                  <p className="text-xs font-bold text-slate-500 mt-1">Set up leave properties and target scope policy rules</p>
                </div>
                <button
                  onClick={() => setShowModal(false)}
                  className="w-9 h-9 rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center transition-all"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Navigation Tabs */}
              <div className="flex bg-slate-100 p-1.5 rounded-2xl gap-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('type')}
                  className={`flex-1 py-2.5 rounded-xl font-bold text-xs transition-all ${activeTab === 'type' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                >
                  1. Leave Type Settings
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('policy')}
                  className={`flex-1 py-2.5 rounded-xl font-bold text-xs transition-all ${activeTab === 'policy' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                >
                  2. Policy & Scope Rules {editingType && policyByType(editingType._id)?.rules?.length ? `(${policyByType(editingType._id).rules.length})` : ''}
                </button>
              </div>

              {activeTab === 'type' ? (
                <form onSubmit={handleSaveTypeAndPolicy} className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="space-y-1 text-left">
                      <label className="text-[10px] font-bold text-slate-400 tracking-wider">Leave Name *</label>
                      <input
                        type="text"
                        required
                        placeholder="e.g. Casual Leave"
                        value={formData.name}
                        onChange={(e) => {
                          const nextName = e.target.value;
                          const nextAdvance = !editingType && formData.maxAdvanceDays === 0 && isCasualType({ name: nextName, code: formData.code }) ? 7 : formData.maxAdvanceDays;
                          setFormData({ ...formData, name: nextName, maxAdvanceDays: nextAdvance });
                          setPolicyFormData(prev => ({ ...prev, maxAdvanceDays: nextAdvance }));
                        }}
                        className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 outline-none focus:bg-white focus:border-indigo-400 transition-all shadow-sm"
                      />
                    </div>

                    <div className="space-y-1 text-left">
                      <label className="text-[10px] font-bold text-slate-400 tracking-wider">Leave Code *</label>
                      <input
                        type="text"
                        required
                        placeholder="e.g. CL"
                        value={formData.code}
                        onChange={(e) => {
                          const nextCode = e.target.value.toUpperCase();
                          const nextAdvance = !editingType && formData.maxAdvanceDays === 0 && isCasualType({ name: formData.name, code: nextCode }) ? 7 : formData.maxAdvanceDays;
                          setFormData({ ...formData, code: nextCode, maxAdvanceDays: nextAdvance });
                          setPolicyFormData(prev => ({ ...prev, maxAdvanceDays: nextAdvance }));
                        }}
                        className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 outline-none focus:bg-white focus:border-indigo-400 transition-all shadow-sm"
                      />
                    </div>

                    <div className="space-y-1 text-left">
                      <label className="text-[10px] font-bold text-slate-400 tracking-wider">Sequence No. (1 = App Default) *</label>
                      <input
                        type="number"
                        required
                        min="1"
                        value={formData.sequenceOrder ?? 1}
                        onChange={(e) => {
                          const val = Math.max(1, Number(e.target.value) || 1);
                          setFormData({ ...formData, sequenceOrder: val });
                          setPolicyFormData(prev => ({ ...prev, sequenceOrder: val }));
                        }}
                        className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 outline-none focus:bg-white focus:border-indigo-400 transition-all shadow-sm"
                      />
                    </div>
                  </div>

                  {/* Paid / Unpaid Leave Toggle */}
                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                        Payroll Pay Type *
                      </label>
                      <p className="text-[11px] text-slate-400 font-medium m-0">
                        Paid leaves do not deduct salary in Payroll; Unpaid leaves deduct per payroll rules.
                      </p>
                    </div>
                    <div className="flex bg-white p-1 rounded-xl border border-slate-200 shadow-xs self-start sm:self-auto shrink-0">
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, isPaid: true })}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${formData.isPaid ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                      >
                        Paid
                      </button>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, isPaid: false })}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${!formData.isPaid ? 'bg-amber-500 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                      >
                        Unpaid
                      </button>
                    </div>
                  </div>

                  {/* Applicable for Leave Benefits Toggle (Company Admin & Super Admin only) */}
                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                        Applicable for Leave Benefits
                      </label>
                      <p className="text-[11px] text-slate-400 font-medium m-0">
                        {canManageLeaveBenefits
                          ? 'When ON, this leave type is shown & applicable only to employees whose Leave Benefits toggle is ON.'
                          : 'Only Company Admin, Super Admin, or HR Admin can decide Leave Benefits applicability.'}
                      </p>
                    </div>
                    {canManageLeaveBenefits ? (
                      <div className="flex bg-white p-1 rounded-xl border border-slate-200 shadow-xs self-start sm:self-auto shrink-0">
                        <button
                          type="button"
                          onClick={() => setFormData({ ...formData, applicableForLeaveBenefits: true })}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${formData.applicableForLeaveBenefits ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                          ON
                        </button>
                        <button
                          type="button"
                          onClick={() => setFormData({ ...formData, applicableForLeaveBenefits: false })}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${!formData.applicableForLeaveBenefits ? 'bg-slate-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                          OFF
                        </button>
                      </div>
                    ) : (
                      <span className={`px-3 py-1.5 rounded-xl text-xs font-bold border shrink-0 ${formData.applicableForLeaveBenefits ? 'bg-indigo-50 text-indigo-700 border-indigo-200' : 'bg-white text-slate-400 border-slate-200'}`}>
                        {formData.applicableForLeaveBenefits ? 'ON' : 'OFF'}
                      </span>
                    )}
                  </div>

                  {/* Leave Limit Mode Toggle */}
                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                        Leave Limit Policy Mode *
                      </label>
                      <p className="text-[11px] text-slate-400 font-medium m-0">
                        Choose whether applications for this leave type have a quota limit or No Limit (unlimited).
                      </p>
                    </div>
                    <div className="flex bg-white p-1 rounded-xl border border-slate-200 shadow-xs self-start sm:self-auto shrink-0">
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, hasLimit: true, limit: formData.limit || 12 })}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${formData.hasLimit ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                      >
                        Apply Limit
                      </button>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, hasLimit: false, limit: 0 })}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${!formData.hasLimit ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                      >
                        No Limit
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="space-y-1 text-left">
                      <label className="text-[10px] font-bold text-slate-400 tracking-wider">
                        {formData.hasLimit ? 'Standard Days *' : 'Entitlement'}
                      </label>
                      {formData.hasLimit ? (
                        <input
                          type="number"
                          required
                          min="0"
                          value={formData.limit}
                          onChange={(e) => setFormData({ ...formData, limit: Number(e.target.value) })}
                          className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 outline-none focus:bg-white focus:border-indigo-400 transition-all shadow-sm"
                        />
                      ) : (
                        <div className="w-full bg-emerald-50 border border-emerald-200 px-4 py-3 rounded-2xl text-xs font-bold text-emerald-700 flex items-center gap-1.5 shadow-sm">
                          <Check size={14} className="text-emerald-600 shrink-0" />
                          <span>No Limit (Unlimited)</span>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1 text-left relative" ref={limitTypeDropdownRef}>
                      <label className="text-[10px] font-bold text-slate-400 tracking-wider">Period Type *</label>
                      <button
                        type="button"
                        onClick={() => setLimitTypeDropdownOpen(!limitTypeDropdownOpen)}
                        className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 flex items-center justify-between hover:bg-white transition-all shadow-sm"
                      >
                        <span>{formData.limitType}</span>
                        <ChevronDown size={14} className={`text-slate-400 transition-transform ${limitTypeDropdownOpen ? 'rotate-180' : ''}`} />
                      </button>
                      {limitTypeDropdownOpen && (
                        <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-100 rounded-2xl shadow-xl z-50 py-1 overflow-hidden">
                          {[
                            { label: 'Yearly', period: 'YEARLY' },
                            { label: 'Half-Quarter', period: 'HALF_YEARLY' },
                            { label: 'Quarterly', period: 'QUARTERLY' },
                            { label: 'Monthly', period: 'MONTHLY' },
                          ].map(opt => (
                            <button
                              key={opt.label}
                              type="button"
                              onClick={() => {
                                setFormData({ ...formData, limitType: opt.label });
                                setPolicyFormData(prev => ({ ...prev, periodType: opt.period }));
                                setLimitTypeDropdownOpen(false);
                              }}
                              className="w-full px-4 py-2 text-left text-xs font-bold text-slate-700 hover:bg-indigo-50 hover:text-indigo-600 transition-colors"
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="space-y-1 text-left relative" ref={statusDropdownRef}>
                      <label className="text-[10px] font-bold text-slate-400 tracking-wider">Status *</label>
                      <button
                        type="button"
                        onClick={() => setStatusDropdownOpen(!statusDropdownOpen)}
                        className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 flex items-center justify-between hover:bg-white transition-all shadow-sm"
                      >
                        <span className="uppercase">{formData.status}</span>
                        <ChevronDown size={14} className={`text-slate-400 transition-transform ${statusDropdownOpen ? 'rotate-180' : ''}`} />
                      </button>
                      {statusDropdownOpen && (
                        <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-100 rounded-2xl shadow-xl z-50 py-1 overflow-hidden">
                          {['active', 'inactive'].map(opt => (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => {
                                setFormData({ ...formData, status: opt });
                                setStatusDropdownOpen(false);
                              }}
                              className="w-full px-4 py-2 text-left text-xs font-bold text-slate-700 hover:bg-indigo-50 hover:text-indigo-600 transition-colors"
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Allowed Application Duration Rules Multi-Select */}
                  <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-left space-y-2">
                    <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                      Allowed Application Duration Rules *
                    </label>
                    <p className="text-[11px] text-slate-500 font-medium m-0">
                      Select allowed application duration options for employees applying for this leave type:
                    </p>
                    <div className="flex flex-wrap gap-4 pt-1">
                      {[
                        { key: 'Full Day', label: 'Full Day' },
                        { key: 'Half Day', label: 'Half Day' },
                        { key: 'Multiple Days', label: 'Multiple Days (Date Range)' }
                      ].map((opt) => {
                        const isChecked = (formData.allowedDurations || []).includes(opt.key);
                        return (
                          <label key={opt.key} className="flex items-center gap-2 cursor-pointer bg-white px-3 py-2 rounded-xl border border-slate-200 shadow-xs hover:border-indigo-300 transition-all">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                const current = formData.allowedDurations || ['Full Day', 'Half Day', 'Multiple Days'];
                                const updated = e.target.checked
                                  ? [...current, opt.key]
                                  : current.filter(d => d !== opt.key);
                                setFormData({ ...formData, allowedDurations: updated });
                              }}
                              className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                            />
                            <span className="text-xs font-bold text-slate-800">{opt.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* Policy Rule: Allowed Days of the Month */}
                  <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-left space-y-2.5">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div>
                        <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                          Policy Rule: Allowed Days of the Month
                        </label>
                        <p className="text-[11px] text-slate-500 font-medium m-0">
                          Restrict this leave to specific day(s) of the month (e.g. Saturday only). Calendar will only show matching dates.
                        </p>
                      </div>
                      <span className="px-2.5 py-1 rounded-xl text-[10px] font-extrabold bg-indigo-50 text-indigo-600 border border-indigo-200">
                        {(formData.allowedDays || []).length > 0
                          ? `Only: ${formData.allowedDays.join(', ')}`
                          : 'All Days Allowed'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => toggleAllowedDay('All')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${(formData.allowedDays || []).length === 0 ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}
                      >
                        All Days
                      </button>
                      {DAYS_OF_WEEK.map((day) => {
                        const isSelected = (formData.allowedDays || []).includes(day);
                        return (
                          <button
                            key={day}
                            type="button"
                            onClick={() => toggleAllowedDay(day)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 ${isSelected ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'}`}
                          >
                            {isSelected && <Check size={12} />}
                            <span>{day}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Policy Rule: Max Advance Application Days */}
                  <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-left space-y-2.5">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div>
                        <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                          Policy Rule: Max Advance Application Days
                        </label>
                        <p className="text-[11px] text-slate-500 font-medium m-0">
                          Restrict how many days ahead from today an employee can apply (e.g. 7 days max for Casual Leave).
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setFormData(prev => ({ ...prev, maxAdvanceDays: 0 }));
                            setPolicyFormData(prev => ({ ...prev, maxAdvanceDays: 0 }));
                          }}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${!(formData.maxAdvanceDays > 0) ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}
                        >
                          No Limit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const val = formData.maxAdvanceDays > 0 ? formData.maxAdvanceDays : 7;
                            setFormData(prev => ({ ...prev, maxAdvanceDays: val }));
                            setPolicyFormData(prev => ({ ...prev, maxAdvanceDays: val }));
                          }}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${formData.maxAdvanceDays > 0 ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}
                        >
                          Max Days
                        </button>
                        {formData.maxAdvanceDays > 0 && (
                          <input
                            type="number"
                            min="1"
                            value={formData.maxAdvanceDays}
                            onChange={(e) => {
                              const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setFormData(prev => ({ ...prev, maxAdvanceDays: val }));
                              setPolicyFormData(prev => ({ ...prev, maxAdvanceDays: val }));
                            }}
                            className="w-20 bg-white border border-slate-200 px-3 py-1.5 rounded-xl text-xs font-extrabold text-center text-indigo-600 outline-none focus:border-indigo-400"
                          />
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 flex gap-3">
                    <button
                      type="button"
                      onClick={() => setShowModal(false)}
                      className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-2xl font-bold text-xs hover:bg-slate-200 transition-all"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="flex-1 py-3 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 transition-all flex items-center justify-center gap-2 shadow-lg shadow-indigo-100"
                    >
                      {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                      <span>{editingType ? 'Save & Sync Policy' : 'Save & Configure Rules'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-6 text-left">
                  {editingType ? (
                    <>
                      {/* Carry Forward & Allowed Days Policy Settings Card inside Tab 2 */}
                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4 text-left">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-extrabold text-slate-800 tracking-wider m-0">Leave Policy Rules & Settings</p>
                          <button
                            type="button"
                            onClick={handleSavePolicySettingsOnly}
                            disabled={saving}
                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all shadow-xs"
                          >
                            {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                            <span>Save Policy Rules</span>
                          </button>
                        </div>

                        {/* Mobile App Sequence Number inside Tab 2 */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex items-center justify-between gap-4">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                              Mobile App Sequence Number
                            </label>
                            <p className="text-[11px] text-slate-400 font-medium m-0">
                              Set to 1 to make this leave selected by default in the mobile app Leave Apply form.
                            </p>
                          </div>
                          <input
                            type="number"
                            min="1"
                            value={policyFormData.sequenceOrder ?? formData.sequenceOrder ?? 1}
                            onChange={(e) => {
                              const val = Math.max(1, Number(e.target.value) || 1);
                              setPolicyFormData(prev => ({ ...prev, sequenceOrder: val }));
                              setFormData(prev => ({ ...prev, sequenceOrder: val }));
                            }}
                            className="w-20 bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-center text-indigo-600 outline-none focus:border-indigo-400"
                          />
                        </div>

                        {/* Allowed Days of the Month Rule in Tab 2 */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-2">
                          <div className="flex items-center justify-between flex-wrap gap-2">
                            <div>
                              <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                                Allowed Days of the Month Rule
                              </label>
                              <p className="text-[11px] text-slate-400 font-medium m-0">
                                Choose which day(s) this leave is applicable on (e.g. Saturday only).
                              </p>
                            </div>
                            <span className="px-2.5 py-0.5 rounded-lg text-[10px] font-extrabold bg-indigo-50 text-indigo-600 border border-indigo-200">
                              {(policyFormData.allowedDays || []).length > 0
                                ? `Only: ${policyFormData.allowedDays.join(', ')}`
                                : 'All Days Allowed'}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => toggleAllowedDay('All')}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${(policyFormData.allowedDays || []).length === 0 ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-indigo-300'}`}
                            >
                              All Days
                            </button>
                            {DAYS_OF_WEEK.map((day) => {
                              const isSelected = (policyFormData.allowedDays || []).includes(day);
                              return (
                                <button
                                  key={day}
                                  type="button"
                                  onClick={() => toggleAllowedDay(day)}
                                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 ${isSelected ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300'}`}
                                >
                                  {isSelected && <Check size={12} />}
                                  <span>{day}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Max Advance Application Days Rule in Tab 2 */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex items-center justify-between flex-wrap gap-3">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                              Max Advance Application Days Rule
                            </label>
                            <p className="text-[11px] text-slate-400 font-medium m-0">
                              Limit how far ahead from today employees can apply (e.g. 7 days max blocks next Saturday until after current Saturday).
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setPolicyFormData(prev => ({ ...prev, maxAdvanceDays: 0 }));
                                setFormData(prev => ({ ...prev, maxAdvanceDays: 0 }));
                              }}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${!(policyFormData.maxAdvanceDays > 0) ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-indigo-300'}`}
                            >
                              No Limit
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const val = policyFormData.maxAdvanceDays > 0 ? policyFormData.maxAdvanceDays : 7;
                                setPolicyFormData(prev => ({ ...prev, maxAdvanceDays: val }));
                                setFormData(prev => ({ ...prev, maxAdvanceDays: val }));
                              }}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${policyFormData.maxAdvanceDays > 0 ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-indigo-300'}`}
                            >
                              Max Days
                            </button>
                            {policyFormData.maxAdvanceDays > 0 && (
                              <input
                                type="number"
                                min="1"
                                value={policyFormData.maxAdvanceDays}
                                onChange={(e) => {
                                  const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                                  setPolicyFormData(prev => ({ ...prev, maxAdvanceDays: val }));
                                  setFormData(prev => ({ ...prev, maxAdvanceDays: val }));
                                }}
                                className="w-20 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl text-xs font-extrabold text-center text-indigo-600 outline-none focus:border-indigo-400"
                              />
                            )}
                          </div>
                        </div>

                        {/* Allocation Period Selector inside Tab 2 (Available for ALL Leave Types) */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex items-center justify-between flex-wrap gap-3">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                              Allocation Period
                            </label>
                            <p className="text-[11px] text-slate-400 font-medium m-0">
                              Applies to any leave type — follows Company Leave Year ({(meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC' ? 'Apr–Mar' : 'Jan–Dec'}).
                            </p>
                          </div>
                          <select
                            value={policyFormData.periodType || 'YEARLY'}
                            onChange={(e) => {
                              const pt = e.target.value;
                              setPolicyFormData((prev) => ({ ...prev, periodType: pt }));
                              setFormData((prev) => ({
                                ...prev,
                                limitType: pt === 'MONTHLY' ? 'Monthly' : pt === 'QUARTERLY' ? 'Quarterly' : pt === 'HALF_YEARLY' ? 'Half-Quarter' : 'Yearly',
                              }));
                            }}
                            className="bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                          >
                            <option value="MONTHLY">Monthly</option>
                            <option value="QUARTERLY">Quarterly (3 Months)</option>
                            <option value="HALF_YEARLY">
                              {(meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC'
                                ? 'Half-Quarter (6 Months: Apr–Sep / Oct–Mar)'
                                : 'Half-Quarter (6 Months: Jan–Jun / Jul–Dec)'}
                            </option>
                            <option value="YEARLY">
                              {(meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC' ? 'Yearly (Apr–Mar)' : 'Yearly (Jan–Dec)'}
                            </option>
                            <option value="FISCAL_YEAR">Fiscal Year (Apr–Mar)</option>
                          </select>
                        </div>

                        {/* Allow Same-Day Leave Application Toggle (Available for ALL Leave Types) */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex items-center justify-between gap-4">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                              Allow Same-Day Leave Application
                            </label>
                            <p className="text-[11px] text-slate-400 font-medium m-0">
                              When OFF, employees cannot apply for today&apos;s date (must apply at least 1 day before).
                            </p>
                          </div>
                          <input
                            type="checkbox"
                            checked={policyFormData.allowSameDay !== false}
                            onChange={(e) => setPolicyFormData((prev) => ({ ...prev, allowSameDay: e.target.checked }))}
                            className="w-4 h-4 text-indigo-600 rounded focus:ring-indigo-500 shrink-0"
                          />
                        </div>

                        {/* Sandwich Leave Policy Toggle (Available for ALL Leave Types) */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex items-center justify-between gap-4">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                              Sandwich Leave Policy
                            </label>
                            <p className="text-[11px] text-slate-400 font-medium m-0">
                              Intervening weekly offs / holidays between leaves (e.g. Sat &amp; Mon) also deduct from balance.
                            </p>
                          </div>
                          <input
                            type="checkbox"
                            checked={Boolean(policyFormData.sandwichRule)}
                            onChange={(e) => setPolicyFormData((prev) => ({ ...prev, sandwichRule: e.target.checked }))}
                            className="w-4 h-4 text-indigo-600 rounded focus:ring-indigo-500 shrink-0"
                          />
                        </div>

                        {/* Half-Quarter Utilization Caps (Available for ALL Leave Types) */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-2.5">
                          <div className="flex items-center justify-between gap-4">
                            <div>
                              <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                                Half-Quarter Utilization Caps ({(meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC' ? 'Apr–Sep / Oct–Mar' : 'Jan–Jun / Jul–Dec'})
                              </label>
                              <p className="text-[11px] text-slate-400 font-medium m-0">
                                Limit max leaves allowed in each 6-month half-quarter (e.g. 4 in H1, 3 in H2).
                              </p>
                            </div>
                            <input
                              type="checkbox"
                              checked={Boolean(policyFormData.halfYearCaps?.enabled)}
                              onChange={(e) => setPolicyFormData((prev) => ({
                                ...prev,
                                halfYearCaps: { ...(prev.halfYearCaps || { h1Max: 4, h2Max: 3 }), enabled: e.target.checked }
                              }))}
                              className="w-4 h-4 text-indigo-600 rounded focus:ring-indigo-500 shrink-0"
                            />
                          </div>
                          {policyFormData.halfYearCaps?.enabled && (
                            <div className="grid grid-cols-2 gap-3 pt-1">
                              <div>
                                <label className="text-[10px] font-bold text-slate-500 block mb-1">
                                  {(meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC' ? 'Apr – Sep Max (H1)' : 'Jan – Jun Max (H1)'}
                                </label>
                                <input
                                  type="number"
                                  min="0"
                                  value={policyFormData.halfYearCaps.h1Max}
                                  onChange={(e) => setPolicyFormData((prev) => ({
                                    ...prev,
                                    halfYearCaps: { ...prev.halfYearCaps, h1Max: Math.max(0, parseInt(e.target.value, 10) || 0) }
                                  }))}
                                  className="w-full bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] font-bold text-slate-500 block mb-1">
                                  {(meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC' ? 'Oct – Mar Max (H2)' : 'Jul – Dec Max (H2)'}
                                </label>
                                <input
                                  type="number"
                                  min="0"
                                  value={policyFormData.halfYearCaps.h2Max}
                                  onChange={(e) => setPolicyFormData((prev) => ({
                                    ...prev,
                                    halfYearCaps: { ...prev.halfYearCaps, h2Max: Math.max(0, parseInt(e.target.value, 10) || 0) }
                                  }))}
                                  className="w-full bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Min Service / Annual Cap / Encashment (Available for ALL Leave Types) */}
                        <div className="grid grid-cols-3 gap-3">
                          <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-1">
                            <label className="text-[10px] font-bold text-slate-500 block">Min Service (Months)</label>
                            <input
                              type="number"
                              min="0"
                              value={policyFormData.minServiceMonths ?? 0}
                              onChange={(e) => setPolicyFormData((prev) => ({ ...prev, minServiceMonths: Math.max(0, parseInt(e.target.value, 10) || 0) }))}
                              placeholder="0"
                              className="w-full bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                            />
                          </div>
                          <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-1">
                            <label className="text-[10px] font-bold text-slate-500 block">Annual Usage Cap</label>
                            <input
                              type="number"
                              min="0"
                              value={policyFormData.maxAnnualUsage ?? ''}
                              onChange={(e) => setPolicyFormData((prev) => ({ ...prev, maxAnnualUsage: e.target.value === '' ? '' : Math.max(0, parseInt(e.target.value, 10) || 0) }))}
                              placeholder="None"
                              className="w-full bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                            />
                          </div>
                          <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-1">
                            <label className="text-[10px] font-bold text-slate-500 block">Encash After (Yrs)</label>
                            <input
                              type="number"
                              min="0"
                              value={policyFormData.encashmentMinYears ?? 0}
                              onChange={(e) => setPolicyFormData((prev) => ({ ...prev, encashmentMinYears: Math.max(0, parseInt(e.target.value, 10) || 0) }))}
                              placeholder="0"
                              className="w-full bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                            />
                          </div>
                        </div>

                        {/* Cannot Be Clubbed With (Available for ALL Leave Types) */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-2">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                              Cannot Be Clubbed With
                            </label>
                            <p className="text-[11px] text-slate-400 font-medium m-0">
                              Select leave types that cannot be combined or placed adjacent to this leave.
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {leaveTypes
                              .filter((t) => t._id !== editingType?._id)
                              .map((t) => {
                                const code = String(t.code || '').toUpperCase();
                                const selected = (policyFormData.cannotClubWith || []).includes(code);
                                return (
                                  <button
                                    key={t._id}
                                    type="button"
                                    onClick={() => {
                                      const cur = policyFormData.cannotClubWith || [];
                                      const next = selected ? cur.filter((c) => c !== code) : [...cur, code];
                                      setPolicyFormData((prev) => ({ ...prev, cannotClubWith: next }));
                                    }}
                                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${selected ? 'bg-rose-600 text-white border-rose-600' : 'bg-slate-50 text-slate-700 border-slate-200'}`}
                                  >
                                    {t.name} ({code})
                                  </button>
                                );
                              })}
                          </div>
                        </div>

                        {/* Birthday Leave Rules Toggle (Available for ALL Leave Types) */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex items-center justify-between gap-4">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 tracking-wider block">
                              Birthday Leave Rules (Actual DOB Only)
                            </label>
                            <p className="text-[11px] text-slate-400 font-medium m-0">
                              Restrict leave to employee&apos;s recorded DOB; lapses if DOB falls on weekly off or holiday.
                            </p>
                          </div>
                          <input
                            type="checkbox"
                            checked={Boolean(policyFormData.isBirthdayLeave)}
                            onChange={(e) => setPolicyFormData((prev) => ({ ...prev, isBirthdayLeave: e.target.checked }))}
                            className="w-4 h-4 text-indigo-600 rounded focus:ring-indigo-500 shrink-0"
                          />
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
                          <label className="flex items-center gap-3 cursor-pointer bg-white p-3 rounded-xl border border-slate-200">
                            <input
                              type="checkbox"
                              checked={policyFormData.carryForward}
                              onChange={(e) => setPolicyFormData({ ...policyFormData, carryForward: e.target.checked })}
                              className="w-4 h-4 text-indigo-600 rounded focus:ring-indigo-500"
                            />
                            <span className="text-xs font-bold text-slate-800">Enable Carry Forward to Next Period</span>
                          </label>

                          {policyFormData.carryForward && (
                            <div className="space-y-1">
                              <label className="text-[10px] font-bold text-slate-400 tracking-wider">Max Carry Forward Days *</label>
                              <input
                                type="number"
                                min="0"
                                step="0.5"
                                placeholder="e.g. 5"
                                value={policyFormData.maxCarryForward}
                                onChange={(e) => setPolicyFormData({ ...policyFormData, maxCarryForward: Number(e.target.value) })}
                                className="w-full bg-white border border-slate-200 px-4 py-2.5 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400 transition-all shadow-sm"
                              />
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="p-4 bg-indigo-50/50 rounded-2xl border border-indigo-100 flex items-center justify-between">
                        <div>
                          <p className="text-xs font-bold text-indigo-900 m-0">Policy: {editingType.name} Policy</p>
                          <p className="text-[10px] font-bold text-indigo-600 mt-0.5">
                            Period: {policyFormData.periodType} • Carry Forward: {policyFormData.carryForward ? `Max ${policyFormData.maxCarryForward} Days` : 'Disabled'}
                          </p>
                        </div>
                        <button
                          onClick={() => handleOpenRuleModal(policyByType(editingType._id))}
                          className="flex items-center gap-1.5 px-3 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all shadow-sm"
                        >
                          <Plus size={14} />
                          <span>Add Scope Rule</span>
                        </button>
                      </div>

                      <div className="space-y-3">
                        <h4 className="text-xs font-bold text-slate-700 m-0 tracking-wider">Active Scope Entitlement Rules</h4>

                        {policyByType(editingType._id)?.rules && policyByType(editingType._id).rules.length > 0 ? (
                          <div className="space-y-2">
                            {policyByType(editingType._id).rules.map((rule) => {
                              let scopeLabel = rule.scopeType.toUpperCase();
                              let valLabel = rule.scopeCode || rule.scopeRef || '_default';

                              if (rule.scopeType === 'level' && meta.levels) {
                                const lvl = meta.levels.find(l => (l._id && rule.scopeRef && l._id.toString() === rule.scopeRef.toString()) || l.name === rule.scopeCode || String(l.levelNumber) === String(rule.scopeCode));
                                if (lvl) {
                                  valLabel = lvl.levelNumber ? `Level ${lvl.levelNumber} (${lvl.name})` : lvl.name;
                                } else if (rule.scopeCode) {
                                  valLabel = `Level ${rule.scopeCode}`;
                                }
                              } else if (rule.scopeType === 'grade' && meta.grades) {
                                const grd = meta.grades.find(g => (g._id && rule.scopeRef && g._id.toString() === rule.scopeRef.toString()) || g.code === rule.scopeCode);
                                if (grd) {
                                  valLabel = `Grade ${(grd.code || grd.name || '').toUpperCase()}`;
                                } else if (rule.scopeCode) {
                                  valLabel = `Grade ${rule.scopeCode}`;
                                }
                              } else if (rule.scopeType === 'employee' && meta.employees) {
                                const emp = meta.employees.find(e => e._id === rule.scopeRef);
                                if (emp) valLabel = `${emp.name} (${emp.email || ''})`;
                              }

                              return (
                                <div key={rule._id} className="p-3 bg-white border border-slate-200 rounded-2xl flex items-center justify-between shadow-xs">
                                  <div>
                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[10px] font-extrabold mr-2">
                                      {scopeLabel}
                                    </span>
                                    <span className="text-xs font-bold text-slate-800">{valLabel}</span>
                                  </div>
                                  <div className="flex items-center gap-3">
                                    <span className={`px-3 py-1 rounded-xl text-xs font-extrabold border ${rule.hasLimit === false ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-700 border-slate-200'}`}>
                                      {rule.hasLimit === false ? 'No Limit' : `${rule.days} Days`}
                                    </span>
                                    <button
                                      onClick={() => handleOpenRuleModal(policyByType(editingType._id), rule)}
                                      className="p-1.5 text-slate-400 hover:text-indigo-600 rounded-lg hover:bg-slate-100 transition-colors"
                                    >
                                      <Edit2 size={13} />
                                    </button>
                                    <button
                                      onClick={() => handleDeleteRule(policyByType(editingType._id)._id, rule._id)}
                                      className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-slate-100 transition-colors"
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="p-6 bg-slate-50 rounded-2xl text-center border border-dashed border-slate-200">
                            <p className="text-xs font-bold text-slate-500">No custom scope rules added yet.</p>
                            <p className="text-[11px] font-bold text-slate-400 mt-1">Default entitlement is driving from standard type limit ({formData.limit} Days).</p>
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="p-8 text-center text-slate-400 font-bold text-xs">
                      Please complete Step 1 (Leave Type Settings) first.
                    </div>
                  )}

                  <div className="pt-4">
                    <button
                      type="button"
                      onClick={() => setShowModal(false)}
                      className="w-full py-3 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-100"
                    >
                      Done & Close
                    </button>
                  </div>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Multi-Select Scope Rule Modal */}
      <AnimatePresence>
        {ruleModal.open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[60] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-[2.5rem] p-6 md:p-8 max-w-lg w-full shadow-2xl space-y-6 max-h-[90vh] overflow-y-auto no-scrollbar"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 m-0">
                    {ruleModal.rule ? 'Edit Scope Rule' : 'Add Policy Scope Rule'}
                  </h3>
                  <p className="text-[11px] font-bold text-slate-500 mt-0.5">Configure entitlement days for selected targets</p>
                </div>
                <button
                  onClick={() => setRuleModal({ open: false, policy: null, rule: null })}
                  className="w-8 h-8 rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center transition-all"
                >
                  <X size={16} />
                </button>
              </div>

              <form onSubmit={handleSaveRule} className="space-y-4 text-left">
                {/* 1. Target Scope Type */}
                <div className="space-y-1 relative" ref={ruleScopeDropdownRef}>
                  <label className="text-[10px] font-bold text-slate-400 tracking-wider">Target Scope *</label>
                  <button
                    type="button"
                    onClick={() => setRuleScopeDropdownOpen(!ruleScopeDropdownOpen)}
                    className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 flex items-center justify-between hover:bg-white transition-all shadow-sm"
                  >
                    <span>{SCOPE_TYPES.find(s => s.value === ruleForm.scopeType)?.label || ruleForm.scopeType}</span>
                    <ChevronDown size={14} className={`text-slate-400 transition-transform ${ruleScopeDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {ruleScopeDropdownOpen && (
                    <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-100 rounded-2xl shadow-xl z-50 py-1 max-h-48 overflow-y-auto">
                      {SCOPE_TYPES.map(opt => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setRuleForm({ ...ruleForm, scopeType: opt.value, selectedTargets: [] });
                            setRuleScopeDropdownOpen(false);
                          }}
                          className="w-full px-4 py-2 text-left text-xs font-bold text-slate-700 hover:bg-indigo-50 hover:text-indigo-600 transition-colors flex items-center justify-between"
                        >
                          <span>{opt.label}</span>
                          {ruleForm.scopeType === opt.value && <Check size={14} className="text-indigo-600" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* 2. Interactive Multi-Select Checkbox Dropdown */}
                {ruleForm.scopeType !== 'company' && (
                  <div className="space-y-1.5 relative" ref={targetDropdownRef}>
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-bold text-slate-400 tracking-wider">
                        Select Target {ruleForm.scopeType.toUpperCase()}S *
                      </label>
                      <span className="text-[10px] font-extrabold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md">
                        {ruleForm.selectedTargets.length} Selected
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setTargetDropdownOpen(!targetDropdownOpen)}
                      className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 flex items-center justify-between hover:bg-white transition-all shadow-sm"
                    >
                      <span className="truncate max-w-[280px]">
                        {ruleForm.selectedTargets.length > 0
                          ? ruleForm.selectedTargets.map(t => t.label).join(', ')
                          : `-- Select ${ruleForm.scopeType.toUpperCase()} --`}
                      </span>
                      <ChevronDown size={14} className={`text-slate-400 transition-transform ${targetDropdownOpen ? 'rotate-180' : ''}`} />
                    </button>

                    {targetDropdownOpen && (
                      <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-200 rounded-2xl shadow-2xl z-50 p-3 space-y-2 text-left">
                        {/* Search & Actions */}
                        <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                          <div className="relative flex-1">
                            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                              type="text"
                              placeholder={`Search ${ruleForm.scopeType}...`}
                              value={targetSearchQuery}
                              onChange={(e) => setTargetSearchQuery(e.target.value)}
                              className="w-full bg-slate-50 border border-slate-200 pl-9 pr-3 py-1.5 rounded-xl text-xs font-bold text-slate-700 outline-none focus:bg-white focus:border-indigo-400"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={handleSelectAllTargets}
                            className="px-2 py-1 bg-indigo-50 text-indigo-600 rounded-lg text-[10px] font-extrabold hover:bg-indigo-100"
                          >
                            Select All
                          </button>
                          <button
                            type="button"
                            onClick={handleClearAllTargets}
                            className="px-2 py-1 bg-slate-100 text-slate-500 rounded-lg text-[10px] font-extrabold hover:bg-slate-200"
                          >
                            Clear
                          </button>
                        </div>

                        {/* Checkboxes List */}
                        <div className="max-h-48 overflow-y-auto space-y-1 no-scrollbar">
                          {filteredTargetOptions.map((opt) => {
                            const key = opt.id || opt.code;
                            const isChecked = ruleForm.selectedTargets.some(t => (t.id || t.code) === key);
                            return (
                              <label
                                key={key}
                                onClick={(e) => e.stopPropagation()}
                                className={`flex items-center gap-3 p-2 rounded-xl border transition-colors cursor-pointer text-xs font-bold ${isChecked ? 'bg-indigo-50/60 border-indigo-200 text-indigo-900' : 'bg-white border-slate-100 text-slate-700 hover:bg-slate-50'}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggleTargetSelection(opt)}
                                  className="w-4 h-4 text-indigo-600 rounded focus:ring-indigo-500"
                                />
                                <span className="truncate">{opt.label}</span>
                              </label>
                            );
                          })}
                          {filteredTargetOptions.length === 0 && (
                            <p className="p-3 text-center text-xs font-bold text-slate-400">No matching targets found</p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 3. Rule Limit Mode & Entitlement Days */}
                <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200 flex items-center justify-between">
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 tracking-wider block">Rule Limit Mode</label>
                    <p className="text-[10px] text-slate-400 m-0">Apply custom limit or uncapped for this target</p>
                  </div>
                  <div className="flex bg-white p-1 rounded-xl border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setRuleForm({ ...ruleForm, hasLimit: true, days: ruleForm.days || 12 })}
                      className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${ruleForm.hasLimit ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:text-slate-800'}`}
                    >
                      Apply Limit
                    </button>
                    <button
                      type="button"
                      onClick={() => setRuleForm({ ...ruleForm, hasLimit: false, days: 0 })}
                      className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${!ruleForm.hasLimit ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:text-slate-800'}`}
                    >
                      No Limit
                    </button>
                  </div>
                </div>

                {ruleForm.hasLimit ? (
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-400 tracking-wider">Entitlement Days *</label>
                    <input
                      type="number"
                      required
                      min="0"
                      step="0.5"
                      value={ruleForm.days}
                      onChange={(e) => setRuleForm({ ...ruleForm, days: Number(e.target.value) })}
                      className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-xs font-bold text-slate-800 outline-none focus:bg-white focus:border-indigo-400 transition-all shadow-sm"
                    />
                  </div>
                ) : (
                  <div className="p-3 bg-emerald-50 text-emerald-700 rounded-2xl border border-emerald-200 text-xs font-bold text-center flex items-center justify-center gap-1.5">
                    <Check size={14} className="text-emerald-600 shrink-0" />
                    <span>No Limit (Unlimited) applied for this scope</span>
                  </div>
                )}

                {/* 4. Allowed Days of the Month for this Rule */}
                <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-bold text-slate-500 tracking-wider block">Allowed Days of the Month</label>
                    <span className="text-[10px] font-extrabold text-indigo-600">
                      {(ruleForm.allowedDays || []).length > 0 ? ruleForm.allowedDays.join(', ') : 'All Days'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setRuleForm(prev => ({ ...prev, allowedDays: [] }))}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${(ruleForm.allowedDays || []).length === 0 ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200'}`}
                    >
                      All Days
                    </button>
                    {DAYS_OF_WEEK.map((day) => {
                      const isSel = (ruleForm.allowedDays || []).includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          onClick={() => {
                            const cur = (ruleForm.allowedDays || []).filter(d => d && d !== 'All');
                            const next = cur.includes(day) ? cur.filter(d => d !== day) : [...cur, day];
                            setRuleForm(prev => ({ ...prev, allowedDays: next.length >= 7 ? [] : next }));
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${isSel ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200'}`}
                        >
                          {day.slice(0, 3)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-4 flex gap-3">
                  <button
                    type="button"
                    onClick={() => setRuleModal({ open: false, policy: null, rule: null })}
                    className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-2xl font-bold text-xs hover:bg-slate-200 transition-all"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 py-3 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 transition-all flex items-center justify-center gap-2 shadow-lg shadow-indigo-100"
                  >
                    {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                    <span>{ruleModal.rule ? 'Save Rule' : `Apply Rule to (${ruleForm.scopeType === 'company' ? 1 : ruleForm.selectedTargets.length})`}</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {deleteConfirm.show && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-[2.5rem] p-6 md:p-8 max-w-md w-full shadow-2xl text-center space-y-6"
            >
              <div className="w-16 h-16 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border-4 border-rose-100">
                <AlertTriangle size={32} />
              </div>
              <div>
                <h3 className="text-xl font-bold text-slate-900 m-0">Confirm Delete</h3>
                <p className="text-xs font-bold text-slate-500 mt-2">
                  Are you sure you want to delete this leave type and its associated policy scope rules?
                </p>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => setDeleteConfirm({ show: false, id: null, type: 'type' })}
                  className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-2xl font-bold text-xs hover:bg-slate-200 transition-all"
                >
                  Cancel
                </button>
                <button
                  onClick={handleDeleteConfirmed}
                  disabled={saving}
                  className="flex-1 py-3 bg-rose-600 text-white rounded-2xl font-bold text-xs hover:bg-rose-700 transition-all shadow-lg shadow-rose-100 flex items-center justify-center gap-2"
                >
                  {saving ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                  <span>Delete</span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};

export default LeaveTypes;
