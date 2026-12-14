import {
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit,
  GripVertical,
  Key,
  Layers,
  Mail,
  Phone,
  Plus,
  Search,
  Shield,
  Trash2,
  UserCheck,
  Users
} from 'lucide-react';
import { useEffect, useState, useRef } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axios';

const AdminConsole = () => {
  const [activeTab, setActiveTab] = useState('levels');
  const [loading, setLoading] = useState(false);

  // Master Data States (active company comes from the top bar selector)
  const [selectedCompanyId, setSelectedCompanyId] = useState(() => {
    try {
      const storedCompany = localStorage.getItem('selectedCompanyId');
      if (storedCompany && storedCompany !== 'ALL' && storedCompany !== 'null' && storedCompany !== 'undefined') {
        return storedCompany;
      }
      const userStr = localStorage.getItem('user') || localStorage.getItem('userInfo');
      if (userStr) {
        const parsed = JSON.parse(userStr);
        return parsed.companyId || parsed.company?._id || parsed.company || '';
      }
    } catch (_) { }
    return '';
  });

  const isSuperAdmin = (() => {
    try {
      const userStr = localStorage.getItem('user') || localStorage.getItem('userInfo');
      if (userStr) {
        const u = JSON.parse(userStr);
        return u.role === 'superadmin' || u.role === 'super_admin' || u.roleCode === 'TCSA1' || u.scope === 'GLOBAL';
      }
    } catch (_) { }
    return false;
  })();

  const canManageConsole = (() => {
    try {
      const userStr = localStorage.getItem('user') || localStorage.getItem('userInfo');
      if (userStr) {
        const u = JSON.parse(userStr);
        const role = (u.role || '').toLowerCase();
        const code = (u.roleCode || '').toUpperCase();
        return (
          role === 'superadmin' ||
          role === 'super_admin' ||
          code === 'TCSA1' ||
          u.scope === 'GLOBAL' ||
          role === 'company_admin' ||
          role === 'admin' ||
          code === 'TCCA1' ||
          role === 'hr_admin'
        );
      }
    } catch (_) { }
    return true;
  })();

  const [levels, setLevels] = useState([]);
  const [draggedIndex, setDraggedIndex] = useState(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);
  const [grades, setGrades] = useState([]);
  const [adminUsers, setAdminUsers] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [responsibilities, setResponsibilities] = useState([]);
  const [allEmployees, setAllEmployees] = useState([]);

  // Modal / Form States for Levels
  const [showLevelModal, setShowLevelModal] = useState(false);
  const [editingLevel, setEditingLevel] = useState(null);
  const [levelForm, setLevelForm] = useState({
    name: '',
    levelNumber: 13,
    category: 'STAFF',
    canApprove: true,
    canAssign: false,
    canViewAll: false,
    status: 'active'
  });

  // Modal / Form States for Grades
  const [showGradeModal, setShowGradeModal] = useState(false);
  const [editingGrade, setEditingGrade] = useState(null);
  const [gradeForm, setGradeForm] = useState({
    name: '',
    code: '',
    order: 1,
    salaryMultiplier: 1.0
  });

  // Modal / Form States for Creating Admin Account
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [adminForm, setAdminForm] = useState({
    name: '',
    email: '',
    mobile: '',
    password: 'Admin@123',
    role: 'hr_admin',
    employeeIdCode: '',
    department: 'Human Resources',
    designation: 'HR Admin'
  });

  // Modal / Form States for Responsibilities
  const [showRespModal, setShowRespModal] = useState(false);
  const [editingResp, setEditingResp] = useState(null);
  const [respForm, setRespForm] = useState({
    code: '',
    name: '',
    module: 'Material',
    description: ''
  });

  const [showAssignModal, setShowAssignModal] = useState(false);
  const [assigningResp, setAssigningResp] = useState(null);
  const [selectedEmpIds, setSelectedEmpIds] = useState([]);
  const [empSearch, setEmpSearch] = useState('');

  const loadedTabsRef = useRef(new Set());

  // Executive Leadership (VP / CFO / CEO) Tab State
  const [leadershipForm, setLeadershipForm] = useState({
    ceoId: '',
    cfoId: '',
    defaultVpId: '',
    departmentalVps: {},
    crossVpApprovals: {},
  });
  const [leadershipMeta, setLeadershipMeta] = useState({ updatedAt: null, updatedByName: '' });
  const [savingLeadership, setSavingLeadership] = useState(false);
  const [leadershipPicker, setLeadershipPicker] = useState({
    open: false,
    title: '',
    subtitle: '',
    targetKey: '',
    currentId: '',
    search: '',
  });

  useEffect(() => {
    if (isSuperAdmin) {
      fetchCompanies();
    }
  }, [isSuperAdmin]);

  const fetchCompanies = async () => {
    try {
      const res = await api.get('/admin/console/companies');
      const list = res.data.data || [];
      if (list.length > 0 && !selectedCompanyId) {
        setSelectedCompanyId(list[0]._id);
      }
    } catch (_) { }
  };

  const getReqConfig = () => {
    if (!selectedCompanyId) return {};
    return {
      params: { companyId: selectedCompanyId },
      headers: { 'x-company-id': selectedCompanyId }
    };
  };

  useEffect(() => {
    // If super admin and company is not loaded yet, defer until company is selected
    loadedTabsRef.current.clear();
    if (isSuperAdmin && !selectedCompanyId) return;
    fetchData(false);
  }, [activeTab, selectedCompanyId]);

  const fetchData = async (force = true) => {
    if (!force && loadedTabsRef.current.has(activeTab)) {
      return;
    }
    setLoading(true);
    try {
      const config = getReqConfig();
      if (activeTab === 'levels') {
        const res = await api.get('/admin/console/levels', config);
        setLevels(res.data.data || []);
      } else if (activeTab === 'grades') {
        const res = await api.get('/admin/console/grades', config);
        const rawGrades = res.data.data || [];
        rawGrades.sort((a, b) => (a.order ?? a.gradeOrder ?? 1) - (b.order ?? b.gradeOrder ?? 1));
        setGrades(rawGrades);
      } else if (activeTab === 'admins') {
        const [empRes, deptRes] = await Promise.all([
          allEmployees.length > 0 ? Promise.resolve({ data: { data: allEmployees } }) : api.get('/employees', config),
          departments.length > 0 ? Promise.resolve({ data: { data: departments } }) : api.get('/departments', config).catch(() => ({ data: { data: [] } }))
        ]);
        const allEmps = empRes.data.data || empRes.data.employees || [];
        const admins = allEmps.filter(e => {
          const r = (e.role || '').toLowerCase();
          return ['hr_admin', 'store_admin', 'account_admin', 'hr', 'store', 'accounts', 'finance'].includes(r);
        });
        setAdminUsers(admins);
        if (allEmployees.length === 0) setAllEmployees(allEmps);
        if (departments.length === 0) setDepartments(deptRes.data.data || []);
      } else if (activeTab === 'responsibilities') {
        const [respRes, empRes] = await Promise.all([
          api.get('/admin/console/responsibilities', config),
          allEmployees.length > 0 ? Promise.resolve({ data: { data: allEmployees } }) : api.get('/employees', config).catch(() => ({ data: { data: [] } }))
        ]);
        setResponsibilities(respRes.data.data || []);
        const empList = empRes.data?.data || empRes.data?.employees || [];
        setAllEmployees(empList);
      }
      if (activeTab === 'leadership') {
        const [leadRes, empRes, deptRes] = await Promise.all([
          api.get('/admin/console/leadership', config),
          api.get('/employees', { ...config, params: { ...(config.params || {}), limit: 1000 } }).catch(() => ({ data: { data: [] } })),
          api.get('/departments', config).catch(() => ({ data: { data: [] } })),
        ]);
        const empList = (empRes.data?.data || empRes.data?.employees || []).filter(
          (e) => !['INACTIVE', 'inactive', 'DISABLED', 'TERMINATED', 'SUSPENDED', 'LOCKED'].includes(e.status) &&
            !['superadmin', 'super_admin', 'TCSA1'].includes(String(e.role || '').toLowerCase())
        );
        const deptList = (deptRes.data?.data || []).filter(
          (d) => String(d.status || 'active').toLowerCase() !== 'inactive'
        );
        setAllEmployees(empList);
        setDepartments(deptList);
        const ld = leadRes.data?.data || {};
        const deptVpMap = {};
        (ld.departmentalVps || []).forEach((row) => {
          const dName = String(row.departmentName || '').trim();
          const vId = row.vp?._id || row.vp || '';
          if (dName && vId) deptVpMap[dName] = String(vId);
        });
        const crossVpMap = {};
        (ld.crossVpApprovals || []).forEach((row) => {
          const primaryId = row.vp?._id || row.vp || '';
          const approversList = (Array.isArray(row.approverVps) ? row.approverVps : [])
            .map((u) => String(u?._id || u || ''))
            .filter((id) => id && id !== String(primaryId));
          if (primaryId && approversList.length > 0) {
            crossVpMap[String(primaryId)] = Array.from(new Set(approversList));
          }
        });
        setLeadershipForm({
          ceoId: ld.ceo?._id ? String(ld.ceo._id) : '',
          cfoId: ld.cfo?._id ? String(ld.cfo._id) : '',
          defaultVpId: ld.defaultVp?._id ? String(ld.defaultVp._id) : '',
          departmentalVps: deptVpMap,
          crossVpApprovals: crossVpMap,
        });
        setLeadershipMeta({
          updatedAt: ld.updatedAt || null,
          updatedByName: ld.updatedByName || '',
        });
      }
      loadedTabsRef.current.add(activeTab);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load console data');
    } finally {
      setLoading(false);
    }
  };

  // --- Level Actions ---
  const handleDragStart = (e, index) => {
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', index);
  };

  const handleDragOver = (e, index) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverIndex !== index) {
      setDragOverIndex(index);
    }
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  const handleDrop = async (e, dropIndex) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === dropIndex) {
      setDraggedIndex(null);
      setDragOverIndex(null);
      return;
    }

    const updatedLevels = [...levels];
    const [movedItem] = updatedLevels.splice(draggedIndex, 1);
    updatedLevels.splice(dropIndex, 0, movedItem);

    const reordered = updatedLevels.map((item, idx) => ({
      ...item,
      levelNumber: idx + 1
    }));

    setLevels(reordered);
    setDraggedIndex(null);
    setDragOverIndex(null);

    try {
      const orderedLevelIds = reordered.map(l => l._id || l.id);
      await api.put('/admin/console/levels/reorder', { orderedLevelIds });
      toast.success('Level hierarchy reordered successfully');
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to reorder levels');
      fetchData();
    }
  };

  const handleMoveLevel = async (index, direction) => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= levels.length) return;

    const updatedLevels = [...levels];
    const [movedItem] = updatedLevels.splice(index, 1);
    updatedLevels.splice(targetIndex, 0, movedItem);

    const reordered = updatedLevels.map((item, idx) => ({
      ...item,
      levelNumber: idx + 1
    }));

    setLevels(reordered);

    try {
      const orderedLevelIds = reordered.map(l => l._id || l.id);
      await api.put('/admin/console/levels/reorder', { orderedLevelIds });
      toast.success(`Level moved ${direction} successfully`);
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to move level');
      fetchData();
    }
  };

  const handleOpenLevelModal = (lvl = null) => {
    if (lvl) {
      setEditingLevel(lvl);
      setLevelForm({
        name: lvl.name || '',
        levelNumber: lvl.levelNumber || 13,
        category: lvl.category || 'STAFF',
        canApprove: lvl.canApprove ?? true,
        canAssign: lvl.canAssign ?? false,
        canViewAll: lvl.canViewAll ?? false,
        status: lvl.status || 'active'
      });
    } else {
      setEditingLevel(null);
      setLevelForm({
        name: '',
        levelNumber: (levels.length > 0 ? Math.max(...levels.map(l => l.levelNumber || 0)) + 1 : 1),
        category: 'STAFF',
        canApprove: true,
        canAssign: false,
        canViewAll: false,
        status: 'active'
      });
    }
    setShowLevelModal(true);
  };

  const handleSaveLevel = async (e) => {
    e.preventDefault();
    try {
      const payload = { ...levelForm, companyId: selectedCompanyId || undefined };
      const config = getReqConfig();
      if (editingLevel) {
        await api.put(`/admin/console/levels/${editingLevel._id}`, payload, config);
        toast.success('Level updated successfully');
      } else {
        await api.post('/admin/console/levels', payload, config);
        toast.success('Level created successfully');
      }
      setShowLevelModal(false);
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save level');
    }
  };

  const handleDeleteLevel = async (id) => {
    if (!window.confirm('Are you sure you want to delete this level?')) return;
    try {
      await api.delete(`/admin/console/levels/${id}`);
      toast.success('Level deleted');
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete level');
    }
  };

  // --- Grade Actions ---
  const handleOpenGradeModal = (grd = null) => {
    if (grd) {
      setEditingGrade(grd);
      setGradeForm({
        name: grd.name || '',
        code: grd.code || '',
        order: grd.order ?? grd.gradeOrder ?? 1,
        salaryMultiplier: grd.salaryMultiplier ?? 1.0
      });
    } else {
      setEditingGrade(null);
      setGradeForm({
        name: '',
        code: '',
        order: grades.length + 1,
        salaryMultiplier: 1.0
      });
    }
    setShowGradeModal(true);
  };

  const handleSaveGrade = async (e) => {
    e.preventDefault();
    try {
      const payload = { ...gradeForm, companyId: selectedCompanyId || undefined };
      const config = getReqConfig();
      if (editingGrade) {
        await api.put(`/admin/console/grades/${editingGrade._id}`, payload, config);
        toast.success('Grade updated successfully');
      } else {
        await api.post('/admin/console/grades', payload, config);
        toast.success('Grade created successfully');
      }
      setShowGradeModal(false);
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save grade');
    }
  };

  const handleDeleteGrade = async (id) => {
    if (!window.confirm('Are you sure you want to delete this grade?')) return;
    try {
      await api.delete(`/admin/console/grades/${id}`);
      toast.success('Grade deleted');
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete grade');
    }
  };

  // --- Admin Account Actions ---
  const handleRoleSelectChange = (e) => {
    const selectedRole = e.target.value;
    let dept = 'Human Resources';
    let desig = 'HR Admin';

    if (selectedRole === 'store_admin') {
      dept = 'Stores and Dispatch';
      desig = 'Store Admin';
    } else if (selectedRole === 'account_admin') {
      dept = 'Accounts and Purchase';
      desig = 'Account Admin';
    }

    setAdminForm({
      ...adminForm,
      role: selectedRole,
      department: dept,
      designation: desig
    });
  };

  const handleCreateAdmin = async (e) => {
    e.preventDefault();
    if (!adminForm.name || !adminForm.email || !adminForm.mobile || !adminForm.password) {
      toast.error('Please fill in Name, Email, Mobile and Password');
      return;
    }

    try {
      const payload = {
        name: adminForm.name,
        email: adminForm.email.toLowerCase(),
        mobile: adminForm.mobile,
        password: adminForm.password,
        role: adminForm.role,
        roleCode: adminForm.role.toUpperCase(),
        department: adminForm.department,
        designation: adminForm.designation,
        employeeIdCode: adminForm.employeeIdCode || undefined,
        companyId: selectedCompanyId || undefined,
        company: selectedCompanyId || undefined,
        status: 'ACTIVE'
      };

      await api.post('/employees', payload, getReqConfig());
      toast.success(`New ${adminForm.role.replace('_', ' ').toUpperCase()} credential created!`);
      setShowAdminModal(false);
      setAdminForm({
        name: '',
        email: '',
        mobile: '',
        password: 'Admin@123',
        role: 'hr_admin',
        employeeIdCode: '',
        department: 'Human Resources',
        designation: 'HR Admin'
      });
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to create admin credential');
    }
  };

  const handleDeleteAdminCred = async (id, name, role) => {
    if (!window.confirm(`Are you sure you want to PERMANENTLY DELETE the admin credential for "${name}" (${role})?`)) return;
    try {
      await api.delete(`/employees/${id}?hard=true`);
      toast.success(`Admin credential for "${name}" deleted.`);
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete admin credential');
    }
  };

  // --- Responsibility Actions ---
  const handleOpenRespModal = (resp = null) => {
    if (resp) {
      setEditingResp(resp);
      setRespForm({
        code: resp.code || '',
        name: resp.name || '',
        module: resp.module || 'Material',
        description: resp.description || ''
      });
    } else {
      setEditingResp(null);
      setRespForm({ code: '', name: '', module: 'Material', description: '' });
    }
    setShowRespModal(true);
  };

  const handleSaveResp = async (e) => {
    e.preventDefault();
    try {
      const payload = { ...respForm, companyId: selectedCompanyId || undefined };
      const config = getReqConfig();
      if (editingResp) {
        await api.put(`/admin/console/responsibilities/${editingResp._id}`, payload, config);
        toast.success('Business Responsibility updated');
      } else {
        await api.post('/admin/console/responsibilities', payload, config);
        toast.success('Business Responsibility created');
      }
      setShowRespModal(false);
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save responsibility');
    }
  };

  const handleDeleteResp = async (id, name) => {
    if (!window.confirm(`Are you sure you want to delete responsibility "${name}"?`)) return;
    try {
      await api.delete(`/admin/console/responsibilities/${id}`);
      toast.success('Responsibility deleted');
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete responsibility');
    }
  };

  const handleOpenAssignModal = (resp) => {
    setAssigningResp(resp);
    const assignedIds = (resp.assignedEmployees || []).map(e => typeof e === 'object' ? e._id || e.id : e);
    setSelectedEmpIds(assignedIds);
    setEmpSearch('');
    setShowAssignModal(true);
  };

  const handleToggleEmpAssignment = (empId) => {
    if (selectedEmpIds.includes(empId)) {
      setSelectedEmpIds(selectedEmpIds.filter(id => id !== empId));
    } else {
      setSelectedEmpIds([...selectedEmpIds, empId]);
    }
  };

  const handleSaveAssignment = async (e) => {
    e.preventDefault();
    if (!assigningResp) return;
    try {
      await api.post('/admin/console/responsibilities/assign', {
        responsibilityId: assigningResp._id,
        employeeIds: selectedEmpIds
      });
      toast.success(`Assigned staff updated for ${assigningResp.name}`);
      setShowAssignModal(false);
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update assignment');
    }
  };

  const getRoleBadge = (roleStr) => {
    const r = (roleStr || '').toLowerCase();
    if (r === 'company_admin' || r === 'admin') {
      return <span className="px-3 py-1 bg-indigo-100 text-indigo-700 font-extrabold text-xs rounded-full border border-indigo-200">Company Admin</span>;
    }
    if (r === 'hr_admin' || r === 'hr') {
      return <span className="px-3 py-1 bg-purple-100 text-purple-700 font-extrabold text-xs rounded-full border border-purple-200">HR Admin</span>;
    }
    if (r === 'store_admin' || r === 'store') {
      return <span className="px-3 py-1 bg-amber-100 text-amber-800 font-extrabold text-xs rounded-full border border-amber-200">Store Admin</span>;
    }
    if (r === 'account_admin' || r === 'accounts' || r === 'finance') {
      return <span className="px-3 py-1 bg-emerald-100 text-emerald-800 font-extrabold text-xs rounded-full border border-emerald-200">Account Admin</span>;
    }
    return <span className="px-3 py-1 bg-slate-100 text-slate-700 font-extrabold text-xs rounded-full">{roleStr}</span>;
  };

  return (
    <div className="p-4 md:p-6 w-full max-w-full overflow-x-hidden space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-2xl">
                <Shield size={24} />
              </div>
              <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Admin Console</h1>
            </div>
            <p className="text-sm font-medium text-slate-500">
              Company Governance, Level & Grade Masters & Admin Logins
            </p>
          </div>
        </div>

        {/* Tab Selection */}
        <div className="flex items-center gap-1.5 p-1.5 bg-slate-100/80 rounded-2xl border border-slate-200/60 w-full md:w-auto overflow-x-auto">
          <button
            onClick={() => setActiveTab('levels')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs transition-all whitespace-nowrap ${activeTab === 'levels' ? 'bg-white text-indigo-600 shadow-md shadow-slate-200' : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <Layers size={16} />
            Level Master
          </button>
          <button
            onClick={() => setActiveTab('grades')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs transition-all whitespace-nowrap ${activeTab === 'grades' ? 'bg-white text-indigo-600 shadow-md shadow-slate-200' : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <Award size={16} />
            Grade Masters
          </button>
          <button
            onClick={() => setActiveTab('admins')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs transition-all whitespace-nowrap ${activeTab === 'admins' ? 'bg-white text-indigo-600 shadow-md shadow-slate-200' : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <Users size={16} />
            Manage Admin Logins
          </button>
          <button
            onClick={() => setActiveTab('leadership')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs transition-all whitespace-nowrap ${activeTab === 'leadership' ? 'bg-white text-indigo-600 shadow-md shadow-slate-200' : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <UserCheck size={16} />
            VP / CFO / CEO
          </button>
        </div>
      </div>

      {/* --- TAB 1: LEVEL MASTER --- */}
      {activeTab === 'levels' && (
        <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Corporate Level Masters</h2>
              <p className="text-xs font-medium text-slate-500">Hierarchy level definitions and authority limits</p>
            </div>
            <button
              onClick={() => handleOpenLevelModal()}
              className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-xl font-bold text-xs hover:bg-indigo-700 transition-all shadow-md shadow-indigo-100"
            >
              <Plus size={16} /> Add Level
            </button>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-100">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 tracking-wider">
                  <th className="p-3.5 w-12 text-center">Drag</th>
                  <th className="p-3.5">Level No</th>
                  <th className="p-3.5">Level Name</th>
                  <th className="p-3.5">Category</th>
                  <th className="p-3.5">Can Approve</th>
                  <th className="p-3.5">Status</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-bold text-slate-700">
                {levels.map((lvl, index) => {
                  const isDragging = draggedIndex === index;
                  const isOver = dragOverIndex === index;
                  return (
                    <tr
                      key={lvl._id || lvl.id}
                      draggable
                      onDragStart={(e) => handleDragStart(e, index)}
                      onDragOver={(e) => handleDragOver(e, index)}
                      onDragLeave={() => setDragOverIndex(null)}
                      onDragEnd={handleDragEnd}
                      onDrop={(e) => handleDrop(e, index)}
                      className={`transition-all ${isDragging
                        ? 'opacity-40 bg-indigo-50/80 border-2 border-dashed border-indigo-400'
                        : isOver
                          ? 'bg-indigo-50/60 border-t-2 border-indigo-500'
                          : 'hover:bg-slate-50/80'
                        }`}
                    >
                      <td className="p-3.5 text-center cursor-grab active:cursor-grabbing text-slate-400 hover:text-indigo-600">
                        <div className="flex items-center justify-center p-1 rounded hover:bg-slate-200/50" title="Drag to reorder level number">
                          <GripVertical size={16} />
                        </div>
                      </td>
                      <td className="p-3.5">
                        <span className="w-8 h-8 inline-flex items-center justify-center bg-indigo-600 text-white rounded-lg font-extrabold text-xs shadow-xs">
                          L-{lvl.levelNumber}
                        </span>
                      </td>
                      <td className="p-3.5 font-extrabold text-slate-900">{lvl.name}</td>
                      <td className="p-3.5">
                        <span className="px-2.5 py-1 bg-slate-100 text-slate-700 rounded-md text-[11px] font-bold">
                          {lvl.category}
                        </span>
                      </td>
                      <td className="p-3.5">
                        {lvl.canApprove ? (
                          <span className="text-emerald-600 flex items-center gap-1"><CheckCircle2 size={14} /> Yes</span>
                        ) : (
                          <span className="text-slate-400">No</span>
                        )}
                      </td>
                      <td className="p-3.5">
                        <span className="px-2.5 py-1 bg-emerald-50 text-emerald-700 rounded-full text-[10px]">
                          {lvl.status || 'Active'}
                        </span>
                      </td>
                      <td className="p-3.5 text-right space-x-1.5">
                        {canManageConsole && (
                          <>
                            <button
                              disabled={index === 0}
                              onClick={() => handleMoveLevel(index, 'up')}
                              className="p-1.5 text-slate-500 hover:text-indigo-600 bg-slate-100 hover:bg-indigo-50 rounded-lg disabled:opacity-30 disabled:hover:bg-slate-100"
                              title="Move Up (Increase Priority)"
                            >
                              <ChevronUp size={15} />
                            </button>
                            <button
                              disabled={index === levels.length - 1}
                              onClick={() => handleMoveLevel(index, 'down')}
                              className="p-1.5 text-slate-500 hover:text-indigo-600 bg-slate-100 hover:bg-indigo-50 rounded-lg disabled:opacity-30 disabled:hover:bg-slate-100"
                              title="Move Down (Lower Priority)"
                            >
                              <ChevronDown size={15} />
                            </button>
                            <button onClick={() => handleOpenLevelModal(lvl)} className="p-1.5 text-slate-500 hover:text-indigo-600 bg-slate-100 hover:bg-indigo-50 rounded-lg" title="Edit Level">
                              <Edit size={15} />
                            </button>
                            <button onClick={() => handleDeleteLevel(lvl._id)} className="p-1.5 text-slate-500 hover:text-rose-600 bg-slate-100 hover:bg-rose-50 rounded-lg" title="Delete Level">
                              <Trash2 size={15} />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {levels.length === 0 && !loading && (
            <div className="text-center py-12 bg-slate-50 rounded-3xl border border-dashed border-slate-200">
              <Layers size={40} className="mx-auto text-slate-300 mb-2" />
              <p className="text-sm font-bold text-slate-700">No Corporate Level Masters Configured</p>
              <p className="text-xs text-slate-400 mt-1">Click "Add Level" to create custom hierarchy levels for your company.</p>
            </div>
          )}
        </div>
      )}

      {/* --- TAB 2: GRADE MASTERS --- */}
      {activeTab === 'grades' && (
        <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Grade Masters</h2>
              <p className="text-xs font-medium text-slate-500">Corporate grades and order hierarchy</p>
            </div>
            <button
              onClick={() => handleOpenGradeModal()}
              className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-xl font-bold text-xs hover:bg-indigo-700 transition-all shadow-md shadow-indigo-100"
            >
              <Plus size={16} /> Add Grade
            </button>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-slate-100">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 tracking-wider">
                  <th className="p-3.5">Grade Order</th>
                  <th className="p-3.5">Grade Name</th>
                  <th className="p-3.5">Code</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-bold text-slate-700">
                {grades.map((grd) => (
                  <tr key={grd._id} className="hover:bg-slate-50/50 transition-colors">
                    <td className="p-3.5">
                      <span className="w-7 h-7 inline-flex items-center justify-center bg-amber-50 text-amber-700 rounded-lg font-extrabold text-xs">
                        {grd.order ?? grd.gradeOrder ?? 1}
                      </span>
                    </td>
                    <td className="p-3.5 font-bold text-slate-900">{grd.name}</td>
                    <td className="p-3.5 text-indigo-600 font-extrabold">{grd.code}</td>
                    <td className="p-3.5 text-right space-x-2">
                      {canManageConsole && (
                        <>
                          <button onClick={() => handleOpenGradeModal(grd)} className="p-1.5 text-slate-500 hover:text-indigo-600 bg-slate-100 hover:bg-indigo-50 rounded-lg">
                            <Edit size={15} />
                          </button>
                          <button onClick={() => handleDeleteGrade(grd._id)} className="p-1.5 text-slate-500 hover:text-rose-600 bg-slate-100 hover:bg-rose-50 rounded-lg">
                            <Trash2 size={15} />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {grades.length === 0 && !loading && (
            <div className="text-center py-12 bg-slate-50 rounded-3xl border border-dashed border-slate-200">
              <Award size={40} className="mx-auto text-slate-300 mb-2" />
              <p className="text-sm font-bold text-slate-700">No Grade Masters Configured</p>
              <p className="text-xs text-slate-400 mt-1">Click "Add Grade" to create custom corporate grades for your company.</p>
            </div>
          )}
        </div>
      )}

      {/* --- TAB: MANAGE ADMIN LOGINS --- */}
      {activeTab === 'admins' && (
        <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-6">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Company Dedicated Admin Logins</h2>
              <p className="text-xs font-medium text-slate-500">
                Create & manage separate credentials for HR Admin, Store Admin, and Account Admin
              </p>
            </div>
            <button
              onClick={() => setShowAdminModal(true)}
              className="flex items-center gap-2 px-5 py-2.5 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-100 active:scale-95"
            >
              <Plus size={16} /> Create Dedicated Admin
            </button>
          </div>

          {/* Admin Credentials Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {adminUsers.map((admin) => (
              <div key={admin._id} className="p-5 rounded-3xl border border-slate-200 bg-slate-50/50 hover:bg-white hover:border-indigo-200 transition-all shadow-sm flex flex-col justify-between space-y-4">
                <div>
                  <div className="flex justify-between items-start mb-3">
                    {getRoleBadge(admin.role)}
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${admin.status === 'DISABLED' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}`}>
                      {admin.status || 'ACTIVE'}
                    </span>
                  </div>

                  <h3 className="font-extrabold text-slate-900 text-base tracking-tight">{admin.name}</h3>
                  <p className="text-xs font-bold text-indigo-600 tracking-tight mt-0.5">{admin.designation || admin.department || 'Administrator'}</p>

                  <div className="mt-4 space-y-2 text-xs text-slate-600 font-semibold">
                    <div className="flex items-center gap-2">
                      <Mail size={14} className="text-slate-400 shrink-0" />
                      <span className="truncate">{admin.email}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Phone size={14} className="text-slate-400 shrink-0" />
                      <span>{admin.mobile}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Key size={14} className="text-slate-400 shrink-0" />
                      <span>ID Code: <strong className="text-slate-900">{admin.employeeIdCode || admin.employeeId || 'N/A'}</strong></span>
                    </div>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-200/60 flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-400">Actions</span>
                  {(canManageConsole && (admin.role !== 'company_admin' || isSuperAdmin)) ? (
                    <button
                      onClick={() => handleDeleteAdminCred(admin._id, admin.name, admin.role)}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-50 text-rose-600 hover:bg-rose-100 border border-rose-200 rounded-xl font-bold text-xs transition-all"
                    >
                      <Trash2 size={14} /> Delete Credential
                    </button>
                  ) : (
                    <span className="text-[11px] font-bold text-slate-400">Protected</span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {adminUsers.length === 0 && !loading && (
            <div className="text-center py-12 bg-slate-50 rounded-3xl border border-dashed border-slate-200">
              <UserCheck size={40} className="mx-auto text-slate-300 mb-2" />
              <p className="text-sm font-bold text-slate-700">No Admin Accounts Created Yet</p>
              <p className="text-xs text-slate-400 mt-1">Click "Create Dedicated Admin" to add HR, Store, or Account Admin logins.</p>
            </div>
          )}
        </div>
      )}

      {/* --- TAB 4: VP / CFO / CEO (EXECUTIVE LEADERSHIP) --- */}
      {activeTab === 'leadership' && (() => {
        const findEmp = (id) => allEmployees.find((e) => String(e._id) === String(id)) || null;
        const ceoEmp = findEmp(leadershipForm.ceoId);
        const cfoEmp = findEmp(leadershipForm.cfoId);
        const defaultVpEmp = findEmp(leadershipForm.defaultVpId);

        const deptNames = Array.from(
          new Set([
            ...departments.map((d) => String(d.name || '').trim()).filter(Boolean),
            ...Object.keys(leadershipForm.departmentalVps || {}),
          ])
        );

        const openPicker = (targetKey, title, subtitle, currentId) => {
          setLeadershipPicker({
            open: true,
            title,
            subtitle,
            targetKey,
            currentId: currentId ? String(currentId) : '',
            search: '',
          });
        };

        const applyPickedEmployee = (empId) => {
          const val = empId ? String(empId) : '';
          const key = leadershipPicker.targetKey;
          if (key === 'ceo') {
            setLeadershipForm((f) => ({ ...f, ceoId: val }));
          } else if (key === 'cfo') {
            setLeadershipForm((f) => ({ ...f, cfoId: val }));
          } else if (key === 'defaultVp') {
            setLeadershipForm((f) => ({ ...f, defaultVpId: val }));
          } else if (key.startsWith('dept:')) {
            const deptName = key.slice(5);
            setLeadershipForm((f) => {
              const next = { ...(f.departmentalVps || {}) };
              if (val) next[deptName] = val;
              else delete next[deptName];
              return { ...f, departmentalVps: next };
            });
          }
          setLeadershipPicker((p) => ({ ...p, open: false }));
        };

        const handleSaveLeadership = async () => {
          if (!canManageConsole || savingLeadership) return;
          try {
            setSavingLeadership(true);
            const config = getReqConfig();
            const deptRows = Object.entries(leadershipForm.departmentalVps || {})
              .filter(([, vpId]) => Boolean(vpId))
              .map(([departmentName, vpId]) => {
                const matchedDept = departments.find(
                  (d) => String(d.name || '').trim().toLowerCase() === departmentName.trim().toLowerCase()
                );
                return {
                  departmentId: matchedDept?._id || null,
                  departmentName,
                  vpId,
                };
              });

            const validDeptVpIds = new Set(
              Object.values(leadershipForm.departmentalVps || {})
                .filter(Boolean)
                .map(String)
            );
            const crossVpRows = Object.entries(leadershipForm.crossVpApprovals || {})
              .filter(([vpId]) => validDeptVpIds.has(String(vpId)))
              .map(([vpId, ids]) => ({
                vpId,
                approverVpIds: Array.from(
                  new Set(
                    (Array.isArray(ids) ? ids : []).filter(
                      (id) => id && String(id) !== String(vpId) && validDeptVpIds.has(String(id))
                    )
                  )
                ),
              }))
              .filter((r) => r.vpId && r.approverVpIds.length > 0);

            const res = await api.put(
              '/admin/console/leadership',
              {
                ceoId: leadershipForm.ceoId || null,
                cfoId: leadershipForm.cfoId || null,
                defaultVpId: leadershipForm.defaultVpId || null,
                departmentalVps: deptRows,
                crossVpApprovals: crossVpRows,
              },
              config
            );
            const ld = res.data?.data || {};
            setLeadershipMeta({
              updatedAt: ld.updatedAt || new Date().toISOString(),
              updatedByName: ld.updatedByName || '',
            });
            toast.success('VP, CFO & CEO configuration saved and synced across the system');
          } catch (err) {
            toast.error(err.response?.data?.message || 'Failed to save executive leadership');
          } finally {
            setSavingLeadership(false);
          }
        };

        const renderExecutiveCard = ({ roleBadge, badgeCls, title, subtitle, emp, targetKey, currentId }) => (
          <div className="p-5 bg-slate-50/70 rounded-2xl border border-slate-200 flex flex-col justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold tracking-wider border ${badgeCls}`}>
                  {roleBadge}
                </span>
                {emp && canManageConsole && (
                  <button
                    type="button"
                    onClick={() => {
                      if (targetKey === 'ceo') setLeadershipForm((f) => ({ ...f, ceoId: '' }));
                      else if (targetKey === 'cfo') setLeadershipForm((f) => ({ ...f, cfoId: '' }));
                      else if (targetKey === 'defaultVp') setLeadershipForm((f) => ({ ...f, defaultVpId: '' }));
                    }}
                    className="text-[11px] font-bold text-rose-500 hover:text-rose-700"
                  >
                    Clear
                  </button>
                )}
              </div>
              <h3 className="text-sm font-extrabold text-slate-900">{title}</h3>
              <p className="text-[11px] font-medium text-slate-500">{subtitle}</p>
            </div>

            {emp ? (
              <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white font-extrabold text-xs flex items-center justify-center shrink-0">
                  {String(emp.name || 'E').charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-slate-900 truncate">
                    {emp.name}
                    {emp.employeeIdCode && <span className="ml-1 font-mono text-[10px] text-indigo-600">({emp.employeeIdCode})</span>}
                  </p>
                  <p className="text-[11px] font-medium text-slate-500 truncate">
                    {[emp.designation, emp.department].filter(Boolean).join(' · ') || emp.email || 'Employee'}
                  </p>
                </div>
              </div>
            ) : (
              <div className="p-3 bg-white rounded-xl border border-dashed border-slate-200 text-xs font-bold text-slate-400 text-center">
                Not assigned yet
              </div>
            )}

            {canManageConsole && (
              <button
                type="button"
                onClick={() => openPicker(targetKey, `Select ${title}`, subtitle, currentId)}
                className="w-full py-2.5 px-3 bg-white hover:bg-indigo-600 text-indigo-600 hover:text-white border border-indigo-200 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5"
              >
                <Edit size={13} />
                <span>{emp ? `Change ${roleBadge}` : `Assign ${roleBadge}`}</span>
              </button>
            )}
          </div>
        );

        return (
          <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Executive Leadership Authority (VP, CFO &amp; CEO)</h2>
                <p className="text-xs font-medium text-slate-500 mt-0.5">
                  Single source of truth for company-wide CEO, CFO, and Departmental VPs used across Expense Claims, Approvals, and ERP workflows.
                </p>
                {leadershipMeta.updatedAt && (
                  <p className="text-[11px] font-bold text-slate-400 mt-1">
                    Last updated {new Date(leadershipMeta.updatedAt).toLocaleString('en-IN')}
                    {leadershipMeta.updatedByName ? ` by ${leadershipMeta.updatedByName}` : ''}
                  </p>
                )}
              </div>
              {canManageConsole && (
                <button
                  type="button"
                  disabled={savingLeadership || loading}
                  onClick={handleSaveLeadership}
                  className="flex items-center gap-2 px-5 py-2.5 bg-indigo-600 text-white rounded-xl font-bold text-xs hover:bg-indigo-700 transition-all shadow-md shadow-indigo-100 disabled:opacity-50"
                >
                  <CheckCircle2 size={15} />
                  <span>{savingLeadership ? 'Saving...' : 'Save VP / CFO / CEO'}</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {renderExecutiveCard({
                roleBadge: 'CEO',
                badgeCls: 'bg-purple-50 text-purple-700 border-purple-200',
                title: 'Chief Executive Officer (CEO)',
                subtitle: 'Authoritative company CEO used across approvals and executive escalation.',
                emp: ceoEmp,
                targetKey: 'ceo',
                currentId: leadershipForm.ceoId,
              })}
              {renderExecutiveCard({
                roleBadge: 'CFO',
                badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
                title: 'Chief Financial Officer (CFO)',
                subtitle: 'Authoritative CFO / Finance Head — automatically synced with Expense CFO 2nd Approval.',
                emp: cfoEmp,
                targetKey: 'cfo',
                currentId: leadershipForm.cfoId,
              })}
              {renderExecutiveCard({
                roleBadge: 'DEFAULT VP',
                badgeCls: 'bg-amber-50 text-amber-800 border-amber-200',
                title: 'Default VP (Fallback)',
                subtitle: 'Used when an employee’s department does not have a specific Departmental VP assigned below.',
                emp: defaultVpEmp,
                targetKey: 'defaultVp',
                currentId: leadershipForm.defaultVpId,
              })}
            </div>

            <div className="space-y-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">Departmental VPs</h3>
                <p className="text-xs font-medium text-slate-500">
                  Assign the Vice President responsible for each department (e.g. Service, Projects, Sales, R&amp;D, HR, Accounts &amp; Finance, Stores).
                </p>
              </div>
              <div className="overflow-x-auto rounded-2xl border border-slate-200">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 tracking-wider">
                      <th className="p-3.5">Department</th>
                      <th className="p-3.5">Assigned Departmental VP</th>
                      <th className="p-3.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs font-bold text-slate-700">
                    {deptNames.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="p-8 text-center text-slate-400">
                          No departments found for this company yet. Add departments in Office Setup → Departments.
                        </td>
                      </tr>
                    ) : (
                      deptNames.map((deptName) => {
                        const vpId = leadershipForm.departmentalVps?.[deptName] || '';
                        const vpEmp = findEmp(vpId);
                        return (
                          <tr key={deptName} className="hover:bg-slate-50/70">
                            <td className="p-3.5 font-extrabold text-slate-900">{deptName}</td>
                            <td className="p-3.5">
                              {vpEmp ? (
                                <div className="flex items-center gap-2.5">
                                  <div className="w-7 h-7 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 font-extrabold text-[11px] flex items-center justify-center shrink-0">
                                    {String(vpEmp.name || 'V').charAt(0).toUpperCase()}
                                  </div>
                                  <div>
                                    <p className="text-xs font-extrabold text-slate-900 leading-tight">
                                      {vpEmp.name}
                                      {vpEmp.employeeIdCode && <span className="ml-1 font-mono text-[10px] text-indigo-600">({vpEmp.employeeIdCode})</span>}
                                    </p>
                                    <p className="text-[10px] font-medium text-slate-500">
                                      {[vpEmp.designation, vpEmp.department].filter(Boolean).join(' · ')}
                                    </p>
                                    {(() => {
                                      const xIds = Array.isArray(leadershipForm.crossVpApprovals?.[String(vpId)])
                                        ? leadershipForm.crossVpApprovals[String(vpId)]
                                        : [];
                                      const xNames = xIds.map((id) => findEmp(id)?.name).filter(Boolean);
                                      if (!xNames.length) return null;
                                      return (
                                        <p className="text-[10px] font-bold text-indigo-600 mt-0.5">
                                          Cross-VP Approvers: {xNames.join(' + ')}
                                        </p>
                                      );
                                    })()}
                                  </div>
                                </div>
                              ) : (
                                <span className="text-slate-400 font-semibold">
                                  {defaultVpEmp ? `Falls back to Default VP (${defaultVpEmp.name})` : 'Not assigned'}
                                </span>
                              )}
                            </td>
                            <td className="p-3.5 text-right space-x-2">
                              {canManageConsole && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openPicker(`dept:${deptName}`, `Select VP for ${deptName}`, 'Choose the Vice President for this department', vpId)}
                                    className="px-3 py-1.5 bg-indigo-50 text-indigo-600 hover:bg-indigo-600 hover:text-white rounded-xl font-bold text-xs transition-all"
                                  >
                                    {vpEmp ? 'Change VP' : 'Select VP'}
                                  </button>
                                  {vpEmp && (
                                    <button
                                      type="button"
                                      onClick={() => setLeadershipForm((f) => {
                                        const next = { ...(f.departmentalVps || {}) };
                                        delete next[deptName];
                                        return { ...f, departmentalVps: next };
                                      })}
                                      className="px-2.5 py-1.5 bg-rose-50 text-rose-600 hover:bg-rose-600 hover:text-white rounded-xl font-bold text-xs transition-all"
                                    >
                                      Clear
                                    </button>
                                  )}
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Cross-VP Approval Matrix (All selected VPs from Departmental VPs box above) */}
            {(() => {
              // Pull ALL unique selected Departmental VPs (plus Default VP if assigned) from above
              const vpDeptsMap = new Map();
              deptNames.forEach((dName) => {
                const vId = leadershipForm.departmentalVps?.[dName];
                if (!vId) return;
                const key = String(vId);
                if (!vpDeptsMap.has(key)) vpDeptsMap.set(key, []);
                vpDeptsMap.get(key).push(dName);
              });
              if (leadershipForm.defaultVpId) {
                const defKey = String(leadershipForm.defaultVpId);
                if (!vpDeptsMap.has(defKey)) vpDeptsMap.set(defKey, ['Default VP']);
              }

              const configuredVps = Array.from(vpDeptsMap.entries())
                .map(([vpId, depts]) => ({ vpId, emp: findEmp(vpId), depts }))
                .filter((row) => row.emp);

              const addCrossVp = (primaryVpId, otherVpId) => {
                if (!canManageConsole || !otherVpId || String(otherVpId) === String(primaryVpId)) return;
                setLeadershipForm((f) => {
                  const current = Array.isArray(f.crossVpApprovals?.[primaryVpId]) ? f.crossVpApprovals[primaryVpId] : [];
                  if (current.includes(otherVpId)) return f;
                  const nextMap = { ...(f.crossVpApprovals || {}), [primaryVpId]: [...current, otherVpId] };
                  return { ...f, crossVpApprovals: nextMap };
                });
              };

              const removeCrossVp = (primaryVpId, otherVpId) => {
                if (!canManageConsole) return;
                setLeadershipForm((f) => {
                  const current = Array.isArray(f.crossVpApprovals?.[primaryVpId]) ? f.crossVpApprovals[primaryVpId] : [];
                  const nextList = current.filter((id) => id !== otherVpId);
                  const nextMap = { ...(f.crossVpApprovals || {}) };
                  if (nextList.length > 0) nextMap[primaryVpId] = nextList;
                  else delete nextMap[primaryVpId];
                  return { ...f, crossVpApprovals: nextMap };
                });
              };

              return (
                <div className="space-y-3 pt-2 border-t border-slate-100">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900">
                        Cross-VP Approvals (Multi-VP Co-Approval)
                      </h3>
                      <p className="text-xs font-medium text-slate-500">
                        Select from the dropdown which other VP(s) (from Departmental VPs above) must approve requests for each VP. A VP cannot approve their own claim.
                      </p>
                    </div>
                  </div>

                  {configuredVps.length < 2 ? (
                    <div className="p-4 rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 text-xs font-bold text-slate-400 text-center">
                      Assign at least 2 different VP users in Departmental VPs above to configure Cross-VP approvals.
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-2xl border border-slate-200">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 tracking-wider">
                            <th className="p-3.5">Departmental VP</th>
                            <th className="p-3.5">Approver VP(s)</th>
                            <th className="p-3.5">Approval Flow</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs font-bold text-slate-700">
                          {configuredVps.map(({ vpId, emp, depts }) => {
                            const otherVps = configuredVps.filter((o) => o.vpId !== vpId);
                            const validOtherIds = new Set(otherVps.map((o) => o.vpId));
                            const selectedIds = (Array.isArray(leadershipForm.crossVpApprovals?.[vpId])
                              ? leadershipForm.crossVpApprovals[vpId]
                              : []
                            ).filter((id) => validOtherIds.has(String(id)));
                            const selectedVps = otherVps.filter((o) => selectedIds.includes(o.vpId));
                            const availableVps = otherVps.filter((o) => !selectedIds.includes(o.vpId));
                            const selectedNames = selectedVps.map((o) => o.emp.name);
                            return (
                              <tr key={vpId} className="hover:bg-slate-50/70 align-top">
                                <td className="p-3.5 min-w-[200px]">
                                  <div className="flex items-center gap-2.5">
                                    <div className="w-7 h-7 rounded-lg bg-purple-50 text-purple-700 border border-purple-200 font-extrabold text-[11px] flex items-center justify-center shrink-0">
                                      {String(emp.name || 'V').charAt(0).toUpperCase()}
                                    </div>
                                    <div>
                                      <p className="text-xs font-extrabold text-slate-900 leading-tight">
                                        {emp.name}
                                        {emp.employeeIdCode && <span className="ml-1 font-mono text-[10px] text-indigo-600">({emp.employeeIdCode})</span>}
                                      </p>
                                      {depts.length > 0 && (
                                        <p className="text-[10px] font-semibold text-slate-500 mt-0.5">
                                          {depts.join(', ')}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                </td>
                                <td className="p-3.5 min-w-[240px]">
                                  <div className="space-y-2">
                                    {canManageConsole && (
                                      <div className="flex items-center gap-2">
                                        <select
                                          value=""
                                          disabled={availableVps.length === 0}
                                          onChange={(e) => {
                                            if (e.target.value) addCrossVp(vpId, e.target.value);
                                          }}
                                          className="w-full max-w-[260px] px-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-700 focus:outline-none focus:border-indigo-500 disabled:bg-slate-50 disabled:text-slate-400 cursor-pointer"
                                        >
                                          <option value="">
                                            {availableVps.length === 0
                                              ? 'All available VPs selected'
                                              : 'Select approver VP...'}
                                          </option>
                                          {availableVps.map((other) => (
                                            <option key={other.vpId} value={other.vpId}>
                                              {other.emp.name}
                                            </option>
                                          ))}
                                        </select>
                                        {selectedIds.length > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => setLeadershipForm((f) => {
                                              const nextMap = { ...(f.crossVpApprovals || {}) };
                                              delete nextMap[vpId];
                                              return { ...f, crossVpApprovals: nextMap };
                                            })}
                                            className="px-2 py-1 text-[10.5px] font-bold text-rose-500 hover:text-rose-700 cursor-pointer shrink-0"
                                          >
                                            Clear
                                          </button>
                                        )}
                                      </div>
                                    )}
                                    {selectedVps.length > 0 && (
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        {selectedVps.map((other) => (
                                          <span
                                            key={other.vpId}
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-indigo-600 text-white"
                                          >
                                            <span>{other.emp.name}</span>
                                            {canManageConsole && (
                                              <button
                                                type="button"
                                                onClick={() => removeCrossVp(vpId, other.vpId)}
                                                className="text-indigo-200 hover:text-white leading-none cursor-pointer"
                                                title={`Remove ${other.emp.name}`}
                                              >
                                                ×
                                              </button>
                                            )}
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </td>
                                <td className="p-3.5 min-w-[220px]">
                                  <div className="space-y-1.5">
                                    {selectedNames.length > 1 ? (
                                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 text-[10.5px] font-extrabold">
                                        All {selectedNames.length} must approve: {selectedNames.join(' + ')}
                                      </span>
                                    ) : selectedNames.length === 1 ? (
                                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10.5px] font-extrabold">
                                        Approved by: {selectedNames[0]}
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-100 text-slate-500 border border-slate-200 text-[10.5px] font-bold">
                                        Not assigned
                                      </span>
                                    )}
                                    {(() => {
                                      const approvesFor = configuredVps
                                        .filter((o) => o.vpId !== vpId && Array.isArray(leadershipForm.crossVpApprovals?.[o.vpId]) && leadershipForm.crossVpApprovals[o.vpId].map(String).includes(String(vpId)))
                                        .map((o) => o.emp.name);
                                      if (!approvesFor.length) return null;
                                      return (
                                        <div className="text-[10px] font-semibold text-indigo-700 bg-indigo-50/70 border border-indigo-100 rounded-lg px-2 py-1">
                                          Approves requests for: <span className="font-extrabold">{approvesFor.join(', ')}</span>
                                        </div>
                                      );
                                    })()}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })()}

            {leadershipPicker.open && (
              <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
                <div className="bg-white rounded-3xl p-6 w-full max-w-lg shadow-2xl border border-slate-100 space-y-4 max-h-[85vh] flex flex-col">
                  <div className="flex justify-between items-center border-b border-slate-100 pb-3">
                    <div>
                      <h3 className="font-bold text-lg text-slate-900">{leadershipPicker.title}</h3>
                      {leadershipPicker.subtitle && <p className="text-xs text-slate-500">{leadershipPicker.subtitle}</p>}
                    </div>
                    <button
                      type="button"
                      onClick={() => setLeadershipPicker((p) => ({ ...p, open: false }))}
                      className="text-slate-400 hover:text-slate-700 text-xl font-bold"
                    >
                      ×
                    </button>
                  </div>

                  <div className="relative">
                    <Search size={16} className="absolute left-3.5 top-3 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Search employee by name, ID, designation, or department..."
                      value={leadershipPicker.search}
                      onChange={(e) => setLeadershipPicker((p) => ({ ...p, search: e.target.value }))}
                      className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 border border-slate-100 p-2 rounded-2xl bg-slate-50/50">
                    {allEmployees
                      .filter((e) => {
                        const q = leadershipPicker.search.trim().toLowerCase();
                        if (!q) return true;
                        return `${e.name || ''} ${e.employeeIdCode || ''} ${e.designation || ''} ${e.department || ''} ${e.email || ''}`
                          .toLowerCase()
                          .includes(q);
                      })
                      .map((emp) => {
                        const isSelected = String(emp._id) === String(leadershipPicker.currentId);
                        return (
                          <div
                            key={emp._id}
                            onClick={() => applyPickedEmployee(emp._id)}
                            className={`flex items-center justify-between p-3 rounded-2xl border cursor-pointer transition-all ${
                              isSelected ? 'bg-indigo-50 border-indigo-300' : 'bg-white border-slate-200 hover:bg-slate-100/70'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className={`w-8 h-8 rounded-xl flex items-center justify-center font-extrabold text-xs shrink-0 ${isSelected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'}`}>
                                {isSelected ? <Check size={14} /> : String(emp.name || 'E').charAt(0).toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-extrabold text-slate-900 truncate">
                                  {emp.name}
                                  {emp.employeeIdCode && <span className="ml-1 font-mono text-[10px] text-indigo-600">({emp.employeeIdCode})</span>}
                                </p>
                                <p className="text-[11px] font-medium text-slate-500 truncate">
                                  {[emp.designation, emp.department].filter(Boolean).join(' · ') || emp.email}
                                </p>
                              </div>
                            </div>
                            {isSelected && (
                              <span className="px-2 py-0.5 bg-indigo-600 text-white rounded-lg text-[10px] font-extrabold shrink-0">
                                Selected
                              </span>
                            )}
                          </div>
                        );
                      })}
                  </div>

                  <div className="pt-2 flex justify-between items-center border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => applyPickedEmployee('')}
                      className="px-4 py-2 bg-rose-50 text-rose-600 rounded-xl font-bold text-xs hover:bg-rose-100"
                    >
                      Unassign
                    </button>
                    <button
                      type="button"
                      onClick={() => setLeadershipPicker((p) => ({ ...p, open: false }))}
                      className="px-4 py-2 bg-slate-100 text-slate-600 rounded-xl font-bold text-xs hover:bg-slate-200"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* --- STAFF ASSIGNMENT MODAL --- */}
      {showAssignModal && assigningResp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl p-6 w-full max-w-lg shadow-2xl border border-slate-100 space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-bold text-lg text-slate-900">Assign Staff to Responsibility</h3>
                <p className="text-xs text-slate-500">
                  Duty: <strong className="text-indigo-600 font-mono">{assigningResp.code}</strong> ({assigningResp.name})
                </p>
              </div>
              <button onClick={() => setShowAssignModal(false)} className="text-slate-400 hover:text-slate-700 text-xl font-bold">×</button>
            </div>

            {/* Search Input */}
            <div className="relative">
              <Search size={16} className="absolute left-3.5 top-3.5 text-slate-400" />
              <input
                type="text"
                placeholder="Search employee by name, email, department..."
                value={empSearch}
                onChange={(e) => setEmpSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
              />
            </div>

            {/* Selection Options */}
            <div className="flex justify-between items-center text-xs font-bold text-slate-500 px-1">
              <span>{selectedEmpIds.length} Staff Selected</span>
              <div className="space-x-3">
                <button
                  type="button"
                  onClick={() => setSelectedEmpIds(allEmployees.map(e => e._id))}
                  className="text-indigo-600 hover:underline"
                >
                  Select All
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedEmpIds([])}
                  className="text-rose-600 hover:underline"
                >
                  Deselect All
                </button>
              </div>
            </div>

            {/* Employee Checkboxes List */}
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 border border-slate-100 p-2 rounded-2xl bg-slate-50/50">
              {allEmployees
                .filter(e => {
                  if (!empSearch.trim()) return true;
                  const q = empSearch.toLowerCase();
                  return (e.name || '').toLowerCase().includes(q) || (e.email || '').toLowerCase().includes(q) || (e.department || '').toLowerCase().includes(q);
                })
                .map((emp) => {
                  const isChecked = selectedEmpIds.includes(emp._id);
                  return (
                    <div
                      key={emp._id}
                      onClick={() => handleToggleEmpAssignment(emp._id)}
                      className={`flex items-center justify-between p-3 rounded-2xl border cursor-pointer transition-all ${isChecked ? 'bg-indigo-50/70 border-indigo-200 text-indigo-900' : 'bg-white border-slate-200 hover:bg-slate-100/60'
                        }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${isChecked ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 bg-white'
                          }`}>
                          {isChecked && <Check size={12} strokeWidth={3} />}
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900">{emp.name || emp.fullName}</p>
                          <p className="text-[11px] font-medium text-slate-500">
                            {emp.email} • <span className="font-bold text-indigo-600">{emp.department || emp.role || 'Staff'}</span>
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>

            <div className="pt-3 flex justify-end gap-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowAssignModal(false)}
                className="px-4 py-2.5 bg-slate-100 text-slate-600 rounded-2xl font-bold text-xs hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveAssignment}
                className="px-5 py-2.5 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 shadow-lg shadow-indigo-100"
              >
                Save Assigned Staff
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- RESPONSIBILITY CREATE/EDIT MODAL --- */}
      {showRespModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl p-6 w-full max-w-md shadow-2xl border border-slate-100 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <h3 className="font-bold text-lg text-slate-900">{editingResp ? 'Edit Responsibility' : 'Add Responsibility'}</h3>
              <button onClick={() => setShowRespModal(false)} className="text-slate-400 hover:text-slate-700 text-xl font-bold">×</button>
            </div>

            <form onSubmit={handleSaveResp} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Responsibility Code (Uppercase) *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. STORE_APPROVER"
                  value={respForm.code}
                  onChange={(e) => setRespForm({ ...respForm, code: e.target.value.toUpperCase() })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Responsibility Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Store Dispatch Approver"
                  value={respForm.name}
                  onChange={(e) => setRespForm({ ...respForm, name: e.target.value })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Module *</label>
                <select
                  value={respForm.module}
                  onChange={(e) => setRespForm({ ...respForm, module: e.target.value })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                >
                  <option value="Material">Material</option>
                  <option value="Finance">Finance</option>
                  <option value="Leave">Leave</option>
                  <option value="Expenses">Expenses</option>
                  <option value="Purchase">Purchase</option>
                  <option value="Sales">Sales</option>
                  <option value="Attendance">Attendance</option>
                  <option value="HRMS">HRMS</option>
                  <option value="General">General</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Description</label>
                <textarea
                  rows="3"
                  placeholder="Describe operational duty or approval authority..."
                  value={respForm.description}
                  onChange={(e) => setRespForm({ ...respForm, description: e.target.value })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="pt-3 flex justify-end gap-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowRespModal(false)}
                  className="px-4 py-2.5 bg-slate-100 text-slate-600 rounded-2xl font-bold text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 shadow-lg shadow-indigo-100"
                >
                  Save Responsibility
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- CREATE ADMIN MODAL --- */}
      {showAdminModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl p-6 w-full max-w-lg shadow-2xl border border-slate-100 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Shield size={20} className="text-indigo-600" />
                <h3 className="font-bold text-lg text-slate-900">Create Dedicated Admin Credentials</h3>
              </div>
              <button onClick={() => setShowAdminModal(false)} className="text-slate-400 hover:text-slate-700 text-xl font-bold">×</button>
            </div>

            <form onSubmit={handleCreateAdmin} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Portal System Admin Role *</label>
                <select
                  value={adminForm.role}
                  onChange={handleRoleSelectChange}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                >
                  <option value="hr_admin">👥 HR Admin (HR & Staff Management)</option>
                  <option value="store_admin">📦 Store Admin (Materials & Dispatch)</option>
                  <option value="account_admin">💰 Account Admin (Finance & Customer Visits)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Ramesh Sharma"
                  value={adminForm.name}
                  onChange={(e) => setAdminForm({ ...adminForm, name: e.target.value })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Email Address *</label>
                  <input
                    type="email"
                    required
                    placeholder="hr.admin@company.com"
                    value={adminForm.email}
                    onChange={(e) => setAdminForm({ ...adminForm, email: e.target.value })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Contact Mobile *</label>
                  <input
                    type="text"
                    required
                    placeholder="9876543210"
                    value={adminForm.mobile}
                    onChange={(e) => setAdminForm({ ...adminForm, mobile: e.target.value })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Password *</label>
                  <input
                    type="password"
                    required
                    placeholder="Admin@123"
                    value={adminForm.password}
                    onChange={(e) => setAdminForm({ ...adminForm, password: e.target.value })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Employee ID Code (Optional)</label>
                  <input
                    type="text"
                    placeholder="Auto or e.g. HR002"
                    value={adminForm.employeeIdCode}
                    onChange={(e) => setAdminForm({ ...adminForm, employeeIdCode: e.target.value.toUpperCase() })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="pt-3 flex justify-end gap-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAdminModal(false)}
                  className="px-4 py-2.5 bg-slate-100 text-slate-600 rounded-2xl font-bold text-xs hover:bg-slate-200 transition-all"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-100"
                >
                  Create Admin Credential
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- LEVEL MODAL --- */}
      {showLevelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl p-6 w-full max-w-md shadow-2xl border border-slate-100 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <h3 className="font-bold text-lg text-slate-900">{editingLevel ? 'Edit Level' : 'Add Level'}</h3>
              <button onClick={() => setShowLevelModal(false)} className="text-slate-400 hover:text-slate-700 text-xl font-bold">×</button>
            </div>
            <form onSubmit={handleSaveLevel} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Level Name *</label>
                <input
                  type="text"
                  required
                  value={levelForm.name}
                  onChange={(e) => setLevelForm({ ...levelForm, name: e.target.value })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Level Number *</label>
                  <input
                    type="number"
                    required
                    value={levelForm.levelNumber}
                    onChange={(e) => setLevelForm({ ...levelForm, levelNumber: Number(e.target.value) })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Category</label>
                  <select
                    value={levelForm.category}
                    onChange={(e) => setLevelForm({ ...levelForm, category: e.target.value })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="DIRECTOR">DIRECTOR</option>
                    <option value="MANAGEMENT">MANAGEMENT</option>
                    <option value="LEADERSHIP">LEADERSHIP</option>
                    <option value="STAFF">STAFF</option>
                    <option value="TRAINEE">TRAINEE</option>
                  </select>
                </div>
              </div>
              <div className="pt-3 flex justify-end gap-3 border-t border-slate-100">
                <button type="button" onClick={() => setShowLevelModal(false)} className="px-4 py-2.5 bg-slate-100 text-slate-600 rounded-2xl font-bold text-xs">Cancel</button>
                <button type="submit" className="px-5 py-2.5 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 shadow-lg shadow-indigo-100">Save Level</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- GRADE MODAL --- */}
      {showGradeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl p-6 w-full max-w-md shadow-2xl border border-slate-100 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <h3 className="font-bold text-lg text-slate-900">{editingGrade ? 'Edit Grade' : 'Add Grade'}</h3>
              <button onClick={() => setShowGradeModal(false)} className="text-slate-400 hover:text-slate-700 text-xl font-bold">×</button>
            </div>
            <form onSubmit={handleSaveGrade} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Grade Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Grade A"
                  value={gradeForm.name}
                  onChange={(e) => setGradeForm({ ...gradeForm, name: e.target.value })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Code *</label>
                  <input
                    type="text"
                    required
                    placeholder="a"
                    value={gradeForm.code}
                    onChange={(e) => setGradeForm({ ...gradeForm, code: e.target.value.toLowerCase() })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Order *</label>
                  <input
                    type="number"
                    required
                    value={gradeForm.order}
                    onChange={(e) => setGradeForm({ ...gradeForm, order: Number(e.target.value) })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
              <div className="pt-3 flex justify-end gap-3 border-t border-slate-100">
                <button type="button" onClick={() => setShowGradeModal(false)} className="px-4 py-2.5 bg-slate-100 text-slate-600 rounded-2xl font-bold text-xs">Cancel</button>
                <button type="submit" className="px-5 py-2.5 bg-indigo-600 text-white rounded-2xl font-bold text-xs hover:bg-indigo-700 shadow-lg shadow-indigo-100">Save Grade</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminConsole;
