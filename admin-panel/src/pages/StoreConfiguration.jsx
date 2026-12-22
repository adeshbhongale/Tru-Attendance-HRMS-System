import {
  Building2,
  ClipboardCheck,
  Info,
  Loader2,
  Plus,
  Printer,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  Users,
  Warehouse,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axios';

const getDisplayName = (u) => (u?.name || u?.fullName || 'Unnamed User').trim();

const StoreConfiguration = () => {
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(true);

  const [departments, setDepartments] = useState([]);
  const [users, setUsers] = useState([]);

  const [formData, setFormData] = useState({
    department: '',
    teamLead: '',
    employees: [],
    escalationAllowed: [],
    managementApprovers: [],
    dispatchChecklist: [],
    returnChecklist: [],
    printerTypes: [],
  });

  const [newChecklistItems, setNewChecklistItems] = useState({ dispatch: '', return: '' });
  const [newPrinterType, setNewPrinterType] = useState('');
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [mgtApproverSearch, setMgtApproverSearch] = useState('');

  const userMap = useMemo(() => {
    const map = new Map();
    users.forEach((u) => {
      if (u?._id) map.set(String(u._id), u);
    });
    return map;
  }, [users]);

  const filteredEmployees = useMemo(() => {
    const q = employeeSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        getDisplayName(u).toLowerCase().includes(q) ||
        String(u.employeeIdCode || '').toLowerCase().includes(q)
    );
  }, [users, employeeSearch]);

  const filteredMgtApprovers = useMemo(() => {
    const q = mgtApproverSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        getDisplayName(u).toLowerCase().includes(q) ||
        String(u.employeeIdCode || '').toLowerCase().includes(q) ||
        String(u.role || '').toLowerCase().includes(q)
    );
  }, [users, mgtApproverSearch]);

  useEffect(() => {
    fetchInitialData();
  }, []);

  const fetchInitialData = async () => {
    setFetching(true);
    try {
      const [depRes, userRes, confRes] = await Promise.all([
        api.get('/departments'),
        api.get('/employees?limit=500'),
        api.get('/store-config').catch(() => ({ data: { data: null } })),
      ]);

      setDepartments(depRes.data?.data || []);
      setUsers(userRes.data?.data || userRes.data?.employees || []);

      const conf = confRes.data?.data;
      if (conf) {
        setFormData({
          department: conf.department?._id || conf.department || '',
          teamLead: conf.teamLead?._id || conf.teamLead || '',
          employees: conf.employees?.map((e) => e._id || e) || [],
          escalationAllowed: conf.escalationAllowed?.map((e) => e._id || e) || [],
          managementApprovers: conf.managementApprovers?.map((e) => e._id || e) || [],
          dispatchChecklist: conf.dispatchChecklist || [],
          returnChecklist: conf.returnChecklist || [],
          printerTypes: Array.isArray(conf.printerTypes) ? conf.printerTypes : [],
        });
      }
    } catch (err) {
      console.error(err);
      toast.error('Failed to load initial data');
    } finally {
      setFetching(false);
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleMultiSelect = (name, value) => {
    setFormData((prev) => {
      const arr = prev[name];
      if (arr.includes(value)) {
        return { ...prev, [name]: arr.filter((id) => id !== value) };
      }
      return { ...prev, [name]: [...arr, value] };
    });
  };

  const addChecklistItem = (type) => {
    const item = newChecklistItems[type].trim();
    if (!item) return;
    setFormData((prev) => ({
      ...prev,
      [`${type}Checklist`]: [...prev[`${type}Checklist`], item],
    }));
    setNewChecklistItems((prev) => ({ ...prev, [type]: '' }));
  };

  const removeChecklistItem = (type, index) => {
    setFormData((prev) => {
      const list = [...prev[`${type}Checklist`]];
      list.splice(index, 1);
      return { ...prev, [`${type}Checklist`]: list };
    });
  };

  const addPrinterType = () => {
    const val = newPrinterType.trim();
    if (!val) return;
    if (formData.printerTypes.some((p) => p.toLowerCase() === val.toLowerCase())) {
      toast.error('This printer type is already added');
      return;
    }
    setFormData((prev) => ({
      ...prev,
      printerTypes: [...prev.printerTypes, val],
    }));
    setNewPrinterType('');
  };

  const removePrinterType = (index) => {
    setFormData((prev) => {
      const list = [...prev.printerTypes];
      list.splice(index, 1);
      return { ...prev, printerTypes: list };
    });
  };

  const handleSave = async () => {
    if (!formData.department) {
      toast.error('Please select a Store Department');
      return;
    }
    if (!formData.teamLead) {
      toast.error('Please select a Team Lead / Manager');
      return;
    }
    try {
      setLoading(true);
      await api.post('/store-config', formData);
      toast.success('Store configuration saved successfully');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save configuration');
    } finally {
      setLoading(false);
    }
  };

  if (fetching) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-16 flex flex-col items-center justify-center gap-3 text-slate-500">
        <Loader2 size={28} className="animate-spin text-indigo-600" />
        <p className="text-sm font-medium">Loading store configuration...</p>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6 animate-fade-in">
      {/* Page Header */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0">
            <Warehouse size={22} className="text-indigo-600" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              Store Workflow Configuration
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Manage store department, leadership, approval roles, and dispatch/return verification checklists.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-5 py-2.5 rounded-xl text-sm font-semibold transition-all shadow-sm shadow-indigo-200 shrink-0 cursor-pointer"
        >
          {loading ? <Loader2 size={17} className="animate-spin" /> : <Save size={17} />}
          {loading ? 'Saving...' : 'Save Configuration'}
        </button>
      </div>

      {/* Info Notice */}
      <div className="flex items-start gap-3 bg-indigo-50/70 border border-indigo-100 rounded-xl px-4 py-3 text-xs sm:text-sm text-indigo-900">
        <Info size={16} className="text-indigo-600 shrink-0 mt-0.5" />
        <span>
          Tally Prime server URL, company name, godown name, voucher types, and GST ledgers are managed in{' '}
          <strong className="font-semibold">Tally Configuration</strong>.
        </span>
      </div>

      {/* Section 1: Store Department & Team Lead */}
      <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-indigo-100/80 text-indigo-600 flex items-center justify-center shrink-0">
            <Building2 size={17} />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-800">Department & Leadership</h2>
            <p className="text-xs text-slate-500">Primary store department and final approval authority</p>
          </div>
        </div>

        <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">
              Store Department <span className="text-red-500">*</span>
            </label>
            <select
              name="department"
              value={formData.department}
              onChange={handleChange}
              className="w-full bg-white border border-slate-200 rounded-xl px-4 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none transition-all"
            >
              <option value="">Select Store Department</option>
              {departments.map((d) => (
                <option key={d._id} value={d._id}>
                  {d.name}
                </option>
              ))}
            </select>
            <p className="text-xs text-slate-500 mt-1.5">
              Department responsible for material inventory, dispatch, and returns.
            </p>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">
              Team Lead / Manager <span className="text-red-500">*</span>
            </label>
            <select
              name="teamLead"
              value={formData.teamLead}
              onChange={handleChange}
              className="w-full bg-white border border-slate-200 rounded-xl px-4 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none transition-all"
            >
              <option value="">Select Team Lead / Manager</option>
              {users.map((u) => (
                <option key={u._id} value={u._id}>
                  {getDisplayName(u)} ({u.employeeIdCode || 'N/A'})
                </option>
              ))}
            </select>
            <p className="text-xs text-slate-500 mt-1.5">
              Performs the final checklist review and approves store dispatch & return vouchers.
            </p>
          </div>
        </div>
      </section>

      {/* Section 2: Store Employees & Management Approvers (Balanced 2-Column Cards) */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Store Employees Card */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-teal-100/80 text-teal-600 flex items-center justify-center shrink-0">
                <Users size={17} />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-800">Store Employees</h2>
                <p className="text-xs text-slate-500 truncate">
                  Staff authorized to handle store tasks & inventory
                </p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-700 border border-teal-200 shrink-0">
              {formData.employees.length} selected
            </span>
          </div>

          <div className="p-5 flex-1 flex flex-col gap-4">
            {/* Search Box */}
            <div className="relative">
              <Search size={15} className="text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Search employee by name or ID..."
                value={employeeSearch}
                onChange={(e) => setEmployeeSearch(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-9 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 outline-none transition-all"
              />
              {employeeSearch && (
                <button
                  type="button"
                  onClick={() => setEmployeeSearch('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {/* Selected Chips */}
            {formData.employees.length > 0 && (
              <div className="flex flex-wrap gap-1.5 p-2.5 bg-teal-50/40 border border-teal-100 rounded-xl max-h-24 overflow-y-auto">
                {formData.employees.map((empId) => {
                  const emp = userMap.get(String(empId));
                  if (!emp) return null;
                  return (
                    <span
                      key={`sel-${emp._id}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-white text-teal-800 border border-teal-200 shadow-2xs"
                    >
                      {getDisplayName(emp)}
                      <button
                        type="button"
                        onClick={() => handleMultiSelect('employees', emp._id)}
                        className="text-teal-500 hover:text-teal-800 focus:outline-none cursor-pointer"
                        aria-label={`Remove ${getDisplayName(emp)}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            {/* Scrollable Employee List */}
            <div className="h-60 overflow-y-auto bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              {filteredEmployees.map((u) => {
                const checked = formData.employees.includes(u._id);
                return (
                  <label
                    key={`emp-${u._id}`}
                    className={`flex items-center gap-3 px-3.5 py-2.5 cursor-pointer transition-colors ${
                      checked ? 'bg-teal-50/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleMultiSelect('employees', u._id)}
                      className="w-4 h-4 text-teal-600 rounded border-slate-300 focus:ring-teal-500 shrink-0"
                    />
                    <span className="text-sm font-medium text-slate-700 flex-1 truncate">
                      {getDisplayName(u)}
                    </span>
                    <span className="text-xs text-slate-400 font-mono shrink-0">
                      {u.employeeIdCode || 'N/A'}
                    </span>
                  </label>
                );
              })}
              {filteredEmployees.length === 0 && (
                <div className="h-full flex items-center justify-center text-xs text-slate-400 p-6">
                  No matching employees found.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Management Approvers Card */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-indigo-100/80 text-indigo-600 flex items-center justify-center shrink-0">
                <ShieldCheck size={17} />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-800">Management Approvers</h2>
                <p className="text-xs text-slate-500 truncate">
                  Shown in the Management Approver dropdown on Material Requests
                </p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0">
              {formData.managementApprovers.length} selected
            </span>
          </div>

          <div className="p-5 flex-1 flex flex-col gap-4">
            {/* Search Box */}
            <div className="relative">
              <Search size={15} className="text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Search approver by name, ID, or role..."
                value={mgtApproverSearch}
                onChange={(e) => setMgtApproverSearch(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-9 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none transition-all"
              />
              {mgtApproverSearch && (
                <button
                  type="button"
                  onClick={() => setMgtApproverSearch('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {/* Selected Chips */}
            {formData.managementApprovers.length > 0 && (
              <div className="flex flex-wrap gap-1.5 p-2.5 bg-indigo-50/40 border border-indigo-100 rounded-xl max-h-24 overflow-y-auto">
                {formData.managementApprovers.map((mgtId) => {
                  const emp = userMap.get(String(mgtId));
                  if (!emp) return null;
                  return (
                    <span
                      key={`sel-mgt-${emp._id}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-white text-indigo-800 border border-indigo-200 shadow-2xs"
                    >
                      {getDisplayName(emp)}
                      <button
                        type="button"
                        onClick={() => handleMultiSelect('managementApprovers', emp._id)}
                        className="text-indigo-500 hover:text-indigo-800 focus:outline-none cursor-pointer"
                        aria-label={`Remove ${getDisplayName(emp)}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            {/* Scrollable Approvers List */}
            <div className="h-60 overflow-y-auto bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              {filteredMgtApprovers.map((u) => {
                const checked = formData.managementApprovers.includes(u._id);
                return (
                  <label
                    key={`mgt-${u._id}`}
                    className={`flex items-center gap-3 px-3.5 py-2.5 cursor-pointer transition-colors ${
                      checked ? 'bg-indigo-50/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleMultiSelect('managementApprovers', u._id)}
                      className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500 shrink-0"
                    />
                    <span className="text-sm font-medium text-slate-700 flex-1 truncate">
                      {getDisplayName(u)}
                    </span>
                    <span className="text-xs text-slate-400 font-mono shrink-0">
                      {u.employeeIdCode || u.role || 'N/A'}
                    </span>
                  </label>
                );
              })}
              {filteredMgtApprovers.length === 0 && (
                <div className="h-full flex items-center justify-center text-xs text-slate-400 p-6">
                  No matching users found.
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Section 3: Dispatch & Return Checklists (Balanced 2-Column Cards) */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Dispatch Checklist Card */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-blue-100/80 text-blue-600 flex items-center justify-center shrink-0">
                <ClipboardCheck size={17} />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-800">Dispatch Checklist</h2>
                <p className="text-xs text-slate-500">Mandatory verification points before outward dispatch</p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 shrink-0">
              {formData.dispatchChecklist.length} item{formData.dispatchChecklist.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="p-5 flex-1 flex flex-col gap-4">
            <div className="flex gap-2">
              <input
                type="text"
                value={newChecklistItems.dispatch}
                onChange={(e) =>
                  setNewChecklistItems((prev) => ({ ...prev, dispatch: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addChecklistItem('dispatch');
                  }
                }}
                placeholder="Add dispatch check item..."
                className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all"
              />
              <button
                type="button"
                onClick={() => addChecklistItem('dispatch')}
                className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-colors shrink-0 cursor-pointer"
              >
                <Plus size={16} />
                Add
              </button>
            </div>

            {formData.dispatchChecklist.length > 0 ? (
              <ul className="space-y-2">
                {formData.dispatchChecklist.map((item, idx) => (
                  <li
                    key={`dispatch-${idx}`}
                    className="flex items-center justify-between gap-3 bg-slate-50/80 hover:bg-slate-100/70 px-3.5 py-2.5 rounded-xl border border-slate-200/70 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-6 h-6 rounded-lg bg-blue-100 text-blue-700 text-xs font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="text-sm text-slate-700 font-medium break-words">{item}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeChecklistItem('dispatch', idx)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0 cursor-pointer"
                      aria-label={`Remove ${item}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex-1 min-h-24 flex items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs text-slate-400 p-4 text-center">
                No dispatch checklist items added yet.
              </div>
            )}
          </div>
        </div>

        {/* Return Checklist Card */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-amber-100/80 text-amber-600 flex items-center justify-center shrink-0">
                <RotateCcw size={17} />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-800">Return Checklist</h2>
                <p className="text-xs text-slate-500">Mandatory inspection points when receiving returns</p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
              {formData.returnChecklist.length} item{formData.returnChecklist.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="p-5 flex-1 flex flex-col gap-4">
            <div className="flex gap-2">
              <input
                type="text"
                value={newChecklistItems.return}
                onChange={(e) =>
                  setNewChecklistItems((prev) => ({ ...prev, return: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addChecklistItem('return');
                  }
                }}
                placeholder="Add return inspection item..."
                className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 outline-none transition-all"
              />
              <button
                type="button"
                onClick={() => addChecklistItem('return')}
                className="inline-flex items-center gap-1.5 bg-amber-600 hover:bg-amber-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-colors shrink-0 cursor-pointer"
              >
                <Plus size={16} />
                Add
              </button>
            </div>

            {formData.returnChecklist.length > 0 ? (
              <ul className="space-y-2">
                {formData.returnChecklist.map((item, idx) => (
                  <li
                    key={`return-${idx}`}
                    className="flex items-center justify-between gap-3 bg-slate-50/80 hover:bg-slate-100/70 px-3.5 py-2.5 rounded-xl border border-slate-200/70 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-6 h-6 rounded-lg bg-amber-100 text-amber-700 text-xs font-bold flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="text-sm text-slate-700 font-medium break-words">{item}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeChecklistItem('return', idx)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0 cursor-pointer"
                      aria-label={`Remove ${item}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex-1 min-h-24 flex items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs text-slate-400 p-4 text-center">
                No return checklist items added yet.
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Printer Types Master */}
      <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
        <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-indigo-100/80 text-indigo-600 flex items-center justify-center shrink-0">
              <Printer size={17} />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-800">Types of Printers</h2>
              <p className="text-xs text-slate-500">Printer types shown in the dropdown when creating Material Movement requests</p>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0">
            {formData.printerTypes.length} type{formData.printerTypes.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="p-5 flex-1 flex flex-col gap-4">
          <div className="flex gap-2">
            <input
              type="text"
              value={newPrinterType}
              onChange={(e) => setNewPrinterType(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addPrinterType();
                }
              }}
              placeholder="e.g., CIJ Printer, TIJ Printer, Laser Printer, TTO..."
              className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none transition-all"
            />
            <button
              type="button"
              onClick={addPrinterType}
              className="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-colors shrink-0 cursor-pointer"
            >
              <Plus size={16} />
              Add
            </button>
          </div>

          {formData.printerTypes.length > 0 ? (
            <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {formData.printerTypes.map((item, idx) => (
                <li
                  key={`printer-${idx}`}
                  className="flex items-center justify-between gap-3 bg-slate-50/80 hover:bg-slate-100/70 px-3.5 py-2.5 rounded-xl border border-slate-200/70 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-6 h-6 rounded-lg bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center justify-center shrink-0">
                      {idx + 1}
                    </span>
                    <span className="text-sm text-slate-700 font-medium break-words">{item}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => removePrinterType(idx)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0 cursor-pointer"
                    aria-label={`Remove ${item}`}
                  >
                    <Trash2 size={15} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="min-h-20 flex items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs text-slate-400 p-4 text-center">
              No printer types added yet. Add printer types above and save configuration.
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

export default StoreConfiguration;
