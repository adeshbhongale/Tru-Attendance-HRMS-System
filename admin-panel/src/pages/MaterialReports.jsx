import {
  ArrowLeft,
  Barcode,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  FileText,
  Filter,
  Layers,
  Loader2,
  Package,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import SearchableDropdown from '../components/SearchableDropdown';

const formatDateDisplay = (dateVal) => {
  if (!dateVal) return '—';
  try {
    const dt = new Date(dateVal);
    if (Number.isNaN(dt.getTime())) return '—';
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch (_) {
    return '—';
  }
};

const toISODate = (d) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const humanize = (s) => {
  if (!s) return '—';
  return String(s)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
};

const getStatusPillClass = (status) => {
  const s = String(status || '').toLowerCase().trim();
  if (['active'].includes(s)) return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (['closed', 'completed', 'approved'].includes(s)) return 'bg-slate-100 text-slate-700 border-slate-200';
  if (['returned', 'partially_returned', 'ready_for_return_checklist'].includes(s)) return 'bg-amber-50 text-amber-700 border-amber-200';
  if (['dispatched', 'handler_assigned', 'store_accepted'].includes(s)) return 'bg-indigo-50 text-indigo-700 border-indigo-200';
  if (['rejected', 'cancelled'].includes(s)) return 'bg-rose-50 text-rose-700 border-rose-200';
  if (['submitted', 'tl_approved', 'mgt_approved', 'pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(s)) {
    return 'bg-sky-50 text-sky-700 border-sky-200';
  }
  return 'bg-slate-50 text-slate-600 border-slate-200';
};

const getConversionPillClass = (convType) => {
  if (convType === 'Invoice') return 'bg-blue-50 text-blue-700 border-blue-200';
  if (convType === 'DC FOC') return 'bg-pink-50 text-pink-700 border-pink-200';
  if (convType === 'DC Internal') return 'bg-violet-50 text-violet-700 border-violet-200';
  return 'bg-slate-50 text-slate-500 border-slate-200';
};

const DATE_PRESETS = [
  { key: 'all', label: 'All Time' },
  { key: 'today', label: 'Today' },
  { key: 'last_7', label: 'Last 7 Days' },
  { key: 'this_month', label: 'This Month' },
  { key: 'last_30', label: 'Last 30 Days' },
];

const RDC_STATUS_OPTIONS = [
  { value: 'active_open', label: 'Active / Open' },
  { value: 'pending', label: 'Pending Approval / Store' },
  { value: 'in_transit', label: 'Dispatched / In Transit' },
  { value: 'partially_returned', label: 'Partially Returned' },
  { value: 'closed', label: 'Closed / Completed' },
  { value: 'rejected', label: 'Rejected / Cancelled' },
];

const BARCODE_STATUS_OPTIONS = [
  { value: 'Active', label: 'Active' },
  { value: 'Returned', label: 'Returned' },
  { value: 'Closed', label: 'Closed' },
  { value: 'Merged', label: 'Merged' },
  { value: 'Exchanged', label: 'Exchanged' },
  { value: 'Split', label: 'Split' },
  { value: 'Transfer Pending', label: 'Transfer Pending' },
  { value: 'Return Pending', label: 'Return Pending' },
  { value: 'Close Pending', label: 'Close Pending' },
];

const DOC_TYPE_OPTIONS = [
  { value: 'rdc_only', label: 'RDC Only (Not Converted)' },
  { value: 'dc_all', label: 'All Conversions (DC / Invoice)' },
  { value: 'DC Internal', label: 'DC Internal' },
  { value: 'DC FOC', label: 'DC FOC' },
  { value: 'Invoice', label: 'Invoice' },
];

const MaterialReports = () => {
  const navigate = useNavigate();

  const [mode, setMode] = useState('rdc_only');
  const [datePreset, setDatePreset] = useState('all');
  const [filters, setFilters] = useState({
    startDate: '',
    endDate: '',
    employeeId: 'ALL',
    department: 'ALL',
    status: 'ALL',
    barcodeStatus: 'ALL',
    documentType: 'ALL',
    customer: 'ALL',
    printerType: 'ALL',
    search: '',
  });
  const [searchDraft, setSearchDraft] = useState('');
  const [page, setPage] = useState(1);
  const [limit] = useState(25);

  const [loading, setLoading] = useState(true);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const [rows, setRows] = useState([]);
  const [canViewInvoice, setCanViewInvoice] = useState(false);
  const [summary, setSummary] = useState({
    totalRDCs: 0,
    activeRDCs: 0,
    pendingRDCs: 0,
    closedRDCs: 0,
    rejectedRDCs: 0,
    totalBarcodes: 0,
    activeBarcodes: 0,
    returnedBarcodes: 0,
    closedBarcodes: 0,
    dcInternalCount: 0,
    dcFocCount: 0,
    invoiceCount: 0,
    totalEmployees: 0,
  });
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, totalPages: 1 });
  const [filterOptions, setFilterOptions] = useState({
    employees: [],
    departments: [],
    customers: [],
    printerTypes: [],
  });
  const optionsLoadedRef = useRef(false);

  // Debounce search text into filters.search
  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((prev) => (prev.search === searchDraft ? prev : { ...prev, search: searchDraft }));
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchDraft]);

  const buildQueryParams = useCallback(
    (extra = {}) => {
      const params = {
        mode,
        scope: 'all',
        page,
        limit,
        ...extra,
      };
      if (filters.startDate) params.startDate = filters.startDate;
      if (filters.endDate) params.endDate = filters.endDate;
      if (filters.employeeId && filters.employeeId !== 'ALL') params.employeeId = filters.employeeId;
      if (filters.department && filters.department !== 'ALL') params.department = filters.department;
      if (filters.status && filters.status !== 'ALL') params.status = filters.status;
      if (filters.barcodeStatus && filters.barcodeStatus !== 'ALL') params.barcodeStatus = filters.barcodeStatus;
      if (filters.documentType && filters.documentType !== 'ALL') params.documentType = filters.documentType;
      if (filters.customer && filters.customer !== 'ALL') params.customer = filters.customer;
      if (filters.printerType && filters.printerType !== 'ALL') params.printerType = filters.printerType;
      if (filters.search && filters.search.trim()) params.search = filters.search.trim();
      return params;
    },
    [mode, page, limit, filters]
  );

  // Load data on-demand ONLY when this Reports page is open and filters/mode/page change
  const fetchReport = useCallback(
    async (forceOptions = false) => {
      try {
        setLoading(true);
        const wantOptions = forceOptions || !optionsLoadedRef.current;
        const res = await api.get('/material/reports/unified', {
          params: buildQueryParams(wantOptions ? { includeOptions: 'true' } : {}),
        });
        const payload = res.data || {};
        setRows(Array.isArray(payload.data) ? payload.data : []);
        if (payload.summary) setSummary(payload.summary);
        if (payload.pagination) setPagination(payload.pagination);
        if (typeof payload.canViewInvoice === 'boolean') setCanViewInvoice(payload.canViewInvoice);
        if (payload.filterOptions) {
          setFilterOptions({
            employees: payload.filterOptions.employees || [],
            departments: payload.filterOptions.departments || [],
            customers: payload.filterOptions.customers || [],
            printerTypes: payload.filterOptions.printerTypes || [],
          });
          optionsLoadedRef.current = true;
        }
      } catch (err) {
        console.error('Failed to fetch material report:', err);
        toast.error(err.response?.data?.message || 'Failed to load material report');
      } finally {
        setLoading(false);
      }
    },
    [buildQueryParams]
  );

  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  const applyDatePreset = (presetKey) => {
    setDatePreset(presetKey);
    const now = new Date();
    let startDate = '';
    let endDate = '';

    if (presetKey === 'today') {
      startDate = toISODate(now);
      endDate = toISODate(now);
    } else if (presetKey === 'last_7') {
      const past = new Date(now);
      past.setDate(now.getDate() - 6);
      startDate = toISODate(past);
      endDate = toISODate(now);
    } else if (presetKey === 'this_month') {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      startDate = toISODate(first);
      endDate = toISODate(now);
    } else if (presetKey === 'last_30') {
      const past = new Date(now);
      past.setDate(now.getDate() - 29);
      startDate = toISODate(past);
      endDate = toISODate(now);
    }

    setFilters((prev) => ({ ...prev, startDate, endDate }));
    setPage(1);
  };

  const updateFilter = (key, val) => {
    if (key === 'startDate' || key === 'endDate') setDatePreset('custom');
    setFilters((prev) => ({ ...prev, [key]: val }));
    setPage(1);
  };

  const activeFiltersCount = useMemo(() => {
    return [
      filters.startDate,
      filters.endDate,
      filters.employeeId !== 'ALL' ? filters.employeeId : '',
      filters.department !== 'ALL' ? filters.department : '',
      filters.status !== 'ALL' ? filters.status : '',
      filters.barcodeStatus !== 'ALL' ? filters.barcodeStatus : '',
      filters.documentType !== 'ALL' ? filters.documentType : '',
      filters.customer !== 'ALL' ? filters.customer : '',
      filters.printerType !== 'ALL' ? filters.printerType : '',
      filters.search,
    ].filter(Boolean).length;
  }, [filters]);

  const resetFilters = () => {
    setDatePreset('all');
    setSearchDraft('');
    setFilters({
      startDate: '',
      endDate: '',
      employeeId: 'ALL',
      department: 'ALL',
      status: 'ALL',
      barcodeStatus: 'ALL',
      documentType: 'ALL',
      customer: 'ALL',
      printerType: 'ALL',
      search: '',
    });
    setPage(1);
  };

  const triggerBlobDownload = (blobData, mimeType, filename) => {
    const blob = new Blob([blobData], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportExcel = async () => {
    try {
      setExportingExcel(true);
      const res = await api.get('/material/reports/unified/export-excel', {
        params: buildQueryParams({ page: undefined, limit: undefined }),
        responseType: 'blob',
      });
      const dateTag = new Date().toISOString().slice(0, 10);
      triggerBlobDownload(
        res.data,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        `Material_Report_${mode}_${dateTag}.xlsx`
      );
      toast.success('Excel report downloaded successfully');
    } catch (err) {
      console.error('Excel export failed:', err);
      toast.error('Failed to export Excel report');
    } finally {
      setExportingExcel(false);
    }
  };

  const handleExportPdf = async () => {
    try {
      setExportingPdf(true);
      const res = await api.get('/material/reports/unified/export-pdf', {
        params: buildQueryParams({ page: undefined, limit: undefined }),
        responseType: 'blob',
      });
      const dateTag = new Date().toISOString().slice(0, 10);
      triggerBlobDownload(
        res.data,
        'application/pdf',
        `Material_Report_${mode}_${dateTag}.pdf`
      );
      toast.success('PDF report downloaded successfully');
    } catch (err) {
      console.error('PDF export failed:', err);
      toast.error('Failed to export PDF report');
    } finally {
      setExportingPdf(false);
    }
  };

  const employeeDropdownOptions = useMemo(
    () =>
      filterOptions.employees.map((e) => ({
        value: e._id,
        label: e.name,
        sublabel: e.employeeIdCode ? `(${e.employeeIdCode})` : '',
      })),
    [filterOptions.employees]
  );

  const departmentDropdownOptions = useMemo(
    () => filterOptions.departments.map((d) => ({ value: d._id, label: d.name })),
    [filterOptions.departments]
  );

  const customerDropdownOptions = useMemo(
    () => filterOptions.customers.map((c) => ({ value: c, label: c })),
    [filterOptions.customers]
  );

  const printerDropdownOptions = useMemo(
    () => filterOptions.printerTypes.map((p) => ({ value: p, label: p })),
    [filterOptions.printerTypes]
  );

  const handleDrillIntoEmployee = (empId) => {
    if (!empId) return;
    setFilters((prev) => ({ ...prev, employeeId: empId }));
    setMode('with_dc_invoice');
    setPage(1);
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-5 animate-fade-in">
      {/* Header Card */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <button
            type="button"
            onClick={() => navigate('/material-movement-dashboard')}
            className="w-10 h-10 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            title="Back to Material Movement"
          >
            <ArrowLeft size={18} />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                Material Movement Reports
              </h1>
              <span className="hidden sm:inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100">
                Excel &amp; PDF
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              Filter by employee, date, department, customer, status, or conversion type and export styled Excel or PDF reports.
            </p>
          </div>
        </div>

        {/* Action Buttons matching ExpenseReportPage style */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => fetchReport(true)}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={exportingExcel || loading}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-colors cursor-pointer disabled:opacity-60"
          >
            {exportingExcel ? <Loader2 size={15} className="animate-spin" /> : <FileSpreadsheet size={15} />}
            {exportingExcel ? 'Exporting Excel...' : 'Export Excel'}
          </button>

          <button
            type="button"
            onClick={handleExportPdf}
            disabled={exportingPdf || loading}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors cursor-pointer disabled:opacity-60"
          >
            {exportingPdf ? <Loader2 size={15} className="animate-spin" /> : <FileText size={15} />}
            {exportingPdf ? 'Exporting PDF...' : 'Export PDF'}
          </button>
        </div>
      </div>

      {/* Report Mode Switcher Tabs */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-2 flex flex-wrap gap-2">
        {[
          {
            key: 'rdc_only',
            label: 'Whole RDC Transactions',
            desc: '1 row per RDC summary',
            icon: Package,
          },
          {
            key: 'with_dc_invoice',
            label: 'All Transactions with DC / Invoice',
            desc: 'Every barcode + DC Internal / FOC / Invoice',
            icon: Receipt,
          },
          {
            key: 'employee_summary',
            label: 'Employee-Wise Summary',
            desc: 'Per-employee counts & overdue items',
            icon: Users,
          },
        ].map((tab) => {
          const TabIcon = tab.icon;
          const active = mode === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setMode(tab.key);
                setPage(1);
              }}
              className={`flex-1 min-w-[200px] flex items-center gap-3 px-4 py-3 rounded-xl text-left transition-all cursor-pointer border ${
                active
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                  : 'bg-slate-50/70 text-slate-700 border-transparent hover:bg-slate-100'
              }`}
            >
              <div
                className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                  active ? 'bg-white/15 text-white' : 'bg-white text-indigo-600 border border-slate-200'
                }`}
              >
                <TabIcon size={18} />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold truncate">{tab.label}</div>
                <div className={`text-[11px] truncate ${active ? 'text-indigo-100' : 'text-slate-500'}`}>
                  {tab.desc}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Compact KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total RDCs', value: summary.totalRDCs, sub: `${summary.activeRDCs} open`, icon: Package, color: 'text-indigo-600 bg-indigo-50 border-indigo-100' },
          { label: 'Total Barcodes', value: summary.totalBarcodes, sub: `${summary.closedBarcodes} closed`, icon: Barcode, color: 'text-sky-600 bg-sky-50 border-sky-100' },
          { label: 'Active Items', value: summary.activeBarcodes, sub: 'In circulation', icon: CheckCircle2, color: 'text-emerald-600 bg-emerald-50 border-emerald-100' },
          { label: 'Returned', value: summary.returnedBarcodes, sub: 'Back to store', icon: RotateCcw, color: 'text-amber-600 bg-amber-50 border-amber-100' },
          { label: 'DC Int / FOC', value: `${summary.dcInternalCount} / ${summary.dcFocCount}`, sub: 'Internal / FOC', icon: Layers, color: 'text-violet-600 bg-violet-50 border-violet-100' },
          { label: 'Invoices', value: summary.invoiceCount, sub: 'Converted', icon: Receipt, color: 'text-blue-600 bg-blue-50 border-blue-100' },
        ].map((kpi) => {
          const KpiIcon = kpi.icon;
          return (
            <div
              key={kpi.label}
              className="bg-white rounded-xl border border-slate-200/80 shadow-2xs px-3.5 py-3 flex items-center justify-between gap-2.5"
            >
              <div className="min-w-0">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider truncate">{kpi.label}</p>
                <p className="text-lg font-bold text-slate-900 leading-tight mt-0.5">{kpi.value}</p>
                <p className="text-[10px] text-slate-400 mt-0.5 truncate">{kpi.sub}</p>
              </div>
              <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${kpi.color}`}>
                <KpiIcon size={16} />
              </div>
            </div>
          );
        })}
      </div>

      {/* Filters Panel */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2">
            <Filter size={16} className="text-indigo-600" />
            <h2 className="text-sm font-bold text-slate-800">Report Filters</h2>
            {activeFiltersCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                {activeFiltersCount} active
              </span>
            )}
          </div>

          {/* Quick Date Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            {DATE_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => applyDatePreset(p.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer border ${
                  datePreset === p.key
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {p.label}
              </button>
            ))}
            {activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 transition-colors cursor-pointer"
              >
                <X size={13} />
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Filter Inputs Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Search Input */}
          <div className="relative">
            <Search size={15} className="text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              placeholder="Search RDC, barcode, material, voucher..."
              className="w-full h-[40px] bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-8 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none"
            />
            {searchDraft && (
              <button
                type="button"
                onClick={() => setSearchDraft('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Date From */}
          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 h-[40px]">
            <Calendar size={14} className="text-slate-400 shrink-0" />
            <span className="text-[11px] font-semibold text-slate-400 shrink-0">From</span>
            <input
              type="date"
              value={filters.startDate}
              onChange={(e) => updateFilter('startDate', e.target.value)}
              className="flex-1 bg-transparent text-xs font-medium text-slate-700 outline-none min-w-0"
            />
          </div>

          {/* Date To */}
          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 h-[40px]">
            <Calendar size={14} className="text-slate-400 shrink-0" />
            <span className="text-[11px] font-semibold text-slate-400 shrink-0">To</span>
            <input
              type="date"
              value={filters.endDate}
              onChange={(e) => updateFilter('endDate', e.target.value)}
              className="flex-1 bg-transparent text-xs font-medium text-slate-700 outline-none min-w-0"
            />
          </div>

          {/* Employee */}
          <SearchableDropdown
            options={employeeDropdownOptions}
            value={filters.employeeId}
            onChange={(val) => updateFilter('employeeId', val)}
            placeholder="All Employees"
            searchPlaceholder="Search employee..."
            allOption={{ label: 'All Employees', value: 'ALL' }}
            icon={Users}
          />

          {/* Department */}
          <SearchableDropdown
            options={departmentDropdownOptions}
            value={filters.department}
            onChange={(val) => updateFilter('department', val)}
            placeholder="All Departments"
            searchPlaceholder="Search department..."
            allOption={{ label: 'All Departments', value: 'ALL' }}
            icon={Building2}
          />

          {/* RDC Status */}
          <SearchableDropdown
            options={RDC_STATUS_OPTIONS}
            value={filters.status}
            onChange={(val) => updateFilter('status', val)}
            placeholder="All RDC Statuses"
            searchPlaceholder="Search status..."
            allOption={{ label: 'All RDC Statuses', value: 'ALL' }}
            icon={Clock}
          />

          {/* Barcode Status */}
          <SearchableDropdown
            options={BARCODE_STATUS_OPTIONS}
            value={filters.barcodeStatus}
            onChange={(val) => updateFilter('barcodeStatus', val)}
            placeholder="All Barcode Statuses"
            searchPlaceholder="Search barcode status..."
            allOption={{ label: 'All Barcode Statuses', value: 'ALL' }}
            icon={Barcode}
          />

          {/* Document / Conversion Type */}
          <SearchableDropdown
            options={DOC_TYPE_OPTIONS}
            value={filters.documentType}
            onChange={(val) => updateFilter('documentType', val)}
            placeholder="All Document Types"
            searchPlaceholder="Search doc type..."
            allOption={{ label: 'All Document Types', value: 'ALL' }}
            icon={Receipt}
          />

          {/* Customer */}
          <SearchableDropdown
            options={customerDropdownOptions}
            value={filters.customer}
            onChange={(val) => updateFilter('customer', val)}
            placeholder="All Customers"
            searchPlaceholder="Search customer..."
            allOption={{ label: 'All Customers', value: 'ALL' }}
            icon={Building2}
          />

          {/* Printer Type */}
          <SearchableDropdown
            options={printerDropdownOptions}
            value={filters.printerType}
            onChange={(val) => updateFilter('printerType', val)}
            placeholder="All Printer Types"
            searchPlaceholder="Search printer type..."
            allOption={{ label: 'All Printer Types', value: 'ALL' }}
            icon={Printer}
          />
        </div>
      </div>

      {/* Data Table Card */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50/80 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold text-slate-700">
            Showing <span className="text-indigo-700">{rows.length}</span> of{' '}
            <span className="text-slate-900">{pagination.total}</span> matching record{pagination.total === 1 ? '' : 's'}
          </div>
          <div className="text-[11px] text-slate-500">
            Exports include all {pagination.total} filtered record{pagination.total === 1 ? '' : 's'}
          </div>
        </div>

        {loading ? (
          <div className="py-20 flex flex-col items-center justify-center gap-3 text-slate-500">
            <Loader2 size={28} className="animate-spin text-indigo-600" />
            <p className="text-sm font-medium">Loading report data...</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="py-16 px-6 text-center">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
              <Package size={22} />
            </div>
            <p className="text-sm font-bold text-slate-700">No matching records found</p>
            <p className="text-xs text-slate-500 mt-1">Try adjusting your date range or filters.</p>
            {activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="mt-4 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition-colors cursor-pointer"
              >
                Reset All Filters
              </button>
            )}
          </div>
        ) : (
          <div className="p-4">
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              {/* MODE 1: WHOLE RDC TRANSACTIONS */}
              {mode === 'rdc_only' && (
                <table className="w-full min-w-[1180px] text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-100/90 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap">RDC No.</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap">Date</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[155px]">Requester</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[140px]">Department</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[180px]">Customer(s)</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[230px]">Materials &amp; Qty</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Barcodes</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Act / Ret / Conv</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap">Exp. Return</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 text-center whitespace-nowrap">Status</th>
                      <th className="py-3 px-3.5 border-b border-slate-200 whitespace-nowrap">Tally Voucher</th>
                    </tr>
                  </thead>
                  <tbody className="text-xs">
                    {rows.map((r, idx) => (
                      <tr
                        key={r.id}
                        className={`${idx % 2 === 1 ? 'bg-slate-50/50' : 'bg-white'} hover:bg-indigo-50/35 transition-colors`}
                      >
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top font-bold whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => navigate(`/transactions/${r.transactionDbId}`)}
                            className="text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer text-left"
                          >
                            {r.transactionId}
                          </button>
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-slate-600 whitespace-nowrap">
                          {formatDateDisplay(r.date)}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top">
                          <div className="font-semibold text-slate-800 leading-snug">{r.requesterName}</div>
                          {r.requesterCode && (
                            <div className="text-[11px] font-mono text-slate-400 mt-1">{r.requesterCode}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-slate-600 leading-snug">
                          {r.departmentName}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-slate-700 leading-snug break-words max-w-[220px]">
                          {r.customers}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-slate-700 leading-relaxed break-words max-w-[280px]">
                          {r.materialsSummary}
                        </td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-top text-center font-bold text-slate-800">
                          {r.totalBarcodes}
                        </td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-top text-center whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 bg-slate-100/80 border border-slate-200 px-2 py-0.5 rounded-lg">
                            <span className="text-emerald-700 font-bold">{r.activeBarcodes}</span>
                            <span className="text-slate-300">/</span>
                            <span className="text-amber-700 font-bold">{r.returnedBarcodes}</span>
                            <span className="text-slate-300">/</span>
                            <span className="text-blue-700 font-bold">{r.convertedBarcodes}</span>
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-slate-600 whitespace-nowrap">
                          {formatDateDisplay(r.expectedReturnDate)}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-center whitespace-nowrap">
                          <span className={`inline-flex px-2.5 py-1 rounded-full text-[11px] font-semibold border ${getStatusPillClass(r.status)}`}>
                            {humanize(r.status)}
                          </span>
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-slate-200 align-top font-mono text-[11px] text-slate-700 whitespace-nowrap">
                          {r.tallyDispatchVoucher}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {/* MODE 2: ALL TRANSACTIONS WITH DC / INVOICE */}
              {mode === 'with_dc_invoice' && (
                <table className="w-full min-w-[1380px] text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-100/90 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap">RDC No.</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap">Date</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap">Barcode</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[200px]">Material</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[215px]">Requester / Owner</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[185px]">Customer</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[120px]">Printer</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">BC Status</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Conversion</th>
                      {canViewInvoice && (
                        <th className="py-3 px-3.5 border-b border-r border-slate-200 text-center whitespace-nowrap">DC / Invoice No.</th>
                      )}
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[165px]">Tally Vouchers</th>
                      <th className="py-3 px-3.5 border-b border-slate-200 whitespace-nowrap min-w-[130px]">Closed / By</th>
                    </tr>
                  </thead>
                  <tbody className="text-xs">
                    {rows.map((d, idx) => (
                      <tr
                        key={d.id}
                        className={`${idx % 2 === 1 ? 'bg-slate-50/50' : 'bg-white'} hover:bg-indigo-50/35 transition-colors`}
                      >
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top font-bold whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => navigate(`/transactions/${d.transactionDbId}`)}
                            className="text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
                          >
                            {d.transactionId}
                          </button>
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-slate-600 whitespace-nowrap">
                          {formatDateDisplay(d.rdcDate)}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top font-mono font-bold whitespace-nowrap">
                          {d.barcode && d.barcode !== 'Not Dispatched' ? (
                            <button
                              type="button"
                              onClick={() => navigate(`/barcodes/${encodeURIComponent(d.barcode)}`)}
                              className="inline-flex px-2 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 text-slate-900 hover:text-indigo-700 border border-slate-200 transition-colors cursor-pointer"
                            >
                              {d.barcode}
                            </button>
                          ) : (
                            <span className="text-slate-400 font-normal italic">{d.barcode}</span>
                          )}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top font-semibold text-slate-800 leading-relaxed break-words max-w-[240px]">
                          {d.materialName}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top">
                          <div className="space-y-1.5">
                            <div>
                              <span className="text-[10px] font-bold uppercase tracking-wide text-slate-400 mr-1.5">Req:</span>
                              <span className="font-semibold text-slate-800 leading-snug">{d.requesterName}</span>
                            </div>
                            {d.currentOwnerName && d.currentOwnerName !== '—' && d.currentOwnerName !== d.requesterName && (
                              <div className="leading-snug break-words">
                                <span className="text-[10px] font-bold uppercase tracking-wide text-indigo-500 mr-1.5">Owner:</span>
                                <span className="font-semibold text-indigo-700">{d.currentOwnerName}</span>
                              </div>
                            )}
                            {d.departmentName && d.departmentName !== '—' && (
                              <div className="text-[11px] text-slate-500 pt-0.5 border-t border-slate-100 leading-snug">
                                {d.departmentName}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-slate-700 leading-relaxed break-words max-w-[220px]">
                          {d.customerName && d.customerName !== '—' ? (
                            <span className="font-medium text-slate-800">{d.customerName}</span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-slate-600">
                          <div className="space-y-1">
                            <div className="font-medium text-slate-700 leading-snug">{d.printerType || '—'}</div>
                            {d.printerSerial && (
                              <div className="text-[10px] font-mono text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded inline-block">
                                SN: {d.printerSerial}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-top text-center whitespace-nowrap">
                          <span className={`inline-flex px-2.5 py-1 rounded-full text-[11px] font-semibold border ${getStatusPillClass(d.barcodeStatus)}`}>
                            {humanize(d.barcodeStatus)}
                          </span>
                        </td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-top text-center whitespace-nowrap">
                          <span className={`inline-flex px-2.5 py-1 rounded-full text-[11px] font-semibold border ${getConversionPillClass(d.conversionType)}`}>
                            {d.conversionType}
                          </span>
                        </td>
                        {canViewInvoice && (
                          <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top text-center font-mono text-[11px] font-bold text-slate-800 whitespace-nowrap">
                            {d.documentNumber && d.documentNumber !== '—' ? (
                              <span className="inline-flex px-2 py-0.5 rounded-md bg-blue-50 text-blue-800 border border-blue-200">
                                {d.documentNumber}
                              </span>
                            ) : (
                              <span className="text-slate-400 font-normal">—</span>
                            )}
                          </td>
                        )}
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-top font-mono text-[11px] whitespace-nowrap">
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-1.5 text-slate-600">
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-sans font-bold text-slate-500">
                                Disp
                              </span>
                              <span>{d.tallyDispatchVoucher}</span>
                            </div>
                            {d.tallyConversionVoucher && d.tallyConversionVoucher !== '—' && (
                              <div className="flex items-center gap-1.5 text-indigo-700 font-semibold">
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-sans font-bold text-indigo-600">
                                  Conv/Ret
                                </span>
                                <span>{d.tallyConversionVoucher}</span>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-slate-200 align-top whitespace-nowrap">
                          <div className="space-y-1">
                            <div className="font-medium text-slate-700">{formatDateDisplay(d.closedDate)}</div>
                            {d.approvedBy && d.approvedBy !== '—' && (
                              <div className="text-[11px] text-slate-500">{d.approvedBy}</div>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {/* MODE 3: EMPLOYEE-WISE SUMMARY */}
              {mode === 'employee_summary' && (
                <table className="w-full min-w-[1040px] text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-100/90 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      <th className="py-3 px-4 border-b border-r border-slate-200 whitespace-nowrap min-w-[190px]">Employee</th>
                      <th className="py-3 px-3.5 border-b border-r border-slate-200 whitespace-nowrap min-w-[155px]">Department</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Total RDCs</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Active RDCs</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Closed RDCs</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Overdue</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Total Barcodes</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Active</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">Returned</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">DC Internal</th>
                      <th className="py-3 px-3 border-b border-r border-slate-200 text-center whitespace-nowrap">DC FOC</th>
                      <th className="py-3 px-3.5 border-b border-slate-200 text-center whitespace-nowrap">Invoice</th>
                    </tr>
                  </thead>
                  <tbody className="text-xs">
                    {rows.map((e, idx) => (
                      <tr
                        key={e.id}
                        onClick={() => handleDrillIntoEmployee(e.employeeId)}
                        className={`${idx % 2 === 1 ? 'bg-slate-50/50' : 'bg-white'} hover:bg-indigo-50/45 transition-colors cursor-pointer`}
                        title="Click to inspect this employee's items"
                      >
                        <td className="py-3.5 px-4 border-b border-r border-slate-200 align-middle">
                          <div className="font-bold text-indigo-700 leading-snug">{e.employeeName}</div>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">{e.employeeCode}</div>
                        </td>
                        <td className="py-3.5 px-3.5 border-b border-r border-slate-200 align-middle text-slate-600 leading-snug">
                          {e.departmentName}
                        </td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center font-bold text-slate-800">{e.totalRDCs}</td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center font-semibold text-emerald-700">{e.activeRDCs}</td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center text-slate-600">{e.closedRDCs}</td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center">
                          {e.overdueRDCs > 0 ? (
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              {e.overdueRDCs}
                            </span>
                          ) : (
                            <span className="text-slate-400">0</span>
                          )}
                        </td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center font-bold text-slate-800">{e.totalBarcodes}</td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center text-emerald-700 font-semibold">{e.activeBarcodes}</td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center text-amber-700 font-semibold">{e.returnedBarcodes}</td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center text-violet-700 font-semibold">{e.dcInternalCount}</td>
                        <td className="py-3.5 px-3 border-b border-r border-slate-200 align-middle text-center text-pink-700 font-semibold">{e.dcFocCount}</td>
                        <td className="py-3.5 px-3.5 border-b border-slate-200 align-middle text-center text-blue-700 font-semibold">{e.invoiceCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* Pagination Footer */}
        {pagination.totalPages > 1 && (
          <div className="px-5 py-3.5 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between">
            <span className="text-xs text-slate-500">
              Page <strong className="text-slate-800">{pagination.page}</strong> of{' '}
              <strong className="text-slate-800">{pagination.totalPages}</strong>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft size={14} />
                Prev
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                Next
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default MaterialReports;
