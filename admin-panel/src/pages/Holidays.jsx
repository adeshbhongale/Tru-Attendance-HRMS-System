import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft, ChevronRight,
  Download,
  Edit2,
  FileSpreadsheet,
  Loader2, Plus,
  Save,
  Search, Trash2,
  Upload,
  Users,
  X
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import api from '../api/axios';

const Holidays = () => {
  const [holidays, setHolidays] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [allEmployees, setAllEmployees] = useState([]);
  const [selectedPolicyId, setSelectedPolicyId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [showImportFormat, setShowImportFormat] = useState(false);
  const [showPolicyModal, setShowPolicyModal] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState(null);
  const [policyForm, setPolicyForm] = useState({ name: '', description: '' });
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [assignEmpIds, setAssignEmpIds] = useState([]);
  const [assignSearch, setAssignSearch] = useState('');
  const [savingAssign, setSavingAssign] = useState(false);
  const [deletePolicyConfirm, setDeletePolicyConfirm] = useState({ show: false, policy: null });
  const [editingHoliday, setEditingHoliday] = useState(null);
  const [saving, setSaving] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;
  const [deleteConfirm, setDeleteConfirm] = useState({ show: false, id: null });
  const [searchQuery, setSearchQuery] = useState('');
  const [uploading, setUploading] = useState(false);

  const [formData, setFormData] = useState({
    holiday_date: '',
    holiday_name: '',
    holiday_type: 'd',
    status: 'active'
  });

  const [showTypeDropdown, setShowTypeDropdown] = useState(false);
  const [showStatusDropdown, setShowStatusDropdown] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(new Date().getMonth());
  const [calendarYear, setCalendarYear] = useState(new Date().getFullYear());

  const typeDropdownRef = useRef(null);
  const statusDropdownRef = useRef(null);
  const fileInputRef = useRef(null);
  const datePickerRef = useRef(null);

  useEffect(() => {
    loadPoliciesAndHolidays();
  }, []);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (typeDropdownRef.current && !typeDropdownRef.current.contains(event.target)) {
        setShowTypeDropdown(false);
      }
      if (statusDropdownRef.current && !statusDropdownRef.current.contains(event.target)) {
        setShowStatusDropdown(false);
      }
      if (datePickerRef.current && !datePickerRef.current.contains(event.target)) {
        setShowDatePicker(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const loadPoliciesAndHolidays = async (preferredPolicyId = null) => {
    try {
      setLoading(true);
      const polRes = await api.get('/holidays/policies');
      const polList = polRes.data?.data || [];
      setPolicies(polList);
      setAllEmployees(polRes.data?.employees || []);

      const targetId =
        preferredPolicyId ||
        (selectedPolicyId && polList.some((p) => p._id === selectedPolicyId) ? selectedPolicyId : null) ||
        polList.find((p) => p.isDefault)?._id ||
        polList[0]?._id ||
        null;
      setSelectedPolicyId(targetId);

      const hRes = await api.get('/holidays', { params: targetId ? { policyId: targetId } : {} });
      setHolidays(hRes.data?.data || []);
    } catch (err) {
      toast.error('Failed to load holidays');
    } finally {
      setLoading(false);
    }
  };

  const fetchHolidays = async (policyOverride = undefined) => {
    const pid = policyOverride !== undefined ? policyOverride : selectedPolicyId;
    try {
      const [hRes, polRes] = await Promise.all([
        api.get('/holidays', { params: pid ? { policyId: pid } : {} }),
        api.get('/holidays/policies'),
      ]);
      setHolidays(hRes.data?.data || []);
      setPolicies(polRes.data?.data || []);
      setAllEmployees(polRes.data?.employees || []);
    } catch (err) {
      toast.error('Failed to load holidays');
    }
  };

  const handleSelectPolicy = async (pid) => {
    if (pid === selectedPolicyId) return;
    setSelectedPolicyId(pid);
    setCurrentPage(1);
    try {
      const res = await api.get('/holidays', { params: pid ? { policyId: pid } : {} });
      setHolidays(res.data?.data || []);
    } catch (err) {
      toast.error('Failed to load holidays for policy');
    }
  };

  const selectedPolicy = useMemo(
    () => policies.find((p) => p._id === selectedPolicyId) || policies[0] || null,
    [policies, selectedPolicyId]
  );

  const handleOpenPolicyModal = (policy = null) => {
    setEditingPolicy(policy);
    setPolicyForm({
      name: policy?.name || '',
      description: policy?.description || '',
    });
    setShowPolicyModal(true);
  };

  const handleSavePolicy = async (e) => {
    e.preventDefault();
    if (!policyForm.name.trim()) {
      toast.error('Please enter a policy name');
      return;
    }
    try {
      setSavingPolicy(true);
      if (editingPolicy) {
        await api.put(`/holidays/policies/${editingPolicy._id}`, policyForm);
        toast.success('Holiday policy updated');
        setShowPolicyModal(false);
        await loadPoliciesAndHolidays(editingPolicy._id);
      } else {
        const res = await api.post('/holidays/policies', policyForm);
        const createdId = res.data?.data?._id || null;
        toast.success('Holiday policy created');
        setShowPolicyModal(false);
        await loadPoliciesAndHolidays(createdId);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save policy');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleDeletePolicy = async (policy) => {
    if (!policy || policy.isDefault) return;
    try {
      await api.delete(`/holidays/policies/${policy._id}`);
      toast.success(`Deleted "${policy.name}". Assigned employees moved to Office Default.`);
      setDeletePolicyConfirm({ show: false, policy: null });
      const defId = policies.find((p) => p.isDefault)?._id || null;
      await loadPoliciesAndHolidays(defId);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete policy');
    }
  };

  const handleOpenAssignModal = () => {
    if (!selectedPolicy) return;
    setAssignEmpIds(selectedPolicy.employeeIds || []);
    setAssignSearch('');
    setShowAssignModal(true);
  };

  const handleSaveAssignEmployees = async () => {
    if (!selectedPolicy) return;
    try {
      setSavingAssign(true);
      await api.put(`/holidays/policies/${selectedPolicy._id}/employees`, {
        employeeIds: assignEmpIds,
      });
      toast.success(`Updated employee assignments for "${selectedPolicy.name}"`);
      setShowAssignModal(false);
      await fetchHolidays(selectedPolicy._id);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to assign employees');
    } finally {
      setSavingAssign(false);
    }
  };

  const handleOpenModal = (holiday = null) => {
    if (holiday) {
      setEditingHoliday(holiday);
      const dateStr = holiday.holiday_date.split('T')[0];
      setFormData({
        holiday_date: dateStr,
        holiday_name: holiday.holiday_name,
        holiday_type: holiday.holiday_type,
        status: holiday.status
      });
      const d = new Date(dateStr);
      setCalendarMonth(d.getMonth());
      setCalendarYear(d.getFullYear());
    } else {
      setEditingHoliday(null);
      setFormData({
        holiday_date: '',
        holiday_name: '',
        holiday_type: 'd',
        status: 'active'
      });
      setCalendarMonth(new Date().getMonth());
      setCalendarYear(new Date().getFullYear());
    }
    setShowModal(true);
    setShowDatePicker(false);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      const payload = {
        ...formData,
        holidayPolicyId: selectedPolicyId || null,
      };
      if (editingHoliday) {
        await api.put(`/holidays/${editingHoliday._id}`, payload);
        toast.success('Holiday updated');
      } else {
        await api.post('/holidays', payload);
        toast.success('Holiday created');
      }
      fetchHolidays();
      setShowModal(false);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    if (!deleteConfirm.id) return;
    const idToDelete = deleteConfirm.id;
    try {
      await api.delete(`/holidays/${idToDelete}`);
      toast.success('Holiday deleted');
      fetchHolidays();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete holiday');
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.name.endsWith('.xlsx')) {
      toast.error('Only .xlsx files are accepted for bulk upload.');
      e.target.value = '';
      return;
    }

    try {
      setUploading(true);
      const reader = new FileReader();
      reader.onload = async (evt) => {
        try {
          const bstr = evt.target.result;
          const wb = XLSX.read(bstr, { type: 'binary' });
          const wsname = wb.SheetNames[0];
          const ws = wb.Sheets[wsname];
          const data = XLSX.utils.sheet_to_json(ws, { raw: false });

          if (!data || data.length === 0) {
            toast.error('The uploaded file is empty.');
            return;
          }

          // Format validation check
          const formattedData = data.map(item => ({
            holiday_date: item.holiday_date,
            holiday_name: item.holiday_name,
            holiday_type: item.holiday_type || 'd',
            status: item.status || 'active',
            holidayPolicyId: selectedPolicyId || null,
          }));

          const res = await api.post('/holidays/import', {
            holidays: formattedData,
            holidayPolicyId: selectedPolicyId || null,
          });
          toast.success(`Successfully imported ${res.data.count} holidays`);
          fetchHolidays();
        } catch (error) {
          toast.error('Error processing Excel file. Please ensure it matches the provided format.');
        } finally {
          setUploading(false);
          e.target.value = '';
        }
      };
      reader.readAsBinaryString(file);
    } catch (err) {
      toast.error('Upload failed');
      setUploading(false);
      e.target.value = '';
    }
  };

  const filteredHolidays = useMemo(() => {
    return holidays.filter(h =>
      (h.holiday_name || '').toLowerCase().includes(searchQuery.toLowerCase())
    );
  }, [holidays, searchQuery]);

  const exportToCSV = () => {
    const headers = ['Holiday Date', 'Holiday Name', 'Holiday Type', 'Status'];
    const data = filteredHolidays.map(h => [
      h.holiday_date ? ' ' + h.holiday_date.split('T')[0] : '',
      h.holiday_name,
      h.holiday_type,
      h.status
    ]);
    const csvContent = [headers, ...data].map(e => e.join(",")).join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", "holidays.csv");
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const totalPages = Math.ceil(filteredHolidays.length / itemsPerPage);
  const paginatedData = filteredHolidays.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  if (loading) {
    return (
      <div className="flex justify-center items-center h-96">
        <Loader2 className="animate-spin text-indigo-600" size={40} />
      </div>
    );
  }

  const getTypeLabel = (type) => {
    switch (type) {
      case 'd': return 'Mandatory (d)';
      case 'op': return 'Optional (op)';
      case 'rh': return 'Restricted (rh)';
      default: return type;
    }
  };

  const getTypeColor = (type) => {
    switch (type) {
      case 'd': return 'bg-rose-50 text-rose-600 border-rose-100';
      case 'op': return 'bg-emerald-50 text-emerald-600 border-emerald-100';
      case 'rh': return 'bg-amber-50 text-amber-600 border-amber-100';
      default: return 'bg-slate-50 text-slate-600 border-slate-100';
    }
  };

  return (
    <>
      <div className="space-y-6 md:space-y-8 animate-fade-up">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <h2 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight m-0">Holidays</h2>
            <p className="text-slate-600 font-bold text-[13px] mt-2">Manage company holidays and events</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
            <button
              onClick={() => setShowImportFormat(true)}
              className="flex items-center justify-center gap-2 bg-white text-slate-600 border border-slate-200 px-4 py-3 rounded-2xl font-bold text-sm hover:bg-slate-50 transition-all active:scale-95 shadow-sm"
            >
              <FileSpreadsheet size={18} />
              Format
            </button>

            <input
              type="file"
              ref={fileInputRef}
              className="hidden"
              accept=".xlsx"
              onChange={handleFileUpload}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="flex items-center justify-center gap-2 bg-white text-slate-600 border border-slate-200 px-4 py-3 rounded-2xl font-bold text-sm hover:bg-slate-50 transition-all active:scale-95 shadow-sm disabled:opacity-50"
            >
              {uploading ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
              Upload Excel
            </button>

            <button
              onClick={exportToCSV}
              className="flex items-center justify-center gap-2 bg-white text-slate-600 border border-slate-200 px-4 py-3 rounded-2xl font-bold text-sm hover:bg-slate-50 transition-all active:scale-95 shadow-sm"
            >
              <Download size={18} />
              Export
            </button>
            <button
              className="flex flex-1 md:flex-none items-center justify-center gap-2 bg-indigo-600 text-white px-6 py-3 rounded-2xl font-bold text-sm shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all active:scale-95"
              onClick={() => handleOpenModal()}
            >
              <Plus size={18} />
              Add Holiday
            </button>
          </div>
        </div>

        {/* Holiday Policies Selector Bar */}
        <div className="bg-white rounded-3xl border border-slate-100 shadow-sm p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 m-0">Holiday Policies (Employee-Specific Calendars)</h3>
              <p className="text-xs font-semibold text-slate-500 mt-0.5 m-0">
                Employees assigned to a custom policy follow ONLY that policy&apos;s holidays — not Office Default or other policies.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedPolicy && (
                <button
                  type="button"
                  onClick={handleOpenAssignModal}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold text-xs hover:bg-indigo-100 transition-all"
                >
                  <Users size={15} />
                  Assign Employees ({selectedPolicy.employeeCount || 0})
                </button>
              )}
              {selectedPolicy && !selectedPolicy.isDefault && (
                <>
                  <button
                    type="button"
                    onClick={() => handleOpenPolicyModal(selectedPolicy)}
                    className="p-2.5 rounded-xl bg-slate-50 text-slate-600 border border-slate-200 hover:bg-indigo-50 hover:text-indigo-600 transition-all"
                    title="Edit Policy"
                  >
                    <Edit2 size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletePolicyConfirm({ show: true, policy: selectedPolicy })}
                    className="p-2.5 rounded-xl bg-slate-50 text-slate-600 border border-slate-200 hover:bg-rose-50 hover:text-rose-600 transition-all"
                    title="Delete Policy"
                  >
                    <Trash2 size={14} />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => handleOpenPolicyModal(null)}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 text-white font-bold text-xs hover:bg-slate-800 transition-all"
              >
                <Plus size={14} />
                New Holiday Policy
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {policies.map((pol) => {
              const active = pol._id === selectedPolicyId;
              return (
                <button
                  key={pol._id}
                  type="button"
                  onClick={() => handleSelectPolicy(pol._id)}
                  className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-bold border transition-all ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-md shadow-indigo-100'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <span>{pol.name}</span>
                  {pol.isDefault && (
                    <span className={`px-1.5 py-0.5 rounded-md text-[9px] font-extrabold ${active ? 'bg-white/20 text-white' : 'bg-indigo-100 text-indigo-700'}`}>
                      DEFAULT
                    </span>
                  )}
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${active ? 'bg-white/20 text-white' : 'bg-white text-slate-500 border border-slate-200'}`}>
                    {pol.holidayCount || 0} holidays · {pol.employeeCount || 0} emp
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="bg-white rounded-[2.5rem] border border-slate-100 shadow-xl overflow-hidden">
          <div className="p-6 border-b border-slate-50">
            <div className="relative max-w-md">
              <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Search holidays..."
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
                  <th className="px-6 py-5 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">HOLIDAY DATE</th>
                  <th className="px-6 py-5 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">HOLIDAY NAME</th>
                  <th className="px-6 py-5 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">HOLIDAY TYPE</th>
                  <th className="px-6 py-5 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">STATUS</th>
                  <th className="px-6 py-5 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">

                {paginatedData.map((holiday) => (

                  <tr key={holiday._id} className="hover:bg-slate-50/50 transition-colors group">
                    <td className="px-6 py-5 border border-slate-200">
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                          <Calendar size={20} />
                        </div>
                        <span className="text-sm font-bold text-slate-900">
                          {new Date(holiday.holiday_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                        </span>
                      </div>
                    </td>
                    <td className="px-6 py-5 border border-slate-200 text-center">
                      <span className="text-sm font-bold text-slate-900 ">{holiday.holiday_name}</span>
                    </td>
                    <td className="px-6 py-5 border border-slate-200 text-center">
                      <span className={`px-3 py-1 rounded-full text-[10px] font-bold tracking-wider border ${getTypeColor(holiday.holiday_type)}`}>
                        {getTypeLabel(holiday.holiday_type)}
                      </span>
                    </td>
                    <td className="px-6 py-5 text-center border border-slate-200">
                      <span className={`px-3 py-1 rounded-full text-[10px] font-bold tracking-wider border ${holiday.status === 'active'
                        ? 'bg-emerald-50 text-emerald-600 border-emerald-100'
                        : 'bg-rose-50 text-rose-600 border-rose-100'
                        }`}>
                        {holiday.status.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-6 py-5 border border-slate-200">
                      <div className="flex justify-center gap-2">
                        <button
                          onClick={() => handleOpenModal(holiday)}
                          className="p-2 rounded-xl bg-slate-50 text-slate-400 hover:bg-indigo-600 hover:text-white transition-all shadow-sm"
                        >
                          <Edit2 size={14} />
                        </button>
                        <button
                          onClick={() => setDeleteConfirm({ show: true, id: holiday._id })}
                          className="p-2 rounded-xl bg-slate-50 text-slate-400 hover:bg-rose-600 hover:text-white transition-all shadow-sm"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {filteredHolidays.length === 0 && (
                  <tr>
                    <td colSpan="5" className="px-6 py-20 text-center">
                      <div className="flex flex-col items-center">
                        <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center text-slate-300 mb-4">
                          <Calendar size={32} />
                        </div>
                        <p className="text-slate-400 font-bold text-sm">No holidays found.</p>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {filteredHolidays.length > itemsPerPage && (
            <div className="flex justify-between items-center px-8 py-5 bg-slate-50/50 border-t border-slate-100">
              <span className="text-xs font-bold text-slate-500">
                Showing {(currentPage - 1) * itemsPerPage + 1} to {Math.min(currentPage * itemsPerPage, filteredHolidays.length)} of {filteredHolidays.length} entries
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
      <AnimatePresence>
        {showModal && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-white w-full max-w-4xl max-h-[95vh] overflow-y-auto rounded-2xl shadow-2xl flex flex-col"
            >
              <div className="px-8 py-6 border-b border-slate-100 flex justify-between items-center bg-white z-10 shrink-0 sticky top-0">
                <div>
                  <h3 className="text-xl font-bold text-slate-900 tracking-tighter m-0">
                    {editingHoliday ? 'Edit Holiday' : 'Add New Holiday'}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="w-10 h-10 rounded-xl bg-slate-50 text-slate-400 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500 transition-all"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="p-8 overflow-y-auto"><form onSubmit={handleSubmit} className="space-y-6">
                <div className="space-y-2 relative" ref={datePickerRef}>
                  <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Holiday Date</label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowDatePicker(!showDatePicker)}
                      className="w-full flex items-center justify-between bg-slate-50 border border-slate-200 px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800 text-left focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50"
                    >
                      <span>
                        {formData.holiday_date
                          ? new Date(formData.holiday_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                          : 'Select Date'}
                      </span>
                      <Calendar size={18} className="text-slate-400" />
                    </button>
                    <AnimatePresence>
                      {showDatePicker && (
                        <motion.div
                          initial={{ opacity: 0, y: -10 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -10 }}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          className="absolute z-[999] w-72 bg-white border border-slate-200 shadow-2xl rounded-2xl p-4 mt-2 left-0 top-full"
                        >
                          <div className="flex items-center justify-between mb-4 gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                if (calendarMonth === 0) {
                                  setCalendarMonth(11);
                                  setCalendarYear(calendarYear - 1);
                                } else {
                                  setCalendarMonth(calendarMonth - 1);
                                }
                              }}
                              className="p-1.5 rounded-lg hover:bg-slate-50 text-slate-500 border border-slate-100"
                            >
                              <ChevronLeft size={16} />
                            </button>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <select
                                value={calendarMonth}
                                onChange={(e) => setCalendarMonth(Number(e.target.value))}
                                className="bg-slate-50 text-slate-800 text-xs font-bold border border-slate-200 rounded-lg px-2.5 py-1.5 outline-none cursor-pointer focus:border-indigo-500 hover:bg-slate-100 transition-all"
                              >
                                {[
                                  'January', 'February', 'March', 'April', 'May', 'June',
                                  'July', 'August', 'September', 'October', 'November', 'December'
                                ].map((m, idx) => (
                                  <option key={m} value={idx} className="bg-white text-slate-800 font-medium">{m}</option>
                                ))}
                              </select>

                              <select
                                value={calendarYear}
                                onChange={(e) => setCalendarYear(Number(e.target.value))}
                                className="bg-slate-50 text-slate-800 text-xs font-bold border border-slate-200 rounded-lg px-2.5 py-1.5 outline-none cursor-pointer focus:border-indigo-500 hover:bg-slate-100 transition-all"
                              >
                                {(() => {
                                  const currentYear = new Date().getFullYear();
                                  const years = [];
                                  for (let y = currentYear - 5; y <= currentYear + 10; y++) {
                                    years.push(y);
                                  }
                                  return years.map((y) => (
                                    <option key={y} value={y} className="bg-white text-slate-800 font-medium">{y}</option>
                                  ));
                                })()}
                              </select>
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                if (calendarMonth === 11) {
                                  setCalendarMonth(0);
                                  setCalendarYear(calendarYear + 1);
                                } else {
                                  setCalendarMonth(calendarMonth + 1);
                                }
                              }}
                              className="p-1.5 rounded-lg hover:bg-slate-50 text-slate-500 border border-slate-100"
                            >
                              <ChevronRight size={16} />
                            </button>
                          </div>

                          <div className="grid grid-cols-7 gap-1 text-center mb-1">
                            {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => (
                              <span key={d} className="text-[10px] font-extrabold text-slate-400 tracking-wider">
                                {d}
                              </span>
                            ))}
                          </div>

                          <div className="grid grid-cols-7 gap-1 text-center">
                            {(() => {
                              const daysInMonth = new Date(calendarYear, calendarMonth + 1, 0).getDate();
                              const firstDayIndex = new Date(calendarYear, calendarMonth, 1).getDay();
                              const blanks = Array(firstDayIndex).fill(null);
                              const days = [];
                              for (let d = 1; d <= daysInMonth; d++) {
                                days.push(d);
                              }
                              const totalSlots = [...blanks, ...days];
                              return totalSlots.map((day, idx) => {
                                if (day === null) {
                                  return <div key={`blank-${idx}`} className="w-8 h-8" />;
                                }
                                const isSelected = (() => {
                                  if (!formData.holiday_date) return false;
                                  const [y, m, d] = formData.holiday_date.split('-').map(Number);
                                  return y === calendarYear && m === (calendarMonth + 1) && d === day;
                                })();
                                return (
                                  <button
                                    key={`day-${day}`}
                                    type="button"
                                    onClick={() => {
                                      const formattedDate = `${calendarYear}-${String(calendarMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                                      setFormData({ ...formData, holiday_date: formattedDate });
                                      setShowDatePicker(false);
                                    }}
                                    className={`w-8 h-8 flex items-center justify-center rounded-xl text-xs font-bold transition-all ${isSelected
                                      ? 'bg-indigo-600 text-white shadow-md shadow-indigo-100'
                                      : 'text-slate-700 hover:bg-indigo-50 hover:text-indigo-600'
                                      }`}
                                  >
                                    {day}
                                  </button>
                                );
                              });
                            })()}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Holiday Name</label>
                  <input
                    type="text"
                    value={formData.holiday_name}
                    onChange={(e) => setFormData({ ...formData, holiday_name: e.target.value })}
                    required
                    className="w-full bg-slate-50 border border-slate-200 focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50 px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
                    placeholder="e.g., Diwali"
                  />
                </div>

                <div className="space-y-2 relative" ref={typeDropdownRef}>
                  <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Holiday Type</label>
                  <button
                    type="button"
                    onClick={() => setShowTypeDropdown(!showTypeDropdown)}
                    className="w-full flex items-center justify-between bg-slate-50 border border-slate-200 px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800 focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50"
                  >
                    <span>{getTypeLabel(formData.holiday_type)}</span>
                    <ChevronDown size={18} className={`text-slate-400 transition-transform ${showTypeDropdown ? 'rotate-180' : ''}`} />
                  </button>
                  <AnimatePresence>
                    {showTypeDropdown && (
                      <motion.div
                        initial={{ opacity: 0, y: -10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                        className="absolute z-10 w-full mt-2 bg-white border border-slate-100 shadow-xl rounded-2xl p-2"
                      >
                        {['d', 'op', 'rh'].map((type) => (
                          <button
                            key={type}
                            type="button"
                            onClick={() => {
                              setFormData({ ...formData, holiday_type: type });
                              setShowTypeDropdown(false);
                            }}
                            className={`w-full text-left px-4 py-3 rounded-xl text-sm font-bold transition-all flex items-center justify-between ${formData.holiday_type === type ? 'bg-indigo-50 text-indigo-600' : 'text-slate-600 hover:bg-slate-50'
                              }`}
                          >
                            <span>{getTypeLabel(type)}</span>
                            {formData.holiday_type === type && <Check size={16} />}
                          </button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                <div className="space-y-2 relative" ref={statusDropdownRef}>
                  <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Status</label>
                  <button
                    type="button"
                    onClick={() => setShowStatusDropdown(!showStatusDropdown)}
                    className="w-full flex items-center justify-between bg-slate-50 border border-slate-200 px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800 focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50"
                  >
                    <div className="flex items-center gap-2">
                      <div className={`w-2 h-2 rounded-full ${formData.status === 'active' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                      <span>{formData.status === 'active' ? 'Active' : 'Inactive'}</span>
                    </div>
                    <ChevronDown size={18} className={`text-slate-400 transition-transform ${showStatusDropdown ? 'rotate-180' : ''}`} />
                  </button>
                  <AnimatePresence>
                    {showStatusDropdown && (
                      <motion.div
                        initial={{ opacity: 0, y: -10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                        className="absolute z-10 w-full mt-2 bg-white border border-slate-100 shadow-xl rounded-2xl p-2"
                      >
                        {['active', 'inactive'].map((status) => (
                          <button
                            key={status}
                            type="button"
                            onClick={() => {
                              setFormData({ ...formData, status });
                              setShowStatusDropdown(false);
                            }}
                            className={`w-full text-left px-4 py-3 rounded-xl text-sm font-bold transition-all flex items-center justify-between ${formData.status === status ? 'bg-indigo-50 text-indigo-600' : 'text-slate-600 hover:bg-slate-50'
                              }`}
                          >
                            <div className="flex items-center gap-2">
                              <div className={`w-2 h-2 rounded-full ${status === 'active' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                              <span className="capitalize">{status}</span>
                            </div>
                            {formData.status === status && <Check size={16} />}
                          </button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-bold text-sm shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                  {editingHoliday ? 'Update Holiday' : 'Create Holiday'}
                </button>
              </form></div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Import Format Modal */}
      <AnimatePresence>
        {showImportFormat && (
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
                    Holiday Import Format
                  </h3>
                  <p className="text-slate-400 text-[10px] font-bold tracking-widest mt-1">
                    EXCEL/XLSX Column mapping
                  </p>
                </div>
                <button
                  onClick={() => setShowImportFormat(false)}
                  className="w-10 h-10 rounded-xl bg-slate-50 text-slate-400 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500 transition-all"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="p-8 space-y-6 overflow-y-auto">
                <div className="bg-slate-50 rounded-2xl p-6 border border-slate-100">
                  <table className="w-full text-center text-sm border-collapse">
                    <thead>
                      <tr className="text-slate-400 text-[10px] font-extrabold tracking-widest">
                        <th className="pb-4 border border-slate-200 text-center py-2 bg-slate-100/55">COLUMN NAME</th>
                        <th className="pb-4 border border-slate-200 text-center py-2 bg-slate-100/55">EXAMPLE VALUE</th>
                        <th className="pb-4 border border-slate-200 text-center py-2 bg-slate-100/55">DESCRIPTION</th>
                      </tr>
                    </thead>
                    <tbody className="text-slate-700 font-bold">
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 text-center">holiday_date</td>
                        <td className="py-3 border border-slate-200 text-center">2024-10-29</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 text-center">YYYY-MM-DD format</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 text-center">holiday_name</td>
                        <td className="py-3 border border-slate-200 text-center">Diwali</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 text-center">Name of the holiday</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 text-center">holiday_type</td>
                        <td className="py-3 border border-slate-200 text-center">d</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 text-center">d: mandatory, op: optional, rh: restricted</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 text-center">status</td>
                        <td className="py-3 border border-slate-200 text-center">active</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 text-center">active or inactive</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="flex justify-end gap-3">
                  <button
                    onClick={() => setShowImportFormat(false)}
                    className="px-6 py-3 rounded-2xl font-bold text-sm text-slate-600 bg-slate-50 hover:bg-slate-100 transition-all"
                  >
                    Got it
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>


      {/* Create / Edit Holiday Policy Modal */}
      <AnimatePresence>
        {showPolicyModal && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              className="bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-6 py-5 border-b border-slate-100 flex justify-between items-center">
                <h3 className="text-lg font-bold text-slate-900 m-0">
                  {editingPolicy ? 'Edit Holiday Policy' : 'New Holiday Policy'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowPolicyModal(false)}
                  className="w-9 h-9 rounded-xl bg-slate-50 text-slate-400 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500"
                >
                  <X size={18} />
                </button>
              </div>
              <form onSubmit={handleSavePolicy} className="p-6 space-y-4">
                <div>
                  <label className="text-[11px] font-bold text-slate-400 tracking-widest block mb-1.5">POLICY NAME *</label>
                  <input
                    type="text"
                    required
                    value={policyForm.name}
                    onChange={(e) => setPolicyForm({ ...policyForm, name: e.target.value })}
                    placeholder="e.g., Client A - Pune Site"
                    className="w-full bg-slate-50 border border-slate-200 focus:border-indigo-400 px-4 py-3 rounded-xl text-sm font-bold text-slate-800 outline-none"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-400 tracking-widest block mb-1.5">DESCRIPTION</label>
                  <input
                    type="text"
                    value={policyForm.description}
                    onChange={(e) => setPolicyForm({ ...policyForm, description: e.target.value })}
                    placeholder="Optional notes (e.g., Outstation engineers at Client A)"
                    className="w-full bg-slate-50 border border-slate-200 focus:border-indigo-400 px-4 py-3 rounded-xl text-sm font-semibold text-slate-700 outline-none"
                  />
                </div>
                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowPolicyModal(false)}
                    className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-xl font-bold text-sm hover:bg-slate-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingPolicy}
                    className="flex-1 py-3 bg-indigo-600 text-white rounded-xl font-bold text-sm hover:bg-indigo-700 disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {savingPolicy ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                    {editingPolicy ? 'Save' : 'Create Policy'}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Assign Employees to Holiday Policy Modal */}
      <AnimatePresence>
        {showAssignModal && selectedPolicy && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              className="bg-white w-full max-w-lg max-h-[85vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            >
              <div className="px-6 py-5 border-b border-slate-100 flex justify-between items-center">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 m-0">
                    Assign Employees — {selectedPolicy.name}
                  </h3>
                  <p className="text-xs font-semibold text-slate-500 mt-0.5 m-0">
                    Selected employees will follow ONLY &quot;{selectedPolicy.name}&quot; holidays.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAssignModal(false)}
                  className="w-9 h-9 rounded-xl bg-slate-50 text-slate-400 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="p-4 border-b border-slate-100">
                <div className="relative">
                  <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Search employee by name, code, or department..."
                    value={assignSearch}
                    onChange={(e) => setAssignSearch(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 pl-10 pr-4 py-2.5 rounded-xl text-xs font-bold text-slate-700 outline-none focus:border-indigo-400"
                  />
                </div>
              </div>
              <div className="p-4 overflow-y-auto flex-1 space-y-1.5">
                {allEmployees
                  .filter((emp) => {
                    const q = assignSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      (emp.name || '').toLowerCase().includes(q) ||
                      (emp.employeeIdCode || '').toLowerCase().includes(q) ||
                      (emp.department || '').toLowerCase().includes(q)
                    );
                  })
                  .map((emp) => {
                    const idStr = String(emp._id);
                    const checked = assignEmpIds.includes(idStr);
                    const currentPol = policies.find((p) => p._id === String(emp.holidayPolicyId || '')) || policies.find((p) => p.isDefault);
                    return (
                      <label
                        key={idStr}
                        className={`flex items-center justify-between p-3 rounded-xl border cursor-pointer transition-all ${
                          checked ? 'bg-indigo-50/70 border-indigo-200' : 'bg-white border-slate-100 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setAssignEmpIds((prev) =>
                                prev.includes(idStr) ? prev.filter((x) => x !== idStr) : [...prev, idStr]
                              );
                            }}
                            className="w-4 h-4 accent-indigo-600 rounded"
                          />
                          <div>
                            <div className="text-xs font-extrabold text-slate-800">{emp.name}</div>
                            <div className="text-[11px] font-semibold text-slate-400">
                              {emp.employeeIdCode || '—'}{emp.department ? ` · ${emp.department}` : ''}
                            </div>
                          </div>
                        </div>
                        {currentPol && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                            {currentPol.name}
                          </span>
                        )}
                      </label>
                    );
                  })}
                {allEmployees.length === 0 && (
                  <p className="text-center text-xs font-bold text-slate-400 py-8">No active employees found.</p>
                )}
              </div>
              <div className="p-4 border-t border-slate-100 flex items-center justify-between gap-3">
                <span className="text-xs font-bold text-slate-500">{assignEmpIds.length} selected</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAssignModal(false)}
                    className="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-600 font-bold text-xs hover:bg-slate-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingAssign}
                    onClick={handleSaveAssignEmployees}
                    className="px-5 py-2.5 rounded-xl bg-indigo-600 text-white font-bold text-xs hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-1.5"
                  >
                    {savingAssign ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                    Save Assignments
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Policy Confirmation */}
      <AnimatePresence>
        {deletePolicyConfirm.show && deletePolicyConfirm.policy && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white w-full max-w-sm rounded-3xl shadow-2xl p-6 flex flex-col items-center text-center"
            >
              <div className="w-16 h-16 bg-rose-50 text-rose-500 rounded-full flex items-center justify-center mb-4">
                <AlertTriangle size={32} />
              </div>
              <h3 className="text-xl font-bold text-slate-900 mb-2">Delete Holiday Policy?</h3>
              <p className="text-sm font-medium text-slate-500 mb-6">
                This deletes &quot;{deletePolicyConfirm.policy.name}&quot; and its holidays. Any assigned employees will automatically switch back to Office Default.
              </p>
              <div className="flex w-full gap-3">
                <button
                  onClick={() => setDeletePolicyConfirm({ show: false, policy: null })}
                  className="flex-1 py-3 bg-slate-50 text-slate-600 rounded-xl font-bold text-sm hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleDeletePolicy(deletePolicyConfirm.policy)}
                  className="flex-1 py-3 bg-rose-500 text-white rounded-xl font-bold text-sm shadow-lg shadow-rose-200 hover:bg-rose-600"
                >
                  Delete Policy
                </button>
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
                Are you sure you want to delete this record? This action cannot be undone.
              </p>
              <div className="flex w-full gap-3">
                <button onClick={() => setDeleteConfirm({ show: false, id: null })} className="flex-1 py-3 bg-slate-50 text-slate-600 rounded-xl font-bold text-sm hover:bg-slate-100 transition-all">
                  Cancel
                </button>
                <button onClick={() => { handleDelete(deleteConfirm.id); setDeleteConfirm({ show: false, id: null }); }} className="flex-1 py-3 bg-rose-500 text-white rounded-xl font-bold text-sm shadow-lg shadow-rose-200 hover:bg-rose-600 transition-all">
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

export default Holidays;
