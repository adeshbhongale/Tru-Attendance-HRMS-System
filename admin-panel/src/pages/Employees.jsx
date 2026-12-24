import { AnimatePresence, motion } from 'framer-motion';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AlertCircle,
  Calendar,
  Camera,
  ChevronDown,
  ChevronLeft, ChevronRight,
  Copy,
  Download,
  Edit2,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  HeartPulse,
  Landmark,
  Layers,
  Loader2,
  Lock,
  Phone,
  Save,
  Search,
  Share2,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import api, { IMAGE_BASE_URL } from '../api/axios';
import CalendarPicker from '../components/CalendarPicker';

const Employees = () => {
  const navigate = useNavigate();
  const { user } = useSelector((state) => state.auth || {});

  const getFullImageUrl = (path) => {
    if (!path) return null;
    if (path.startsWith('http')) return path;
    return `${IMAGE_BASE_URL}/${path.replace(/\\/g, '/')}`;
  };

  const getMissingRequirementsList = () => {
    const list = [];
    if (!setupStatus.office) list.push('Office Locations');
    if (!setupStatus.departments) list.push('Departments');
    if (!setupStatus.designations) list.push('Designations');
    if (!setupStatus.shifts) list.push('Shifts');
    if (!setupStatus.leaveTypes) list.push('Leave Types');
    return list;
  };

  const formatTime12h = (timeStr) => {
    if (!timeStr || timeStr === 'NA') return 'NA';
    try {
      const [hours, minutes] = timeStr.split(':');
      const h = parseInt(hours);
      const ampm = h >= 12 ? 'PM' : 'AM';
      const h12 = h % 12 || 12;
      return `${h12}:${minutes} ${ampm}`;
    } catch (e) {
      return timeStr;
    }
  };
  const [employees, setEmployees] = useState([]);
  const [shifts, setShifts] = useState([]);
  const [locations, setLocations] = useState([]);
  const [holidayPolicies, setHolidayPolicies] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [designations, setDesignations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [successData, setSuccessData] = useState(null);
  const [editingEmployee, setEditingEmployee] = useState(null);
  const [saving, setSaving] = useState(false);
  const [updatingEmploymentStatusIds, setUpdatingEmploymentStatusIds] = useState({});
  const [updatingPayrollIds, setUpdatingPayrollIds] = useState({});
  const [confirmData, setConfirmData] = useState({ show: false, type: '', action: null, message: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [resetPasswordEnabled, setResetPasswordEnabled] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [showFormatModal, setShowFormatModal] = useState(false);
  const [setupStatus, setSetupStatus] = useState({
    office: true,
    departments: true,
    designations: true,
    shifts: true,
    leaveTypes: true
  });
  const fileInputRef = useRef(null);
  const modalFormRef = useRef(null);

  const [downloadLinks, setDownloadLinks] = useState({
    androidApkUrl: '',
    iosAppUrl: ''
  });

  // Advanced Filters State
  const [filters, setFilters] = useState({
    status: 'all',
    department: 'all',
    shift: 'all'
  });
  const [activeFilterDropdown, setActiveFilterDropdown] = useState(null);
  const [activeModalDropdown, setActiveModalDropdown] = useState(null);

  // Pagination State
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  const formatDateString = (date) => {
    const d = new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const [selectedDate, setSelectedDate] = useState(formatDateString(new Date()));

  // Reset to page 1 whenever search, filters, or selected date changes
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, filters, selectedDate]);

  const filteredEmployees = employees.filter(emp => {
    const searchLower = (searchTerm || '').toLowerCase().trim();
    const matchesSearch = !searchLower ||
      (emp.name || '').toLowerCase().includes(searchLower) ||
      (emp.fullName || '').toLowerCase().includes(searchLower) ||
      (emp.email || '').toLowerCase().includes(searchLower) ||
      (emp.mobile || '').includes(searchLower) ||
      (emp.roleCode && emp.roleCode.toLowerCase().includes(searchLower)) ||
      (emp.employeeIdCode && emp.employeeIdCode.toLowerCase().includes(searchLower)) ||
      (emp._id && emp._id.toLowerCase().includes(searchLower)) ||
      (emp.department && emp.department.toLowerCase().includes(searchLower)) ||
      (emp.designation && emp.designation.toLowerCase().includes(searchLower));

    const matchesStatus = filters.status === 'all' ||
      (filters.status === 'online' ? emp.isOnline : !emp.isOnline);

    const matchesDept = filters.department === 'all' ||
      (emp.department && emp.department.toLowerCase() === filters.department.toLowerCase());

    const matchesShift = filters.shift === 'all' ||
      (emp.shift?._id === filters.shift || emp.shift === filters.shift);

    const empJoinDate = emp.joiningDate ? new Date(emp.joiningDate).toISOString().split('T')[0] : (emp.createdAt ? new Date(emp.createdAt).toISOString().split('T')[0] : '');
    const matchesDate = !selectedDate || !empJoinDate || empJoinDate <= selectedDate;

    return matchesSearch && matchesStatus && matchesDept && matchesShift && matchesDate;
  });

  const totalPages = Math.ceil(filteredEmployees.length / itemsPerPage);

  const handleCopy = (text) => {
    navigator.clipboard.writeText(text);
    toast.success('ID copied to clipboard!', {
      icon: '📋',
      style: {
        borderRadius: '12px',
        background: '#333',
        color: '#fff',
        fontSize: '12px',
        fontWeight: 'bold'
      },
    });
  };
  const [showCalendar, setShowCalendar] = useState(false);
  const calendarRef = useRef(null);
  const filterRef = useRef(null);

  const [modalTab, setModalTab] = useState('basic');
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [newDocData, setNewDocData] = useState({ docType: 'Aadhar Card', docName: '' });

  const [levels, setLevels] = useState([]);
  const [grades, setGrades] = useState([]);

  const EMPTY_BANK_ACCOUNT = {
    accountHolderName: '',
    bankName: '',
    accountNumber: '',
    ifscCode: '',
    branchName: '',
  };

  const SALARY_SLABS = [
    {
      value: '7-10',
      label: '7 to 10',
      subtitle: 'TL / Manager',
      description: 'Team Leads, Managers, and senior leadership roles',
    },
    {
      value: '11-13',
      label: '11 to 13',
      subtitle: 'Permanent / Junior / Senior',
      description: 'Confirmed permanent staff, junior and senior executives',
    },
    {
      value: '14-16',
      label: '14 to 16',
      subtitle: 'Trainee / Probation / Notice Period',
      description: 'Trainees, employees on probation, or serving notice period',
    },
  ];

  const suggestSalarySlab = (empStatus, designation) => {
    const desig = String(designation || '').toLowerCase();
    const status = String(empStatus || '').toLowerCase();
    if (status === 'training' || status === 'probation' || desig.includes('trainee') || desig.includes('intern')) {
      return '14-16';
    }
    if (/\b(tl|team lead|manager|mgr|head|lead|vp|director)\b/i.test(desig)) {
      return '7-10';
    }
    if (status === 'permanent') {
      return '11-13';
    }
    return '14-16';
  };

  const [formData, setFormData] = useState({
    employeeIdCode: '',
    name: '',
    email: '',
    mobile: '',
    password: '',
    department: '',
    designation: '',
    shift: '',
    workingPlace: '',
    holidayPolicyId: '',
    gender: '',
    role: '',
    status: '',
    employmentStatus: 'Training',
    salarySlab: '14-16',
    bankDetails: {
      personal: { ...EMPTY_BANK_ACCOUNT },
      salary: { ...EMPTY_BANK_ACCOUNT },
    },
    uan: '',
    esicNo: '',
    panNo: '',
    joiningDate: new Date().toISOString().split('T')[0],
    roleLevel: '',
    roleGrade: '',
    levelRef: '',
    gradeRef: '',
    reportsTo: '',
    dataScope: 'SELF',
    address: '',
    dob: '',
    bloodGroup: '',
    referenceName1: '',
    referenceNumber1: '',
    referenceName2: '',
    referenceNumber2: '',
    documents: [],
  });

  const [roleConfig, setRoleConfig] = useState({ orgCode: 'TC', roleLevels: [], roleGrades: [] });
  const [assignedSubordinates, setAssignedSubordinates] = useState([]);
  const [managerSearchQuery, setManagerSearchQuery] = useState('');
  const [subordinateSearchQuery, setSubordinateSearchQuery] = useState('');
  const [workingPlaceSearchQuery, setWorkingPlaceSearchQuery] = useState('');
  const [departmentSearchQuery, setDepartmentSearchQuery] = useState('');
  const [designationSearchQuery, setDesignationSearchQuery] = useState('');

  const systemAccessRoles = levels.length > 0
    ? levels
      .filter(l => (l.name || '').toLowerCase() !== 'super admin')
      .sort((a, b) => Number(a.levelNumber) - Number(b.levelNumber))
      .map(l => ({
        id: l._id,
        level: Number(l.levelNumber),
        name: l.name,
        category: l.category || 'STAFF',
        label: `Level ${l.levelNumber} • ${l.name}${l.category ? ` (${l.category})` : ''}`,
        role: l.category === 'LEADERSHIP' ? 'lead' : (l.category === 'DIRECTOR' ? 'admin' : (l.category === 'MANAGEMENT' ? (Number(l.levelNumber) <= 3 ? 'admin' : 'manager') : 'employee'))
      }))
    : [];

  const systemGrades = grades.length > 0
    ? grades
      .slice()
      .sort((a, b) => Number(a.order ?? a.gradeOrder ?? 1) - Number(b.order ?? b.gradeOrder ?? 1))
      .map(g => ({
        id: g._id,
        code: (g.code || 'a').toLowerCase(),
        name: g.name || `Grade ${(g.code || 'a').toUpperCase()}`,
        order: g.order ?? g.gradeOrder ?? 1
      }))
    : [
      { id: '1', code: 'a', name: 'Grade A', order: 1 },
      { id: '2', code: 'b', name: 'Grade B', order: 2 },
      { id: '3', code: 'c', name: 'Grade C', order: 3 },
      { id: '4', code: 'd', name: 'Grade D', order: 4 }
    ];

  const generateAutoRoleCode = (deptName, levelNum, gradeVal) => {
    if (!levelNum) return '';
    const orgPrefix = roleConfig.orgCode || 'TC';
    const deptObj = departments.find(d => d.name === deptName);
    let deptPrefix = deptObj?.prefix || deptObj?.code;
    if (!deptPrefix && deptName) {
      const cleanDept = deptName.toLowerCase();
      if (cleanDept.includes('store') || cleanDept.includes('dispatch')) deptPrefix = 'ST';
      else if (cleanDept.includes('soft') || cleanDept.includes('system') || cleanDept.includes('it')) deptPrefix = 'SF';
      else if (cleanDept.includes('account') || cleanDept.includes('purchase')) deptPrefix = 'AP';
      else if (cleanDept.includes('electronic') || cleanDept.includes('hardware')) deptPrefix = 'EL';
      else if (cleanDept.includes('project') || cleanDept.includes('engineer')) deptPrefix = 'PE';
      else if (cleanDept.includes('hr') || cleanDept.includes('admin') || cleanDept.includes('human')) deptPrefix = 'HR';
      else if (cleanDept.includes('quality') || cleanDept.includes('qc') || cleanDept.includes('prod')) deptPrefix = 'PQ';
      else if (cleanDept.includes('customer') || cleanDept.includes('service') || cleanDept.includes('support')) deptPrefix = 'CS';
      else {
        deptPrefix = deptName.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
      }
    }
    if (!deptPrefix) deptPrefix = 'GN';
    const grade = (gradeVal || formData.roleGrade || 'A').toUpperCase();
    return `${orgPrefix}${deptPrefix}${levelNum}${grade}`;
  };

  const [showJoiningCalendar, setShowJoiningCalendar] = useState(false);
  const joiningCalendarRef = useRef(null);

  useEffect(() => {
    fetchData();
  }, []);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (calendarRef.current && !calendarRef.current.contains(event.target)) {
        setShowCalendar(false);
      }
      if (filterRef.current && !filterRef.current.contains(event.target)) {
        setActiveFilterDropdown(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleDocFileUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = async () => {
      const base64Str = reader.result;
      try {
        setUploadingDoc(true);
        const res = await api.post('/employees/upload-document', {
          file: base64Str,
          docType: newDocData.docType || 'Other',
          docName: newDocData.docName || file.name
        });
        if (res.data.success) {
          const addedDoc = {
            docName: newDocData.docName || file.name,
            docType: newDocData.docType || 'Other',
            fileUrl: res.data.url,
            uploadedOn: new Date()
          };
          setFormData(prev => ({
            ...prev,
            documents: [...(prev.documents || []), addedDoc]
          }));
          setNewDocData({ docType: 'Aadhar Card', docName: '' });
          toast.success('Document uploaded successfully');
        }
      } catch (err) {
        toast.error('Failed to upload document');
      } finally {
        setUploadingDoc(false);
      }
    };
  };

  const handleRemoveDoc = (index) => {
    setFormData(prev => ({
      ...prev,
      documents: (prev.documents || []).filter((_, i) => i !== index)
    }));
  };

  const fetchLevelsAndGrades = async () => {
    if (levels.length > 0 && grades.length > 0) return;
    try {
      const [levelRes, gradeRes] = await Promise.all([
        api.get('/admin/console/levels').catch(() => null),
        api.get('/admin/console/grades').catch(() => null),
      ]);
      if (levelRes?.data?.data) setLevels(levelRes.data.data);
      if (gradeRes?.data?.data) setGrades(gradeRes.data.data);
    } catch (_) { }
  };

  const fetchData = async () => {
    try {
      setLoading(true);
      const [empRes, shiftRes, locRes, deptRes, desigRes, leaveTypeRes, officeRes, roleConfigRes, holidayPolRes] = await Promise.all([
        api.get('/employees'),
        api.get('/shifts'),
        api.get('/settings/locations'),
        api.get('/departments'),
        api.get('/designations'),
        api.get('/leave-types'),
        api.get('/settings/office').catch(() => null),
        api.get('/settings/role-config').catch(() => null),
        api.get('/holidays/policies').catch(() => null),
      ]);
      setEmployees(empRes.data.data);
      setShifts(shiftRes.data.data.filter(s => s.status !== 'inactive'));
      setLocations(locRes.data.data);
      setHolidayPolicies(holidayPolRes?.data?.data || []);
      setDepartments(deptRes.data.data);
      setDesignations(desigRes.data.data);

      if (officeRes && officeRes.data && officeRes.data.data) {
        setDownloadLinks({
          androidApkUrl: officeRes.data.data.androidApkUrl || '',
          iosAppUrl: officeRes.data.data.iosAppUrl || ''
        });
      }

      setSetupStatus({
        office: locRes.data.data.length > 0,
        departments: deptRes.data.data.length > 0,
        designations: desigRes.data.data.length > 0,
        shifts: shiftRes.data.data.length > 0,
        leaveTypes: leaveTypeRes.data.data.length > 0
      });

      if (roleConfigRes && roleConfigRes.data?.data) {
        setRoleConfig(roleConfigRes.data.data);
      }
    } catch (err) {
      toast.error('Failed to load staff data');
    } finally {
      setLoading(false);
    }
  };



  useEffect(() => {
    if (showModal) {
      fetchLevelsAndGrades();
    }
  }, [showModal]);

  const handleOpenModal = (emp = null) => {
    fetchLevelsAndGrades();
    if (!emp) {
      // Prerequisite checks for new employee
      const incomplete = Object.entries(setupStatus).filter(([_, v]) => !v);
      if (incomplete.length > 0) {
        const missing = incomplete.map(([k]) => k.charAt(0).toUpperCase() + k.slice(1)).join(', ');
        toast.error(`Incomplete Setup: Please configure ${missing} before adding staff.`, { duration: 5000 });
        navigate('/settings');
        return;
      }
    }

    setModalTab('basic');
    setShowPassword(false);
    setActiveModalDropdown(null);
    setShowJoiningCalendar(false);

    const safeFormatDate = (d, fallback = '') => {
      if (!d) return fallback;
      try {
        const parsed = new Date(d);
        if (isNaN(parsed.getTime())) return fallback;
        return parsed.toISOString().split('T')[0];
      } catch (e) {
        return fallback;
      }
    };

    if (emp) {
      setEditingEmployee(emp);
      setResetPasswordEnabled(false);
      const existingSubs = employees
        .filter(e => (e.reportsTo?._id || e.reportsTo) === emp._id)
        .map(e => e._id);
      setAssignedSubordinates(existingSubs);
      setFormData({
        name: emp.name || '',
        email: emp.email || '',
        mobile: emp.mobile || '',
        employeeIdCode: emp.employeeIdCode || '',
        password: '',
        department: emp.department || '',
        designation: emp.designation || '',
        shift: emp.shift?._id || emp.shift || '',
        workingPlace: emp.workingPlace?._id || emp.workingPlace || '',
        holidayPolicyId: emp.holidayPolicyId?._id || emp.holidayPolicyId || '',
        gender: emp.gender || 'Male',
        role: emp.role || 'employee',
        status: emp.status || 'active',
        employmentStatus: emp.employmentStatus || 'Training',
        salarySlab: emp.salarySlab || '',
        bankDetails: {
          personal: { ...EMPTY_BANK_ACCOUNT, ...(emp.bankDetails?.personal || {}) },
          salary: { ...EMPTY_BANK_ACCOUNT, ...(emp.bankDetails?.salary || {}) },
        },
        uan: emp.uan || '',
        esicNo: emp.esicNo || '',
        panNo: emp.panNo || '',
        profileImage: emp.profileImage || '',
        joiningDate: safeFormatDate(emp.joiningDate, safeFormatDate(emp.createdAt, new Date().toISOString().split('T')[0])),
        roleLevel: emp.roleLevel || '',
        roleGrade: emp.roleGrade || '',
        roleCode: emp.roleCode || (emp.department && emp.roleLevel ? generateAutoRoleCode(emp.department, emp.roleLevel, emp.roleGrade) : ''),
        levelRef: emp.levelRef?._id || emp.levelRef || '',
        gradeRef: emp.gradeRef?._id || emp.gradeRef || '',
        reportsTo: emp.reportsTo?._id || emp.reportsTo || '',
        dataScope: emp.dataScope || 'SELF',
        address: emp.address || '',
        dob: safeFormatDate(emp.dob, ''),
        bloodGroup: emp.bloodGroup || '',
        referenceName1: emp.referenceName1 || '',
        referenceNumber1: emp.referenceNumber1 || '',
        referenceName2: emp.referenceName2 || '',
        referenceNumber2: emp.referenceNumber2 || '',
        documents: Array.isArray(emp.documents) ? emp.documents : [],
      });
    } else {
      setEditingEmployee(null);
      setAssignedSubordinates([]);
      setFormData({
        name: '',
        email: '',
        mobile: '',
        employeeIdCode: '',
        password: '',
        department: '',
        designation: '',
        shift: shifts[0]?._id || '',
        workingPlace: locations[0]?._id || '',
        holidayPolicyId: '',
        gender: 'Male',
        role: 'employee',
        status: 'active',
        employmentStatus: 'Training',
        salarySlab: '14-16',
        bankDetails: {
          personal: { ...EMPTY_BANK_ACCOUNT },
          salary: { ...EMPTY_BANK_ACCOUNT },
        },
        uan: '',
        esicNo: '',
        panNo: '',
        profileImage: '',
        joiningDate: new Date().toISOString().split('T')[0],
        roleLevel: '',
        roleGrade: '',
        roleCode: '',
        levelRef: levels[0]?._id || '',
        gradeRef: grades[0]?._id || '',
        reportsTo: '',
        dataScope: 'SELF',
        address: '',
        dob: '',
        bloodGroup: '',
        referenceName1: '',
        referenceNumber1: '',
        referenceName2: '',
        referenceNumber2: '',
        documents: [],
      });
    }
    setShowModal(true);
    setTimeout(() => {
      if (modalFormRef.current) {
        modalFormRef.current.scrollTop = 0;
      }
    }, 50);
  };

  const handleMobileChange = (e) => {
    const val = e.target.value.replace(/\D/g, '').slice(0, 10);
    setFormData({ ...formData, mobile: val });
  };

  const handleExport = async () => {
    try {
      setIsExporting(true);
      const response = await api.get('/employees/export', { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'Employees_Credentials_List.xlsx');
      document.body.appendChild(link);
      link.click();
      link.remove();
      toast.success('Employee list exported');
    } catch (err) {
      toast.error('Failed to export employee data');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportPDF = () => {
    try {
      setIsExporting(true);
      const doc = new jsPDF('l', 'mm', 'a4');

      // Header Section
      doc.setFontSize(22);
      doc.setTextColor(30, 41, 59); // slate-800
      doc.text('Employee List', 14, 22);

      doc.setFontSize(10);
      doc.setTextColor(100, 116, 139); // slate-500
      doc.text(`Generated on: ${new Date().toLocaleString()}`, 14, 30);

      const tableData = filteredEmployees.map(emp => [
        emp._id.slice(-8),
        emp.name,
        emp.email,
        emp.mobile,
        emp.department || 'N/A',
        emp.designation || 'N/A',
        emp.shift?.name || 'General Shift',
        new Date(emp.joiningDate || emp.createdAt).toLocaleDateString()
      ]);

      autoTable(doc, {
        startY: 38,
        head: [['Emp ID', 'Name', 'Email', 'Mobile', 'Department', 'Designation', 'Shift', 'Joined']],
        body: tableData,
        theme: 'striped',
        headStyles: {
          fillColor: [79, 70, 229], // indigo-600
          fontSize: 9,
          fontStyle: 'bold',
          halign: 'center'
        },
        bodyStyles: {
          fontSize: 8,
          textColor: [51, 65, 85], // slate-700
          halign: 'center'
        },
        columnStyles: {
          0: { cellWidth: 35, fontStyle: 'bold' },
          1: { cellWidth: 35 },
          2: { cellWidth: 45 },
          3: { cellWidth: 30 }
        },
        margin: { top: 40 },
        didDrawPage: (data) => {
          doc.setFontSize(8);
          doc.text(`Page ${data.pageNumber}`, doc.internal.pageSize.width - 20, doc.internal.pageSize.height - 10);
        }
      });

      doc.save('Employee_Directory_Report.pdf');
      toast.success('PDF report generated');
    } catch (err) {
      console.error('PDF Export Error:', err);
      toast.error('Failed to export PDF');
    } finally {
      setIsExporting(false);
    }
  };



  const handleBulkUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const bulkFormData = new FormData();
    bulkFormData.append('file', file);

    try {
      setIsUploading(true);
      const res = await api.post('/employees/bulk-upload', bulkFormData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      toast.success(res.data.message || 'Staff members uploaded successfully');
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Bulk upload failed');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const requestActionConfirm = (type, action, message) => {
    setConfirmData({ show: true, type, action, message });
  };

  const executeConfirmedAction = async () => {
    const { action } = confirmData;
    setConfirmData({ ...confirmData, show: false });
    if (action) await action();
  };

  const handleSaveSubmit = async (e) => {
    e.preventDefault();

    // Required field validation for "Basic & Work Info" tab
    // (Except profile photo, password, and direct subordinates)
    if (!formData.joiningDate) {
      setModalTab('basic');
      return toast.error('Joining Date is required');
    }
    if (!formData.name || !formData.name.trim()) {
      setModalTab('basic');
      return toast.error('Full Name is required');
    }
    if (!formData.email || !formData.email.trim()) {
      setModalTab('basic');
      return toast.error('Email Address is required');
    }
    const emailRegex = /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/;
    if (!emailRegex.test(formData.email.trim())) {
      setModalTab('basic');
      return toast.error('Please enter a valid email address');
    }
    if (!formData.mobile || !formData.mobile.trim()) {
      setModalTab('basic');
      return toast.error('Mobile number is required');
    }
    if (formData.mobile.trim().length !== 10) {
      setModalTab('basic');
      return toast.error('Mobile number must be exactly 10 digits');
    }
    if (!formData.gender) {
      setModalTab('basic');
      return toast.error('Gender is required');
    }
    if (!formData.workingPlace) {
      setModalTab('basic');
      return toast.error('Present Working Place is required');
    }
    if (!formData.department || !formData.department.trim()) {
      setModalTab('basic');
      return toast.error('Department is required');
    }
    if (!formData.designation || !formData.designation.trim()) {
      setModalTab('basic');
      return toast.error('Designation is required');
    }
    if (!formData.shift) {
      setModalTab('basic');
      return toast.error('Work Shift is required');
    }
    if (systemAccessRoles.length > 0 && !formData.roleLevel) {
      setModalTab('basic');
      return toast.error('Company Level & Role Master is required');
    }
    if (systemGrades.length > 0 && !formData.roleGrade) {
      setModalTab('basic');
      return toast.error('Role Grade is required');
    }
    const availableManagers = employees.filter(e => !editingEmployee || e._id !== editingEmployee._id);
    if (availableManagers.length > 0 && !formData.reportsTo) {
      setModalTab('basic');
      return toast.error('Reporting Manager is required');
    }

    const effectivePassword = (!editingEmployee && (!formData.password || !formData.password.trim()))
      ? 'password123'
      : (formData.password ? formData.password.trim() : '');

    // Client-side duplicate mobile check
    const duplicateMobile = employees.find(emp =>
      emp.mobile === formData.mobile &&
      (!editingEmployee || emp._id !== editingEmployee._id)
    );
    if (duplicateMobile) {
      return toast.error(`Mobile number ${formData.mobile} is already assigned to ${duplicateMobile.name}. Please use a unique mobile number.`);
    }

    const cleanUan = String(formData.uan || '').trim();
    if (cleanUan && !/^\d{12}$/.test(cleanUan)) {
      setModalTab('bank_slab');
      return toast.error('EPF UAN must be exactly 12 numeric digits');
    }

    try {
      setSaving(true);
      const data = new FormData();
      Object.keys(formData).forEach(key => {
        if (key === 'profileImage' && typeof formData[key] === 'string') return;
        // When editing, do not add password here; handled explicitly below
        if (editingEmployee && key === 'password') return;
        if (key === 'documents') {
          data.append('documents', JSON.stringify(formData.documents || []));
          return;
        }
        if (key === 'bankDetails') {
          data.append('bankDetails', JSON.stringify(formData.bankDetails || {}));
          return;
        }
        if (formData[key] !== undefined && formData[key] !== null) {
          data.append(key, formData[key]);
        }
      });

      if (editingEmployee) {
        if (resetPasswordEnabled) {
          const passToSet = formData.password?.trim() || 'password123';
          data.set('password', passToSet);
        }
      } else {
        data.set('password', effectivePassword);
      }

      let targetId = editingEmployee ? editingEmployee._id : null;
      if (editingEmployee) {
        await api.put(`/employees/${editingEmployee._id}`, data, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
        toast.success('Staff details updated');
      } else {
        const res = await api.post('/employees', data, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
        const createdEmp = res.data.data;
        targetId = createdEmp?._id;
        setSuccessData({
          ...createdEmp,
          password: effectivePassword
        });
        setShowSuccessModal(true);
        toast.success('New staff member added');
      }

      if (targetId) {
        const currentSubsInDB = employees.filter(e => (e.reportsTo?._id || e.reportsTo) === targetId).map(e => e._id);
        const toAdd = assignedSubordinates.filter(id => !currentSubsInDB.includes(id));
        const toRemove = currentSubsInDB.filter(id => !assignedSubordinates.includes(id));

        await Promise.all([
          ...toAdd.map(subId => api.put(`/employees/${subId}`, { reportsTo: targetId })),
          ...toRemove.map(subId => api.put(`/employees/${subId}`, { reportsTo: null }))
        ]);
      }

      setShowModal(false);
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
    } finally {
      setSaving(false);
    }
  };

  const handleInlineEmploymentStatusChange = async (emp, nextStatus) => {
    const prevStatus = emp.employmentStatus || 'Training';
    if (nextStatus === prevStatus) return;

    setEmployees(prev =>
      prev.map(item =>
        item._id === emp._id ? { ...item, employmentStatus: nextStatus } : item
      )
    );
    setUpdatingEmploymentStatusIds(prev => ({ ...prev, [emp._id]: true }));

    try {
      await api.put(`/employees/${emp._id}`, { employmentStatus: nextStatus });
      toast.success(`${emp.name}'s employment status updated to ${nextStatus}`);
    } catch (err) {
      setEmployees(prev =>
        prev.map(item =>
          item._id === emp._id ? { ...item, employmentStatus: prevStatus } : item
        )
      );
      toast.error(err.response?.data?.message || 'Failed to update employment status');
    } finally {
      setUpdatingEmploymentStatusIds(prev => {
        const next = { ...prev };
        delete next[emp._id];
        return next;
      });
    }
  };

  const handleTogglePayrollEnabled = async (emp) => {
    const prevVal = emp.payrollEnabled !== false;
    const nextVal = !prevVal;

    setEmployees(prev =>
      prev.map(item =>
        item._id === emp._id ? { ...item, payrollEnabled: nextVal } : item
      )
    );
    setUpdatingPayrollIds(prev => ({ ...prev, [emp._id]: true }));

    try {
      await api.put(`/employees/${emp._id}`, { payrollEnabled: nextVal });
      toast.success(`Payroll calculation turned ${nextVal ? 'ON' : 'OFF'} for ${emp.name}`);
    } catch (err) {
      setEmployees(prev =>
        prev.map(item =>
          item._id === emp._id ? { ...item, payrollEnabled: prevVal } : item
        )
      );
      toast.error(err.response?.data?.message || 'Failed to update payroll setting');
    } finally {
      setUpdatingPayrollIds(prev => {
        const next = { ...prev };
        delete next[emp._id];
        return next;
      });
    }
  };

  const handleDeleteConfirm = async (id) => {
    try {
      await api.delete(`/employees/${id}`);
      toast.success('Employee permanently removed from database');
      setEmployees(prev => prev.filter(emp => emp._id !== id));
      fetchData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete employee');
    }
  };

  const stats = {
    total: filteredEmployees.length,
    active: filteredEmployees.filter(e => e.isOnline).length
  };

  const distinctDepartments = [...new Set(employees.map(e => e.department).filter(Boolean))];

  if (loading) {
    return (
      <div className="flex justify-center items-center h-96">
        <Loader2 className="animate-spin text-indigo-600" size={40} />
      </div>
    );
  }

  return (
    <div className="space-y-6 md:space-y-8 animate-fade-up max-w-7xl mx-auto p-4 md:p-8">
      {/* Mandatory Setup Banner */}
      {Object.values(setupStatus).some(v => !v) && (
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-8 p-6 bg-amber-50 border-2 border-amber-100 rounded-[2.5rem] flex flex-col md:flex-row items-center justify-between gap-6 shadow-sm"
        >
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-amber-100 text-amber-600 rounded-2xl flex items-center justify-center">
              <AlertCircle size={24} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-amber-900">Mandatory Setup Required</h3>
              <p className="text-amber-700/70 text-[11px] font-medium mt-0.5">
                The following modules must be configured before adding staff: <span className="font-bold text-amber-800">{getMissingRequirementsList().join(', ')}</span>
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              const pathMap = {
                office: '/working-places',
                departments: '/departments',
                designations: '/designations',
                shifts: '/shift-setup',
                leaveTypes: '/leave-types'
              };
              const missingEntry = Object.entries(setupStatus).find(([k, v]) => !v);
              if (missingEntry) {
                navigate(pathMap[missingEntry[0]]);
              }
            }}
            className="px-6 py-3 bg-amber-600 text-white rounded-2xl font-bold text-xs hover:bg-amber-700 transition-all shadow-lg shadow-amber-200 flex items-center gap-2"
          >
            Complete Remaining Setup
            <ChevronRight size={14} />
          </button>
        </motion.div>
      )}

      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6">
        <div>
          <h2 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight m-0">Staff Directory</h2>
          <p className="text-slate-600 font-bold text-[13px] mt-2">Manage staff profiles, shifts, and access credentials</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">

          <button
            onClick={() => setShowFormatModal(true)}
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
            onChange={handleBulkUpload}
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
            className="flex items-center justify-center gap-2 bg-white text-slate-600 border border-slate-200 px-4 py-3 rounded-2xl font-bold text-sm hover:bg-slate-50 transition-all active:scale-95 shadow-sm disabled:opacity-50"
          >
            {isUploading ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
            Upload Excel
          </button>
          <div className="relative group/export">
            <button
              className="flex items-center gap-2 bg-white text-slate-700 border border-slate-200 px-5 py-3 rounded-2xl font-bold text-xs shadow-sm hover:bg-slate-50 transition-all active:scale-95 disabled:opacity-50"
              disabled={isExporting}
            >
              {isExporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              Export Data
              <ChevronDown size={14} className="text-slate-400 group-hover/export:rotate-180 transition-transform" />
            </button>
            <div className="absolute top-full right-0 mt-2 w-48 bg-white border border-slate-100 rounded-2xl shadow-2xl z-[150] p-2 opacity-0 invisible group-hover/export:opacity-100 group-hover/export:visible transition-all">
              <button onClick={handleExport} className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-emerald-50 text-slate-700 hover:text-emerald-600 transition-all text-xs font-bold">
                <div className="p-2 bg-emerald-100 rounded-lg text-emerald-600"><Download size={14} /></div>
                Excel Export
              </button>
              <button onClick={handleExportPDF} className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-rose-50 text-slate-700 hover:text-rose-600 transition-all text-xs font-bold">
                <div className="p-2 bg-rose-100 rounded-lg text-rose-600"><FileText size={14} /></div>
                PDF Export
              </button>
            </div>
          </div>
          <button
            className="flex flex-1 md:flex-none items-center justify-center gap-2 bg-indigo-600 text-white px-6 py-3 rounded-2xl font-bold text-sm shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all active:scale-95"
            onClick={() => handleOpenModal()}
          >
            <UserPlus size={18} />
            Add Staff
          </button>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row items-center gap-6 bg-white p-4 rounded-3xl border border-slate-100 shadow-sm">
        <div className="flex items-center gap-4 flex-1 w-full sm:w-auto">
          <div className="flex-1 min-w-[140px] bg-slate-50 p-4 rounded-2xl border border-slate-100 flex flex-col items-center justify-center text-center">
            <div className="text-xl font-bold text-slate-900 tracking-tighter">{stats.total}</div>
            <div className="text-[9px] font-bold text-slate-400 tracking-widest mt-1">Total Staff</div>
          </div>
          <div className="flex-1 min-w-[140px] bg-indigo-50/50 p-4 rounded-2xl border border-indigo-100/50 flex flex-col items-center justify-center text-center">
            <div className="text-xl font-bold text-indigo-600 tracking-tighter">{stats.active}</div>
            <div className="text-[9px] font-bold text-indigo-400 tracking-widest mt-1">Online Sessions</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 w-full lg:w-auto">
          <div className="relative" ref={calendarRef}>
            <div
              className="flex items-center gap-3 bg-white border border-slate-200 px-5 py-3 rounded-2xl shadow-sm cursor-pointer hover:bg-slate-50 transition-all min-w-[160px]"
              onClick={() => setShowCalendar(!showCalendar)}
            >
              <Calendar size={14} className="text-indigo-600" />
              <span className="text-xs font-bold text-slate-700">{selectedDate}</span>
              <ChevronDown size={14} className="text-slate-400" />
            </div>
            <AnimatePresence>
              {showCalendar && (
                <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 10 }} exit={{ opacity: 0, y: 10 }} className="absolute top-full right-0 mt-2 z-[110] bg-white border border-slate-200 rounded-2xl shadow-2xl p-4">
                  <CalendarPicker selectedDate={selectedDate} onSelect={(date) => { setSelectedDate(date); setShowCalendar(false); }} onClose={() => setShowCalendar(false)} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="relative w-full sm:w-80">
            <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search employee details..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCurrentPage(1);
              }}
              className="bg-slate-50 border border-slate-100 pl-12 pr-4 py-3 rounded-2xl outline-none focus:border-indigo-300 focus:ring-4 focus:ring-indigo-50 transition-all w-full text-xs font-bold text-slate-800"
            />
          </div>
        </div>
      </div>

      <div className="glass-card overflow-hidden bg-white shadow-xl shadow-slate-200/40">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse border border-slate-200">
            <thead>
              <tr className="bg-slate-50/50">
                <th className="px-6 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Employee Details</th>
                <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Gender</th>
                <th className="px-6 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Dept. / Designation</th>
                <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Shifts</th>
                <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Contacts</th>
                <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Location</th>
                <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Joined</th>
                <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Employment Status / Payroll</th>
                <th className="px-4 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Status</th>
                <th className="px-2 py-4 text-[10px] font-extrabold text-indigo-600 tracking-widest text-center border border-slate-200">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {filteredEmployees.length === 0 ? (
                <tr>
                  <td colSpan="10" className="py-20 text-center">
                    <div className="flex flex-col items-center gap-2">
                      <div className="w-12 h-12 bg-slate-50 rounded-2xl flex items-center justify-center text-slate-300">
                        <Users size={24} />
                      </div>
                      <p className="text-slate-400 font-bold text-sm  tracking-widest">No staff members found</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredEmployees
                  .slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage)
                  .map((emp) => (
                    <tr key={emp._id} className="hover:bg-slate-50/50 transition-colors group">
                      <td className="px-6 py-4 border border-slate-200">
                        <div className="flex items-center gap-4">
                          <div
                            onClick={() => navigate(`/employee/${emp._id}`)}
                            className="w-11 h-11 rounded-[14px] bg-slate-100 flex items-center justify-center text-slate-400 overflow-hidden border border-slate-200 shadow-sm cursor-pointer hover:border-indigo-300 transition-all flex-shrink-0"
                          >
                            {emp.profileImage ? (
                              <img src={getFullImageUrl(emp.profileImage)} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <div className="w-full h-full bg-indigo-500 flex items-center justify-center text-white text-sm font-bold ">
                                {emp.name.charAt(0)}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-col">
                            <span
                              onClick={() => navigate(`/employee/${emp._id}`)}
                              className="text-sm font-bold text-slate-900 cursor-pointer hover:text-indigo-600 transition-colors leading-tight"
                            >
                              {emp.name}
                            </span>
                            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                              <div
                                className="flex items-center gap-1 cursor-pointer group/idcopy"
                                onClick={() => handleCopy(emp.roleCode || emp._id)}
                                title="Click to copy Grade System ID"
                              >
                                <span className="text-[11px] font-bold text-indigo-600 group-hover/idcopy:text-slate-700 transition-colors">
                                  {emp.roleCode ? emp.roleCode : `#${emp._id.slice(-8).toUpperCase()}`}
                                </span>
                                <Copy size={8} className="text-slate-300 group-hover/idcopy:text-indigo-400 transition-colors" />
                              </div>

                              {emp.levelRef && (
                                <span className="text-[9px] font-extrabold text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                                  L-{emp.levelRef.levelNumber || emp.roleLevel || '?'} {emp.levelRef.name || ''}
                                </span>
                              )}
                            </div>

                            {emp.reportsTo && (
                              <span className="text-[10px] text-slate-500 font-semibold mt-1">
                                ↳ Reports To: <strong className="text-slate-800">{emp.reportsTo.name || emp.reportsTo.fullName}</strong>
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4 text-center border border-slate-200">
                        <span className="text-[10px] font-bold text-slate-700 bg-slate-50 px-2 py-1 rounded-lg border border-slate-100">
                          {emp.gender || 'N/A'}
                        </span>
                      </td>
                      <td className="px-6 py-4 border border-slate-200">
                        <div className="flex flex-col items-center gap-1">
                          <span className="text-[10px] font-extrabold text-indigo-600 text-center tracking-tight">
                            {emp.designation || 'N/A'}
                          </span>
                          <span className="text-[10px] font-bold text-slate-700 text-center">{emp.department || 'N/A'}</span>
                        </div>
                      </td>
                      <td className="px-4 py-4 text-center border border-slate-200">
                        <span className="text-[10px] font-bold text-slate-700">
                          {emp.shift?.name || 'NA'}
                        </span>
                      </td>
                      <td className="px-6 py-4 border border-slate-200">
                        <div className="space-y-1.5">
                          <div
                            className="flex items-center gap-2 group/copy cursor-pointer"
                            onClick={() => handleCopy(emp.email)}
                            title="Click to copy email"
                          >
                            <div className="w-5 h-5 rounded-md bg-slate-50 flex items-center justify-center text-slate-400 group-hover/copy:bg-indigo-50 group-hover/copy:text-indigo-600 transition-colors">
                              <Copy size={10} />
                            </div>
                            <span className="text-[11px] font-bold text-slate-600">{emp.email}</span>
                          </div>
                          <div
                            className="flex items-center gap-2 group/copy cursor-pointer"
                            onClick={() => handleCopy(emp.mobile)}
                            title="Click to copy phone"
                          >
                            <div className="w-5 h-5 rounded-md bg-slate-50 flex items-center justify-center text-slate-400 group-hover/copy:bg-indigo-50 group-hover/copy:text-indigo-600 transition-colors">
                              <Copy size={10} />
                            </div>
                            <span className="text-[11px] font-bold text-slate-600">{emp.mobile}</span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4 text-center border border-slate-200">
                        <div className="flex flex-col items-center gap-1">
                          <span className="text-[10px] font-bold text-slate-800 tracking-tight">
                            {emp.workingPlace?.name || (typeof emp.workingPlace === 'string' ? locations.find(l => l._id === emp.workingPlace)?.name : null) || 'Main Office'}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-4 text-center border border-slate-200">
                        <div className="text-[10px] font-bold text-slate-700 tracking-tight">
                          {emp.joiningDate ? new Date(emp.joiningDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : 'N/A'}
                        </div>
                      </td>
                      <td className="px-3 py-4 text-center border border-slate-200">
                        {(() => {
                          const currentEmpStatus = emp.employmentStatus || 'Training';
                          const statusStyle =
                            currentEmpStatus === 'Permanent'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 focus:border-emerald-400'
                              : currentEmpStatus === 'Probation'
                              ? 'bg-amber-50 text-amber-800 border-amber-200 focus:border-amber-400'
                              : 'bg-sky-50 text-sky-700 border-sky-200 focus:border-sky-400';
                          const isPayrollEnabled = emp.payrollEnabled !== false;
                          return (
                            <div className="flex flex-col items-center gap-1.5">
                              <select
                                value={currentEmpStatus}
                                disabled={Boolean(updatingEmploymentStatusIds[emp._id])}
                                aria-label={`Employment status for ${emp.name}`}
                                onChange={(e) => handleInlineEmploymentStatusChange(emp, e.target.value)}
                                className={`w-full px-2.5 py-1 rounded-xl text-[11px] font-bold border outline-none cursor-pointer transition-all disabled:opacity-60 ${statusStyle}`}
                              >
                                <option value="Training">Training</option>
                                <option value="Probation">Probation</option>
                                <option value="Permanent">Permanent</option>
                              </select>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={isPayrollEnabled}
                                aria-label={`Payroll calculation for ${emp.name}`}
                                disabled={Boolean(updatingPayrollIds[emp._id])}
                                onClick={() => handleTogglePayrollEnabled(emp)}
                                title={
                                  isPayrollEnabled
                                    ? 'Payroll ON — click to exclude from payroll'
                                    : 'Payroll OFF — click to include in payroll'
                                }
                                className={`inline-flex items-center justify-between gap-1.5 w-full px-2 py-1 rounded-lg text-[10px] font-bold border transition-all cursor-pointer disabled:opacity-60 ${
                                  isPayrollEnabled
                                    ? 'bg-emerald-50/80 text-emerald-700 border-emerald-200 hover:border-emerald-300'
                                    : 'bg-slate-100 text-slate-500 border-slate-200 hover:border-slate-300'
                                }`}
                              >
                                <span>Payroll {isPayrollEnabled ? 'ON' : 'OFF'}</span>
                                <span
                                  className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                                    isPayrollEnabled ? 'bg-emerald-500' : 'bg-slate-300'
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-2.5 w-2.5 transform rounded-full bg-white shadow-xs transition-transform ${
                                      isPayrollEnabled ? 'translate-x-3' : 'translate-x-0.5'
                                    }`}
                                  />
                                </span>
                              </button>
                            </div>
                          );
                        })()}
                      </td>
                      <td className="px-4 py-4 text-center border border-slate-200">
                        <div className="flex justify-center">
                          <div
                            className={`w-3 h-3 rounded-full shadow-sm ${emp.isOnline ? 'bg-emerald-500 shadow-emerald-200' : 'bg-rose-500 shadow-rose-200'}`}
                            title={emp.isOnline ? 'Online' : 'Offline'}
                          ></div>
                        </div>
                      </td>
                      <td className="px-2 py-4 text-right border border-slate-200">
                        <div className="flex gap-2 justify-end opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            className="p-2.5 rounded-xl bg-slate-50 text-slate-400 hover:bg-indigo-600 hover:text-white transition-all shadow-sm active:scale-90"
                            onClick={() => handleOpenModal(emp)}
                          >
                            <Edit2 size={13} />
                          </button>
                          <button
                            className="p-2.5 rounded-xl bg-slate-50 text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition-all shadow-sm active:scale-90"
                            onClick={() => requestActionConfirm('delete', () => handleDeleteConfirm(emp._id), `Are you sure you want to remove ${emp.name}?`)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls */}
        <div className="px-8 py-8 border-t border-slate-50 flex items-center justify-center relative bg-slate-50/20">
          <p className="absolute left-8 text-[10px] font-bold text-slate-400 tracking-widest hidden sm:block">
            Page {currentPage} of {totalPages || 1}
          </p>
          <div className="flex gap-2.5">
            <button
              onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
              disabled={currentPage === 1}
              className="p-3 rounded-2xl border border-slate-200 text-slate-400 hover:bg-white hover:text-indigo-600 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-sm"
            >
              <ChevronLeft size={18} />
            </button>
            <button
              onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
              disabled={currentPage === totalPages || totalPages === 0}
              className="p-3 rounded-2xl border border-slate-200 text-slate-400 hover:bg-white hover:text-indigo-600 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-sm"
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </div>
      </div>

      <AnimatePresence>
        {showModal && (
          <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-3 sm:p-6 overflow-hidden">
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 15 }}
              className="bg-white w-full max-w-4xl max-h-[92vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden"
            >
              <div className="bg-white px-6 sm:px-8 py-5 border-b border-slate-100 flex justify-between items-center shrink-0">
                <div>
                  <h3 className="text-xl font-bold text-slate-900 tracking-tighter m-0">{editingEmployee ? 'Edit Details' : 'Add New Staff'}</h3>
                  <p className="text-slate-400 text-[10px] font-bold tracking-widest mt-1">Manage staff credentials and profile</p>
                </div>
                <button
                  onClick={() => setShowModal(false)}
                  className="w-10 h-10 rounded-xl bg-slate-50 text-slate-400 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500 transition-all active:scale-90"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Modal Navigation Tabs */}
              <div className="flex border-b border-slate-100 bg-slate-50/50 px-6 sm:px-8 py-3 gap-3 overflow-x-auto shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setModalTab('basic');
                    if (modalFormRef.current) modalFormRef.current.scrollTop = 0;
                  }}
                  className={`px-5 py-2.5 rounded-xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap ${modalTab === 'basic' ? 'bg-indigo-600 text-white shadow-md shadow-indigo-100' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200/60'}`}
                >
                  <UserPlus size={15} />
                  Basic & Work Info
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setModalTab('personal');
                    if (modalFormRef.current) modalFormRef.current.scrollTop = 0;
                  }}
                  className={`px-5 py-2.5 rounded-xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap ${modalTab === 'personal' ? 'bg-indigo-600 text-white shadow-md shadow-indigo-100' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200/60'}`}
                >
                  <HeartPulse size={15} />
                  Personal & References
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setModalTab('documents');
                    if (modalFormRef.current) modalFormRef.current.scrollTop = 0;
                  }}
                  className={`px-5 py-2.5 rounded-xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap ${modalTab === 'documents' ? 'bg-indigo-600 text-white shadow-md shadow-indigo-100' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200/60'}`}
                >
                  <FileText size={15} />
                  Documents ({formData.documents?.length || 0})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setModalTab('bank_slab');
                    if (modalFormRef.current) modalFormRef.current.scrollTop = 0;
                  }}
                  className={`px-5 py-2.5 rounded-xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap ${modalTab === 'bank_slab' ? 'bg-indigo-600 text-white shadow-md shadow-indigo-100' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200/60'}`}
                >
                  <Landmark size={15} />
                  Bank & Salary Slab
                </button>
              </div>

              <form ref={modalFormRef} onSubmit={handleSaveSubmit} className="flex-1 overflow-y-auto p-6 sm:p-8 overscroll-contain">
                {modalTab === 'basic' && (
                  <>
                    {/* Header Section: Profile Image & Joining Date */}
                    <div className="flex flex-col md:flex-row items-center justify-center gap-10 mb-10 p-8 bg-slate-50/50 rounded-[2.5rem] border border-slate-100">
                      {/* Profile Image Upload */}
                      <div className="flex flex-col items-center">
                        <div className="relative group">
                          <div className="w-28 h-28 rounded-[2rem] bg-white border-2 border-dashed border-slate-200 flex items-center justify-center overflow-hidden transition-all group-hover:border-indigo-300 shadow-sm">
                            {formData.profileImage ? (
                              <img
                                src={typeof formData.profileImage === 'string' ? getFullImageUrl(formData.profileImage) : URL.createObjectURL(formData.profileImage)}
                                className="w-full h-full object-cover"
                                alt="Profile"
                              />
                            ) : (
                              <div className="text-center">
                                <Upload size={28} className="text-slate-300 mx-auto mb-1" />
                                <p className="text-[10px] font-bold text-slate-400">Upload Photo</p>
                              </div>
                            )}
                          </div>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(e) => setFormData({ ...formData, profileImage: e.target.files[0] })}
                            className="absolute inset-0 opacity-0 cursor-pointer"
                          />
                          <div className="absolute -bottom-2 -right-2 w-9 h-9 bg-indigo-600 text-white rounded-2xl flex items-center justify-center shadow-lg border-2 border-white transform transition-transform group-hover:scale-110">
                            <Camera size={16} />
                          </div>
                        </div>
                      </div>

                      <div className="w-px h-16 bg-slate-200 hidden md:block" />

                      {/* Custom Joining Date Picker */}
                      <div className="flex flex-col items-center md:items-start space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Joining Date <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <div className="relative" ref={joiningCalendarRef}>
                          <div
                            onClick={() => setShowJoiningCalendar(!showJoiningCalendar)}
                            className="flex items-center gap-4 bg-white border-2 border-slate-100 hover:border-indigo-100 px-6 py-4 rounded-2xl cursor-pointer transition-all min-w-[220px] shadow-sm active:scale-95"
                          >
                            <Calendar size={18} className="text-indigo-600" />
                            <div className="flex flex-col items-start leading-none">
                              <span className="text-[9px] font-bold text-slate-400 mb-1">Start Reporting From</span>
                              <span className="text-sm font-bold text-slate-800">
                                {new Date(formData.joiningDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                              </span>
                            </div>
                            <ChevronDown size={18} className={`text-slate-400 ml-auto transition-transform ${showJoiningCalendar ? 'rotate-180' : ''}`} />
                          </div>

                          <AnimatePresence>
                            {showJoiningCalendar && (
                              <motion.div
                                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                                animate={{ opacity: 1, scale: 1, y: 10 }}
                                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                                className="absolute top-full left-0 md:left-auto md:right-0 mt-2 z-[2500] bg-white border border-slate-100 rounded-3xl shadow-2xl p-4 overflow-hidden"
                              >
                                <CalendarPicker
                                  selectedDate={formData.joiningDate}
                                  onSelect={(date) => {
                                    setFormData({ ...formData, joiningDate: date });
                                    setShowJoiningCalendar(false);
                                  }}
                                  onClose={() => setShowJoiningCalendar(false)}
                                />
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Full Name <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <input type="text" value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} required className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800" placeholder="e.g., John Doe" />
                      </div>
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Employee ID (Emp ID)
                        </label>
                        <input type="text" value={formData.employeeIdCode || ''} onChange={(e) => setFormData({ ...formData, employeeIdCode: e.target.value.toUpperCase() })} className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800 uppercase" placeholder="e.g., EMP001 (auto-generated if blank)" />
                      </div>
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Email Address <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <input type="email" value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} required className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800" placeholder="email@company.com" />
                      </div>
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Mobile (10 Digits) <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <input type="text" value={formData.mobile} onChange={handleMobileChange} required className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800" placeholder="Enter 10-digit number" />
                      </div>
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Gender <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <div className="flex gap-4">
                          {['Male', 'Female'].map((g) => (
                            <div
                              key={g}
                              onClick={() => setFormData({ ...formData, gender: g })}
                              className={`flex-1 py-4 rounded-2xl border-2 transition-all cursor-pointer flex items-center justify-center font-bold text-sm ${formData.gender === g ? 'bg-indigo-600 border-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 border-transparent text-slate-500 hover:bg-slate-100'}`}
                            >
                              {g}
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          {editingEmployee ? "Login Password" : "Login Password"}
                        </label>
                        {editingEmployee && !resetPasswordEnabled ? (
                          <div className="flex items-center justify-between p-3.5 bg-slate-50 rounded-2xl border border-slate-100">
                            <div>
                              <p className="text-xs font-bold text-slate-700">Password Protected</p>
                              <p className="text-[10px] text-slate-400 font-medium">Current employee password is kept safe and unchanged</p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setResetPasswordEnabled(true);
                                setFormData({ ...formData, password: '' });
                              }}
                              className="px-3 py-1.5 bg-indigo-50 text-indigo-600 rounded-xl text-xs font-bold hover:bg-indigo-100 transition-all"
                            >
                              Reset Password
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="relative">
                              <input
                                type={showPassword ? "text" : "password"}
                                name="employee_custom_login_password"
                                id="employee_custom_login_password"
                                value={formData.password}
                                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                                autoComplete="new-password"
                                data-lpignore="true"
                                data-1p-ignore="true"
                                className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800 pr-20"
                                placeholder={editingEmployee ? "Enter New Password" : "Enter the Password"}
                              />
                              <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setShowPassword(!showPassword)}
                                  className="text-slate-400 hover:text-indigo-600 transition-colors p-1"
                                >
                                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                </button>
                                {editingEmployee && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setResetPasswordEnabled(false);
                                      setFormData({ ...formData, password: '' });
                                    }}
                                    className="text-xs font-bold text-slate-400 hover:text-rose-600 transition-colors px-1"
                                  >
                                    Cancel
                                  </button>
                                )}
                              </div>
                            </div>
                            <span className="text-[10px] font-bold text-slate-400 ml-1 block">
                              {editingEmployee ? (
                                "Enter a new password to change, or click Cancel to keep current password"
                              ) : (
                                <>If left blank, default password is <span className="font-extrabold text-indigo-600">password123</span></>
                              )}
                            </span>
                          </>
                        )}
                      </div>
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Present Working Place <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <div className="relative">
                          <div
                            onClick={() => {
                              setActiveModalDropdown(activeModalDropdown === 'workingPlace' ? null : 'workingPlace');
                              setWorkingPlaceSearchQuery('');
                            }}
                            className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 px-5 py-4 rounded-2xl cursor-pointer flex justify-between items-center transition-all"
                          >
                            <span className="text-sm font-bold text-slate-800">
                              {locations.find(l => l._id === formData.workingPlace)?.name || 'Select Location'}
                            </span>
                            <ChevronDown size={18} className={`text-slate-400 transition-transform ${activeModalDropdown === 'workingPlace' ? 'rotate-180' : ''}`} />
                          </div>
                          <AnimatePresence>
                            {activeModalDropdown === 'workingPlace' && (
                              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute z-[2100] top-full left-0 right-0 mt-2 bg-white border border-slate-100 rounded-2xl shadow-2xl p-2 max-h-60 overflow-y-auto no-scrollbar">
                                <div className="p-1.5 sticky top-0 bg-white z-10 border-b border-slate-100 mb-1">
                                  <div className="relative">
                                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                    <input
                                      type="text"
                                      autoFocus
                                      placeholder="Search working place..."
                                      value={workingPlaceSearchQuery}
                                      onChange={(e) => setWorkingPlaceSearchQuery(e.target.value)}
                                      onClick={(e) => e.stopPropagation()}
                                      className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                  </div>
                                </div>
                                {(() => {
                                  const q = workingPlaceSearchQuery.trim().toLowerCase();
                                  const filtered = locations.filter(l =>
                                    !q ||
                                    (l.name || '').toLowerCase().includes(q) ||
                                    (l.address || '').toLowerCase().includes(q)
                                  );
                                  if (filtered.length === 0) {
                                    return <div className="p-3 text-center text-xs font-semibold text-slate-400">No working place found</div>;
                                  }
                                  return filtered.map(l => (
                                    <div key={l._id} onClick={() => { setFormData({ ...formData, workingPlace: l._id }); setActiveModalDropdown(null); setWorkingPlaceSearchQuery(''); }} className="p-3 rounded-xl hover:bg-indigo-50 text-xs font-bold text-slate-600 hover:text-indigo-600 cursor-pointer transition-all flex items-center justify-between">
                                      <span>{l.name}</span>
                                      {formData.workingPlace === l._id && <div className="w-1.5 h-1.5 rounded-full bg-indigo-600" />}
                                    </div>
                                  ));
                                })()}
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Holiday Policy
                        </label>
                        <select
                          value={formData.holidayPolicyId || ''}
                          onChange={(e) => setFormData({ ...formData, holidayPolicyId: e.target.value })}
                          className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 focus:border-indigo-400 px-5 py-4 rounded-2xl text-sm font-bold text-slate-800 outline-none transition-all cursor-pointer"
                        >
                          <option value="">Office Default</option>
                          {holidayPolicies
                            .filter((p) => !p.isDefault)
                            .map((p) => (
                              <option key={p._id} value={p._id}>
                                {p.name}
                              </option>
                            ))}
                        </select>
                      </div>
                      {/* Custom Dropdowns Section */}
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Department <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <div className="relative">
                          <div
                            onClick={() => {
                              setActiveModalDropdown(activeModalDropdown === 'department' ? null : 'department');
                              setDepartmentSearchQuery('');
                            }}
                            className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 px-5 py-4 rounded-2xl cursor-pointer flex justify-between items-center transition-all"
                          >
                            <span className="text-sm font-bold text-slate-800">
                              {formData.department || 'Select Department'}
                            </span>
                            <ChevronDown size={18} className={`text-slate-400 transition-transform ${activeModalDropdown === 'department' ? 'rotate-180' : ''}`} />
                          </div>
                          <AnimatePresence>
                            {activeModalDropdown === 'department' && (
                              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute z-[2100] top-full left-0 right-0 mt-2 bg-white border border-slate-100 rounded-2xl shadow-2xl p-2 max-h-60 overflow-y-auto no-scrollbar">
                                <div className="p-1.5 sticky top-0 bg-white z-10 border-b border-slate-100 mb-1">
                                  <div className="relative">
                                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                    <input
                                      type="text"
                                      autoFocus
                                      placeholder="Search department..."
                                      value={departmentSearchQuery}
                                      onChange={(e) => setDepartmentSearchQuery(e.target.value)}
                                      onClick={(e) => e.stopPropagation()}
                                      className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                  </div>
                                </div>
                                {(() => {
                                  const q = departmentSearchQuery.trim().toLowerCase();
                                  const filtered = departments.filter(d =>
                                    !q ||
                                    (d.name || '').toLowerCase().includes(q) ||
                                    (d.prefix || '').toLowerCase().includes(q)
                                  );
                                  if (filtered.length === 0) {
                                    return <div className="p-3 text-center text-xs font-semibold text-slate-400">No department found</div>;
                                  }
                                  return filtered.map(d => (
                                    <div key={d._id} onClick={() => { setFormData({ ...formData, department: d.name }); setActiveModalDropdown(null); setDepartmentSearchQuery(''); }} className="p-3 rounded-xl hover:bg-indigo-50 text-xs font-bold text-slate-600 hover:text-indigo-600 cursor-pointer transition-all flex items-center justify-between">
                                      <span>{d.name}</span>
                                      {formData.department === d.name && <div className="w-1.5 h-1.5 rounded-full bg-indigo-600" />}
                                    </div>
                                  ));
                                })()}
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Designation <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <div className="relative">
                          <div
                            onClick={() => {
                              setActiveModalDropdown(activeModalDropdown === 'designation' ? null : 'designation');
                              setDesignationSearchQuery('');
                            }}
                            className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 px-5 py-4 rounded-2xl cursor-pointer flex justify-between items-center transition-all"
                          >
                            <span className="text-sm font-bold text-slate-800">
                              {formData.designation || 'Select Designation'}
                            </span>
                            <ChevronDown size={18} className={`text-slate-400 transition-transform ${activeModalDropdown === 'designation' ? 'rotate-180' : ''}`} />
                          </div>
                          <AnimatePresence>
                            {activeModalDropdown === 'designation' && (
                              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute z-[2100] top-full left-0 right-0 mt-2 bg-white border border-slate-100 rounded-2xl shadow-2xl p-2 max-h-60 overflow-y-auto no-scrollbar">
                                <div className="p-1.5 sticky top-0 bg-white z-10 border-b border-slate-100 mb-1">
                                  <div className="relative">
                                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                    <input
                                      type="text"
                                      autoFocus
                                      placeholder="Search designation..."
                                      value={designationSearchQuery}
                                      onChange={(e) => setDesignationSearchQuery(e.target.value)}
                                      onClick={(e) => e.stopPropagation()}
                                      className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                  </div>
                                </div>
                                {(() => {
                                  const q = designationSearchQuery.trim().toLowerCase();
                                  const filtered = designations.filter(d =>
                                    !q || (d.name || '').toLowerCase().includes(q)
                                  );
                                  if (filtered.length === 0) {
                                    return <div className="p-3 text-center text-xs font-semibold text-slate-400">No designation found</div>;
                                  }
                                  return filtered.map(d => (
                                    <div key={d._id} onClick={() => { setFormData({ ...formData, designation: d.name }); setActiveModalDropdown(null); setDesignationSearchQuery(''); }} className="p-3 rounded-xl hover:bg-indigo-50 text-xs font-bold text-slate-600 hover:text-indigo-600 cursor-pointer transition-all flex items-center justify-between">
                                      <span>{d.name}</span>
                                      {formData.designation === d.name && <div className="w-1.5 h-1.5 rounded-full bg-indigo-600" />}
                                    </div>
                                  ));
                                })()}
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>

                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Work Shift <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <div className="relative">
                          <div
                            onClick={() => setActiveModalDropdown(activeModalDropdown === 'shift' ? null : 'shift')}
                            className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 px-5 py-4 rounded-2xl cursor-pointer flex justify-between items-center transition-all"
                          >
                            <span className="text-sm font-bold text-slate-800">
                              {shifts.find(s => s._id === formData.shift)?.name || 'Select Shift'}
                            </span>
                            <ChevronDown size={18} className={`text-slate-400 transition-transform ${activeModalDropdown === 'shift' ? 'rotate-180' : ''}`} />
                          </div>
                          <AnimatePresence>
                            {activeModalDropdown === 'shift' && (
                              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute z-[2100] top-full left-0 right-0 mt-2 bg-white border border-slate-100 rounded-2xl shadow-2xl p-2 max-h-48 overflow-y-auto no-scrollbar">
                                {shifts.map(s => (
                                  <div key={s._id} onClick={() => { setFormData({ ...formData, shift: s._id }); setActiveModalDropdown(null); }} className="p-3 rounded-xl hover:bg-indigo-50 text-xs font-bold text-slate-600 hover:text-indigo-600 cursor-pointer transition-all">
                                    <div className="flex items-center justify-between">
                                      <span>{s.name}</span>
                                      {formData.shift === s._id && <div className="w-1.5 h-1.5 rounded-full bg-indigo-600" />}
                                    </div>
                                    <div className="text-[10px] text-slate-400 mt-1">{formatTime12h(s.startTime)} - {formatTime12h(s.endTime)}</div>
                                  </div>
                                ))}
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>

                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Employment Status <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <select
                          value={formData.employmentStatus || 'Training'}
                          onChange={(e) => setFormData({ ...formData, employmentStatus: e.target.value })}
                          className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800 cursor-pointer"
                        >
                          <option value="Training">Training</option>
                          <option value="Probation">Probation</option>
                          <option value="Permanent">Permanent</option>
                        </select>
                      </div>

                      {/* Company Admin Created Levels / Roles */}
                      <div className="space-y-3">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                          Company Level & Role Master {formData.department ? `(${formData.department})` : ''} <span className="text-rose-500 font-bold">*</span>
                        </label>
                        <div className="relative">
                          <div
                            onClick={() => setActiveModalDropdown(activeModalDropdown === 'roleLevel' ? null : 'roleLevel')}
                            className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 px-5 py-4 rounded-2xl cursor-pointer flex justify-between items-center transition-all"
                          >
                            <span className="text-sm font-bold text-indigo-600">
                              {formData.roleLevel
                                ? (systemAccessRoles.find(l => Number(l.level) === Number(formData.roleLevel))?.label || `Level ${formData.roleLevel}`)
                                : (systemAccessRoles.length > 0 ? 'Select Company Level Master' : 'No Levels configured in Admin Console')}
                            </span>
                            <ChevronDown size={18} className={`text-slate-400 transition-transform ${activeModalDropdown === 'roleLevel' ? 'rotate-180' : ''}`} />
                          </div>
                          <AnimatePresence>
                            {activeModalDropdown === 'roleLevel' && (
                              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute z-[2100] top-full left-0 right-0 mt-2 bg-white border border-slate-100 rounded-2xl shadow-2xl p-2 max-h-56 overflow-y-auto no-scrollbar">
                                {systemAccessRoles.length > 0 ? (
                                  systemAccessRoles.map(l => (
                                    <div
                                      key={l.id || l.level}
                                      onClick={() => {
                                        const autoCode = generateAutoRoleCode(formData.department, l.level, formData.roleGrade || 'A');
                                        setFormData(prev => ({
                                          ...prev,
                                          roleLevel: l.level,
                                          levelRef: l.id || prev.levelRef || '',
                                          roleGrade: prev.roleGrade || 'A',
                                          roleCode: autoCode,
                                          role: l.role || 'employee'
                                        }));
                                        setActiveModalDropdown(null);
                                      }}
                                      className="p-3.5 rounded-xl hover:bg-indigo-50 text-xs font-bold text-slate-700 hover:text-indigo-600 cursor-pointer transition-all flex items-center justify-between"
                                    >
                                      <span className="text-indigo-600 font-extrabold">{l.label}</span>
                                      {formData.roleLevel == l.level && <div className="w-1.5 h-1.5 rounded-full bg-indigo-600" />}
                                    </div>
                                  ))
                                ) : (
                                  <div className="p-4 text-center text-xs font-bold text-slate-400">
                                    No custom Level Masters configured for your company yet.
                                    <br />
                                    <button
                                      type="button"
                                      onClick={() => { setActiveModalDropdown(null); navigate('/admin-console'); }}
                                      className="text-indigo-600 hover:underline mt-2 inline-block font-extrabold"
                                    >
                                      Go to Admin Console → Level Master
                                    </button>
                                  </div>
                                )}
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>

                      {systemGrades.length > 0 && (
                        <div className="space-y-3">
                          <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                            Role Grade {formData.department ? `(${formData.department})` : ''} <span className="text-rose-500 font-bold">*</span>
                          </label>
                          <div className="relative">
                            <div
                              onClick={() => setActiveModalDropdown(activeModalDropdown === 'roleGrade' ? null : 'roleGrade')}
                              className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 px-5 py-4 rounded-2xl cursor-pointer flex justify-between items-center transition-all"
                            >
                              <span className="text-sm font-bold text-slate-800">
                                {formData.roleGrade
                                  ? `${systemGrades.find(g => g.code === formData.roleGrade?.toLowerCase())?.name || `Grade ${formData.roleGrade.toUpperCase()}`}`
                                  : 'Select Role Grade'}
                              </span>
                              <ChevronDown size={18} className={`text-slate-400 transition-transform ${activeModalDropdown === 'roleGrade' ? 'rotate-180' : ''}`} />
                            </div>
                            <AnimatePresence>
                              {activeModalDropdown === 'roleGrade' && (
                                <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute z-[2100] top-full left-0 right-0 mt-2 bg-white border border-slate-100 rounded-2xl shadow-2xl p-2 max-h-48 overflow-y-auto no-scrollbar">
                                  {systemGrades.map(g => (
                                    <div
                                      key={g.code}
                                      onClick={() => {
                                        const autoCode = formData.roleLevel ? generateAutoRoleCode(formData.department, formData.roleLevel, g.code) : formData.roleCode;
                                        setFormData(prev => ({ ...prev, roleGrade: g.code, gradeRef: g.id, roleCode: autoCode }));
                                        setActiveModalDropdown(null);
                                      }}
                                      className="p-3 rounded-xl hover:bg-amber-50 text-xs font-bold text-slate-600 hover:text-amber-600 cursor-pointer transition-all flex items-center justify-between"
                                    >
                                      <span className="text-amber-600 font-bold">{g.name} ({g.code.toUpperCase()})</span>
                                      {formData.roleGrade?.toLowerCase() === g.code && <div className="w-1.5 h-1.5 rounded-full bg-amber-600" />}
                                    </div>
                                  ))}
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        </div>
                      )}

                      {/* Auto-Generated Role Code Field */}
                      <div className="space-y-2">
                        <div className="relative">
                          <input
                            type="text"
                            readOnly={true}
                            value={
                              formData.roleCode ||
                              (formData.department && formData.roleLevel
                                ? generateAutoRoleCode(formData.department, formData.roleLevel, formData.roleGrade)
                                : '')
                            }
                            placeholder="Auto-generated role code"
                            className="w-full bg-slate-100 border-2 border-slate-200 px-5 py-3.5 rounded-2xl outline-none font-mono text-base font-bold text-indigo-700 tracking-widest cursor-not-allowed select-none transition-all"
                          />
                        </div>
                      </div>

                      {/* Hierarchy & Reporting Tree Section */}
                      <div className="md:col-span-2 pt-6 border-t border-slate-100 space-y-6">
                        <h4 className="text-xs font-bold text-indigo-600 tracking-wider m-0 flex items-center gap-2">
                          <Layers size={16} /> Organizational Hierarchy & Reporting Tree
                        </h4>
                        <div className="grid grid-cols-1 gap-6">

                          {/* Reporting Manager (reportsTo) */}
                          <div className="space-y-3">
                            <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                              Reporting Manager (reportsTo) <span className="text-rose-500 font-bold">*</span>
                            </label>
                            <div className="relative">
                              <div
                                onClick={() => {
                                  setActiveModalDropdown(activeModalDropdown === 'reportsTo' ? null : 'reportsTo');
                                  setManagerSearchQuery('');
                                }}
                                className="w-full bg-slate-50 border-2 border-transparent hover:border-indigo-100 px-5 py-4 rounded-2xl cursor-pointer flex justify-between items-center transition-all"
                              >
                                <span className="text-sm font-bold text-slate-800">
                                  {formData.reportsTo && employees.find(e => e._id === formData.reportsTo)?.name
                                    ? `${employees.find(e => e._id === formData.reportsTo).name} (${employees.find(e => e._id === formData.reportsTo).roleCode || 'Manager'})`
                                    : 'Select Reporting Manager'}
                                </span>
                                <ChevronDown size={18} className={`text-slate-400 transition-transform ${activeModalDropdown === 'reportsTo' ? 'rotate-180' : ''}`} />
                              </div>
                              <AnimatePresence>
                                {activeModalDropdown === 'reportsTo' && (
                                  <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute z-[2100] top-full left-0 right-0 mt-2 bg-white border border-slate-100 rounded-2xl shadow-2xl p-2 max-h-60 overflow-y-auto no-scrollbar">
                                    {/* Search Box for Manager */}
                                    <div className="p-1.5 sticky top-0 bg-white z-10 border-b border-slate-100 mb-1">
                                      <div className="relative">
                                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                        <input
                                          type="text"
                                          placeholder="Search manager by name or code..."
                                          value={managerSearchQuery}
                                          onChange={(e) => setManagerSearchQuery(e.target.value)}
                                          onClick={(e) => e.stopPropagation()}
                                          className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                        />
                                      </div>
                                    </div>

                                    {/* Option: None (Does Not Report To Anyone) */}
                                    <div
                                      onClick={() => {
                                        setFormData(prev => ({ ...prev, reportsTo: '' }));
                                        setActiveModalDropdown(null);
                                        setManagerSearchQuery('');
                                      }}
                                      className="p-3 rounded-xl hover:bg-rose-50 text-xs font-extrabold text-slate-700 hover:text-rose-600 cursor-pointer transition-all flex items-center justify-between border border-slate-100/80 mb-1"
                                    >
                                      <div>
                                        <span className="font-extrabold text-slate-900">None (Does Not Report To Anyone)</span>
                                        <div className="text-[10px] font-medium text-slate-400">Direct Top Level Authority / Independent</div>
                                      </div>
                                      {!formData.reportsTo && <div className="w-2 h-2 rounded-full bg-indigo-600" />}
                                    </div>
                                    {employees
                                      .filter(e => !editingEmployee || e._id !== editingEmployee._id)
                                      .filter(e => {
                                        if (!managerSearchQuery.trim()) return true;
                                        const q = managerSearchQuery.toLowerCase();
                                        return (
                                          e.name?.toLowerCase().includes(q) ||
                                          e.roleCode?.toLowerCase().includes(q) ||
                                          e.department?.toLowerCase().includes(q) ||
                                          e.designation?.toLowerCase().includes(q)
                                        );
                                      })
                                      .map(e => (
                                        <div
                                          key={e._id}
                                          onClick={() => {
                                            setFormData({ ...formData, reportsTo: e._id });
                                            setActiveModalDropdown(null);
                                            setManagerSearchQuery('');
                                          }}
                                          className="p-3 rounded-xl hover:bg-indigo-50 text-xs font-bold text-slate-600 hover:text-indigo-600 cursor-pointer transition-all flex items-center justify-between"
                                        >
                                          <div>
                                            <div className="font-bold text-slate-800">{e.name} ({e.roleCode || 'N/A'})</div>
                                            <div className="text-[10px] text-slate-400">{e.designation || e.department || 'General'}</div>
                                          </div>
                                          {formData.reportsTo === e._id && <div className="w-1.5 h-1.5 rounded-full bg-indigo-600" />}
                                        </div>
                                      ))}
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          </div>

                          {/* Direct Subordinates / Members Reporting To Me */}
                          <div className="space-y-3 pt-4 border-t border-slate-100">
                            <div className="flex items-center justify-between">
                              <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">
                                Direct Subordinates Reporting To Me ({assignedSubordinates.length})
                              </label>
                              <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-full">
                                Org Chart Connections
                              </span>
                            </div>

                            {/* List of Members Reporting To Me */}
                            <div className="space-y-2">
                              {assignedSubordinates.map(subId => {
                                const subEmp = employees.find(e => e._id === subId);
                                if (!subEmp) return null;
                                return (
                                  <div key={subId} className="p-3 bg-slate-50 border border-slate-200/80 rounded-2xl flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                      <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white font-bold text-xs flex items-center justify-center shadow-xs">
                                        {(subEmp.name || 'U').charAt(0)}
                                      </div>
                                      <div>
                                        <div className="text-xs font-bold text-slate-900">{subEmp.name}</div>
                                        <div className="text-[10px] font-mono text-indigo-600 font-bold">{subEmp.roleCode || 'N/A'} • {subEmp.designation || 'Staff'}</div>
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setAssignedSubordinates(prev => prev.filter(id => id !== subId))}
                                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors"
                                      title="Remove subordinate"
                                    >
                                      <X size={16} />
                                    </button>
                                  </div>
                                );
                              })}

                              {/* Add Subordinate Dropdown Selector */}
                              <div className="relative">
                                <div
                                  onClick={() => {
                                    setActiveModalDropdown(activeModalDropdown === 'addSubordinate' ? null : 'addSubordinate');
                                    setSubordinateSearchQuery('');
                                  }}
                                  className="w-full bg-indigo-50/50 border-2 border-dashed border-indigo-200 hover:border-indigo-400 px-5 py-3 rounded-2xl cursor-pointer flex justify-between items-center transition-all text-xs font-bold text-indigo-700"
                                >
                                  <span>+ Assign Staff Member Reporting To Me</span>
                                  <ChevronDown size={16} className={`text-indigo-400 transition-transform ${activeModalDropdown === 'addSubordinate' ? 'rotate-180' : ''}`} />
                                </div>
                                <AnimatePresence>
                                  {activeModalDropdown === 'addSubordinate' && (
                                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute z-[2100] top-full left-0 right-0 mt-2 bg-white border border-slate-100 rounded-2xl shadow-2xl p-2 max-h-60 overflow-y-auto no-scrollbar">
                                      {/* Search Box for Subordinate */}
                                      <div className="p-1.5 sticky top-0 bg-white z-10 border-b border-slate-100 mb-1">
                                        <div className="relative">
                                          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                          <input
                                            type="text"
                                            placeholder="Search staff by name or code..."
                                            value={subordinateSearchQuery}
                                            onChange={(e) => setSubordinateSearchQuery(e.target.value)}
                                            onClick={(e) => e.stopPropagation()}
                                            className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                          />
                                        </div>
                                      </div>

                                      {employees
                                        .filter(e => (!editingEmployee || e._id !== editingEmployee._id) && !assignedSubordinates.includes(e._id))
                                        .filter(e => {
                                          if (!subordinateSearchQuery.trim()) return true;
                                          const q = subordinateSearchQuery.toLowerCase();
                                          return (
                                            e.name?.toLowerCase().includes(q) ||
                                            e.roleCode?.toLowerCase().includes(q) ||
                                            e.department?.toLowerCase().includes(q) ||
                                            e.designation?.toLowerCase().includes(q)
                                          );
                                        })
                                        .map(e => (
                                          <div
                                            key={e._id}
                                            onClick={() => {
                                              setAssignedSubordinates(prev => [...prev, e._id]);
                                              setActiveModalDropdown(null);
                                              setSubordinateSearchQuery('');
                                            }}
                                            className="p-3 rounded-xl hover:bg-indigo-50 text-xs font-bold text-slate-600 hover:text-indigo-600 cursor-pointer transition-all flex items-center justify-between"
                                          >
                                            <div>
                                              <div className="font-bold text-slate-800">{e.name} ({e.roleCode || 'N/A'})</div>
                                              <div className="text-[10px] text-slate-400">{e.designation || e.department || 'General'}</div>
                                            </div>
                                            <UserPlus size={14} className="text-indigo-500" />
                                          </div>
                                        ))}
                                    </motion.div>
                                  )}
                                </AnimatePresence>
                              </div>
                            </div>
                          </div>

                        </div>
                      </div>

                    </div>
                  </>
                )}

                {/* Tab 2: Personal Details & References */}
                {modalTab === 'personal' && (
                  <div className="space-y-6">
                    <div className="bg-indigo-50/40 p-4 rounded-2xl border border-indigo-100 flex items-center gap-3">
                      <HeartPulse className="text-indigo-600" size={20} />
                      <div>
                        <h4 className="text-xs font-bold text-indigo-950 m-0">Personal Details & Emergency Contacts</h4>
                        <p className="text-[10px] text-indigo-600 font-medium m-0 mt-0.5">Configure address, date of birth, blood group and emergency reference contacts</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-2 md:col-span-2">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Address</label>
                        <textarea
                          rows={3}
                          value={formData.address}
                          onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                          className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800 resize-none"
                          placeholder="Enter full residential address..."
                        />
                      </div>

                      <div className="space-y-2">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Date of Birth</label>
                        <input
                          type="date"
                          value={formData.dob}
                          onChange={(e) => setFormData({ ...formData, dob: e.target.value })}
                          className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
                        />
                      </div>

                      <div className="space-y-2">
                        <label className="text-[11px] font-bold text-slate-400 tracking-widest ml-1">Blood Group</label>
                        <select
                          value={formData.bloodGroup}
                          onChange={(e) => setFormData({ ...formData, bloodGroup: e.target.value })}
                          className="w-full bg-slate-50 border-2 border-transparent focus:border-indigo-100 focus:bg-white px-5 py-4 rounded-2xl outline-none transition-all text-sm font-bold text-slate-800"
                        >
                          <option value="">Select Blood Group</option>
                          {['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'].map(bg => (
                            <option key={bg} value={bg}>{bg}</option>
                          ))}
                        </select>
                      </div>

                      {/* Reference 1 */}
                      <div className="p-5 bg-slate-50 rounded-2xl border border-slate-100 space-y-4 md:col-span-1">
                        <div className="flex items-center gap-2 text-indigo-600 font-bold text-xs">
                          <Phone size={16} />
                          <span>Reference 1 Contact</span>
                        </div>
                        <div className="space-y-2">
                          <label className="text-[10px] font-bold text-slate-400">Reference Name 1</label>
                          <input
                            type="text"
                            value={formData.referenceName1}
                            onChange={(e) => setFormData({ ...formData, referenceName1: e.target.value })}
                            placeholder="e.g. Guardian / Relative / Manager Name"
                            className="w-full bg-white border border-slate-200 px-4 py-3 rounded-xl outline-none focus:border-indigo-500 text-xs font-bold text-slate-800"
                          />
                        </div>
                        <div className="space-y-2">
                          <label className="text-[10px] font-bold text-slate-400">Reference Contact Number 1</label>
                          <input
                            type="text"
                            value={formData.referenceNumber1}
                            onChange={(e) => setFormData({ ...formData, referenceNumber1: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                            placeholder="10-digit mobile number"
                            className="w-full bg-white border border-slate-200 px-4 py-3 rounded-xl outline-none focus:border-indigo-500 text-xs font-bold text-slate-800"
                          />
                        </div>
                      </div>

                      {/* Reference 2 */}
                      <div className="p-5 bg-slate-50 rounded-2xl border border-slate-100 space-y-4 md:col-span-1">
                        <div className="flex items-center gap-2 text-indigo-600 font-bold text-xs">
                          <Phone size={16} />
                          <span>Reference 2 Contact</span>
                        </div>
                        <div className="space-y-2">
                          <label className="text-[10px] font-bold text-slate-400">Reference Name 2</label>
                          <input
                            type="text"
                            value={formData.referenceName2}
                            onChange={(e) => setFormData({ ...formData, referenceName2: e.target.value })}
                            placeholder="e.g. Secondary Contact / Peer Name"
                            className="w-full bg-white border border-slate-200 px-4 py-3 rounded-xl outline-none focus:border-indigo-500 text-xs font-bold text-slate-800"
                          />
                        </div>
                        <div className="space-y-2">
                          <label className="text-[10px] font-bold text-slate-400">Reference Contact Number 2</label>
                          <input
                            type="text"
                            value={formData.referenceNumber2}
                            onChange={(e) => setFormData({ ...formData, referenceNumber2: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                            placeholder="10-digit mobile number"
                            className="w-full bg-white border border-slate-200 px-4 py-3 rounded-xl outline-none focus:border-indigo-500 text-xs font-bold text-slate-800"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab 3: Documents Upload */}
                {modalTab === 'documents' && (
                  <div className="space-y-6">
                    <div className="bg-emerald-50/50 p-4 rounded-2xl border border-emerald-100 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <FileText className="text-emerald-600" size={20} />
                        <div>
                          <h4 className="text-xs font-bold text-emerald-950 m-0">Employee Documents Upload</h4>
                          <p className="text-[10px] text-emerald-600 font-medium m-0 mt-0.5">Attach multiple documents (Aadhar, PAN, Resume, Certificates, etc.)</p>
                        </div>
                      </div>
                    </div>

                    {/* Document Adder Form */}
                    <div className="p-6 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-4">
                      <h5 className="text-xs font-bold text-slate-800 m-0">Add New Document</h5>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                          <label className="text-[10px] font-bold text-slate-400 block mb-1">Document Category</label>
                          <select
                            value={newDocData.docType}
                            onChange={(e) => setNewDocData({ ...newDocData, docType: e.target.value })}
                            className="w-full bg-white border border-slate-200 px-4 py-3 rounded-xl text-xs font-bold text-slate-800 outline-none"
                          >
                            {['Aadhar Card', 'PAN Card', 'Driving Licence', 'Appointment Letter', 'Realeaving Letter', 'Experience Letter', 'Educational Certificate', 'Bank details', 'Stamp & Bonds', 'Other'].map(dt => (
                              <option key={dt} value={dt}>{dt}</option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[10px] font-bold text-slate-400 block mb-1">Document Title / Name</label>
                          <input
                            type="text"
                            value={newDocData.docName}
                            onChange={(e) => setNewDocData({ ...newDocData, docName: e.target.value })}
                            placeholder="Enter Document Name"
                            className="w-full bg-white border border-slate-200 px-4 py-3 rounded-xl text-xs font-bold text-slate-800 outline-none"
                          />
                        </div>

                        <div>
                          <label className="text-[10px] font-bold text-slate-400 block mb-1">Select File & Upload</label>
                          <label className={`w-full bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-all ${uploadingDoc ? 'opacity-50 pointer-events-none' : ''}`}>
                            {uploadingDoc ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                            {uploadingDoc ? 'Uploading...' : 'Choose File'}
                            <input
                              type="file"
                              onChange={handleDocFileUpload}
                              className="hidden"
                              accept="image/*,.pdf,.doc,.docx"
                            />
                          </label>
                        </div>
                      </div>
                    </div>

                    {/* Documents List */}
                    <div className="space-y-3">
                      <h5 className="text-xs font-bold text-slate-600 m-0">Attached Documents ({formData.documents?.length || 0})</h5>
                      {(!formData.documents || formData.documents.length === 0) ? (
                        <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                          <FileText className="mx-auto text-slate-300 mb-2" size={32} />
                          <p className="text-xs font-bold text-slate-400 m-0">No documents attached yet.</p>
                          <p className="text-[10px] text-slate-400 mt-0.5 m-0">Use the upload box above to add employee certificates & ID proofs.</p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 gap-3">
                          {formData.documents.map((doc, idx) => (
                            <div key={idx} className="p-4 bg-white rounded-2xl border border-slate-200/80 shadow-sm flex items-center justify-between gap-4">
                              <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                                  <FileText size={18} />
                                </div>
                                <div>
                                  <h6 className="text-xs font-bold text-slate-800 m-0">{doc.docName || doc.docType || 'Employee Document'}</h6>
                                  <div className="flex items-center gap-2 mt-1">
                                    <span className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-md text-[9px] font-bold">{doc.docType || 'Document'}</span>
                                    {doc.uploadedOn && (
                                      <span className="text-[9px] text-slate-400 font-medium">{new Date(doc.uploadedOn).toLocaleDateString()}</span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-2">
                                {doc.fileUrl && (
                                  <a
                                    href={getFullImageUrl(doc.fileUrl)}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="p-2 bg-indigo-50 text-indigo-600 rounded-xl hover:bg-indigo-100 transition-all font-bold text-xs flex items-center gap-1"
                                  >
                                    <ExternalLink size={14} />
                                    View
                                  </a>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleRemoveDoc(idx)}
                                  className="p-2 bg-rose-50 text-rose-500 rounded-xl hover:bg-rose-100 transition-all"
                                >
                                  <Trash2 size={16} />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {modalTab === 'bank_slab' && (
                  <div className="space-y-8">
                    {/* Salary Slab Section */}
                    <div className="p-6 bg-slate-50/70 rounded-3xl border border-slate-200/70 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-extrabold text-slate-900 m-0">Salary Slab (Pay Cycle)</h4>
                          <p className="text-xs font-medium text-slate-500 mt-0.5 m-0">
                            Assign the salary slab in which this employee gets paid based on their position.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const suggested = suggestSalarySlab(formData.employmentStatus, formData.designation);
                            setFormData((prev) => ({ ...prev, salarySlab: suggested }));
                            toast.success(`Suggested slab ${suggested} based on ${formData.employmentStatus}${formData.designation ? ` / ${formData.designation}` : ''}`);
                          }}
                          className="px-3.5 py-2 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold hover:bg-indigo-100 transition-all cursor-pointer shrink-0"
                        >
                          Auto-Suggest by Position
                        </button>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        {SALARY_SLABS.map((slab) => {
                          const selected = formData.salarySlab === slab.value;
                          return (
                            <button
                              key={slab.value}
                              type="button"
                              onClick={() => setFormData((prev) => ({ ...prev, salarySlab: slab.value }))}
                              className={`text-left p-4 rounded-2xl border-2 transition-all cursor-pointer ${
                                selected
                                  ? 'border-indigo-600 bg-indigo-50/70 shadow-sm'
                                  : 'border-slate-200 bg-white hover:border-slate-300'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className={`text-sm font-extrabold ${selected ? 'text-indigo-700' : 'text-slate-900'}`}>
                                  Slab {slab.label}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    selected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {slab.value}
                                </span>
                              </div>
                              <p className="text-xs font-bold text-slate-700 mt-1 m-0">{slab.subtitle}</p>
                              <p className="text-[11px] font-medium text-slate-500 mt-1 m-0">{slab.description}</p>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Personal Bank Details */}
                    <div className="p-6 bg-white rounded-3xl border border-slate-200/80 space-y-4 shadow-sm">
                      <div>
                        <h4 className="text-sm font-extrabold text-slate-900 m-0">Personal Bank Details</h4>
                        <p className="text-xs font-medium text-slate-500 mt-0.5 m-0">
                          Employee&apos;s personal bank account information.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">Account Holder Name</label>
                          <input
                            type="text"
                            value={formData.bankDetails?.personal?.accountHolderName || ''}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                bankDetails: {
                                  ...prev.bankDetails,
                                  personal: { ...prev.bankDetails?.personal, accountHolderName: e.target.value },
                                },
                              }))
                            }
                            placeholder="As per bank passbook"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">Bank Name</label>
                          <input
                            type="text"
                            value={formData.bankDetails?.personal?.bankName || ''}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                bankDetails: {
                                  ...prev.bankDetails,
                                  personal: { ...prev.bankDetails?.personal, bankName: e.target.value },
                                },
                              }))
                            }
                            placeholder="e.g. HDFC Bank, SBI"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">Account Number</label>
                          <input
                            type="text"
                            value={formData.bankDetails?.personal?.accountNumber || ''}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                bankDetails: {
                                  ...prev.bankDetails,
                                  personal: { ...prev.bankDetails?.personal, accountNumber: e.target.value },
                                },
                              }))
                            }
                            placeholder="Enter account number"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">IFSC Code</label>
                          <input
                            type="text"
                            value={formData.bankDetails?.personal?.ifscCode || ''}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                bankDetails: {
                                  ...prev.bankDetails,
                                  personal: { ...prev.bankDetails?.personal, ifscCode: e.target.value.toUpperCase() },
                                },
                              }))
                            }
                            placeholder="e.g. HDFC0001234"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 uppercase outline-none focus:border-indigo-500 focus:bg-white"
                          />
                        </div>
                        <div className="md:col-span-2">
                          <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">Branch Name</label>
                          <input
                            type="text"
                            value={formData.bankDetails?.personal?.branchName || ''}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                bankDetails: {
                                  ...prev.bankDetails,
                                  personal: { ...prev.bankDetails?.personal, branchName: e.target.value },
                                },
                              }))
                            }
                            placeholder="Enter branch name"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Salary Account Bank Details (Enabled only when Permanent) */}
                    {(() => {
                      const isPermanent = formData.employmentStatus === 'Permanent';
                      return (
                        <div
                          className={`p-6 rounded-3xl border space-y-4 ${
                            isPermanent
                              ? 'bg-white border-emerald-200 shadow-sm'
                              : 'bg-slate-50 border-slate-200 opacity-85'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                              <h4 className="text-sm font-extrabold text-slate-900 m-0 flex items-center gap-2">
                                Salary Account Bank Details
                                {!isPermanent && <Lock size={14} className="text-amber-600" />}
                              </h4>
                              <p className="text-xs font-medium text-slate-500 mt-0.5 m-0">
                                Official salary account (enabled only when Employment Status is marked Permanent).
                              </p>
                            </div>
                            <span
                              className={`px-3 py-1 rounded-full text-[11px] font-bold self-start ${
                                isPermanent
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-amber-50 text-amber-800 border border-amber-200'
                              }`}
                            >
                              {isPermanent ? 'Permanent • Enabled' : `Locked (${formData.employmentStatus || 'Training'})`}
                            </span>
                          </div>

                          {!isPermanent && (
                            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-900">
                              Salary Account Bank Details are disabled until this employee&apos;s Employment Status is marked as <strong>Permanent</strong>.
                            </div>
                          )}

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">Account Holder Name</label>
                              <input
                                type="text"
                                disabled={!isPermanent}
                                value={formData.bankDetails?.salary?.accountHolderName || ''}
                                onChange={(e) =>
                                  setFormData((prev) => ({
                                    ...prev,
                                    bankDetails: {
                                      ...prev.bankDetails,
                                      salary: { ...prev.bankDetails?.salary, accountHolderName: e.target.value },
                                    },
                                  }))
                                }
                                placeholder="As per salary account"
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white disabled:opacity-60 disabled:cursor-not-allowed"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">Bank Name</label>
                              <input
                                type="text"
                                disabled={!isPermanent}
                                value={formData.bankDetails?.salary?.bankName || ''}
                                onChange={(e) =>
                                  setFormData((prev) => ({
                                    ...prev,
                                    bankDetails: {
                                      ...prev.bankDetails,
                                      salary: { ...prev.bankDetails?.salary, bankName: e.target.value },
                                    },
                                  }))
                                }
                                placeholder="e.g. HDFC Bank, ICICI"
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white disabled:opacity-60 disabled:cursor-not-allowed"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">Account Number</label>
                              <input
                                type="text"
                                disabled={!isPermanent}
                                value={formData.bankDetails?.salary?.accountNumber || ''}
                                onChange={(e) =>
                                  setFormData((prev) => ({
                                    ...prev,
                                    bankDetails: {
                                      ...prev.bankDetails,
                                      salary: { ...prev.bankDetails?.salary, accountNumber: e.target.value },
                                    },
                                  }))
                                }
                                placeholder="Enter salary account number"
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white disabled:opacity-60 disabled:cursor-not-allowed"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">IFSC Code</label>
                              <input
                                type="text"
                                disabled={!isPermanent}
                                value={formData.bankDetails?.salary?.ifscCode || ''}
                                onChange={(e) =>
                                  setFormData((prev) => ({
                                    ...prev,
                                    bankDetails: {
                                      ...prev.bankDetails,
                                      salary: { ...prev.bankDetails?.salary, ifscCode: e.target.value.toUpperCase() },
                                    },
                                  }))
                                }
                                placeholder="e.g. HDFC0001234"
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 uppercase outline-none focus:border-indigo-500 focus:bg-white disabled:opacity-60 disabled:cursor-not-allowed"
                              />
                            </div>
                            <div className="md:col-span-2">
                              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">Branch Name</label>
                              <input
                                type="text"
                                disabled={!isPermanent}
                                value={formData.bankDetails?.salary?.branchName || ''}
                                onChange={(e) =>
                                  setFormData((prev) => ({
                                    ...prev,
                                    bankDetails: {
                                      ...prev.bankDetails,
                                      salary: { ...prev.bankDetails?.salary, branchName: e.target.value },
                                    },
                                  }))
                                }
                                placeholder="Enter branch name"
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white disabled:opacity-60 disabled:cursor-not-allowed"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Statutory & Tax Details (EPF UAN, ESIC No, PAN No) */}
                    <div className="p-6 bg-white rounded-3xl border border-slate-200 shadow-sm space-y-4">
                      <div>
                        <h4 className="text-sm font-extrabold text-slate-900 m-0">Statutory &amp; Tax Details</h4>
                        <p className="text-xs font-medium text-slate-500 mt-0.5 m-0">
                          Employee EPF UAN, ESIC number, and PAN details synced with the employee master.
                        </p>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">EPF UAN</label>
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={12}
                            value={formData.uan || ''}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                uan: e.target.value.replace(/\D/g, '').slice(0, 12),
                              }))
                            }
                            placeholder="12-digit UAN"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">ESIC No.</label>
                          <input
                            type="text"
                            value={formData.esicNo || ''}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                esicNo: e.target.value,
                              }))
                            }
                            placeholder="Enter ESIC number"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">PAN No.</label>
                          <input
                            type="text"
                            maxLength={10}
                            value={formData.panNo || ''}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                panNo: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10),
                              }))
                            }
                            placeholder="e.g. ABCDE1234F"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 uppercase outline-none focus:border-indigo-500 focus:bg-white"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-4 pt-10">
                  <button type="button" onClick={() => setShowModal(false)} className="flex-1 bg-slate-50 text-slate-500 font-bold py-4 rounded-2xl hover:bg-slate-100 transition-all">Discard</button>
                  <button type="submit" disabled={saving} className="flex-[2] bg-indigo-600 text-white font-bold py-4 rounded-2xl shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all flex items-center justify-center gap-3">
                    {saving ? <Loader2 size={20} className="animate-spin" /> : <Save size={20} />}
                    {saving ? 'Saving...' : (editingEmployee ? 'Update Profile' : 'Create Account')}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {confirmData.show && (
          <div className="fixed inset-0 z-[3000] flex items-start justify-center bg-slate-900/60 backdrop-blur-sm p-4 pt-20">
            <motion.div initial={{ opacity: 0, scale: 0.9, y: -20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.9, y: -20 }} className="bg-white rounded-[2.5rem] p-10 w-full max-w-[380px] text-center shadow-2xl">
              <div className="w-20 h-20 rounded-3xl mx-auto mb-8 flex items-center justify-center bg-indigo-50 text-indigo-600">
                <AlertCircle size={40} />
              </div>
              <h4 className="text-xl font-bold text-slate-900 mb-3 tracking-tighter">Are you sure?</h4>
              <p className="text-slate-500 text-sm font-bold leading-relaxed mb-10 px-4">{confirmData.message}</p>
              <div className="flex gap-4">
                <button className="flex-1 bg-slate-50 text-slate-500 font-bold py-4 rounded-2xl hover:bg-slate-100 transition-all" onClick={() => setConfirmData({ ...confirmData, show: false })}>Cancel</button>
                <button className="flex-1 bg-indigo-600 text-white font-bold py-4 rounded-2xl hover:bg-indigo-700 transition-all shadow-lg" onClick={executeConfirmedAction}>Confirm</button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showSuccessModal && successData && (
          <div className="fixed inset-0 z-[4000] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="bg-white rounded-[2.5rem] p-8 w-full max-w-[450px] shadow-2xl relative overflow-hidden text-center"
            >
              <div className="absolute top-0 left-0 w-full h-2 bg-gradient-to-r from-indigo-500 to-purple-500"></div>

              <div className="flex justify-between items-start mb-6">
                <div className="bg-emerald-50 text-emerald-600 p-3 rounded-2xl">
                  <UserPlus size={24} />
                </div>
                <button
                  onClick={() => {
                    setShowSuccessModal(false);
                    navigate('/org-chart');
                  }}
                  className="bg-slate-50 p-2 rounded-xl text-slate-400 hover:text-slate-600 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              <h3 className="text-2xl font-bold text-slate-900 mb-2 tracking-tight">Profile Created!</h3>
              <p className="text-slate-500 text-sm font-bold mb-6">Share these credentials with the employee</p>

              <div className="bg-slate-50 rounded-3xl p-6 mb-8 border border-slate-100 space-y-4 text-left">
                <div className="space-y-1">
                  <p className="text-[10px] font-bold text-slate-400  tracking-widest">Employee Info</p>
                  <p className="text-sm font-bold text-slate-800">Hi {successData.name}</p>
                  <p className="text-[13px] font-bold text-slate-600">Your profile has been created</p>
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-200/60">
                  <p className="text-[10px] font-bold text-slate-400  tracking-widest">Download Links</p>
                  <div className="space-y-1.5">
                    <p className="text-[12px] font-bold text-indigo-600 leading-tight">Android: <span className="text-slate-500 underline text-[11px] break-all">{downloadLinks.androidApkUrl || import.meta.env.VITE_ANDROID_APK_URL}</span></p>
                    <p className="text-[12px] font-bold text-indigo-600 leading-tight">iOS: <span className="text-slate-500 underline text-[11px] break-all">{downloadLinks.iosAppUrl || import.meta.env.VITE_IOS_APP_URL}</span></p>
                  </div>
                </div>

                {(() => {
                  const companyCodeDisplay = successData?.companyCode || successData?.companyId?.companyCode || successData?.companyId?.code || user?.companyCode || user?.company?.companyCode || user?.company?.code || user?.companyId?.companyCode || user?.companyId?.code || localStorage.getItem('selectedCompanyCode') || '';
                  const empIdDisplay = successData.employeeIdCode || successData.employeeId || successData._id || 'Generating...';

                  return (
                    <div className="space-y-2 pt-2 border-t border-slate-200/60">
                      <p className="text-[10px] font-bold text-slate-400 tracking-widest">Login Credentials</p>
                      <div>
                        <p className="text-[10px] font-bold text-slate-400">Company Code</p>
                        <p className="text-xs font-bold text-indigo-600 tracking-wider font-mono">{companyCodeDisplay || 'N/A'}</p>
                      </div>
                      <div className="pt-2">
                        <p className="text-[10px] font-bold text-slate-400">Emp ID</p>
                        <p className="text-xs font-bold text-slate-800 break-all">{empIdDisplay}</p>
                      </div>
                      <div className="pt-2">
                        <p className="text-[10px] font-bold text-slate-400">User Identifiers</p>
                        <p className="text-xs font-bold text-slate-800">{successData.email} / {successData.mobile}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold text-slate-400 pt-2">Password</p>
                        <p className="text-xs font-bold text-slate-800">{successData.password || 'password123'}</p>
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="flex gap-3">
                <button
                  onClick={() => {
                    const websiteLink = window.location.origin;
                    const apkUrl = downloadLinks.androidApkUrl || import.meta.env.VITE_ANDROID_APK_URL || '';
                    const iosUrl = downloadLinks.iosAppUrl || import.meta.env.VITE_IOS_APP_URL || '';
                    const companyCodeDisplay = successData?.companyCode || successData?.companyId?.companyCode || successData?.companyId?.code || user?.companyCode || user?.company?.companyCode || user?.company?.code || user?.companyId?.companyCode || user?.companyId?.code || localStorage.getItem('selectedCompanyCode') || '';
                    const empIdDisplay = successData.employeeIdCode || successData.employeeId || successData._id;
                    const shareText = `*Geo-Attendance HRMS*\n${websiteLink}\n\nHi ${successData.name}\nYour profile has been created successfully.\n\n*Download App:*\nAndroid: ${apkUrl}\niOS: ${iosUrl}\n\n*Login Credentials:*\nCompany Code: ${companyCodeDisplay}\nEmp ID: ${empIdDisplay}\nUser: ${successData.email} / ${successData.mobile}\nPassword: ${successData.password || 'password123'}\n\n_Keep your credentials secure._`;
                    navigator.clipboard.writeText(shareText);
                    toast.success('Credentials copied to clipboard');
                    setShowSuccessModal(false);
                    navigate('/org-chart');
                  }}
                  className="flex-1 bg-indigo-600 text-white font-bold py-4 rounded-2xl hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-200 flex items-center justify-center gap-2"
                >
                  <Copy size={18} />
                  Copy Info
                </button>
                <button
                  onClick={() => {
                    const websiteLink = window.location.origin;
                    const apkUrl = downloadLinks.androidApkUrl || import.meta.env.VITE_ANDROID_APK_URL || '';
                    const iosUrl = downloadLinks.iosAppUrl || import.meta.env.VITE_IOS_APP_URL || '';
                    const companyCodeDisplay = successData?.companyCode || successData?.companyId?.companyCode || successData?.companyId?.code || user?.companyCode || user?.company?.companyCode || user?.company?.code || user?.companyId?.companyCode || user?.companyId?.code || localStorage.getItem('selectedCompanyCode') || '';
                    const empIdDisplay = successData.employeeIdCode || successData.employeeId || successData._id;
                    const shareText = `*Geo-Attendance HRMS*\n${websiteLink}\n\nHi ${successData.name}\nYour profile has been created successfully.\n\n*Download App:*\nAndroid: ${apkUrl}\niOS: ${iosUrl}\n\n*Login Credentials:*\nCompany Code: ${companyCodeDisplay}\nEmp ID: ${empIdDisplay}\nUser: ${successData.email} / ${successData.mobile}\nPassword: ${successData.password || 'password123'}\n\n_Keep your credentials secure._`;
                    if (navigator.share) {
                      navigator.share({
                        title: 'Employee Credentials - Geo HRMS',
                        text: shareText
                      }).catch(() => { });
                    } else {
                      window.open(`https://wa.me/?text=${encodeURIComponent(shareText)}`, '_blank');
                    }
                    setShowSuccessModal(false);
                    navigate('/org-chart');
                  }}
                  className="flex-1 bg-emerald-600 text-white font-bold py-4 rounded-2xl hover:bg-emerald-700 transition-all shadow-lg shadow-emerald-200 flex items-center justify-center gap-2"
                >
                  <Share2 size={18} />
                  Share
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {showFormatModal && (
          <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-white w-full max-w-2xl rounded-3xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
            >
              <div className="px-8 py-6 border-b border-slate-100 flex justify-between items-center">
                <div>
                  <h3 className="text-xl font-bold text-slate-900 tracking-tighter m-0">
                    Employee Import Format
                  </h3>
                  <p className="text-slate-400 text-[10px] font-bold tracking-widest mt-1">
                    EXCEL/XLSX Column mapping
                  </p>
                </div>
                <button
                  onClick={() => setShowFormatModal(false)}
                  className="w-10 h-10 rounded-xl bg-slate-50 text-slate-400 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500 transition-all"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="p-8 space-y-6">
                <div className="bg-slate-50 rounded-2xl p-6 border border-slate-100">
                  <table className="w-full text-center text-sm">
                    <thead>
                      <tr className="text-slate-400 text-[10px] font-extrabold tracking-widest">
                        <th className="pb-4 border border-slate-200 px-3 py-3">COLUMN NAME</th>
                        <th className="pb-4 border border-slate-200 px-3 py-3">EXAMPLE VALUE</th>
                        <th className="pb-4 border border-slate-200 px-3 py-3">DESCRIPTION</th>
                      </tr>
                    </thead>
                    <tbody className="text-slate-700 font-bold">
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Full Name</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">John Doe</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Full name of employee</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Email</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">john@company.com</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Official email address</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Contact Number</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">9876543210</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">10-digit mobile number</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Gender</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">Male</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Male / Female</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Shift</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">General</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Assigned shift</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Department</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">IT</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Assigned department</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Designation</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">Developer</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Assigned designation</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Present Working Place</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">Main Office</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Assigned location</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Emp ID / Role Code</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">EMP001 / TCIT1</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Optional Employee ID &amp; Role Code</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Address / Date of Birth / Blood Group</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">Pune / 15 Aug 1995 / O+</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Personal profile details (optional)</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Reference 1 &amp; Reference 2 (Name / Number)</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">Ramesh / 9876543210</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Supports separate Name/Number or combined Name (Number)</td>
                      </tr>
                      <tr>
                        <td className="py-3 text-indigo-600 border border-slate-200 px-2 ">Joining Date / Employment Status</td>
                        <td className="py-3 border border-slate-200 px-2 text-xs">01 Jan 2025 / Permanent</td>
                        <td className="py-3 text-[11px] font-medium text-slate-500 border border-slate-200 px-2 ">Joining date &amp; Training / Probation / Permanent</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="text-[11px] font-semibold text-slate-500 m-0">
                  Existing employees are never overwritten — re-uploading an exported sheet only fills missing fields and never touches documents, passwords, or existing data.
                </p>

                <div className="flex justify-end gap-3">
                  <button
                    onClick={() => setShowFormatModal(false)}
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
    </div>
  );
};

export default Employees;
