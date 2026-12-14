import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft, ChevronRight,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  Trash2,
  X
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axios';

const SCOPE_TYPES = [
  { value: 'employee', label: 'Employee', enableRef: true, enableCode: false },
  { value: 'role', label: 'Role (roleCode)', enableRef: false, enableCode: true },
  { value: 'level', label: 'Level', enableRef: true, enableCode: false },
  { value: 'grade', label: 'Grade', enableRef: true, enableCode: false },
  { value: 'department', label: 'Department', enableRef: false, enableCode: true },
  { value: 'company', label: 'Company default', enableRef: false, enableCode: false },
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
const _lp_end = [
];

const LeavePolicies = () => {
  const [policies, setPolicies] = useState([]);
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [meta, setMeta] = useState({ levels: [], grades: [], departments: [], roles: [], employees: [], leaveYearCycle: 'APRIL_MARCH', activeYearWindow: null, activeHalfWindow: null });
  const [savingCycle, setSavingCycle] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState(null);
  const [ruleModal, setRuleModal] = useState({ open: false, policy: null, rule: null });
  const [deleteConfirm, setDeleteConfirm] = useState({ show: false, id: null, type: '' });
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 8;
  const [activePolicyFilter, setActivePolicyFilter] = useState('all');

  const [formData, setFormData] = useState({
    leaveTypeRef: '',
    periodType: 'FISCAL_YEAR',
    carryForward: false,
    maxCarryForward: 0,
    prorateNewJoiner: true,
    sandwichRule: false,
    minServiceMonths: 0,
    halfYearCaps: { enabled: false, h1Max: 4, h2Max: 3 },
    cannotClubWith: [],
    maxAnnualUsage: '',
    encashmentMinYears: 0,
    isBirthdayLeave: false,
    allowSameDay: true,
    name: '',
  });

  const [ruleForm, setRuleForm] = useState({
    scopeType: 'employee',
    scopeRef: '',
    scopeCode: '',
    hasLimit: true,
    days: 12,
  });

  const [periodDropdownOpen, setPeriodDropdownOpen] = useState(false);
  const [paramDropdowns, setParamDropdowns] = useState({ scopeType: false, leaveType: false });

  const fetchAll = async () => {
    try {
      setLoading(true);
      const [policiesRes, typesRes, metaRes] = await Promise.all([
        api.get('/leave/admin/policies'),
        api.get('/leave-types'),
        api.get('/leave/admin/policies/meta'),
      ]);
      setPolicies(policiesRes.data.data);
      setLeaveTypes(typesRes.data.data);
      setMeta(metaRes.data.data);
    } catch (err) {
      toast.error('Failed to load leave policies');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAll();
  }, []);

  const handleChangeYearCycle = async (nextCycle) => {
    if (savingCycle || meta.leaveYearCycle === nextCycle) return;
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

  const isAprilMarch = (meta.leaveYearCycle || 'APRIL_MARCH') !== 'JAN_DEC';

  const formatPeriodBadge = (pt) => {
    if (pt === 'HALF_YEARLY') return isAprilMarch ? 'HALF-QUARTER (Apr–Sep / Oct–Mar)' : 'HALF-QUARTER (Jan–Jun / Jul–Dec)';
    if (pt === 'FISCAL_YEAR') return 'FISCAL YEAR (Apr–Mar)';
    if (pt === 'YEARLY') return isAprilMarch ? 'YEARLY (Apr–Mar)' : 'YEARLY (Jan–Dec)';
    if (pt === 'QUARTERLY') return isAprilMarch ? 'QUARTERLY (Apr–Mar)' : 'QUARTERLY (Jan–Dec)';
    return pt;
  };

  const typeById = (id) => leaveTypes.find((t) => t._id === id);
  const policyByType = (typeId) => policies.find((p) => p.leaveTypeRef === typeId);

  const filteredPolicies = useMemo(() => {
    const list = activePolicyFilter === 'all' ? policies : policies.filter((p) => p.status === activePolicyFilter);
    return [...list].sort((a, b) => (a.sequenceOrder || 999) - (b.sequenceOrder || 999));
    return policies.filter((p) => p.status === activePolicyFilter);
  }, [policies, activePolicyFilter]);

  const totalPages = Math.ceil(filteredPolicies.length / itemsPerPage);
  const paginatedPolicies = filteredPolicies.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const handleOpenModal = (policy = null) => {
    if (policy) {
      const lt = typeById(policy.leaveTypeRef);
      setEditingPolicy(policy);
      setFormData({
        leaveTypeRef: policy.leaveTypeRef,
        periodType: policy.periodType || 'YEARLY',
        carryForward: policy.carryForward || false,
        maxCarryForward: policy.maxCarryForward || 0,
        prorateNewJoiner: policy.prorateNewJoiner !== undefined ? policy.prorateNewJoiner : true,
        sandwichRule: Boolean(policy.sandwichRule),
        minServiceMonths: Number(policy.minServiceMonths) || 0,
        halfYearCaps: {
          enabled: Boolean(policy.halfYearCaps?.enabled),
          h1Max: Number(policy.halfYearCaps?.h1Max) || 4,
          h2Max: Number(policy.halfYearCaps?.h2Max) || 3,
        },
        cannotClubWith: Array.isArray(policy.cannotClubWith) ? policy.cannotClubWith : [],
        maxAnnualUsage: policy.maxAnnualUsage > 0 ? policy.maxAnnualUsage : '',
        encashmentMinYears: Number(policy.encashmentMinYears) || 0,
        isBirthdayLeave: Boolean(policy.isBirthdayLeave),
        allowSameDay: policy.allowSameDay !== false,
        allowedDays: Array.isArray(policy.allowedDays) ? policy.allowedDays : [],
        maxAdvanceDays: resolveMaxAdvance(lt, policy),
        sequenceOrder: policy.sequenceOrder || 1,
        name: policy.name || '',
      });
    } else {
      setEditingPolicy(null);
      setFormData({
        leaveTypeRef: '',
        periodType: 'FISCAL_YEAR',
        carryForward: false,
        maxCarryForward: 0,
        prorateNewJoiner: true,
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
        name: '',
      });
    }
    setShowModal(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      if (editingPolicy) {
        await api.put(`/leave/admin/policies/${editingPolicy._id}`, formData);
        toast.success('Leave policy updated');
      } else {
        if (!formData.leaveTypeRef) {
          toast.error('Please select a leave type');
          return;
        }
        await api.post('/leave/admin/policies', formData);
        toast.success('Leave policy created');
      }
      await fetchAll();
      setShowModal(false);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    try {
      if (deleteConfirm.type === 'policy') {
        await api.delete(`/leave/admin/policies/${deleteConfirm.id}`);
        toast.success('Policy deleted');
      } else if (deleteConfirm.type === 'rule') {
        await api.delete(`/leave/admin/policies/${ruleModal.policy._id}/rules/${deleteConfirm.id}`);
        toast.success('Rule deleted');
      }
      await fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
    } finally {
      setDeleteConfirm({ show: false, id: null, type: '' });
    }
  };

  const openRuleModal = (policy, rule = null) => {
    setRuleModal({ open: true, policy, rule });
    setRuleForm(
      rule
        ? { scopeType: rule.scopeType, scopeRef: rule.scopeRef || '', scopeCode: rule.scopeCode || '', hasLimit: rule.hasLimit !== false, days: rule.hasLimit === false ? 0 : rule.days }
        : { scopeType: 'employee', scopeRef: '', scopeCode: '', hasLimit: true, days: 12 }
    );
    setParamDropdowns({ scopeType: false, leaveType: false });
  };

  const submitRule = async (e) => {
    e.preventDefault();
    if (!ruleModal.policy) return;
    try {
      setSaving(true);
      const isRuleLimited = ruleForm.hasLimit !== false;
      const payload = {
        scopeType: ruleForm.scopeType,
        hasLimit: isRuleLimited,
        days: isRuleLimited ? Number(ruleForm.days || 0) : 0,
      };
      const def = SCOPE_TYPES.find((s) => s.value === ruleForm.scopeType);
      if (def.enableRef) payload.scopeRef = ruleForm.scopeRef;
      if (def.enableCode) payload.scopeCode = ruleForm.scopeCode;

      if (!payload.scopeRef && !payload.scopeCode && payload.scopeType !== 'company') {
        toast.error('Please select a value for this scope');
        return;
      }

      if (ruleModal.rule) {
        await api.put(`/leave/admin/policies/${ruleModal.policy._id}/rules/${ruleModal.rule._id}`, payload);
        toast.success('Rule updated');
      } else {
        await api.post(`/leave/admin/policies/${ruleModal.policy._id}/rules`, payload);
        toast.success('Rule added');
      }
      await fetchAll();
      setRuleModal({ open: false, policy: null, rule: null });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
    } finally {
      setSaving(false);
    }
  };

  const scopeDef = SCOPE_TYPES.find((s) => s.value === ruleForm.scopeType);
  const scopeOptions = {
    employee: (meta.employees.length ? meta.employees : []).map((u) => ({ value: u._id, label: `${u.name}${u.designation ? ` — ${u.designation}` : ''}` })),
    role: meta.roles.map((r) => ({ value: r, label: r })),
    level: meta.levels.map((l) => ({ value: l._id, label: l.name })),
    grade: meta.grades.map((g) => ({ value: g._id, label: g.name })),
    department: meta.departments.map((d) => ({ value: d.name, label: d.name })),
    company: [{ value: '_default', label: 'All employees (default)' }],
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
            <h2 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight m-0">Leave Policies</h2>
            <p className="text-slate-600 font-bold text-[13px] mt-2">Policy-driven entitlements — role, level, grade, department or per-employee rules</p>
          </div>
          <div className="flex items-center gap-3 w-full md:w-auto">
            <button
              onClick={() => api.get('/leave/admin/policies') && toast.success('Could not refresh')}
              className="hidden"
            />
            <button
              onClick={fetchAll}
              className="flex items-center justify-center gap-2 bg-white text-slate-600 border border-slate-200 px-4 py-3 rounded-2xl font-bold text-sm hover:bg-slate-50 transition-all active:scale-95 shadow-sm"
            >
              <RefreshCw size={18} />
              Refresh
            </button>
            <button
              className="flex flex-1 md:flex-none items-center justify-center gap-2 bg-indigo-600 text-white px-6 py-3 rounded-2xl font-bold text-sm shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all active:scale-95"
              onClick={() => handleOpenModal()}
            >
              <Plus size={18} />
              New Policy
            </button>
          </div>
        </div>

        {/* Company Leave Year Cycle Indicator & Switcher */}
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
              onClick={() => handleChangeYearCycle('APRIL_MARCH')}
              className={`px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all ${isAprilMarch ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'}`}
            >
              April – March
            </button>
            <button
              type="button"
              disabled={savingCycle}
              onClick={() => handleChangeYearCycle('JAN_DEC')}
              className={`px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all ${!isAprilMarch ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'}`}
            >
              Jan – Dec
            </button>
          </div>
        </div>

        <div className="bg-white rounded-[2.5rem] border border-slate-100 shadow-xl overflow-hidden">
          <div className="p-6 border-b border-slate-50 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {['all', 'active', 'inactive'].map((f) => (
                <button
                  key={f}
                  onClick={() => { setActivePolicyFilter(f); setCurrentPage(1); }}
                  className={`px-4 py-2 rounded-2xl text-xs font-bold transition-all ${activePolicyFilter === f ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-white text-slate-500 border border-slate-200 hover:bg-slate-50'}`}
                >
                  {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
            <span className="text-xs font-bold text-slate-500">{policies.length} policies</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse border border-slate-200">
              <thead>
                <tr className="bg-slate-50/30">
                  <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200 text-center">SEQUENCE</th>
                  <th className="px-6 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200 text-center">LEAVE TYPE</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">PERIOD</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">RULES</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">CARRY FWD</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">NEW JOINER</th>
                  <th className="px-6 py-4 text-center text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200">STATUS</th>
                  <th className="px-6 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest border border-slate-200 text-center">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {paginatedPolicies.map((p) => {
                  const lt = typeById(p.leaveTypeRef);
                  return (
                    <tr key={p._id} className="hover:bg-slate-50/50 transition-colors group">
                      <td className="px-4 py-5 text-center border border-slate-200">
                        <span className={`px-3 py-1 rounded-xl text-xs font-extrabold border ${(lt?.sequenceOrder || p.sequenceOrder || 1) === 1 ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-slate-50 text-slate-700 border-slate-200'}`}>
                          #{lt?.sequenceOrder || p.sequenceOrder || 1}
                        </span>
                      </td>
                      <td className="px-6 py-5 border border-slate-200">
                        <div className="flex items-center justify-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                            <Settings2 size={18} />
                          </div>
                          <div>
                            <p className="text-sm font-bold text-slate-900">{lt?.name || p.name || 'Leave type'}</p>
                            <p className="text-[11px] font-bold text-slate-500">{lt?.code || ''}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <div className="flex flex-col items-center gap-1">
                          <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold tracking-wider ${p.periodType === 'MONTHLY' ? 'bg-indigo-50 text-indigo-600' : p.periodType === 'QUARTERLY' ? 'bg-violet-50 text-violet-600' : p.periodType === 'HALF_YEARLY' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                            {formatPeriodBadge(p.periodType)}
                          </span>
                          {p.halfYearCaps?.enabled && (
                            <span className="text-[10px] font-bold text-slate-500">
                              H1: {p.halfYearCaps.h1Max} · H2: {p.halfYearCaps.h2Max}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <button
                          onClick={() => openRuleModal(p)}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-50 text-slate-600 hover:bg-indigo-600 hover:text-white transition-all shadow-sm"
                        >
                          {p.rules?.length || 0} rules
                        </button>
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <span className="text-sm font-bold text-slate-700">
                          {p.carryForward ? `Yes (max ${p.maxCarryForward})` : 'No'}
                        </span>
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold ${p.prorateNewJoiner ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>
                          {p.prorateNewJoiner ? 'Prorated' : 'Full'}
                        </span>
                      </td>
                      <td className="px-6 py-5 text-center border border-slate-200">
                        <span className={`px-3 py-1 rounded-full text-[10px] font-bold tracking-wider border ${p.status === 'active' ? 'bg-indigo-50 text-indigo-600 border-indigo-100' : 'bg-rose-50 text-rose-600 border-rose-100'}`}>
                          {p.status.toUpperCase()}
                        </span>
                      </td>
                      <td className="px-6 py-5 border border-slate-200">
                        <div className="flex justify-center gap-2">
                          <button
                            onClick={() => openRuleModal(p)}
                            className="p-2 rounded-xl bg-slate-50 text-slate-400 hover:bg-indigo-600 hover:text-white transition-all shadow-sm"
                            title="Manage rules"
                          >
                            <Settings2 size={14} />
                          </button>
                          <button
                            onClick={() => handleOpenModal(p)}
                            className="p-2 rounded-xl bg-slate-50 text-slate-400 hover:bg-indigo-600 hover:text-white transition-all shadow-sm"
                            title="Edit policy"
                          >
                            <Save size={14} />
                          </button>
                          <button
                            onClick={() => setDeleteConfirm({ show: true, id: p._id, type: 'policy' })}
                            className="p-2 rounded-xl bg-slate-50 text-slate-400 hover:bg-rose-600 hover:text-white transition-all shadow-sm"
                            title="Delete policy"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredPolicies.length === 0 && (
                  <tr>
                    <td colSpan="7" className="px-6 py-20 text-center border border-slate-200">
                      <div className="flex flex-col items-center">
                        <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center text-slate-300 mb-4">
                          <Settings2 size={32} />
                        </div>
                        <p className="text-slate-400 font-bold text-sm">No leave policies configured.</p>
                        <button onClick={() => handleOpenModal()} className="mt-4 text-indigo-600 font-bold text-sm flex items-center gap-1">
                          <Plus size={16} /> Create the first policy
                        </button>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {filteredPolicies.length > itemsPerPage && (
            <div className="flex justify-between items-center px-8 py-5 bg-slate-50/50 border-t border-slate-100">
              <span className="text-xs font-bold text-slate-500">
                Showing {(currentPage - 1) * itemsPerPage + 1} to {Math.min(currentPage * itemsPerPage, filteredPolicies.length)} of {filteredPolicies.length} entries
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="w-8 h-8 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50 transition-all shadow-sm"
                >
                  <ChevronLeft size={16} />
                </button>
                <span className="text-sm font-bold text-slate-700 px-2">{currentPage} / {totalPages}</span>
                <button
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="w-8 h-8 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50 transition-all shadow-sm"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Policy create/edit modal ── */}
      <AnimatePresence>
        {showModal && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-white w-full max-w-2xl max-h-[95vh] overflow-y-auto rounded-2xl shadow-2xl flex flex-col"
            >
              <div className="px-8 py-6 border-b border-slate-100 flex justify-between items-center bg-white z-10 shrink-0 sticky top-0">
                <div>
                  <h3 className="text-xl font-bold text-slate-900 tracking-tighter m-0">
                    {editingPolicy ? 'Edit Leave Policy' : 'New Leave Policy'}
                  </h3>
                  <p className="text-[11px] font-bold text-slate-500 mt-1">Allocation period, carry-forward and new-joiner proration</p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="w-10 h-10 rounded-xl bg-white border border-slate-100 text-slate-400 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500 hover:border-rose-100 transition-all shadow-sm"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="p-8">
                <form onSubmit={handleSubmit} className="space-y-6">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2 col-span-2">
                      <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Leave Type</label>
                      <div className="relative" ref={null}>
                        <div
                          onClick={() => setParamDropdowns({ ...paramDropdowns, leaveType: !paramDropdowns.leaveType })}
                          className={`w-full flex items-center justify-between px-5 py-4 rounded-2xl cursor-pointer border-2 transition-all ${paramDropdowns.leaveType ? 'border-indigo-100 bg-white' : 'border-transparent bg-slate-50 hover:border-indigo-50'}`}
                        >
                          <span className="text-sm font-bold text-slate-800">
                            {formData.leaveTypeRef ? typeById(formData.leaveTypeRef)?.name || 'Selected type' : 'Select a leave type...'}
                          </span>
                          <ChevronDown size={18} className={`text-slate-400 transition-transform ${paramDropdowns.leaveType ? 'rotate-180' : ''}`} />
                        </div>
                        <AnimatePresence>
                          {paramDropdowns.leaveType && (
                            <motion.div
                              initial={{ opacity: 0, y: 10, scale: 0.95 }}
                              animate={{ opacity: 1, y: 10, scale: 1 }}
                              exit={{ opacity: 0, y: 10, scale: 0.95 }}
                              className="absolute left-0 right-0 top-full mt-2 bg-white border border-slate-100 rounded-2xl shadow-xl z-50 overflow-hidden p-2 max-h-60 overflow-y-auto"
                            >
                              {leaveTypes.map((t) => (
                                <div
                                  key={t._id}
                                  onClick={() => {
                                    setFormData({
                                      ...formData,
                                      leaveTypeRef: t._id,
                                      maxAdvanceDays: !editingPolicy ? resolveMaxAdvance(t, null) : formData.maxAdvanceDays,
                                    });
                                    setParamDropdowns({ ...paramDropdowns, leaveType: false });
                                  }}
                                  className={`flex items-center justify-between px-4 py-3 rounded-xl cursor-pointer transition-all ${formData.leaveTypeRef === t._id ? 'bg-indigo-50 text-indigo-700' : 'hover:bg-slate-50 text-slate-700'}`}
                                >
                                  <span className="text-sm font-bold">{t.name} <span className="text-slate-400 font-bold text-xs ml-1">{t.code}</span></span>
                                  {formData.leaveTypeRef === t._id && <Check size={16} className="text-indigo-600" />}
                                </div>
                              ))}
                              {leaveTypes.length === 0 && (
                                <p className="text-center text-slate-400 font-bold text-sm py-4">No leave types. Create one first.</p>
                              )}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Allocation Period</label>
                      <div className="relative">
                        <div
                          onClick={() => setPeriodDropdownOpen(!periodDropdownOpen)}
                          className={`w-full flex items-center justify-between px-5 py-4 rounded-2xl cursor-pointer border-2 transition-all ${periodDropdownOpen ? 'border-indigo-100 bg-white' : 'border-transparent bg-slate-50 hover:border-indigo-50'}`}
                        >
                          <span className="text-sm font-bold text-slate-800">
                            {formData.periodType === 'HALF_YEARLY'
                              ? (isAprilMarch ? 'Half-Quarter (Apr–Sep / Oct–Mar)' : 'Half-Quarter (Jan–Jun / Jul–Dec)')
                              : formData.periodType === 'FISCAL_YEAR'
                                ? 'Fiscal Year (Apr–Mar)'
                                : formData.periodType === 'YEARLY'
                                  ? (isAprilMarch ? 'Yearly (Apr–Mar)' : 'Yearly (Jan–Dec)')
                                  : formData.periodType}
                          </span>
                          <ChevronDown size={18} className={`text-slate-400 transition-transform ${periodDropdownOpen ? 'rotate-180' : ''}`} />
                        </div>
                        <AnimatePresence>
                          {periodDropdownOpen && (
                            <motion.div
                              initial={{ opacity: 0, y: 10, scale: 0.95 }}
                              animate={{ opacity: 1, y: 10, scale: 1 }}
                              exit={{ opacity: 0, y: 10, scale: 0.95 }}
                              className="absolute left-0 right-0 top-full mt-2 bg-white border border-slate-100 rounded-2xl shadow-xl z-50 overflow-hidden p-2"
                            >
                              {[
                                { value: 'MONTHLY', label: 'Monthly' },
                                { value: 'QUARTERLY', label: 'Quarterly (3 Months)' },
                                { value: 'HALF_YEARLY', label: isAprilMarch ? 'Half-Quarter (6 Months: Apr–Sep / Oct–Mar)' : 'Half-Quarter (6 Months: Jan–Jun / Jul–Dec)' },
                                { value: 'YEARLY', label: isAprilMarch ? 'Yearly (Apr–Mar)' : 'Yearly (Jan–Dec)' },
                                { value: 'FISCAL_YEAR', label: 'Fiscal Year (Apr–Mar)' },
                              ].map((pt) => (
                                <div
                                  key={pt.value}
                                  onClick={() => { setFormData({ ...formData, periodType: pt.value }); setPeriodDropdownOpen(false); }}
                                  className={`flex items-center justify-between px-4 py-3 rounded-xl cursor-pointer transition-all ${formData.periodType === pt.value ? 'bg-indigo-50 text-indigo-700' : 'hover:bg-slate-50 text-slate-700'}`}
                                >
                                  <span className="text-sm font-bold">{pt.label}</span>
                                  {formData.periodType === pt.value && <Check size={16} className="text-indigo-600" />}
                                </div>
                              ))}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Sequence No. (1 = App Default)</label>
                      <input
                        type="number"
                        min="1"
                        value={formData.sequenceOrder ?? 1}
                        onChange={(e) => setFormData({ ...formData, sequenceOrder: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                        className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
                      />
                    </div>

                    <div className="space-y-2 col-span-2">
                      <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Label</label>
                      <input
                        type="text"
                        value={formData.name}
                        onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                        className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
                        placeholder="e.g., Manager policy"
                      />
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div className="flex items-center justify-between p-5 rounded-2xl border border-slate-100 bg-slate-50/50">
                      <div>
                        <p className="text-sm font-bold text-slate-800">Carry forward</p>
                        <p className="text-[11px] font-bold text-slate-500">Unused days roll into the next period</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, carryForward: !formData.carryForward })}
                        className={`w-12 h-7 rounded-full transition-all relative ${formData.carryForward ? 'bg-indigo-600' : 'bg-slate-200'}`}
                      >
                        <span className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${formData.carryForward ? 'left-6' : 'left-1'}`} />
                      </button>
                    </div>

                    {formData.carryForward && (
                      <div className="space-y-2 animate-fade-up">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Max carry-forward days</label>
                        <input
                          type="number"
                          value={formData.maxCarryForward}
                          onChange={(e) => setFormData({ ...formData, maxCarryForward: parseInt(e.target.value) || 0 })}
                          className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
                        />
                      </div>
                    )}

                    <div className="flex items-center justify-between p-5 rounded-2xl border border-slate-100 bg-slate-50/50">
                      <div>
                        <p className="text-sm font-bold text-slate-800">Allow Same-Day Leave Application</p>
                        <p className="text-[11px] font-bold text-slate-500">When OFF, employees cannot apply for today&apos;s date (must apply at least 1 day in advance)</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, allowSameDay: formData.allowSameDay === false ? true : false })}
                        className={`w-12 h-7 rounded-full transition-all relative shrink-0 ${formData.allowSameDay !== false ? 'bg-indigo-600' : 'bg-slate-200'}`}
                      >
                        <span className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${formData.allowSameDay !== false ? 'left-6' : 'left-1'}`} />
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-5 rounded-2xl border border-slate-100 bg-slate-50/50">
                      <div>
                        <p className="text-sm font-bold text-slate-800">Sandwich Leave Policy</p>
                        <p className="text-[11px] font-bold text-slate-500">Intervening weekly offs / holidays between leaves (e.g. Sat &amp; Mon) also deduct from balance</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, sandwichRule: !formData.sandwichRule })}
                        className={`w-12 h-7 rounded-full transition-all relative shrink-0 ${formData.sandwichRule ? 'bg-indigo-600' : 'bg-slate-200'}`}
                      >
                        <span className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${formData.sandwichRule ? 'left-6' : 'left-1'}`} />
                      </button>
                    </div>

                    <div className="p-5 rounded-2xl border border-slate-100 bg-slate-50/50 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm font-bold text-slate-800">
                            Half-Quarter Utilization Caps ({isAprilMarch ? 'Apr–Sep / Oct–Mar' : 'Jan–Jun / Jul–Dec'})
                          </p>
                          <p className="text-[11px] font-bold text-slate-500">
                            Cap usage per 6-month half-quarter for any leave type (e.g. max 4 in H1, 3 in H2)
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setFormData({
                            ...formData,
                            halfYearCaps: { ...(formData.halfYearCaps || { h1Max: 4, h2Max: 3 }), enabled: !formData.halfYearCaps?.enabled }
                          })}
                          className={`w-12 h-7 rounded-full transition-all relative shrink-0 ${formData.halfYearCaps?.enabled ? 'bg-indigo-600' : 'bg-slate-200'}`}
                        >
                          <span className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${formData.halfYearCaps?.enabled ? 'left-6' : 'left-1'}`} />
                        </button>
                      </div>
                      {formData.halfYearCaps?.enabled && (
                        <div className="grid grid-cols-2 gap-3 pt-1">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 block mb-1">
                              {isAprilMarch ? 'Apr – Sep Max (H1)' : 'Jan – Jun Max (H1)'}
                            </label>
                            <input
                              type="number"
                              min="0"
                              value={formData.halfYearCaps.h1Max}
                              onChange={(e) => setFormData({
                                ...formData,
                                halfYearCaps: { ...formData.halfYearCaps, h1Max: Math.max(0, parseInt(e.target.value, 10) || 0) }
                              })}
                              className="w-full bg-white border border-slate-200 px-3 py-2 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 block mb-1">
                              {isAprilMarch ? 'Oct – Mar Max (H2)' : 'Jul – Dec Max (H2)'}
                            </label>
                            <input
                              type="number"
                              min="0"
                              value={formData.halfYearCaps.h2Max}
                              onChange={(e) => setFormData({
                                ...formData,
                                halfYearCaps: { ...formData.halfYearCaps, h2Max: Math.max(0, parseInt(e.target.value, 10) || 0) }
                              })}
                              className="w-full bg-white border border-slate-200 px-3 py-2 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      <div className="p-4 rounded-2xl border border-slate-100 bg-slate-50/50 space-y-1.5">
                        <label className="text-[10px] font-bold text-slate-500 block">Min Service (Months)</label>
                        <input
                          type="number"
                          min="0"
                          value={formData.minServiceMonths ?? 0}
                          onChange={(e) => setFormData({ ...formData, minServiceMonths: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                          placeholder="0 (e.g. 3)"
                          className="w-full bg-white border border-slate-200 px-3 py-2 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                        />
                      </div>
                      <div className="p-4 rounded-2xl border border-slate-100 bg-slate-50/50 space-y-1.5">
                        <label className="text-[10px] font-bold text-slate-500 block">Annual Usage Cap</label>
                        <input
                          type="number"
                          min="0"
                          value={formData.maxAnnualUsage ?? ''}
                          onChange={(e) => setFormData({ ...formData, maxAnnualUsage: e.target.value === '' ? '' : Math.max(0, parseInt(e.target.value, 10) || 0) })}
                          placeholder="None"
                          className="w-full bg-white border border-slate-200 px-3 py-2 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                        />
                      </div>
                      <div className="p-4 rounded-2xl border border-slate-100 bg-slate-50/50 space-y-1.5">
                        <label className="text-[10px] font-bold text-slate-500 block">Encash After (Yrs)</label>
                        <input
                          type="number"
                          min="0"
                          value={formData.encashmentMinYears ?? 0}
                          onChange={(e) => setFormData({ ...formData, encashmentMinYears: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                          placeholder="0 (e.g. 3)"
                          className="w-full bg-white border border-slate-200 px-3 py-2 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-400"
                        />
                      </div>
                    </div>

                    <div className="p-5 rounded-2xl border border-slate-100 bg-slate-50/50 space-y-2.5">
                      <div>
                        <p className="text-sm font-bold text-slate-800">Cannot Be Clubbed With</p>
                        <p className="text-[11px] font-bold text-slate-500">Select leave types that cannot be adjacent to or combined with this leave</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {leaveTypes
                          .filter((t) => t._id !== formData.leaveTypeRef)
                          .map((t) => {
                            const code = String(t.code || '').toUpperCase();
                            const selected = (formData.cannotClubWith || []).includes(code);
                            return (
                              <button
                                key={t._id}
                                type="button"
                                onClick={() => {
                                  const cur = formData.cannotClubWith || [];
                                  const next = selected ? cur.filter((c) => c !== code) : [...cur, code];
                                  setFormData({ ...formData, cannotClubWith: next });
                                }}
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${selected ? 'bg-rose-600 text-white border-rose-600' : 'bg-white text-slate-700 border-slate-200'}`}
                              >
                                {t.name} ({code})
                              </button>
                            );
                          })}
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-5 rounded-2xl border border-slate-100 bg-slate-50/50">
                      <div>
                        <p className="text-sm font-bold text-slate-800">Birthday Leave Rules</p>
                        <p className="text-[11px] font-bold text-slate-500">Must be availed on actual DOB only; automatically lapses if DOB falls on weekly off / holiday</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, isBirthdayLeave: !formData.isBirthdayLeave })}
                        className={`w-12 h-7 rounded-full transition-all relative shrink-0 ${formData.isBirthdayLeave ? 'bg-indigo-600' : 'bg-slate-200'}`}
                      >
                        <span className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${formData.isBirthdayLeave ? 'left-6' : 'left-1'}`} />
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-5 rounded-2xl border border-slate-100 bg-slate-50/50">
                      <div>
                        <p className="text-sm font-bold text-slate-800">Prorate new joiners</p>
                        <p className="text-[11px] font-bold text-slate-500">Entitlement is prorated for employees joining mid-period</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, prorateNewJoiner: !formData.prorateNewJoiner })}
                        className={`w-12 h-7 rounded-full transition-all relative ${formData.prorateNewJoiner ? 'bg-indigo-600' : 'bg-slate-200'}`}
                      >
                        <span className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${formData.prorateNewJoiner ? 'left-6' : 'left-1'}`} />
                      </button>
                    </div>
                  </div>

                  <div className="p-5 rounded-2xl border border-slate-100 bg-slate-50/50 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-bold text-slate-800">Allowed Days of the Month</p>
                        <p className="text-[11px] font-bold text-slate-500">Restrict this leave to specific day(s) (e.g. Saturday only)</p>
                      </div>
                      <span className="px-2.5 py-1 rounded-xl text-[10px] font-extrabold bg-indigo-50 text-indigo-600 border border-indigo-200">
                        {(formData.allowedDays || []).length > 0 ? `Only: ${formData.allowedDays.join(', ')}` : 'All Days'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, allowedDays: [] })}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${(formData.allowedDays || []).length === 0 ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200'}`}
                      >
                        All Days
                      </button>
                      {DAYS_OF_WEEK.map((day) => {
                        const isSel = (formData.allowedDays || []).includes(day);
                        return (
                          <button
                            key={day}
                            type="button"
                            onClick={() => {
                              const cur = (formData.allowedDays || []).filter(d => d && d !== 'All');
                              const next = cur.includes(day) ? cur.filter(d => d !== day) : [...cur, day];
                              setFormData({ ...formData, allowedDays: next.length >= 7 ? [] : next });
                            }}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${isSel ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200'}`}
                          >
                            {day}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="p-5 rounded-2xl border border-slate-100 bg-slate-50/50 space-y-3">
                    <div className="flex items-center justify-between flex-wrap gap-3">
                      <div>
                        <p className="text-sm font-bold text-slate-800">Max Advance Application Days</p>
                        <p className="text-[11px] font-bold text-slate-500">Limit how many days ahead from today employees can apply (e.g. 7 days max)</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setFormData({ ...formData, maxAdvanceDays: 0 })}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${!(formData.maxAdvanceDays > 0) ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200'}`}
                        >
                          No Limit
                        </button>
                        <button
                          type="button"
                          onClick={() => setFormData({ ...formData, maxAdvanceDays: formData.maxAdvanceDays > 0 ? formData.maxAdvanceDays : 7 })}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${formData.maxAdvanceDays > 0 ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200'}`}
                        >
                          Max Days
                        </button>
                        {formData.maxAdvanceDays > 0 && (
                          <input
                            type="number"
                            min="1"
                            value={formData.maxAdvanceDays}
                            onChange={(e) => setFormData({ ...formData, maxAdvanceDays: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                            className="w-20 bg-white border border-slate-200 px-3 py-1.5 rounded-xl text-xs font-extrabold text-center text-indigo-600 outline-none focus:border-indigo-400"
                          />
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex gap-4 pt-4">
                    <button
                      type="button"
                      onClick={() => setShowModal(false)}
                      className="flex-1 bg-slate-50 text-slate-500 font-bold py-4 rounded-2xl hover:bg-slate-100 transition-all active:scale-95"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="flex-[2] py-4 bg-indigo-600 text-white rounded-2xl font-bold text-sm shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                      {editingPolicy ? 'Update Policy' : 'Create Policy'}
                    </button>
                  </div>
                </form>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Rules manager modal ── */}
      <AnimatePresence>
        {ruleModal.open && ruleModal.policy && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-white w-full max-w-3xl max-h-[95vh] overflow-y-auto rounded-2xl shadow-2xl flex flex-col"
            >
              <div className="px-8 py-6 border-b border-slate-100 flex justify-between items-center bg-white z-10 shrink-0 sticky top-0">
                <div>
                  <h3 className="text-xl font-bold text-slate-900 tracking-tighter m-0">
                    Entitlement Rules — {typeById(ruleModal.policy.leaveTypeRef)?.name || 'Policy'}
                  </h3>
                  <p className="text-[11px] font-bold text-slate-500 mt-1">
                    Priority: Employee &gt; Role &gt; Level &gt; Grade &gt; Department &gt; Company default
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRuleModal({ open: false, policy: null, rule: null })}
                  className="w-10 h-10 rounded-xl bg-white border border-slate-100 text-slate-400 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500 hover:border-rose-100 transition-all shadow-sm"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="p-8">
                <form onSubmit={submitRule} className="grid grid-cols-12 gap-3 items-end mb-6">
                  <div className="col-span-3 space-y-2">
                    <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Scope</label>
                    <div className="relative">
                      <div
                        onClick={() => setParamDropdowns({ ...paramDropdowns, scopeType: !paramDropdowns.scopeType })}
                        className="w-full flex items-center justify-between px-3 py-3 rounded-2xl cursor-pointer border-2 border-transparent bg-slate-50 hover:border-indigo-50"
                      >
                        <span className="text-xs font-bold text-slate-800">{scopeDef.label}</span>
                        <ChevronDown size={14} className={`text-slate-400 transition-transform ${paramDropdowns.scopeType ? 'rotate-180' : ''}`} />
                      </div>
                      <AnimatePresence>
                        {paramDropdowns.scopeType && (
                          <motion.div
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 10 }}
                            exit={{ opacity: 0, y: 10 }}
                            className="absolute left-0 right-0 top-full mt-2 bg-white border border-slate-100 rounded-2xl shadow-xl z-50 overflow-hidden p-2"
                          >
                            {SCOPE_TYPES.map((s) => (
                              <div
                                key={s.value}
                                onClick={() => {
                                  setRuleForm({ ...ruleForm, scopeType: s.value, scopeRef: s.enableRef && scopeOptions[s.value]?.[0]?.value || null, scopeCode: s.enableCode && scopeOptions[s.value]?.[0]?.value || null });
                                  setParamDropdowns({ ...paramDropdowns, scopeType: false });
                                }}
                                className={`px-3 py-2 rounded-xl cursor-pointer transition-all text-xs font-bold ${ruleForm.scopeType === s.value ? 'bg-indigo-50 text-indigo-700' : 'hover:bg-slate-50 text-slate-700'}`}
                              >
                                {s.label}
                              </div>
                            ))}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>

                  <div className="col-span-4 space-y-2">
                    <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Value</label>
                    <select
                      value={scopeDef.enableRef ? ruleForm.scopeRef : ruleForm.scopeCode}
                      onChange={(e) => {
                        if (scopeDef.enableRef) setRuleForm({ ...ruleForm, scopeRef: e.target.value });
                        else setRuleForm({ ...ruleForm, scopeCode: e.target.value });
                      }}
                      className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 px-3 py-3 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
                    >
                      {(scopeOptions[ruleForm.scopeType] || []).map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>

                  <div className="col-span-2 space-y-1">
                    <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Limit</label>
                    <button
                      type="button"
                      onClick={() => setRuleForm({ ...ruleForm, hasLimit: !ruleForm.hasLimit })}
                      className={`w-full py-3 px-2 rounded-2xl text-xs font-bold transition-all border ${ruleForm.hasLimit ? 'bg-indigo-50 text-indigo-700 border-indigo-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}
                    >
                      {ruleForm.hasLimit ? 'Capped' : 'No Limit'}
                    </button>
                  </div>

                  {ruleForm.hasLimit && (
                    <div className="col-span-2 space-y-2">
                      <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Days</label>
                      <input
                        type="number"
                        value={ruleForm.days}
                        onChange={(e) => setRuleForm({ ...ruleForm, days: e.target.value })}
                        className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 px-3 py-3 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
                      />
                    </div>
                  )}

                  <div className={ruleForm.hasLimit ? 'col-span-2' : 'col-span-4'}>
                    <button
                      type="submit"
                      disabled={saving}
                      className="w-full py-3 bg-indigo-600 text-white rounded-2xl font-bold text-sm shadow-lg shadow-indigo-100 hover:bg-indigo-700 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {saving ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
                      {ruleModal.rule ? 'Update' : 'Add Rule'}
                    </button>
                  </div>
                </form>

                <div className="space-y-2">
                  {ruleModal.policy.rules?.map((r) => {
                    const def = SCOPE_TYPES.find((s) => s.value === r.scopeType);
                    const val = def?.enableRef ? r.scopeRef : r.scopeCode || (r.scopeType === 'company' ? 'All employees' : r.scopeCode);
                    return (
                      <div key={r._id} className="flex items-center justify-between p-4 rounded-2xl border border-slate-100 bg-slate-50/40">
                        <div className="flex items-center gap-3">
                          <span className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-indigo-50 text-indigo-600">
                            {def?.label || r.scopeType}
                          </span>
                          <span className="text-sm font-bold text-slate-800">{val}</span>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-sm font-bold text-slate-500">{r.hasLimit === false ? 'No Limit' : `${r.days} days`}</span>
                          <button
                            onClick={() => openRuleModal(ruleModal.policy, r)}
                            className="p-2 rounded-xl bg-white text-slate-400 hover:bg-indigo-600 hover:text-white transition-all shadow-sm"
                          >
                            <Save size={14} />
                          </button>
                          <button
                            onClick={() => setDeleteConfirm({ show: true, id: r._id, type: 'rule' })}
                            className="p-2 rounded-xl bg-white text-slate-400 hover:bg-rose-600 hover:text-white transition-all shadow-sm"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {(!ruleModal.policy.rules || ruleModal.policy.rules.length === 0) && (
                    <p className="text-center text-slate-400 font-bold text-sm py-8">
                      No rules yet. Add one above — employee-specific rules take the highest priority.
                    </p>
                  )}
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {deleteConfirm.show && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
            <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white w-full max-w-sm rounded-3xl shadow-2xl p-6 flex flex-col items-center text-center">
              <div className="w-16 h-16 bg-rose-50 text-rose-500 rounded-full flex items-center justify-center mb-4">
                <AlertTriangle size={32} />
              </div>
              <h3 className="text-xl font-bold text-slate-900 mb-2">Confirm Deletion</h3>
              <p className="text-sm font-medium text-slate-500 mb-6">
                {deleteConfirm.type === 'policy'
                  ? 'This will delete the policy and all its entitlement rules. Leave type and history are unaffected.'
                  : 'Are you sure you want to delete this entitlement rule?'}
              </p>
              <div className="flex w-full gap-3">
                <button onClick={() => setDeleteConfirm({ show: false, id: null, type: '' })} className="flex-1 py-3 bg-slate-50 text-slate-600 rounded-xl font-bold text-sm hover:bg-slate-100 transition-all">
                  Cancel
                </button>
                <button onClick={handleDelete} className="flex-1 py-3 bg-rose-500 text-white rounded-xl font-bold text-sm shadow-lg shadow-rose-200 hover:bg-rose-600 transition-all">
                  Delete
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};

export default LeavePolicies;