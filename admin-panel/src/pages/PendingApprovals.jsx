import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  ArrowRightLeft,
  Barcode,
  Bed,
  Briefcase,
  Building2,
  Calendar,
  Car,
  CheckCircle2,
  Clock,
  DollarSign,
  Download,
  Eye,
  FileText,
  History,
  Layers,
  ListFilter,
  Loader2,
  Mail,
  MapPin,
  Maximize2,
  Minimize2,
  Package,
  Phone,
  Plane,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UploadCloud,
  Utensils,
  Users,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { useSelector } from 'react-redux';
import { useLocation, useSearchParams } from 'react-router-dom';
import api from '../api/axios';
import ExpenseClaimDetailContent from '../components/ExpenseClaimDetailContent';
import LoanJourneyTimeline, { getLoanRepaymentProgress, LoanRepaymentScheduleTable } from '../components/loan/LoanJourneyTimeline';
import SearchableDropdown from '../components/SearchableDropdown';
const normStr = (v) => String(v || '').trim().toLowerCase();
const roundRupee = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.floor(num + 0.5 + 1e-9);
};
const MANAGEMENT_ROLES = [
  'management', 'company_admin', 'companyadmin', 'admin',
  'super_admin', 'superadmin', 'tcca1', 'tcsa1', 'tcmgt',
  'tcdr1a', 'tcdr2a', 'vp', 'avp', 'general_manager', 'director', 'ceo'
];

const isManagementFiler = (u) => {
  if (!u) return false;
  const role = normStr(u.role);
  const roleCode = String(u.roleCode || '').trim().toUpperCase();
  if (MANAGEMENT_ROLES.some((t) => role === t || normStr(roleCode) === t)) return true;
  const desig = normStr(u.designation);
  const dept = normStr(u.department);
  const cat = String(u.levelRef?.category || u.effectiveCategory || u.category || '').trim().toUpperCase();
  const deptAdminType = normStr(u.departmentAdminType || u.adminType);
  if (cat === 'MANAGEMENT') return true;
  if (['management', 'general_manager', 'vp', 'avp', 'ceo', 'director'].includes(role)) return true;
  if (/^(TC(MN)|MANAGEMENT|TCMGT|VP|AVP|GM|CEO|TCCA|TCSA|TCDR|TCDI)/i.test(roleCode)) return true;
  if (deptAdminType === 'management') return true;
  if (/^(management|executive|director|directors|board of directors|bod)$/i.test(dept) || /management/i.test(dept)) return true;
  if (/(ceo|vp|vice president|general manager|president|chairman|director|^management$)/i.test(desig)) return true;
  const resp = Array.isArray(u.responsibilityCodes)
    ? u.responsibilityCodes
    : (u.responsibilityCodes ? [String(u.responsibilityCodes)] : []);
  if (resp.some((r) => String(r).toUpperCase().trim() === 'MANAGEMENT_APPROVER')) return true;
  return false;
};

const formatAppliedDateTime = (dStr) => {
  if (!dStr) return 'N/A';
  try {
    const d = new Date(dStr);
    if (isNaN(d.getTime())) return String(dStr);
    return d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }) + ', ' + d.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  } catch (_) {
    return String(dStr);
  }
};

const formatExpenseDateDisplay = (dStr) => {
  if (!dStr) return '';
  try {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    let str = '';
    if (dStr instanceof Date) {
      str = dStr.toISOString();
    } else if (typeof dStr === 'number') {
      const d = new Date(dStr);
      str = !isNaN(d.getTime()) ? d.toISOString() : '';
    } else {
      str = String(dStr).trim();
    }
    const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const year = match[1];
      const monthIdx = parseInt(match[2], 10) - 1;
      const day = String(parseInt(match[3], 10)).padStart(2, '0');
      if (monthIdx >= 0 && monthIdx < 12) {
        return `${day} ${months[monthIdx]} ${year}`;
      }
    }
    const matchDMY = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (matchDMY) {
      const day = String(parseInt(matchDMY[1], 10)).padStart(2, '0');
      const monthIdx = parseInt(matchDMY[2], 10) - 1;
      const year = matchDMY[3];
      if (monthIdx >= 0 && monthIdx < 12) {
        return `${day} ${months[monthIdx]} ${year}`;
      }
    }
    const d = new Date(dStr);
    if (isNaN(d.getTime())) return String(dStr);
    return d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  } catch (_) {
    return String(dStr);
  }
};

const safeText = (val) => {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    return val.name || val.fullName || val.title || val.departmentName || val.designationName || val.prefix || val._id || '';
  }
  return String(val);
};

const getTravelModeIcon = (modeName = '', subtypeName = '') => {
  const s = `${modeName || ''} ${subtypeName || ''}`.toLowerCase();
  if (/(metro)/.test(s)) return '🚇';
  if (/(train|rail|irctc|vande|shatabdi|rajdhani|express|ac\s*i|ac\s*ii|ac\s*iii|sleeper|chair\s*car|iind\s*class|1st\s*class|2nd\s*class|3rd\s*class)/.test(s)) return '🚆';
  if (/(flight|air|plane|economy|business\s*class|aviation)/.test(s)) return '✈️';
  if (/(bus|volvo|sleeper\s*coach|seater)/.test(s)) return '🚌';
  if (/(auto|rickshaw|tuk)/.test(s)) return '🛺';
  if (/(taxi|cab|uber|ola|rapido)/.test(s)) return '🚕';
  if (/(bike|two\s*wheeler|2-wheeler|2\s*wheeler|motorcycle|scooter|scooty|ebike|e-bike)/.test(s)) return '🏍️';
  if (/(car|four\s*wheeler|4-wheeler|4\s*wheeler|4w|suv|sedan|own\s*vehicle|vehicle|ecar|e-car)/.test(s)) return '🚗';
  if (/(ferry|ship|boat|water)/.test(s)) return '⛴️';
  return '🚆';
};

const isClaimConveyance = (raw) => {
  if (!raw) return false;
  const cType = (raw.claimType || raw.expenseType || '').toUpperCase().trim();
  if (cType === 'CONVEYANCE' || cType === 'LOCAL_CONVEYANCE') return true;
  const entries = Array.isArray(raw.entries) ? raw.entries : [];
  if (entries.length > 0 && entries.every((e) => {
    const t = (e?.expenseType || '').toUpperCase().trim();
    return t === 'CONVEYANCE' || t === 'LOCAL_CONVEYANCE';
  })) return true;
  const ecList = Array.isArray(raw.employeeClaims) ? raw.employeeClaims : [];
  const items = ecList.flatMap((ec) => (Array.isArray(ec.items) ? ec.items : []));
  if (items.length > 0 && items.every((it) => {
    const t = (it?.expenseType || '').toUpperCase().trim();
    return t === 'CONVEYANCE' || t === 'LOCAL_CONVEYANCE';
  })) return true;
  return false;
};

const getResolvedClaimType = (raw) => {
  if (!raw) return { code: 'OTHER', label: 'Expense', titleLabel: 'Expense' };
  const rawEntries = Array.isArray(raw.entries) ? raw.entries : [];
  const firstEcItems = Array.isArray(raw.employeeClaims?.[0]?.items) ? raw.employeeClaims[0].items : [];
  const cMode = String(raw.claimMode || '').toUpperCase().trim();
  const hasLodgingWithFood =
    cMode === 'LODGING' &&
    Boolean(raw.includeFood || (Array.isArray(raw.foodEntries) && raw.foodEntries.length > 0));
  const rawClaimType = String(raw.claimType || raw.expenseType || '').toUpperCase().trim();

  if (
    rawEntries.length > 1 ||
    firstEcItems.length > 1 ||
    hasLodgingWithFood ||
    rawClaimType === 'COMBINE' ||
    rawClaimType === 'COMBINED'
  ) {
    return { code: 'COMBINE', label: 'Combine', titleLabel: 'Combine Claim' };
  }

  const singleEntry = rawEntries[0] || firstEcItems[0] || {};
  const rawType = String(
    singleEntry.expenseType ||
    singleEntry.claimType ||
    singleEntry.type ||
    rawClaimType ||
    (cMode === 'LODGING' ? 'LODGING' : '')
  ).toUpperCase().trim();
  const rawSub = String(
    singleEntry.otherSubType ||
    singleEntry.subType ||
    raw.otherSubType ||
    ''
  ).toUpperCase().trim();

  if (
    rawType === 'STOCK_PURCHASE' ||
    ((rawType === 'OTHER' || rawType === 'OTHER_EXPENSE' || !rawType) &&
      (rawSub === 'PURCHASE' || rawSub === 'STOCK_PURCHASE'))
  ) {
    return { code: 'STOCK_PURCHASE', label: 'Stock Purchase', titleLabel: 'Stock Purchase Claim' };
  }
  if (rawType === 'LODGING' || rawType === 'LODGING_EXPENSE' || cMode === 'LODGING') {
    return { code: 'LODGING', label: 'Lodging', titleLabel: 'Lodging Claim' };
  }
  if (rawType === 'FOOD' || rawType === 'FOOD_DA' || rawType === 'FOOD_EXPENSE') {
    return { code: 'FOOD', label: 'Food', titleLabel: 'Food Claim' };
  }
  if (rawType === 'TRAVEL' || rawType === 'TRAVEL_EXPENSE') {
    return { code: 'TRAVEL', label: 'Travel', titleLabel: 'Travel Claim' };
  }
  if (rawType === 'CONVEYANCE' || rawType === 'LOCAL_CONVEYANCE' || rawType === 'LOCAL_TRAVEL' || rawType === 'LOCAL') {
    return { code: 'CONVEYANCE', label: 'Local Conveyance', titleLabel: 'Local Conveyance Claim' };
  }
  if (rawType === 'OTHER' || rawType === 'OTHER_EXPENSE') {
    return { code: 'OTHER', label: 'Other Expense', titleLabel: 'Other Expense Claim' };
  }
  return { code: rawType || 'OTHER', label: rawType || 'Expense', titleLabel: rawType || 'Expense' };
};

const getClaimProofs = (raw) => {
  if (!raw) return { billProofs: [], serviceReports: [], fullPaymentProofs: [], numberPlatePhotos: [], startKmPhotos: [], endKmPhotos: [] };

  const isClaimConv = isClaimConveyance(raw);

  const npMap = new Map();
  const addNp = (r) => {
    if (!r) return;
    const key = r.url || r.uri || r._id || r.name;
    if (key && !npMap.has(key)) npMap.set(key, r);
  };
  if (Array.isArray(raw.numberPlatePhotos)) raw.numberPlatePhotos.forEach(addNp);

  const skMap = new Map();
  const addSk = (r) => {
    if (!r) return;
    const key = r.url || r.uri || r._id || r.name;
    if (key && !skMap.has(key)) skMap.set(key, r);
  };
  if (Array.isArray(raw.startKmPhotos)) raw.startKmPhotos.forEach(addSk);

  const ekMap = new Map();
  const addEk = (r) => {
    if (!r) return;
    const key = r.url || r.uri || r._id || r.name;
    if (key && !ekMap.has(key)) ekMap.set(key, r);
  };
  if (Array.isArray(raw.endKmPhotos)) raw.endKmPhotos.forEach(addEk);

  if (Array.isArray(raw.entries)) {
    raw.entries.forEach((e) => {
      if (Array.isArray(e?.numberPlatePhotos)) e.numberPlatePhotos.forEach(addNp);
      if (Array.isArray(e?.startKmPhotos)) e.startKmPhotos.forEach(addSk);
      if (Array.isArray(e?.endKmPhotos)) e.endKmPhotos.forEach(addEk);
    });
  }
  if (Array.isArray(raw.employeeClaims)) {
    raw.employeeClaims.forEach((ec) => {
      (ec.items || []).forEach((it) => {
        if (Array.isArray(it?.numberPlatePhotos)) it.numberPlatePhotos.forEach(addNp);
        if (Array.isArray(it?.startKmPhotos)) it.startKmPhotos.forEach(addSk);
        if (Array.isArray(it?.endKmPhotos)) it.endKmPhotos.forEach(addEk);
      });
    });
  }

  const billMap = new Map();
  const addBill = (r) => {
    if (!r || isClaimConv) return;
    const key = r.url || r.uri || r._id || r.name;
    if (key && !billMap.has(key) && !npMap.has(key) && !skMap.has(key) && !ekMap.has(key)) {
      billMap.set(key, r);
    }
  };

  if (!isClaimConv) {
    if (Array.isArray(raw.receipts)) raw.receipts.forEach(addBill);
    if (Array.isArray(raw.entries)) {
      raw.entries.forEach((e) => {
        const isEntryConv = (e?.expenseType || '').toUpperCase().trim() === 'CONVEYANCE' || (e?.expenseType || '').toUpperCase().trim() === 'LOCAL_CONVEYANCE';
        if (!isEntryConv) {
          if (Array.isArray(e?.receipts)) e.receipts.forEach(addBill);
          if (Array.isArray(e?.attachments)) e.attachments.forEach(addBill);
        }
      });
    }
    if (Array.isArray(raw.employeeClaims)) {
      raw.employeeClaims.forEach((ec) => {
        (ec.items || []).forEach((it) => {
          const isItemConv = (it?.expenseType || '').toUpperCase().trim() === 'CONVEYANCE' || (it?.expenseType || '').toUpperCase().trim() === 'LOCAL_CONVEYANCE';
          if (!isItemConv) {
            if (Array.isArray(it?.attachments)) it.attachments.forEach(addBill);
            if (Array.isArray(it?.receipts)) it.receipts.forEach(addBill);
          }
        });
      });
    }
    if (Array.isArray(raw.attachments)) raw.attachments.forEach(addBill);
  }

  const srMap = new Map();
  const addSr = (r) => {
    if (!r) return;
    const key = r.url || r.uri || r._id || r.name;
    if (key && !srMap.has(key)) {
      srMap.set(key, r);
    }
  };
  if (Array.isArray(raw.serviceReports)) raw.serviceReports.forEach(addSr);
  if (Array.isArray(raw.entries)) {
    raw.entries.forEach((e) => {
      if (Array.isArray(e?.serviceReports)) e.serviceReports.forEach(addSr);
      if (e?.conveyanceKm && Array.isArray(e.conveyanceKm.serviceReports)) e.conveyanceKm.serviceReports.forEach(addSr);
    });
  }
  if (Array.isArray(raw.employeeClaims)) {
    raw.employeeClaims.forEach((ec) => {
      (ec.items || []).forEach((it) => {
        if (Array.isArray(it?.serviceReports)) it.serviceReports.forEach(addSr);
        if (it?.conveyanceKm && Array.isArray(it.conveyanceKm.serviceReports)) it.conveyanceKm.serviceReports.forEach(addSr);
      });
    });
  }

  const fpMap = new Map();
  const addFp = (r) => {
    if (!r) return;
    const key = r.url || r.uri || r._id || r.name;
    if (key && !fpMap.has(key)) {
      fpMap.set(key, r);
    }
  };
  if (Array.isArray(raw.fullPayment?.proofs)) raw.fullPayment.proofs.forEach(addFp);
  if (Array.isArray(raw.fullPaymentProofs)) raw.fullPaymentProofs.forEach(addFp);

  return {
    billProofs: isClaimConv ? [] : Array.from(billMap.values()),
    serviceReports: Array.from(srMap.values()),
    fullPaymentProofs: Array.from(fpMap.values()),
    numberPlatePhotos: Array.from(npMap.values()),
    startKmPhotos: Array.from(skMap.values()),
    endKmPhotos: Array.from(ekMap.values()),
  };
};

const PendingApprovals = () => {
  const { user } = useSelector((state) => state.auth);

  const userRole = (user?.role || '').toLowerCase();
  const userRoleCode = (user?.roleCode || '').toUpperCase();

  const isSuperAdmin = userRole === 'superadmin' || userRole === 'super_admin' || userRoleCode === 'TCSA1' || user?.scope === 'GLOBAL';
  const isCompanyAdmin = userRole === 'company_admin' || userRole === 'companyadmin' || userRole === 'admin' || userRoleCode === 'TCCA1';
  const isHRAdmin = userRole === 'hr' || userRole === 'hr_admin' || userRoleCode === 'TCSF2A' || userRoleCode === 'TCSFA' || userRoleCode === 'HR_ADMIN';
  const isStoreAdmin = userRole === 'store' || userRole === 'store_admin' || userRole === 'store_manager' || userRoleCode === 'TCST7A';
  const isAccountAdmin = userRole === 'accounts' || userRole === 'account_admin' || userRole === 'finance' || userRoleCode === 'TCACC1' || userRoleCode === 'TCACC2' || userRoleCode === 'ACCOUNT_ADMIN';

  // Active Category Tab - Store & Material tab is visible to Super Admin, Company Admin, and Store Admin
  const canViewStoreTab = isSuperAdmin || isCompanyAdmin || isStoreAdmin;
  const canViewExpenseTab = isSuperAdmin || isCompanyAdmin || isAccountAdmin;
  const canViewRmPendingTab = isSuperAdmin || isCompanyAdmin;
  const canViewExpenseHistoryTab = isSuperAdmin || isCompanyAdmin || isAccountAdmin;
  const canViewLoanHistoryTab = isSuperAdmin || isCompanyAdmin || isHRAdmin || isAccountAdmin;
  const defaultTab = canViewStoreTab ? (isStoreAdmin ? 'store' : 'all') : canViewExpenseTab ? 'expense_claims' : 'all';
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const locationTab = location.state?.tab;
  const targetClaimId = location.state?.targetClaimId;
  const queryTab = searchParams.get('tab') || locationTab;

  const normalizeTab = (t) => {
    if (!t) return defaultTab;
    if (['rm_pending_claims', 'reporting_manager_pending', 'rm_pending'].includes(t)) {
      return canViewRmPendingTab ? 'rm_pending_claims' : defaultTab;
    }
    if (['approved_claims', 'pending_payment', 'awaiting_payment'].includes(t)) {
      return canViewExpenseTab ? 'approved_claims' : 'all';
    }
    if (['hr', 'disburse_claims', 'account_claims', 'expense_claims', 'accounts'].includes(t)) {
      return canViewExpenseTab ? 'expense_claims' : 'all';
    }
    if (['expense_history', 'history'].includes(t)) {
      return canViewExpenseHistoryTab ? 'expense_history' : 'all';
    }
    if (['loan_payments', 'loans', 'loan_approvals'].includes(t)) {
      return canViewExpenseTab ? 'loan_payments' : defaultTab;
    }
    if (['loan_history'].includes(t)) {
      return canViewLoanHistoryTab ? 'loan_history' : defaultTab;
    }
    if (['all', 'store', 'account_materials'].includes(t)) {
      return t;
    }
    return defaultTab;
  };

  const [activeTab, setActiveTab] = useState(() => normalizeTab(queryTab));

  useEffect(() => {
    if (queryTab) {
      setActiveTab(normalizeTab(queryTab));
    }
  }, [queryTab]);

  useEffect(() => {
    if (locationTab) {
      setActiveTab(normalizeTab(locationTab));
    }
  }, [locationTab]);

  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  // Super Admin Multi-Company State
  const [companies, setCompanies] = useState([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState(() => {
    if (isSuperAdmin) return localStorage.getItem('selectedCompanyId') || 'ALL';
    return String(user?.companyId || user?.company?._id || user?.company || '');
  });

  // Pending Items State
  const [materials, setMaterials] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [returns, setReturns] = useState([]);
  const [splits, setSplits] = useState([]);
  const [exchanges, setExchanges] = useState([]);
  const [merges, setMerges] = useState([]);
  const [accountsData, setAccountsData] = useState([]);
  const [expenseClaims, setExpenseClaims] = useState([]);
  const [rmPendingClaims, setRmPendingClaims] = useState([]);
  const [expenseHistory, setExpenseHistory] = useState([]);
  const [closeRequests, setCloseRequests] = useState([]);
  const [loanPayments, setLoanPayments] = useState([]);
  const [loanHistory, setLoanHistory] = useState([]);
  const [loanHistoryStatus, setLoanHistoryStatus] = useState('ALL');
  const [loanJourneyModal, setLoanJourneyModal] = useState(null);
  const [loanPayModal, setLoanPayModal] = useState(null);
  const [loanPayRef, setLoanPayRef] = useState('');
  const [loanPayRemark, setLoanPayRemark] = useState('');
  const [loanPayProof, setLoanPayProof] = useState(null);
  const [loanPayUploading, setLoanPayUploading] = useState(false);
  const [loanPayBusy, setLoanPayBusy] = useState(false);

  // Advanced Filter States for Claims and Approvals
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(true);
  const [filterEmployee, setFilterEmployee] = useState('ALL');
  const [filterCity, setFilterCity] = useState('');
  const [filterExpenseType, setFilterExpenseType] = useState('ALL');
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [filterVisitType, setFilterVisitType] = useState('ALL');
  const [filterFromDate, setFilterFromDate] = useState('');
  const [filterToDate, setFilterToDate] = useState('');
  const [allDbEmployees, setAllDbEmployees] = useState([]);
  const [allDbCities, setAllDbCities] = useState([]);

  // Load All Database Employees & Expense Cities for Filters (company-scoped)
  useEffect(() => {
    const loadMasterFilters = async () => {
      try {
        const reqCfg = selectedCompanyId && selectedCompanyId !== 'ALL'
          ? { headers: { 'x-company-id': selectedCompanyId }, params: { companyId: selectedCompanyId } }
          : { headers: { 'x-company-id': 'ALL' }, params: { companyId: 'ALL' } };
        const [empRes, cityRes, reportOptsRes] = await Promise.all([
          api.get('/expense/employees', reqCfg).catch(() => api.get('/employees?limit=1000', reqCfg).catch(() => null)),
          api.get('/expense/cities', reqCfg).catch(() => null),
          api.get('/expense/reports/filter-options', reqCfg).catch(() => null),
        ]);

        const empList = [];
        if (empRes?.data) {
          const emps = Array.isArray(empRes.data.data)
            ? empRes.data.data
            : Array.isArray(empRes.data)
              ? empRes.data
              : [];
          empList.push(...emps);
        }
        if (Array.isArray(reportOptsRes?.data?.data?.employees)) {
          reportOptsRes.data.data.employees.forEach(re => {
            const rName = re.name || re.fullName;
            if (rName && !empList.some(e => (e.name || e.fullName) === rName)) {
              empList.push(re);
            }
          });
        }
        empList.sort((a, b) => ((a.name || a.fullName || '').localeCompare(b.name || b.fullName || '')));
        setAllDbEmployees(empList);

        const cityList = [];
        if (cityRes?.data) {
          const cts = Array.isArray(cityRes.data.data)
            ? cityRes.data.data
            : Array.isArray(cityRes.data)
              ? cityRes.data
              : [];
          cityList.push(...cts);
        }
        if (Array.isArray(reportOptsRes?.data?.data?.cities)) {
          reportOptsRes.data.data.cities.forEach(rc => {
            const cName = typeof rc === 'string' ? rc : rc?.city;
            if (cName && !cityList.some(c => (c.city || c) === cName)) {
              cityList.push(typeof rc === 'string' ? { city: rc, cityClass: '' } : rc);
            }
          });
        }
        setAllDbCities(cityList);
      } catch (err) {
        console.error('Failed to load filter options:', err);
      }
    };

    loadMasterFilters();
  }, [selectedCompanyId]);

  // Reset status filter if switching to a tab where the current status filter is not applicable
  useEffect(() => {
    if (filterStatus === 'ALL') return;
    const validForTab =
      activeTab === 'expense_history'
        ? ['PAID', 'REJECTED']
        : activeTab === 'approved_claims'
          ? ['ACCOUNTS_APPROVED']
          : activeTab === 'rm_pending_claims'
            ? ['RM_PENDING']
            : activeTab === 'expense_claims'
              ? ['PENDING_APPROVAL']
              : ['PENDING_APPROVAL', 'ACCOUNTS_APPROVED', 'PAID'];
    if (!validForTab.includes(filterStatus)) {
      setFilterStatus('ALL');
    }
  }, [activeTab, filterStatus]);

  // Detail Modal State
  const [detailItem, setDetailItem] = useState(null);
  const [isDetailFullScreen, setIsDetailFullScreen] = useState(false);

  useEffect(() => {
    if (!detailItem) setIsDetailFullScreen(false);
  }, [detailItem]);

  useEffect(() => {
    const isExp =
      detailItem &&
      ['expense', 'accounts_expense', 'hr_expense', 'expense_history', 'disburse_claim', 'rm_pending_expense'].includes(detailItem.type);
    const claimId = detailItem?.raw?._id || detailItem?._id;
    if (!isExp || !claimId || detailItem?._enriched) return;
    let cancelled = false;
    api
      .get(`/expense/claims/${claimId}`)
      .then((res) => {
        const fresh = res.data?.data || res.data;
        if (!cancelled && fresh && fresh._id) {
          setDetailItem((prev) =>
            prev && (prev.raw?._id || prev._id) === claimId
              ? { ...prev, raw: { ...prev.raw, ...fresh }, _enriched: true }
              : prev
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [detailItem]);

  // Modal State for Actioning
  const [selectedItem, setSelectedItem] = useState(null);
  const [actionType, setActionType] = useState(''); // 'approve' | 'pay' | 'reject'
  const [selectedApprovedIds, setSelectedApprovedIds] = useState([]);
  const [bulkPayProgress, setBulkPayProgress] = useState({ current: 0, total: 0 });
  const [adminNote, setAdminNote] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentProofUrl, setPaymentProofUrl] = useState('');
  const [paymentProofName, setPaymentProofName] = useState('');
  const [paymentProofType, setPaymentProofType] = useState('');
  const [paymentProofSize, setPaymentProofSize] = useState(0);
  const [uploadingPaymentProof, setUploadingPaymentProof] = useState(false);
  const [newSplitBarcode, setNewSplitBarcode] = useState('');
  const [splitPhase, setSplitPhase] = useState(1); // 1 = Accept & Tally Stock Journal, 2 = Scan Barcode & Split Remark
  const [processing, setProcessing] = useState(false);

  // Invoice Document Upload State (for close_request_accounts approval)
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceUrl, setInvoiceUrl] = useState('');
  const [invoiceFileName, setInvoiceFileName] = useState('');
  const [uploadingInvoice, setUploadingInvoice] = useState(false);
  const [activeDownloadBtn, setActiveDownloadBtn] = useState(null); // 'header' | 'bottom' | null
  const downloadingClaimPdf = Boolean(activeDownloadBtn);

  const handleDownloadClaimPdf = async (item, btnKey = 'bottom') => {
    const claimId = item?.raw?._id || item?._id;
    if (!claimId || downloadingClaimPdf) return;
    setActiveDownloadBtn(btnKey);
    try {
      const res = await api.get(`/expense/claims/${claimId}/pdf`, { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `Claim_${item.raw?.claimNumber || item.empCode || claimId}.pdf`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success('Claim PDF downloaded successfully');
    } catch (err) {
      console.error('Download claim PDF error:', err);
      toast.error(err?.response?.data?.message || 'Failed to download claim PDF');
    } finally {
      setActiveDownloadBtn(null);
    }
  };

  const resetActionModal = () => {
    setSelectedItem(null);
    setActionType('');
    setBulkPayProgress({ current: 0, total: 0 });
    setAdminNote('');
    setPaymentDate(new Date().toISOString().split('T')[0]);
    setPaymentReference('');
    setPaymentProofUrl('');
    setPaymentProofName('');
    setPaymentProofType('');
    setPaymentProofSize(0);
    setUploadingPaymentProof(false);
    setNewSplitBarcode('');
    setSplitPhase(1);
    setInvoiceNumber('');
    setInvoiceUrl('');
    setInvoiceFileName('');
    setUploadingInvoice(false);
  };

  useEffect(() => {
    if (detailItem || selectedItem) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [detailItem, selectedItem]);

  const openActionModal = (item, type) => {
    setSelectedItem(item);
    setActionType(type);
    setAdminNote('');
    setPaymentDate(new Date().toISOString().split('T')[0]);
    setPaymentReference('');
    setPaymentProofUrl('');
    setPaymentProofName('');
    setPaymentProofType('');
    setPaymentProofSize(0);
    setUploadingPaymentProof(false);
    if (item?.type === 'split') {
      if (item.raw?.status === 'store_accepted') {
        setSplitPhase(2);
      } else {
        setSplitPhase(1);
      }
      const existingChildBc = item.raw?.newBarcode || item.raw?.childItems?.[0]?.barcode || item.raw?.tallyChildBarcodes?.[0] || '';
      setNewSplitBarcode(existingChildBc);
    } else {
      setNewSplitBarcode(item?.raw?.newBarcode || item?.raw?.childItems?.[0]?.barcode || '');
    }
    setInvoiceNumber(item?.raw?.invoiceNumber || '');
    setInvoiceUrl(item?.raw?.invoiceUrl || '');
    setInvoiceFileName(item?.raw?.invoiceNumber ? `Invoice-${item.raw.invoiceNumber}` : '');
    setUploadingInvoice(false);
  };

  const handlePaymentProofUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 15 * 1024 * 1024) {
      toast.error('File size exceeds 15MB limit.');
      return;
    }

    setUploadingPaymentProof(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      let res;
      try {
        res = await api.post('/expense/uploads', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
      } catch (_) {
        res = await api.post('/upload', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
      }

      const dataObj = res.data?.data || res.data || {};
      const url = dataObj.url || res.data?.fileUrl || '';
      if (!url) throw new Error('No URL returned from server.');
      setPaymentProofUrl(url);
      setPaymentProofName(dataObj.name || file.name);
      setPaymentProofType(dataObj.type || file.type || '');
      setPaymentProofSize(dataObj.size || file.size || 0);
      toast.success('Payment confirmation proof uploaded successfully!');
    } catch (err) {
      console.error('Payment proof upload failed:', err);
      toast.error(err.response?.data?.message || 'Failed to upload payment confirmation proof.');
    } finally {
      setUploadingPaymentProof(false);
    }
  };

  const handleInvoiceUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      toast.error('File size exceeds 10MB limit.');
      return;
    }

    setUploadingInvoice(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await api.post('/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      const url = res.data?.url || res.data?.fileUrl || res.data?.data?.url || '';
      if (!url) throw new Error('No URL returned from server.');
      setInvoiceUrl(url);
      setInvoiceFileName(file.name);
      toast.success('Invoice document uploaded successfully!');
    } catch (err) {
      console.error('Invoice upload failed:', err);
      toast.error(err.response?.data?.message || 'Failed to upload invoice document.');
    } finally {
      setUploadingInvoice(false);
    }
  };

  const fetchCompanies = async () => {
    if (!isSuperAdmin) return;
    try {
      const res = await api.get('/admin/console/companies');
      const list = res.data.data || [];
      setCompanies(list);
    } catch (_) {
      try {
        const res2 = await api.get('/companies');
        const list2 = res2.data.data || res2.data || [];
        if (Array.isArray(list2)) setCompanies(list2);
      } catch (_) { }
    }
  };

  const loadedTabsRef = useRef(new Set());
  const handledTargetClaimIdRef = useRef(null);

  const getReqConfig = (targetCompId = selectedCompanyId) => {
    return targetCompId && targetCompId !== 'ALL'
      ? { headers: { 'x-company-id': targetCompId }, params: { companyId: targetCompId } }
      : { headers: { 'x-company-id': 'ALL' }, params: { companyId: 'ALL' } };
  };

  const fetchExpenseClaimsData = async (reqConfig) => {
    if (!canViewExpenseTab) return;
    try {
      const [claimsRes, visitsRes] = await Promise.all([
        api.get('/expense/accounts/pending', reqConfig).catch(() => null),
        api.get('/visits', reqConfig).catch(() => null),
      ]);
      const data = claimsRes?.data?.data || claimsRes?.data || [];
      const list = (Array.isArray(data) ? [...data] : []).filter(c => {
        const st = String(c?.status || '').toUpperCase().trim();
        if (['DRAFT', 'CREATED', 'RETURNED', 'APPROVAL_PENDING'].includes(st)) return false;
        const ma = String(c?.managerApproval?.status || '').toUpperCase().trim();
        const fa = String(c?.financeApproval?.status || '').toUpperCase().trim();
        if (ma === 'PENDING' || ma === 'REJECTED' || fa === 'PENDING' || fa === 'REJECTED') return false;
        return true;
      });
      // Sort latest applied claims first
      list.sort((a, b) => new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0));
      setExpenseClaims(list);

      const vData = visitsRes?.data?.data || visitsRes?.data || [];
      const pendingVisits = Array.isArray(vData)
        ? vData.filter(v => (v.status || '').toLowerCase() === 'pending' || (v.approvalStatus || '').toLowerCase() === 'pending')
        : [];
      setAccountsData(pendingVisits);
    } catch (_) {
      setExpenseClaims([]);
      setAccountsData([]);
    }
  };

  const fetchRmPendingClaimsData = async (reqConfig) => {
    if (!canViewRmPendingTab) return;
    try {
      const res = await api.get('/expense/approvals/reporting-manager-pending', reqConfig);
      const data = res.data?.data || res.data || [];
      const list = Array.isArray(data) ? [...data] : [];
      list.sort((a, b) => new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0));
      setRmPendingClaims(list);
    } catch (_) {
      setRmPendingClaims([]);
    }
  };

  const fetchExpenseHistoryData = async (reqConfig) => {
    if (!canViewExpenseHistoryTab) return;
    try {
      const res = await api.get('/expense/claims', {
        ...reqConfig,
        params: { ...(reqConfig?.params || {}), limit: 100 }
      });
      const data = res.data?.data || res.data || [];
      const list = Array.isArray(data) ? data : [];
      const historyList = list.filter(c => {
        const st = String(c.status || '').toUpperCase().trim();
        if (['HR_PENDING', 'ACCOUNTS_PENDING', 'SUBMITTED', 'DRAFT', 'CREATED', 'RETURNED', 'HR_APPROVED', 'APPROVAL_PENDING'].includes(st)) {
          return false;
        }
        const ma = String(c.managerApproval?.status || '').toUpperCase().trim();
        const fa = String(c.financeApproval?.status || '').toUpperCase().trim();
        if (ma === 'PENDING' || ma === 'REJECTED' || fa === 'PENDING' || fa === 'REJECTED') {
          return false;
        }
        return (
          st === 'PAID' ||
          st === 'DISBURSED' ||
          st === 'SETTLED' ||
          st === 'HR_REJECTED' ||
          st === 'ACCOUNTS_REJECTED' ||
          st === 'REJECTED'
        );
      });
      // Sort latest applied / actioned first
      historyList.sort((a, b) => new Date(b.submittedAt || b.createdAt || b.claimDate || 0) - new Date(a.submittedAt || a.createdAt || a.claimDate || 0));
      setExpenseHistory(historyList);
    } catch (err) {
      console.error('Failed to fetch expense history:', err);
      setExpenseHistory([]);
    }
  };

  const fetchStoreData = async (reqConfig) => {
    if (!canViewStoreTab) return;
    const promises = [
      api.get('/material/transactions?status=pending', reqConfig).then(res => {
        const data = res.data.transactions || res.data.data || res.data || [];
        setMaterials(Array.isArray(data) ? data : []);
      }).catch(() => setMaterials([])),

      api.get('/barcodes/list/transfers', reqConfig).then(res => {
        const data = res.data.transfers || res.data.data || res.data || [];
        setTransfers(Array.isArray(data) ? data : []);
      }).catch(() => setTransfers([])),

      api.get('/barcodes/list/returns', reqConfig).then(res => {
        const data = res.data.data || res.data.returns || res.data || [];
        setReturns(Array.isArray(data) ? data : []);
      }).catch(() => setReturns([])),

      api.get('/barcodes/list/splits', reqConfig).then(res => {
        const data = res.data.data || res.data.requests || res.data || [];
        setSplits(Array.isArray(data) ? data : []);
      }).catch(() => setSplits([])),

      api.get('/barcodes/list/exchange-requests', reqConfig).then(res => {
        const data = res.data.data || res.data.requests || res.data || [];
        setExchanges(Array.isArray(data) ? data : []);
      }).catch(() => setExchanges([])),

      api.get('/barcodes/list/merge-requests', reqConfig).then(res => {
        const data = res.data.data || res.data.requests || res.data || [];
        setMerges(Array.isArray(data) ? data : []);
      }).catch(() => setMerges([]))
    ];
    await Promise.all(promises);
  };

  const fetchAccountMaterialsData = async (reqConfig) => {
    if (!canViewStoreTab && !isAccountAdmin) return;
    try {
      const res = await api.get('/barcodes/close-requests/pending', reqConfig);
      const data = res.data.requests || res.data.data || res.data || [];
      setCloseRequests(Array.isArray(data) ? data : []);
    } catch (_) {
      setCloseRequests([]);
    }
  };

  const fetchLoanPaymentsData = async (reqConfig) => {
    if (!canViewExpenseTab) return;
    try {
      const res = await api.get('/loans/accounts/pending', reqConfig);
      if (res.data?.success) {
        setLoanPayments(res.data.data || []);
      }
    } catch (_) {
      setLoanPayments([]);
    }
  };

  const fetchLoanHistoryData = async (reqConfig) => {
    if (!canViewLoanHistoryTab) return;
    try {
      const res = await api.get('/loans/history', reqConfig);
      if (res.data?.success) {
        setLoanHistory(res.data.data || []);
      }
    } catch (_) {
      setLoanHistory([]);
    }
  };

  const fetchPendingData = useCallback(async (targetCompId = selectedCompanyId, tabToFetch = activeTab, force = false) => {
    const tabKey = `${targetCompId}_${tabToFetch}`;
    if (!force && loadedTabsRef.current.has(tabKey)) {
      return;
    }

    try {
      setLoading(true);
      const reqConfig = getReqConfig(targetCompId);

      if (tabToFetch === 'all') {
        const allPromises = [];
        if (canViewExpenseTab) {
          allPromises.push(fetchExpenseClaimsData(reqConfig));
          allPromises.push(fetchLoanPaymentsData(reqConfig));
        }
        if (canViewRmPendingTab) allPromises.push(fetchRmPendingClaimsData(reqConfig));
        if (canViewStoreTab) allPromises.push(fetchStoreData(reqConfig));
        if (canViewStoreTab || isAccountAdmin) allPromises.push(fetchAccountMaterialsData(reqConfig));
        if (canViewExpenseHistoryTab) allPromises.push(fetchExpenseHistoryData(reqConfig));
        if (canViewLoanHistoryTab) allPromises.push(fetchLoanHistoryData(reqConfig));
        await Promise.all(allPromises);
      } else if (tabToFetch === 'expense_claims' || tabToFetch === 'approved_claims' || tabToFetch === 'account_claims') {
        await fetchExpenseClaimsData(reqConfig);
      } else if (tabToFetch === 'loan_payments') {
        await fetchLoanPaymentsData(reqConfig);
      } else if (tabToFetch === 'loan_history') {
        await fetchLoanHistoryData(reqConfig);
      } else if (tabToFetch === 'rm_pending_claims') {
        await fetchRmPendingClaimsData(reqConfig);
      } else if (tabToFetch === 'store') {
        await fetchStoreData(reqConfig);
      } else if (tabToFetch === 'account_materials') {
        await fetchAccountMaterialsData(reqConfig);
      } else if (tabToFetch === 'expense_history') {
        await fetchExpenseHistoryData(reqConfig);
      }

      loadedTabsRef.current.add(tabKey);
    } catch (err) {
      toast.error('Failed to load pending approvals');
    } finally {
      setLoading(false);
    }
  }, [selectedCompanyId, activeTab, isSuperAdmin, isCompanyAdmin, isHRAdmin, isAccountAdmin, canViewStoreTab, canViewExpenseTab, canViewRmPendingTab, canViewExpenseHistoryTab]);

  useEffect(() => {
    if (isSuperAdmin) {
      fetchCompanies();
    }
    loadedTabsRef.current.clear();
    fetchPendingData(selectedCompanyId, activeTab, true);
  }, [selectedCompanyId]);

  useEffect(() => {
    fetchPendingData(selectedCompanyId, activeTab, false);
  }, [activeTab]);

  useEffect(() => {
    setSelectedApprovedIds([]);
  }, [activeTab, selectedCompanyId]);

  // Broadcast total pending approvals count whenever data changes
  useEffect(() => {
    const totalPendingCount =
      (expenseClaims?.length || 0) +
      (materials?.length || 0) +
      (transfers?.filter(t => ['pending', 'approved'].includes(t.status))?.length || 0) +
      (returns?.filter(r => !['completed', 'accepted', 'rejected', 'cancelled'].includes(r.status))?.length || 0) +
      (splits?.filter(s => ['pending', 'store_accepted'].includes(s.status))?.length || 0) +
      (exchanges?.filter(e => e.status === 'pending')?.length || 0) +
      (merges?.filter(m => m.status === 'pending')?.length || 0) +
      (accountsData?.length || 0) +
      (closeRequests?.length || 0);

    window.dispatchEvent(
      new CustomEvent('pendingApprovalsCountUpdated', {
        detail: { count: totalPendingCount },
      })
    );
  }, [materials, transfers, returns, splits, exchanges, merges, accountsData, expenseClaims, closeRequests]);

  // Handle Action (Approve / Reject)
  const handleAction = async () => {
    if (!selectedItem) return;
    setProcessing(true);

    try {
      if (selectedItem.category === 'hr') {
        // Leave Action
        await api.put(`/leaves/${selectedItem._id}`, {
          status: actionType === 'approve' ? 'Approved' : 'Rejected',
          adminNote: adminNote || (actionType === 'approve' ? 'Approved by HR Admin' : 'Rejected by HR Admin')
        });
        toast.success(`Leave request ${actionType === 'approve' ? 'approved' : 'rejected'} successfully!`);
      } else if (selectedItem.category === 'store' || selectedItem.isMaterialRequest) {
        if (selectedItem.type === 'close_request_store' || selectedItem.type === 'close_request_accounts') {
          const payload = {
            action: actionType === 'approve' ? 'approve' : 'reject',
            rejectionReason: adminNote || (actionType === 'reject' ? 'Rejected by Store / Admin' : undefined),
            remarks: adminNote || (actionType === 'approve' ? 'Approved by Store / Admin' : undefined),
          };
          await api.post(`/barcodes/close-requests/${selectedItem._id}/respond`, payload)
            .catch(() => api.post(`/material/barcodes/close-requests/${selectedItem._id}/respond`, payload));
          toast.success(`Store material closure request ${actionType === 'approve' ? 'accepted' : 'rejected'}!`);
          setCloseRequests(prev => prev.filter(c => c._id !== selectedItem._id));
        } else if (selectedItem.type === 'transfer') {
          // Custody Transfer approval / rejection
          const payload = {
            transferId: selectedItem._id,
            action: actionType === 'approve' ? 'accept' : 'reject',
            reason: adminNote || (actionType === 'approve' ? 'Approved by Company / Super Admin' : 'Rejected by Company / Super Admin')
          };
          await api.post('/barcodes/handle-transfer', payload)
            .catch(() => api.post('/material/barcodes/handle-transfer', payload));
          toast.success(`Custody transfer ${actionType === 'approve' ? 'approved / accepted' : 'rejected'} successfully!`);
          setTransfers(prev => prev.filter(t => t._id !== selectedItem._id));
        } else if (selectedItem.type === 'return') {
          // Store return approval (accept) / rejection
          const hasPendingTransfer = selectedItem.raw?.pendingHandlerTransfer?.status === 'pending';

          if (actionType === 'approve') {
            if (hasPendingTransfer) {
              await api.put(`/barcodes/return/${selectedItem._id}/handler-action`, {
                actionType: 'accept_transfer',
                remarks: adminNote || 'Handler transfer accepted by Admin'
              }).catch(() => api.put(`/barcodes/return/${selectedItem._id}/accept`, {
                remarks: adminNote || 'Approved and accepted at store by Admin'
              }));
              toast.success('Return handler transfer accepted successfully!');
            } else {
              await api.put(`/barcodes/return/${selectedItem._id}/accept`, {
                remarks: adminNote || 'Approved and accepted at store by Admin'
              }).catch(() => api.put(`/material/barcodes/return/${selectedItem._id}/accept`, {
                remarks: adminNote || 'Approved and accepted at store by Admin'
              }));
              toast.success('Store return request accepted successfully!');
            }
          } else {
            // Rejection flow: supports handler transfer rejection or direct return rejection
            const payload = {
              reason: adminNote || 'Rejected by Admin',
              remarks: adminNote || 'Rejected by Admin',
              actionType: hasPendingTransfer ? 'reject_transfer' : 'reject'
            };

            try {
              await api.put(`/barcodes/return/${selectedItem._id}/reject`, payload);
            } catch (err1) {
              try {
                await api.put(`/barcodes/return/${selectedItem._id}/handler-action`, payload);
              } catch (err2) {
                await api.put(`/material/barcodes/return/${selectedItem._id}/reject`, payload);
              }
            }
            toast.success(hasPendingTransfer ? 'Return handler transfer rejected.' : 'Store return request rejected.');
          }
          setReturns(prev => prev.filter(r => r._id !== selectedItem._id));
        } else if (selectedItem.type === 'split') {
          if (actionType === 'reject') {
            const payload = {
              requestId: selectedItem._id,
              action: 'reject',
              storeRemark: adminNote || 'Rejected by Store',
              reason: adminNote || 'Rejected by Store'
            };
            await api.post('/barcodes/approve-split', payload)
              .catch(() => api.post('/material/barcodes/approve-split', payload));
            toast.success('Split request rejected.');
            setSplits(prev => prev.filter(s => s._id !== selectedItem._id));
            resetActionModal();
            return;
          }

          // Approve Flow: Phase 1 vs Phase 2
          if (splitPhase === 1) {
            // Phase 1: Store accepts split request and posts Autofill Stock Journal in Tally
            const acceptPayload = {
              storeRemark: adminNote || 'Store accepted split request'
            };
            let res;
            try {
              res = await api.post(`/barcodes/split-requests/${selectedItem._id}/accept`, acceptPayload);
            } catch (err) {
              res = await api.post('/barcodes/approve-split', {
                requestId: selectedItem._id,
                phase: 1,
                action: 'accept',
                ...acceptPayload
              });
            }

            const voucherNum = res.data?.tallyVoucherNumber || res.data?.splitReq?.tallyVoucherNumber || 'Posted';
            toast.success(`Phase 1 Complete: Autofill Stock Journal (${voucherNum}) created in Tally! Opening Phase 2...`);

            // Update local splits list
            setSplits(prev => prev.map(s => (s._id === selectedItem._id ? {
              ...s,
              status: 'store_accepted',
              tallyVoucherNumber: voucherNum,
              storeRemark: adminNote || s.storeRemark
            } : s)));

            // Immediately switch modal to Phase 2 confirmation box
            setSelectedItem(prev => ({
              ...prev,
              raw: {
                ...prev.raw,
                status: 'store_accepted',
                tallyVoucherNumber: voucherNum,
                storeRemark: adminNote || prev.raw?.storeRemark
              },
              details: `Phase 2: Barcode Scan Required • Tally Voucher: ${voucherNum}`
            }));
            setSplitPhase(2);
            setNewSplitBarcode('');
            setAdminNote('');
            setProcessing(false);
            return; // Keep modal open for Phase 2!
          } else {
            // Phase 2: Barcode Scan + Split Remarks
            if (!newSplitBarcode || !newSplitBarcode.trim()) {
              toast.error('Barcode is required! Please scan the printed barcode to complete split.');
              setProcessing(false);
              return;
            }

            const payload = {
              requestId: selectedItem._id,
              action: 'approve',
              phase: 2,
              newBarcode: newSplitBarcode.trim(),
              storeRemark: adminNote || 'Split approved and barcode scanned by Store',
              reason: adminNote || 'Split approved and barcode scanned by Store'
            };
            await api.post('/barcodes/approve-split', payload)
              .catch(() => api.post('/material/barcodes/approve-split', payload));
            toast.success(`Split completed successfully! New barcode ${newSplitBarcode.trim()} is now active for requester.`);
            setSplits(prev => prev.filter(s => s._id !== selectedItem._id));
            resetActionModal();
            return;
          }
        } else if (selectedItem.type === 'exchange') {
          // Exchange request approval (accept) / rejection
          const payload = {
            action: actionType === 'approve' ? 'accept' : 'reject',
            storeRemark: adminNote || (actionType === 'approve' ? 'Approved by Admin' : 'Rejected by Admin'),
            reason: adminNote || (actionType === 'approve' ? 'Approved by Admin' : 'Rejected by Admin')
          };
          await api.post(`/barcodes/exchange-requests/${selectedItem._id}/respond`, payload)
            .catch(() => api.post(`/material/barcodes/exchange-requests/${selectedItem._id}/respond`, payload));
          toast.success(`Warranty exchange request ${actionType === 'approve' ? 'accepted' : 'rejected'} successfully!`);
          setExchanges(prev => prev.filter(e => e._id !== selectedItem._id));
        } else if (selectedItem.type === 'merge') {
          // Merge request approval / rejection
          const payload = {
            requestId: selectedItem._id,
            action: actionType === 'approve' ? 'approve' : 'reject',
            storeRemark: adminNote || (actionType === 'approve' ? 'Approved by Admin' : 'Rejected by Admin'),
            reason: adminNote || (actionType === 'approve' ? 'Approved by Admin' : 'Rejected by Admin')
          };
          await api.post('/barcodes/approve-merge', payload)
            .catch(() => api.post('/material/barcodes/approve-merge', payload));
          toast.success(`Merge request ${actionType === 'approve' ? 'approved' : 'rejected'} successfully!`);
          setMerges(prev => prev.filter(m => m._id !== selectedItem._id));
        } else {
          // Material Transaction Action
          if (actionType === 'approve') {
            await api.put(`/material/transactions/${selectedItem._id}/approve`, {
              remarks: adminNote || 'Approved via Admin Console'
            }).catch(() => api.put(`/transactions/${selectedItem._id}/approve`, {
              remarks: adminNote || 'Approved via Admin Console'
            }));
            toast.success(`Material request approved successfully!`);
          } else {
            await api.put(`/material/transactions/${selectedItem._id}/reject`, {
              reason: adminNote || 'Rejected via Admin Console',
              permanent: true
            }).catch(() => api.put(`/transactions/${selectedItem._id}/reject`, {
              reason: adminNote || 'Rejected via Admin Console',
              permanent: true
            }));
            toast.success(`Material request rejected.`);
          }
          setMaterials(prev => prev.filter(m => m._id !== selectedItem._id));
        }
      } else if (selectedItem.category === 'accounts') {
        if (selectedItem.type === 'accounts_expense') {
          const raw = selectedItem.raw || {};
          const isAlreadyAccountsApproved =
            String(raw.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
            String(raw.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT';

          if (actionType === 'approve') {
            // Step 1: Accounts Admin approves the claim -> remark is REQUIRED
            if (!adminNote || !adminNote.trim()) {
              toast.error('Approval remark is required. Please enter a remark.');
              setProcessing(false);
              return;
            }
            const trimmedRemark = adminNote.trim();
            const res = await api.post(`/expense/claims/${selectedItem._id}/accounts-approve`, {
              remarks: trimmedRemark,
              reason: trimmedRemark,
              adminNote: trimmedRemark,
            });
            const updatedClaim = res.data?.data || {
              ...raw,
              status: 'ACCOUNTS_APPROVED',
              approvalStatus: 'APPROVED',
              paymentStatus: 'AWAITING_DISBURSEMENT',
              accountsApproval: {
                status: 'APPROVED',
                approvedByName: user?.name || 'Accounts Admin',
                approvedAt: new Date().toISOString(),
                remarks: trimmedRemark,
              },
            };
            setExpenseClaims(prev => prev.map(e => String(e._id) === String(selectedItem._id) ? updatedClaim : e));
            toast.success('Claim approved! Now ready to Mark Paid with payment proof, paid date, and remark.');
          } else if (actionType === 'pay') {
            // Step 2: Mark Paid with Paid Date, Payment Confirmation Proof, and Required Remark (only after Accounts Approval)
            if (!paymentDate) {
              toast.error('Please select the paid date.');
              setProcessing(false);
              return;
            }
            if (!paymentProofUrl) {
              toast.error('Please upload a payment confirmation proof.');
              setProcessing(false);
              return;
            }
            if (!adminNote || !adminNote.trim()) {
              toast.error('Payment remark is required. Please enter a remark.');
              setProcessing(false);
              return;
            }
            const trimmedRemark = adminNote.trim();
            const claimed = Number(raw.grandRequested || raw.amount || 0);
            const allowed = Number(raw.payableAmount || raw.grandAllowed || 0);
            const payable = allowed > 0 ? (claimed > 0 ? Math.min(allowed, claimed) : allowed) : (claimed > 0 ? claimed : 0);
            const finalPayable = roundRupee(payable > 0 ? payable : (claimed > 0 ? claimed : 0));

            const proofObj = {
              name: paymentProofName || 'Payment Confirmation Proof',
              url: paymentProofUrl,
              type: paymentProofType || '',
              size: paymentProofSize || 0,
            };

            if (selectedItem.isBulkPay && Array.isArray(selectedItem.bulkItems)) {
              const itemsToPay = selectedItem.bulkItems;
              const succeededIds = [];
              const failedMessages = [];
              setBulkPayProgress({ current: 0, total: itemsToPay.length });

              for (let idx = 0; idx < itemsToPay.length; idx += 1) {
                const claimItem = itemsToPay[idx];
                setBulkPayProgress({ current: idx + 1, total: itemsToPay.length });
                const itemRaw = claimItem.raw || {};
                const itemClaimed = Number(itemRaw.grandRequested || itemRaw.amount || 0);
                const itemAllowed = Number(itemRaw.payableAmount || itemRaw.grandAllowed || 0);
                const itemPayable = itemAllowed > 0
                  ? (itemClaimed > 0 ? Math.min(itemAllowed, itemClaimed) : itemAllowed)
                  : (itemClaimed > 0 ? itemClaimed : 0);
                const itemFinalPayable = roundRupee(itemPayable > 0 ? itemPayable : (itemClaimed > 0 ? itemClaimed : 0));

                try {
                  await api.post(`/expense/claims/${claimItem._id}/payment`, {
                    paidAmount: itemFinalPayable > 0 ? itemFinalPayable : undefined,
                    paymentDate,
                    paymentMethod: 'Bank Transfer (NEFT)',
                    paymentReference: paymentReference.trim() || trimmedRemark,
                    remarks: trimmedRemark,
                    reason: trimmedRemark,
                    paymentProof: proofObj,
                    paymentProofs: [proofObj],
                    paymentProofUrl,
                    paymentProofName: proofObj.name,
                    paymentProofType: proofObj.type,
                  });
                  succeededIds.push(String(claimItem._id));
                } catch (bulkErr) {
                  const errMsg = bulkErr?.response?.data?.message || bulkErr?.message || 'Payment failed';
                  failedMessages.push(`${claimItem.empCode || claimItem._id}: ${errMsg}`);
                }
              }

              if (succeededIds.length > 0) {
                const paidSet = new Set(succeededIds);
                setExpenseClaims(prev => prev.filter(e => !paidSet.has(String(e._id))));
                setSelectedApprovedIds(prev => prev.filter(id => !paidSet.has(String(id))));
                loadedTabsRef.current.delete(`${selectedCompanyId}_expense_history`);
              }

              if (failedMessages.length === 0) {
                toast.success(
                  `${succeededIds.length} approved expense claim${succeededIds.length > 1 ? 's' : ''} marked as Paid successfully!`
                );
              } else if (succeededIds.length > 0) {
                toast.error(
                  `${succeededIds.length} claim(s) marked Paid, ${failedMessages.length} failed (${failedMessages[0]}).`
                );
              } else {
                toast.error(failedMessages[0] || 'Failed to mark selected claims as Paid.');
                setBulkPayProgress({ current: 0, total: 0 });
                setProcessing(false);
                return;
              }
            } else {
              await api.post(`/expense/claims/${selectedItem._id}/payment`, {
                paidAmount: finalPayable > 0 ? finalPayable : undefined,
                paymentDate,
                paymentMethod: 'Bank Transfer (NEFT)',
                paymentReference: paymentReference.trim() || trimmedRemark,
                remarks: trimmedRemark,
                reason: trimmedRemark,
                paymentProof: proofObj,
                paymentProofs: [proofObj],
                paymentProofUrl,
                paymentProofName: proofObj.name,
                paymentProofType: proofObj.type,
              });
              toast.success('Expense claim marked as Paid successfully!');
              setExpenseClaims(prev => prev.filter(e => e._id !== selectedItem._id));
              setSelectedApprovedIds(prev => prev.filter(id => String(id) !== String(selectedItem._id)));
              loadedTabsRef.current.delete(`${selectedCompanyId}_expense_history`);
            }
          } else {
            // Reject claim: After Accounts approval, ONLY Super Admin is allowed to reject
            if (isAlreadyAccountsApproved && !isSuperAdmin) {
              toast.error('Only Super Admin can reject a claim after it has been approved by Accounts.');
              setProcessing(false);
              return;
            }
            if (!adminNote || !adminNote.trim()) {
              toast.error('Rejection reason / remark is required.');
              setProcessing(false);
              return;
            }
            const rejectNote = adminNote.trim();
            const isApprovalPending = raw.status === 'APPROVAL_PENDING' || raw.permissions?.awaitingApproval;
            if (isApprovalPending) {
              try {
                await api.post(`/expense/claims/${selectedItem._id}/approval-reject`, {
                  reason: rejectNote,
                  remarks: rejectNote,
                  rejectionReason: rejectNote
                });
              } catch (err) {
                await api.post(`/expense/claims/${selectedItem._id}/reject`, {
                  reason: rejectNote,
                  remarks: rejectNote,
                  rejectionReason: rejectNote,
                  adminNote: rejectNote
                });
              }
            } else {
              await api.post(`/expense/claims/${selectedItem._id}/reject`, {
                reason: rejectNote,
                remarks: rejectNote,
                rejectionReason: rejectNote,
                adminNote: rejectNote
              });
            }
            toast.success('Expense claim rejected.');
            setExpenseClaims(prev => prev.filter(e => e._id !== selectedItem._id));
          }
        } else if (selectedItem.type === 'close_request_accounts') {
          // Close / Conversion request (DC FOC / Invoice) -> Accounts Approval
          const payload = {
            action: actionType === 'approve' ? 'approve' : 'reject',
            rejectionReason: adminNote || (actionType === 'reject' ? 'Rejected by Accounts' : undefined),
            invoiceNumber: actionType === 'approve' ? (invoiceNumber.trim() || undefined) : undefined,
            documentNumber: actionType === 'approve' ? (invoiceNumber.trim() || undefined) : undefined,
            invoiceUrl: actionType === 'approve' ? (invoiceUrl.trim() || undefined) : undefined,
            url: actionType === 'approve' ? (invoiceUrl.trim() || undefined) : undefined,
            remarks: adminNote || (actionType === 'approve' ? 'Approved by Accounts Admin' : undefined),
          };
          await api.post(`/barcodes/close-requests/${selectedItem._id}/respond`, payload)
            .catch(() => api.post(`/material/barcodes/close-requests/${selectedItem._id}/respond`, payload));

          if (actionType === 'approve') {
            const isInvoice = String(selectedItem.raw?.documentType || '').toLowerCase() === 'invoice';
            toast.success(
              isInvoice
                ? 'Invoice conversion request approved with invoice documentation and forwarded to Store!'
                : `${selectedItem.raw?.documentType || 'DC FOC'} approved and forwarded to Store for physical acceptance!`
            );
          } else {
            toast.success(`Request rejected successfully.`);
          }
          setCloseRequests(prev => prev.filter(c => c._id !== selectedItem._id));
        } else {
          // Visit/Claim Action
          const visitPayload = {
            status: actionType === 'approve' ? 'Approved' : 'Rejected',
            remarks: adminNote,
            reason: adminNote
          };
          try {
            await api.patch(`/visits/${selectedItem._id}/status`, visitPayload);
          } catch (_) {
            await api.put(`/visits/${selectedItem._id}`, visitPayload);
          }
          toast.success(`Claim ${actionType === 'approve' ? 'approved' : 'rejected'} successfully!`);
          setAccountsData(prev => prev.filter(a => a._id !== selectedItem._id));
        }
      } else if (selectedItem.type === 'close_request_store') {
        // Close / Conversion request (DC FOC / DC Internal / Invoice) -> Store Physical Acceptance
        const payload = {
          action: actionType === 'approve' ? 'approve' : 'reject',
          rejectionReason: adminNote || (actionType === 'reject' ? 'Rejected by Store' : undefined),
          storeRemark: adminNote || undefined,
        };
        await api.post(`/barcodes/close-requests/${selectedItem._id}/respond`, payload)
          .catch(() => api.post(`/material/barcodes/close-requests/${selectedItem._id}/respond`, payload));

        if (actionType === 'approve') {
          toast.success(`${selectedItem.raw?.documentType || 'DC FOC'} physical acceptance verified & completed!`);
        } else {
          toast.success(`Request rejected.`);
        }
        setCloseRequests(prev => prev.filter(c => c._id !== selectedItem._id));
      } else if (selectedItem.type === 'rm_pending_expense') {
        if (!adminNote || !adminNote.trim()) {
          toast.error(actionType === 'approve' ? 'Approval remark is required.' : 'Rejection reason / remark is required.');
          setProcessing(false);
          return;
        }
        const trimmedNote = adminNote.trim();
        if (actionType === 'approve') {
          const res = await api.post(`/expense/claims/${selectedItem._id}/approve`, {
            remarks: trimmedNote,
            reason: trimmedNote,
            adminNote: trimmedNote,
          });
          const updatedClaim = res.data?.data;
          setRmPendingClaims(prev => prev.filter(c => String(c._id) !== String(selectedItem._id)));
          if (updatedClaim && String(updatedClaim.status || '').toUpperCase() === 'SUBMITTED') {
            loadedTabsRef.current.delete(`${selectedCompanyId}_expense_claims`);
            loadedTabsRef.current.delete(`${selectedCompanyId}_all`);
            fetchExpenseClaimsData(getReqConfig(selectedCompanyId));
            toast.success('Reporting Manager approval completed! Claim forwarded to Accounts.');
          } else {
            toast.success('1st approval completed! Claim forwarded for 2nd approval.');
          }
        } else {
          await api.post(`/expense/claims/${selectedItem._id}/approval-reject`, {
            reason: trimmedNote,
            remarks: trimmedNote,
            rejectionReason: trimmedNote,
          });
          setRmPendingClaims(prev => prev.filter(c => String(c._id) !== String(selectedItem._id)));
          loadedTabsRef.current.delete(`${selectedCompanyId}_expense_history`);
          toast.success('Claim rejected.');
        }
      }

      resetActionModal();
    } catch (err) {
      toast.error(err.response?.data?.message || `Failed to ${actionType} request`);
    } finally {
      setProcessing(false);
    }
  };

  const resolveItemCompany = (raw) => {
    if (!raw) return '';
    if (typeof raw?.companyName === 'string') return raw.companyName;
    if (typeof raw?.companyName === 'object') return raw.companyName?.name || '';
    if (raw?.companyId?.name) return String(raw.companyId.name);
    if (raw?.company?.name) return String(raw.company.name);
    const cId = String(raw?.companyId?._id || raw?.companyId || raw?.company?._id || raw?.company || '');
    if (cId && companies.length > 0) {
      const match = companies.find(c => String(c._id) === cId);
      if (match) return String(match.name);
    }
    return '';
  };

  // Combine & Filter Items
  const allStoreItems = !canViewStoreTab ? [] : [
    // 1. Material Transactions (pending authorization or dispatch)
    ...materials.filter(m => ['submitted', 'tl_approved', 'mgt_approved', 'ready_for_dispatch', 'store_accepted'].includes(m.status)).map(m => {
      const matSummary = m.materials && m.materials.length > 0
        ? m.materials.map(x => `${x.name} (Qty: ${x.quantity || 1} ${x.unit || ''})`).join(', ')
        : (m.materialName || 'Material Items');
      const reqName = m.requester?.fullName || m.requester?.name || m.requestedBy?.name || m.handler?.name || 'Requester Staff';
      const reqEmpId = m.requester?.employeeId || m.materials?.[0]?.name || m.materialName || 'Material';

      return {
        _id: m._id,
        category: 'store',
        isMaterialRequest: true,
        type: 'material',
        title: `Material Request (${m.transactionId || m._id.slice(-6).toUpperCase()})`,
        applicant: reqName,
        empCode: reqEmpId,
        companyName: resolveItemCompany(m),
        details: `Status: ${(m.status || '').toUpperCase()}${m.purpose ? ` • Purpose: ${m.purpose}` : ''} • Materials: ${matSummary}`,
        reason: m.description || m.remarks || m.purpose || m.notes || 'Material movement request',
        date: m.createdAt,
        raw: m
      };
    }),

    // 2. Custody Transfers (pending management approval or recipient acceptance)
    ...transfers.filter(t => ['pending', 'approved'].includes(t.status)).map(t => {
      const fromName = t.fromUser?.fullName || t.fromUser?.name || 'Sender';
      const toName = t.toUser?.fullName || t.toUser?.name || 'Recipient';
      const statusLabel = t.status === 'approved' ? 'Pending Recipient Acceptance' : 'Pending Management Approval';
      return {
        _id: t._id,
        category: 'store',
        isMaterialRequest: true,
        type: 'transfer',
        title: `Custody Transfer — Barcode ${t.barcode || 'N/A'}`,
        applicant: `${fromName} ➔ ${toName}`,
        empCode: t.barcode || 'BARCODE',
        companyName: resolveItemCompany(t),
        details: `Type: ${(t.type || 'Internal').replace('_', ' ').toUpperCase()} • ${statusLabel}`,
        reason: t.remarks || t.reason || 'Material custody transfer request',
        date: t.createdAt,
        raw: t
      };
    }),

    // 3. Store Returns (pending physical acceptance, handler assignment, etc.)
    ...returns.filter(r => !['completed', 'accepted', 'rejected', 'cancelled'].includes(r.status)).map(r => {
      const userName = r.fromUser?.fullName || r.fromUser?.name || 'Employee';
      const hasPendingTransfer = r.pendingHandlerTransfer?.status === 'pending';
      const targetHandlerName = r.pendingHandlerTransfer?.toHandler?.fullName || r.pendingHandlerTransfer?.toHandler?.name;
      const handlerName = r.returnHandler?.fullName || r.returnHandler?.name || targetHandlerName || 'Unassigned Handler';
      const statusLabel = hasPendingTransfer ? `Handler Transfer Pending (➔ ${targetHandlerName || 'New Handler'})`
        : r.status === 'collected' ? 'Collected by Handler'
          : r.status === 'store_received' ? 'Received at Store (Pending Acceptance)'
            : r.status === 'handler_assigned' ? `Handler Assigned (${handlerName})`
              : 'Pending Store / Handler Action';
      return {
        _id: r._id,
        category: 'store',
        isMaterialRequest: true,
        type: 'return',
        title: `Store Return — Barcode ${r.barcode || 'N/A'}`,
        applicant: userName,
        empCode: r.barcode || 'RETURN',
        companyName: resolveItemCompany(r),
        details: `Status: ${statusLabel} • Handler: ${handlerName}`,
        reason: r.remarks || r.reason || 'Material return to store request',
        date: r.createdAt,
        raw: r
      };
    }),

    // 4. Reel / Lot Split Requests
    ...splits.filter(s => ['pending', 'store_accepted'].includes(s.status)).map(s => {
      const reqName = s.requester?.fullName || s.requester?.name || 'Requester';
      const isAccepted = s.status === 'store_accepted';
      return {
        _id: s._id,
        category: 'store',
        isMaterialRequest: true,
        type: 'split',
        title: `Reel/Lot Split — Barcode ${s.barcode || 'N/A'}`,
        applicant: reqName,
        empCode: s.barcode || 'SPLIT',
        companyName: resolveItemCompany(s),
        details: isAccepted
          ? `Phase 2: Barcode Scan Required • Tally Voucher: ${s.tallyVoucherNumber || 'Posted'}`
          : `Material: ${s.materialName || 'Material'} • Split Qty: ${s.newQuantity || 1} • Target: ${s.requestedMaterialName || s.materialName || 'New Split'}`,
        reason: s.reason || 'Material split into smaller lot / length',
        date: s.createdAt,
        raw: s
      };
    }),

    // 5. Warranty Barcode Exchange Requests
    ...exchanges.filter(e => e.status === 'pending').map(e => {
      const reqName = e.requester?.fullName || e.requester?.name || 'Requester';
      return {
        _id: e._id,
        category: 'store',
        isMaterialRequest: true,
        type: 'exchange',
        title: `Warranty Exchange — Old Barcode ${e.oldBarcode || 'N/A'}`,
        applicant: reqName,
        empCode: e.oldBarcode || 'EXCHANGE',
        companyName: resolveItemCompany(e),
        details: e.newBarcodeMode === 'existing' && e.newBarcode
          ? `Scanned Replacement: ${e.newBarcode}`
          : `TDL Auto-Generate (2-Phase) • ${e.newBarcode || 'Pending Store Assignment'}`,
        reason: e.warrantyReason || e.reason || 'Warranty replacement barcode exchange request',
        date: e.createdAt,
        raw: e
      };
    }),

    // 6. Barcode Merge / Consolidation Requests
    ...merges.filter(m => m.status === 'pending').map(m => {
      const reqName = m.requester?.fullName || m.requester?.name || 'Requester';
      const bCount = (m.mergeBarcodes || []).length;
      return {
        _id: m._id,
        category: 'store',
        isMaterialRequest: true,
        type: 'merge',
        title: `Material Merge — ${bCount} Barcodes (${m.selectedParentBarcode || m.mergeBarcodes?.[0] || 'Parent'})`,
        applicant: reqName,
        empCode: m.selectedParentBarcode || 'MERGE',
        companyName: resolveItemCompany(m),
        details: `Consolidating: ${(m.mergeBarcodes || []).join(', ')} • Target: ${m.requestedMaterialName || 'Consolidated Stock'}`,
        reason: m.reason || 'Merge remnants / barcodes into consolidated stock',
        date: m.createdAt,
        raw: m
      };
    }),

    // 7. Conversions & Closures (Store Physical Verification)
    ...closeRequests.filter(c => c.status === 'pending_store_acceptance' || (c.status === 'pending' && c.documentType === 'DC Internal')).map(c => ({
      _id: c._id,
      category: 'store',
      isMaterialRequest: true,
      type: 'close_request_store',
      title: `Material Movement — ${c.documentType || 'DC FOC'} Physical Acceptance (${c.barcode})`,
      applicant: c.requester?.fullName || c.requester?.name || 'Requester Staff',
      empCode: c.barcode || 'BARCODE',
      companyName: resolveItemCompany(c),
      details: `Material Movement: ${c.documentType} • Store Physical Verification`,
      reason: `Customer: ${c.customerName || 'N/A'} • ${c.remarks || 'Awaiting physical verification and stock closure'}`,
      date: c.updatedAt || c.createdAt,
      raw: c
    }))
  ];

  const allAccountClaimItems = accountsData.map(a => ({
    _id: a._id,
    category: 'accounts',
    type: 'visit',
    title: `Customer Visit Claim (${a.customerName || 'Visit'})`,
    applicant: a.employeeName || a.user?.name || 'Sales Rep',
    empCode: a.customerPhone || 'Customer Claim',
    companyName: resolveItemCompany(a),
    details: `Location: ${a.location || 'Client Location'}`,
    reason: a.purpose || a.notes || 'Visit verification request',
    date: a.visitDate || a.createdAt,
    expenseDate: a.visitDate || a.createdAt,
    raw: a
  }));

  const allAccountMaterialItems = closeRequests.filter(c => c.status === 'pending_accounts_approval').map(c => ({
    _id: c._id,
    category: 'accounts',
    isMaterialRequest: true,
    type: 'close_request_accounts',
    title: `Material Movement — ${c.documentType || 'DC FOC'} Audit (${c.barcode})`,
    applicant: c.requester?.fullName || c.requester?.name || 'Requester Staff',
    empCode: c.barcode || 'BARCODE',
    companyName: resolveItemCompany(c),
    details: `Material Movement: ${c.documentType} • Accounts Compliance Audit`,
    reason: `Customer: ${c.customerName || 'N/A'} • Management Authorized: ${c.managementApprover?.fullName || c.managementApprover?.name || 'Yes'} • ${c.remarks || 'Material conversion to ' + c.documentType}`,
    date: c.updatedAt || c.createdAt,
    raw: c
  }));

  const allExpenseClaimItems = !canViewExpenseTab ? [] : [
    ...expenseClaims.map(c => {
      const isAccApproved =
        String(c.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
        String(c.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT';
      return {
        _id: c._id,
        category: 'accounts',
        type: 'accounts_expense',
        isAccountsApproved: isAccApproved,
        title: `Expense Claim (${getResolvedClaimType(c).label}) • ₹${roundRupee(c.payableAmount || c.grandAllowed || c.grandRequested || 0)}`,
        applicant: c.submittedBy?.name || c.submittedByName || c.employeeClaims?.[0]?.employee?.name || 'Employee',
        empCode: c.claimNumber || 'EXP-CLAIM',
        companyName: resolveItemCompany(c),
        details: `${c.employeeCount || 1} Employee(s) • Req: ₹${c.grandRequested} • Allowed: ₹${c.grandAllowed}${c.fullPayment?.requested ? ' • ⚡ Full Payment Requested' : (c.managerApproval?.kind === 'OTHER_EXPENSE' ? ' • 👤 Manager Approval' : '')}`,
        reason: c.trip?.purpose || c.purpose || (c.employeeClaims?.[0]?.items?.[0]?.description) || (isAccApproved ? 'Approved by Accounts • Ready for payment' : 'Pending Accounts approval'),
        date: c.submittedAt || c.createdAt,
        expenseDate: c.claimDate || c.fromDate || c.submittedAt || c.createdAt,
        raw: c
      };
    }),
    ...allAccountClaimItems
  ].sort((a, b) => {
    const timeA = new Date(a.raw?.submittedAt || a.raw?.createdAt || a.date || 0).getTime();
    const timeB = new Date(b.raw?.submittedAt || b.raw?.createdAt || b.date || 0).getTime();
    return timeB - timeA;
  });

  const allExpenseHistoryItems = !canViewExpenseHistoryTab ? [] : expenseHistory
    .filter(c => {
      const st = String(c.status || '').toUpperCase().trim();
      if (['HR_PENDING', 'ACCOUNTS_PENDING', 'SUBMITTED', 'DRAFT', 'CREATED', 'RETURNED', 'HR_APPROVED', 'APPROVAL_PENDING'].includes(st)) {
        return false;
      }
      const ma = String(c.managerApproval?.status || '').toUpperCase().trim();
      const fa = String(c.financeApproval?.status || '').toUpperCase().trim();
      if (ma === 'PENDING' || ma === 'REJECTED' || fa === 'PENDING' || fa === 'REJECTED') {
        return false;
      }
      return (
        st === 'PAID' ||
        st === 'DISBURSED' ||
        st === 'SETTLED' ||
        st === 'HR_REJECTED' ||
        st === 'ACCOUNTS_REJECTED' ||
        st === 'REJECTED'
      );
    })
    .map(c => {
      const st = String(c.status || '').toUpperCase().trim();
      const isPaid = st === 'PAID' || st === 'DISBURSED' || st === 'SETTLED';
      const isHrRejected = st === 'HR_REJECTED';
      const isAccountsRejected = st === 'ACCOUNTS_REJECTED';
      const isRejected = isHrRejected || isAccountsRejected || st === 'REJECTED';

      let statusBadge = 'Paid';
      let statusColor = 'bg-emerald-50 text-emerald-700 border-emerald-200';
      if (isPaid) {
        statusBadge = 'Paid';
        statusColor = 'bg-emerald-50 text-emerald-700 border-emerald-200';
      } else if (isHrRejected) {
        statusBadge = 'Rejected by HR';
        statusColor = 'bg-rose-50 text-rose-700 border-rose-200';
      } else if (isAccountsRejected) {
        statusBadge = 'Rejected by Accounts';
        statusColor = 'bg-rose-50 text-rose-700 border-rose-200';
      } else {
        statusBadge = 'Rejected';
        statusColor = 'bg-rose-50 text-rose-700 border-rose-200';
      }

      const lastApproval = Array.isArray(c.approvalHistory) && c.approvalHistory.length > 0
        ? c.approvalHistory[c.approvalHistory.length - 1]
        : null;

      let reasonText = '';
      if (isHrRejected) {
        reasonText = c.hrRemarks ||
          (Array.isArray(c.approvalHistory) && [...c.approvalHistory].reverse().find(a => a.action === 'rejected')?.remarks) ||
          c.decisionRemarks ||
          'Rejected by HR Admin';
      } else if (isAccountsRejected) {
        reasonText = c.accountsRemarks ||
          (Array.isArray(c.approvalHistory) && [...c.approvalHistory].reverse().find(a => a.action === 'rejected')?.remarks) ||
          c.decisionRemarks ||
          'Rejected by Accounts';
      } else if (isRejected) {
        reasonText = c.accountsRemarks || c.hrRemarks ||
          (Array.isArray(c.approvalHistory) && [...c.approvalHistory].reverse().find(a => a.action === 'rejected')?.remarks) ||
          c.decisionRemarks ||
          'Rejected';
      } else if (isPaid) {
        reasonText = c.disbursement?.remarks ||
          c.accountsRemarks ||
          c.decisionRemarks ||
          (Array.isArray(c.approvalHistory) && [...c.approvalHistory].reverse().find(a => a.action === 'approved' || a.action === 'disbursed')?.remarks) ||
          'Disbursed and processed by Accounts';
      } else {
        reasonText = c.decisionRemarks || c.trip?.purpose || c.purpose || 'Expense Claim';
      }

      const paidVal = c.disbursement?.paidAmount || c.paidAmount;
      const expDate = c.claimDate || c.fromDate || c.toDate || c.disbursement?.paidAt || c.disbursedAt || c.actionedAt || lastApproval?.timestamp || c.updatedAt || c.submittedAt || c.createdAt;

      return {
        _id: c._id,
        category: 'expense_history',
        type: 'expense_history',
        isHistory: true,
        statusBadge,
        statusColor,
        isApproved: isPaid,
        isRejected,
        title: `Expense Claim (${getResolvedClaimType(c).label}) • ₹${roundRupee(c.payableAmount || c.grandAllowed || c.grandRequested || 0)}`,
        applicant: c.submittedBy?.name || c.submittedByName || c.employeeClaims?.[0]?.employee?.name || 'Employee',
        empCode: c.claimNumber || 'EXP-CLAIM',
        companyName: resolveItemCompany(c),
        details: `${c.employeeCount || 1} Employee(s) • Req: ₹${c.grandRequested || 0} • Allowed: ₹${c.grandAllowed || 0}${paidVal ? ` • Paid: ₹${roundRupee(paidVal)}` : ''}`,
        reason: reasonText,
        date: expDate,
        expenseDate: expDate,
        raw: c
      };
    });

  const allRmPendingItems = !canViewRmPendingTab ? [] : rmPendingClaims.map(c => {
    const rmName = c.managerApproval?.approver?.name || c.managerApproval?.approverName || 'Unassigned';
    const rmCode = c.managerApproval?.approver?.employeeIdCode || '';
    const rmDept = c.managerApproval?.approver?.department || '';
    return {
      _id: c._id,
      category: 'rm_approval',
      type: 'rm_pending_expense',
      reportingManagerName: rmName,
      reportingManagerCode: rmCode,
      reportingManagerDept: rmDept,
      title: `Expense Claim (${getResolvedClaimType(c).label}) • ₹${c.payableAmount || c.grandAllowed || c.grandRequested || 0}`,
      applicant: c.submittedBy?.name || c.submittedByName || c.employeeClaims?.[0]?.employee?.name || 'Employee',
      empCode: c.claimNumber || 'EXP-CLAIM',
      companyName: resolveItemCompany(c),
      details: `${c.employeeCount || 1} Employee(s) • Req: ₹${c.grandRequested || 0} • Allowed: ₹${c.grandAllowed || 0}${c.fullPayment?.requested ? ' • ⚡ Full Payment Requested' : ''}`,
      reason: c.trip?.purpose || c.purpose || (c.employeeClaims?.[0]?.items?.[0]?.description) || 'Awaiting Reporting Manager approval',
      date: c.submittedAt || c.createdAt,
      expenseDate: c.claimDate || c.fromDate || c.submittedAt || c.createdAt,
      raw: c,
    };
  }).sort((a, b) => {
    const timeA = new Date(a.raw?.submittedAt || a.raw?.createdAt || a.date || 0).getTime();
    const timeB = new Date(b.raw?.submittedAt || b.raw?.createdAt || b.date || 0).getTime();
    return timeB - timeA;
  });

  const pendingApprovalClaimItems = allExpenseClaimItems.filter(
    item => !(item.isAccountsApproved || String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED')
  );
  const approvedPendingPaymentItems = allExpenseClaimItems.filter(
    item => item.isAccountsApproved || String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED'
  );

  let displayItems = [];
  if (activeTab === 'all') {
    displayItems = [...allExpenseClaimItems, ...allStoreItems, ...allAccountMaterialItems];
  } else if (activeTab === 'expense_claims' || activeTab === 'account_claims') {
    displayItems = pendingApprovalClaimItems;
  } else if (activeTab === 'approved_claims') {
    displayItems = approvedPendingPaymentItems;
  } else if (activeTab === 'rm_pending_claims') {
    displayItems = allRmPendingItems;
  } else if (activeTab === 'store') {
    displayItems = allStoreItems;
  } else if (activeTab === 'account_materials') {
    displayItems = allAccountMaterialItems;
  } else if (activeTab === 'expense_history') {
    displayItems = allExpenseHistoryItems;
  }

  // Auto-open claim details when navigated directly with targetClaimId (open only once per navigation)
  useEffect(() => {
    if (!targetClaimId || handledTargetClaimIdRef.current === String(targetClaimId)) {
      return;
    }

    const match = [...allExpenseClaimItems, ...allExpenseHistoryItems].find(
      i => String(i._id) === String(targetClaimId) || String(i.raw?._id) === String(targetClaimId)
    );

    if (match) {
      handledTargetClaimIdRef.current = String(targetClaimId);
      setDetailItem(match);
      try {
        window.history.replaceState({ ...location.state, targetClaimId: null }, document.title);
      } catch (_) { }
      return;
    }

    let isSubscribed = true;
    if (!loading) {
      api.get(`/expense/claims/${targetClaimId}`).then(res => {
        if (!isSubscribed) return;
        const c = res.data?.data || res.data;
        if (c && (String(c._id) === String(targetClaimId))) {
          handledTargetClaimIdRef.current = String(targetClaimId);
          const st = String(c.status || '').toUpperCase().trim();
          const isHistory = ['PAID', 'DISBURSED', 'SETTLED', 'HR_REJECTED', 'ACCOUNTS_REJECTED', 'REJECTED'].includes(st);
          const formatted = {
            _id: c._id,
            category: isHistory ? 'expense_history' : 'accounts',
            type: isHistory ? 'expense_history' : 'accounts_expense',
            isHistory,
            isApproved: st === 'PAID' || st === 'DISBURSED' || st === 'SETTLED',
            isRejected: st.includes('REJECTED'),
            title: `Expense Claim (${getResolvedClaimType(c).label}) • ₹${roundRupee(c.payableAmount || c.grandAllowed || c.grandRequested || 0)}`,
            applicant: c.submittedBy?.name || c.submittedByName || c.employeeClaims?.[0]?.employee?.name || 'Employee',
            empCode: c.claimNumber || 'EXP-CLAIM',
            companyName: resolveItemCompany(c),
            details: `${c.employeeCount || 1} Employee(s) • Req: ₹${c.grandRequested || 0} • Allowed: ₹${c.grandAllowed || 0}`,
            reason: c.decisionRemarks || c.trip?.purpose || c.purpose || 'Expense Claim',
            date: c.submittedAt || c.createdAt,
            expenseDate: c.claimDate || c.fromDate || c.submittedAt || c.createdAt,
            raw: c,
          };
          setDetailItem(formatted);
          try {
            window.history.replaceState({ ...location.state, targetClaimId: null }, document.title);
          } catch (_) { }
        }
      }).catch(() => { });
    }

    return () => {
      isSubscribed = false;
    };
  }, [targetClaimId, expenseClaims, expenseHistory, loading]);

  if (searchTerm) {
    displayItems = displayItems.filter(item =>
      item.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
      item.applicant.toLowerCase().includes(searchTerm.toLowerCase()) ||
      item.details.toLowerCase().includes(searchTerm.toLowerCase()) ||
      item.reason.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (item.reportingManagerName && item.reportingManagerName.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (item.reportingManagerCode && item.reportingManagerCode.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (item.statusBadge && item.statusBadge.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (item.empCode && item.empCode.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (item.companyName && item.companyName.toLowerCase().includes(searchTerm.toLowerCase()))
    );
  }

  // Available filter options (All Database Employees + any extra from loaded claims)
  const availableEmployees = useMemo(() => {
    const map = new Map();
    allDbEmployees.forEach(e => {
      const name = (e.name || e.fullName || '').trim();
      const code = e.employeeIdCode || e.employeeId || e.employeeCode || '';
      if (name) map.set(name.toLowerCase(), { name, code });
    });
    [...(expenseClaims || []), ...(expenseHistory || [])].forEach(c => {
      const name = (c.submittedBy?.name || c.submittedBy?.fullName || c.submittedByName || c.employeeClaims?.[0]?.employee?.name || '').trim();
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), { name, code: c.submittedBy?.employeeIdCode || c.submittedBy?.employeeId || c.employeeCode || '' });
      }
      if (Array.isArray(c.employeeClaims)) {
        c.employeeClaims.forEach(ec => {
          const ecName = (ec.employee?.name || ec.employee?.fullName || ec.employeeName || '').trim();
          if (ecName && !map.has(ecName.toLowerCase())) {
            map.set(ecName.toLowerCase(), { name: ecName, code: ec.employee?.employeeIdCode || ec.employee?.employeeId || '' });
          }
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [allDbEmployees, expenseClaims, expenseHistory]);

  // Available cities from Expense Management city masters + loaded claims
  const availableCities = useMemo(() => {
    const map = new Map();
    allDbCities.forEach(c => {
      const cityName = (typeof c === 'string' ? c : c?.city || '').trim();
      if (cityName) map.set(cityName.toLowerCase(), { city: cityName, cityClass: c?.cityClass || '' });
    });
    [...(expenseClaims || []), ...(expenseHistory || [])].forEach(c => {
      [c.trip?.destination, c.destinationCity, c.city].forEach(rawDest => {
        const dest = (rawDest || '').trim();
        if (dest && !map.has(dest.toLowerCase())) {
          map.set(dest.toLowerCase(), { city: dest, cityClass: '' });
        }
      });
    });
    return Array.from(map.values()).sort((a, b) => a.city.localeCompare(b.city));
  }, [allDbCities, expenseClaims, expenseHistory]);

  // Apply Advanced Filters to displayItems
  if (filterEmployee && filterEmployee !== 'ALL') {
    const qEmp = filterEmployee.toLowerCase().trim();
    displayItems = displayItems.filter(item => {
      const candidates = [
        item.applicant,
        item.raw?.submittedBy?.name,
        item.raw?.submittedBy?.fullName,
        item.raw?.submittedByName,
        ...(Array.isArray(item.raw?.employeeClaims)
          ? item.raw.employeeClaims.map(ec => ec.employee?.name || ec.employee?.fullName || ec.employeeName)
          : []),
      ].filter(Boolean);
      return candidates.some(n => String(n).toLowerCase().includes(qEmp));
    });
  }

  if (filterCity && filterCity.trim()) {
    const qCity = filterCity.toLowerCase().trim();
    displayItems = displayItems.filter(item => {
      const candidates = [
        item.raw?.trip?.destination,
        item.raw?.destinationCity,
        item.raw?.destination,
        item.raw?.city,
        item.raw?.location,
      ].filter(Boolean);
      return candidates.some(c => String(c).toLowerCase().includes(qCity));
    });
  }

  if (filterExpenseType && filterExpenseType !== 'ALL') {
    const qType = filterExpenseType.toUpperCase().trim();
    displayItems = displayItems.filter(item => {
      if (item.type !== 'accounts_expense' && item.type !== 'expense_history' && item.type !== 'rm_pending_expense') return false;
      const resolved = getResolvedClaimType(item.raw);
      return resolved.code === qType;
    });
  }

  if (filterStatus && filterStatus !== 'ALL') {
    const qStatus = filterStatus.toUpperCase();
    displayItems = displayItems.filter(item => {
      const rawSt = String(item.raw?.status || '').toUpperCase().trim();
      const isAccApp = Boolean(item.isAccountsApproved || rawSt === 'ACCOUNTS_APPROVED' || String(item.raw?.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT');
      if (qStatus === 'RM_PENDING') {
        return item.type === 'rm_pending_expense' || rawSt === 'APPROVAL_PENDING';
      }
      if (qStatus === 'PENDING_APPROVAL') {
        return !item.isHistory && !isAccApp;
      }
      if (qStatus === 'ACCOUNTS_APPROVED') {
        return isAccApp;
      }
      if (qStatus === 'PAID') {
        return Boolean(item.isApproved || ['PAID', 'DISBURSED', 'SETTLED'].includes(rawSt));
      }
      if (qStatus === 'REJECTED') {
        return Boolean(item.isRejected || rawSt.includes('REJECTED'));
      }
      if (qStatus === 'FULL_PAYMENT') {
        return Boolean(item.raw?.fullPayment?.requested || item.raw?.fullPaymentRequested);
      }
      return true;
    });
  }

  if (filterVisitType && filterVisitType !== 'ALL') {
    const qVisit = filterVisitType.toUpperCase();
    displayItems = displayItems.filter(item => {
      if (item.type !== 'accounts_expense' && item.type !== 'rm_pending_expense') return false;
      const raw = item.raw || {};
      const cMode = (raw.claimMode || '').toUpperCase().trim();
      const cType = (raw.claimType || raw.expenseType || '').toUpperCase().trim();
      const isLodg = cMode === 'LODGING' || cType === 'LODGING' || cType === 'LODGING_EXPENSE';
      if (isLodg) return false;
      const isVisit = Boolean(
        raw.isVisit ||
        String(raw.visitType || '').toUpperCase() === 'VISIT' ||
        (Array.isArray(raw.serviceReports) && raw.serviceReports.length > 0) ||
        raw.entries?.some(e => e.isVisit || String(e.visitType || '').toUpperCase() === 'VISIT') ||
        raw.employeeClaims?.some(ec => ec.items?.some(it => it.isVisit || String(it.visitType || '').toUpperCase() === 'VISIT'))
      );
      return qVisit === 'VISIT' ? isVisit : !isVisit;
    });
  }

  if (filterFromDate || filterToDate) {
    displayItems = displayItems.filter(item => {
      let targetDateStr =
        item.raw?.claimDate ||
        item.raw?.fromDate ||
        item.raw?.trip?.fromDate ||
        item.expenseDate ||
        item.date ||
        item.raw?.submittedAt ||
        item.raw?.createdAt;
      if (!targetDateStr) return false;
      try {
        const d = new Date(targetDateStr).toISOString().split('T')[0];
        if (filterFromDate && d < filterFromDate) return false;
        if (filterToDate && d > filterToDate) return false;
      } catch (_) {
        return false;
      }
      return true;
    });
  }

  // Always show claims from latest apply claims (latest submission/creation date first)
  displayItems.sort((a, b) => {
    const timeA = new Date(a.raw?.submittedAt || a.raw?.createdAt || a.date || 0).getTime();
    const timeB = new Date(b.raw?.submittedAt || b.raw?.createdAt || b.date || 0).getTime();
    return timeB - timeA;
  });

  const activeFiltersCount = [
    filterEmployee !== 'ALL' && filterEmployee,
    filterCity.trim(),
    filterExpenseType !== 'ALL' && filterExpenseType,
    filterStatus !== 'ALL' && filterStatus,
    filterVisitType !== 'ALL' && filterVisitType,
    filterFromDate,
    filterToDate,
  ].filter(Boolean).length;

  const resetAllFilters = () => {
    setFilterEmployee('ALL');
    setFilterCity('');
    setFilterExpenseType('ALL');
    setFilterStatus('ALL');
    setFilterVisitType('ALL');
    setFilterFromDate('');
    setFilterToDate('');
    setSearchTerm('');
  };

  const isApprovedPayableClaim = (item) =>
    item?.type === 'accounts_expense' &&
    (item.isAccountsApproved ||
      String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
      String(item.raw?.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT');

  const getClaimPayableAmount = (raw = {}) => {
    const claimed = Number(raw.grandRequested || raw.amount || 0);
    const allowed = Number(raw.payableAmount || raw.grandAllowed || 0);
    const payable = allowed > 0 ? (claimed > 0 ? Math.min(allowed, claimed) : allowed) : (claimed > 0 ? claimed : 0);
    return roundRupee(payable > 0 ? payable : (claimed > 0 ? claimed : 0));
  };

  const selectableApprovedItems = displayItems.filter(isApprovedPayableClaim);
  const selectedApprovedIdSet = new Set(selectedApprovedIds.map(String));
  const selectedApprovedItems = selectableApprovedItems.filter((item) =>
    selectedApprovedIdSet.has(String(item._id))
  );
  const allVisibleApprovedSelected =
    selectableApprovedItems.length > 0 &&
    selectedApprovedItems.length === selectableApprovedItems.length;
  const selectedApprovedTotalPayable = selectedApprovedItems.reduce(
    (sum, item) => sum + getClaimPayableAmount(item.raw),
    0
  );

  const toggleSelectApprovedClaim = (id) => {
    const idStr = String(id);
    setSelectedApprovedIds((prev) =>
      prev.includes(idStr) ? prev.filter((x) => x !== idStr) : [...prev, idStr]
    );
  };

  const toggleSelectAllApproved = () => {
    if (allVisibleApprovedSelected) {
      const visibleSet = new Set(selectableApprovedItems.map((i) => String(i._id)));
      setSelectedApprovedIds((prev) => prev.filter((id) => !visibleSet.has(String(id))));
    } else {
      setSelectedApprovedIds(selectableApprovedItems.map((i) => String(i._id)));
    }
  };

  const openBulkPayModal = () => {
    if (selectedApprovedItems.length === 0) {
      toast.error('Please select at least one approved claim to mark as paid.');
      return;
    }
    const uniqueApplicants = [...new Set(selectedApprovedItems.map((i) => i.applicant).filter(Boolean))];
    const totalReq = selectedApprovedItems.reduce((s, i) => s + Number(i.raw?.grandRequested || i.raw?.amount || 0), 0);
    const totalAllowed = selectedApprovedItems.reduce((s, i) => s + Number(i.raw?.grandAllowed || 0), 0);
    const totalPayable = selectedApprovedItems.reduce((s, i) => s + getClaimPayableAmount(i.raw), 0);

    openActionModal(
      {
        _id: 'BULK_PAY',
        category: 'accounts',
        type: 'accounts_expense',
        isBulkPay: true,
        bulkItems: selectedApprovedItems,
        title: `${selectedApprovedItems.length} Approved Expense Claim${selectedApprovedItems.length > 1 ? 's' : ''} • ₹${totalPayable.toLocaleString('en-IN')}`,
        applicant:
          uniqueApplicants.length === 1
            ? uniqueApplicants[0]
            : `${uniqueApplicants.length} Employees (${uniqueApplicants.slice(0, 3).join(', ')}${uniqueApplicants.length > 3 ? ` +${uniqueApplicants.length - 3} more` : ''})`,
        details: `${selectedApprovedItems.length} Claim(s) Selected • Req: ₹${totalReq.toLocaleString('en-IN')} • Allowed: ₹${totalAllowed.toLocaleString('en-IN')}`,
        raw: {
          payableAmount: totalPayable,
          grandAllowed: totalAllowed,
          grandRequested: totalReq,
        },
      },
      'pay'
    );
  };

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto space-y-8 animate-fade-up">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-indigo-900 via-indigo-800 to-slate-900 rounded-[2.5rem] p-8 md:p-10 text-white shadow-2xl relative overflow-hidden flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div className="relative z-10 space-y-2">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-white/10 backdrop-blur-md border border-white/20 text-xs font-bold tracking-widest text-indigo-200">
            <Clock size={14} className="animate-spin-slow" />
            Pending Authorization Portal
          </div>
          <h1 className="text-3xl md:text-4xl font-extrabold tracking-tight">Pending Approvals</h1>
          <p className="text-slate-300 text-xs md:text-sm font-medium max-w-xl">
            {isSuperAdmin
              ? 'Super Admin Multi-Company Authorization Queue. Review, approve or reject across all companies.'
              : isCompanyAdmin
                ? 'Company Admin Multi-Department Authorization Portal. Review and action HR, Store, and Accounts queues.'
                : `Review and approve pending request queues for ${isHRAdmin ? 'HR Expense Reviews' : 'Accounts & Claims'}.`}
          </p>
        </div>

        <div className="relative z-10 flex flex-wrap items-center gap-3">
          <button
            onClick={() => {
              loadedTabsRef.current.clear();
              fetchPendingData(selectedCompanyId, activeTab, true);
            }}
            disabled={loading}
            className="px-5 py-2.5 bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/20 rounded-2xl text-xs font-bold transition-all flex items-center gap-2 active:scale-95 text-white cursor-pointer"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        {/* Decorative Circles */}
        <div className="absolute -right-10 -bottom-10 w-60 h-60 bg-indigo-500/10 rounded-full blur-3xl" />
        <div className="absolute left-1/2 top-0 w-40 h-40 bg-indigo-400/10 rounded-full blur-2xl" />
      </div>

      {/* Filter Tabs & Search */}
      <div className="flex flex-col md:flex-row justify-between items-stretch md:items-center gap-4 bg-white p-4 rounded-3xl border border-slate-200/80 shadow-sm">
        {/* Category Tabs */}
        <div className="flex flex-wrap items-center gap-2">
          {(isSuperAdmin || isCompanyAdmin) && (
            <button
              onClick={() => setActiveTab('all')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'all' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <Layers size={15} />
              All Approvals ({allExpenseClaimItems.length + allStoreItems.length + allAccountMaterialItems.length})
            </button>
          )}

          {canViewExpenseTab && (
            <button
              onClick={() => setActiveTab('expense_claims')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'expense_claims' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <DollarSign size={15} />
              Expense Claims ({pendingApprovalClaimItems.length})
            </button>
          )}

          {canViewExpenseTab && (
            <button
              onClick={() => setActiveTab('approved_claims')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'approved_claims' ? 'bg-teal-600 text-white shadow-lg shadow-teal-100' : 'bg-teal-50/70 text-teal-800 hover:bg-teal-100/80 border border-teal-200/60'}`}
            >
              <CheckCircle2 size={15} />
              Approved • Payment Pending ({approvedPendingPaymentItems.length})
            </button>
          )}

          {canViewRmPendingTab && (
            <button
              onClick={() => setActiveTab('rm_pending_claims')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'rm_pending_claims' ? 'bg-amber-600 text-white shadow-lg shadow-amber-100' : 'bg-amber-50/80 text-amber-800 hover:bg-amber-100/80 border border-amber-200/70'}`}
            >
              <Users size={15} />
              Reporting Manager Pending ({allRmPendingItems.length})
            </button>
          )}

          {canViewStoreTab && (
            <button
              onClick={() => setActiveTab('store')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'store' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <ArrowRightLeft size={15} />
              Store & Material ({allStoreItems.length})
            </button>
          )}

          {(canViewStoreTab || isAccountAdmin) && (
            <button
              onClick={() => setActiveTab('account_materials')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'account_materials' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <Package size={15} />
              Account Material ({allAccountMaterialItems.length})
            </button>
          )}

          {canViewExpenseHistoryTab && (
            <button
              onClick={() => setActiveTab('expense_history')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'expense_history' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <History size={15} />
              Expense History ({allExpenseHistoryItems.length})
            </button>
          )}

          {canViewExpenseTab && (
            <button
              onClick={() => setActiveTab('loan_payments')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'loan_payments' ? 'bg-cyan-600 text-white shadow-lg shadow-cyan-100' : 'bg-cyan-50/80 text-cyan-800 hover:bg-cyan-100/80 border border-cyan-200/70'}`}
            >
              <DollarSign size={15} />
              Loan Payments ({loanPayments.length})
            </button>
          )}

          {canViewLoanHistoryTab && (
            <button
              onClick={() => setActiveTab('loan_history')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'loan_history' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <History size={15} />
              Loan History ({loanHistory.length})
            </button>
          )}
        </div>

        {/* Search Field & Advanced Filter Toggle */}
        <div className="flex items-center gap-2">
          <div className="relative min-w-[220px]">
            <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search by title, applicant, ID..."
              className="w-full pl-11 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white transition-all"
            />
          </div>
          <button
            onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
            className={`px-3.5 py-2.5 rounded-2xl border text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${showAdvancedFilters || activeFiltersCount > 0 ? 'bg-indigo-50 text-indigo-700 border-indigo-300' : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'}`}
          >
            <ListFilter size={14} className={showAdvancedFilters ? 'text-indigo-600' : ''} />
            <span>Filters</span>
            {activeFiltersCount > 0 && (
              <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[10px] flex items-center justify-center font-extrabold ml-0.5">
                {activeFiltersCount}
              </span>
            )}
          </button>
        </div>
      </div>



      {/* Advanced Collapsible Filter Panel */}
      <AnimatePresence>
        {showAdvancedFilters && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto', transitionEnd: { overflow: 'visible' } }}
            exit={{ opacity: 0, height: 0, overflow: 'hidden' }}
            transition={{ duration: 0.2 }}
            className="relative z-30"
          >
            <div className="bg-white border border-slate-200 p-5 rounded-3xl shadow-sm space-y-4 overflow-visible">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <ListFilter size={14} className="text-indigo-600" />
                  <span className="text-xs font-bold text-slate-700 tracking-wider">
                    Filter Claims & Approvals
                  </span>
                  {activeFiltersCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-extrabold">
                      {activeFiltersCount} Active
                    </span>
                  )}
                </div>
                {activeFiltersCount > 0 && (
                  <button
                    onClick={resetAllFilters}
                    className="text-xs font-bold text-rose-600 hover:text-rose-700 flex items-center gap-1 cursor-pointer"
                  >
                    <X size={13} />
                    Reset All Filters
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-3 text-xs">
                {/* Employee Filter with Search Box */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1 flex items-center gap-1">
                    <Users size={12} className="text-indigo-600" />
                    Employee
                  </label>
                  <SearchableDropdown
                    options={availableEmployees.map((emp) => ({
                      value: emp.name,
                      label: emp.name,
                      sublabel: emp.code ? `(${emp.code})` : '',
                    }))}
                    value={filterEmployee}
                    onChange={(val) => setFilterEmployee(val)}
                    allOption={{ label: 'All Employees', value: 'ALL' }}
                    searchPlaceholder="Search employee name or code..."
                    placeholder="All Employees"
                    icon={Users}
                    searchable={true}
                  />
                </div>

                {/* City / Work Location with Search Box */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1 flex items-center gap-1">
                    <MapPin size={12} className="text-indigo-600" />
                    City / Work Location
                  </label>
                  <SearchableDropdown
                    options={availableCities.map((c) => ({
                      value: c.city,
                      label: c.city,
                      sublabel: c.cityClass ? `(Class ${c.cityClass})` : '',
                    }))}
                    value={filterCity}
                    onChange={(val) => setFilterCity(val)}
                    allOption={{ label: 'All Cities', value: '' }}
                    searchPlaceholder="Search city name..."
                    placeholder="All Cities"
                    icon={MapPin}
                    searchable={true}
                  />
                </div>

                {/* Status Filter */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1 flex items-center gap-1">
                    <ShieldCheck size={12} className="text-indigo-600" />
                    Status
                  </label>
                  <SearchableDropdown
                    options={
                      activeTab === 'expense_history'
                        ? [
                            { value: 'PAID', label: 'Paid', icon: CheckCircle2, iconColor: 'text-emerald-600' },
                            ...(!isAccountAdmin ? [{ value: 'REJECTED', label: 'Rejected', icon: XCircle, iconColor: 'text-rose-600' }] : []),
                          ]
                        : activeTab === 'approved_claims'
                          ? [
                              { value: 'ACCOUNTS_APPROVED', label: 'Approved • Payment Pending', icon: CheckCircle2, iconColor: 'text-teal-600' },
                            ]
                          : activeTab === 'rm_pending_claims'
                            ? [
                                { value: 'RM_PENDING', label: 'Reporting Manager Pending', icon: Clock, iconColor: 'text-amber-600' },
                              ]
                            : activeTab === 'expense_claims'
                            ? [
                                { value: 'PENDING_APPROVAL', label: 'Pending', icon: Clock, iconColor: 'text-amber-600' },
                              ]
                            : [
                                { value: 'PENDING_APPROVAL', label: 'Pending', icon: Clock, iconColor: 'text-amber-600' },
                                { value: 'ACCOUNTS_APPROVED', label: 'Approved • Payment Pending', icon: CheckCircle2, iconColor: 'text-teal-600' },
                                { value: 'PAID', label: 'Paid', icon: CheckCircle2, iconColor: 'text-emerald-600' },
                              ]
                    }
                    value={filterStatus}
                    onChange={(val) => setFilterStatus(val)}
                    allOption={{ label: 'All Statuses', value: 'ALL' }}
                    placeholder="All Statuses"
                    icon={ShieldCheck}
                    searchable={false}
                  />
                </div>

                {/* Visit Option Filter */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1 flex items-center gap-1">
                    <Briefcase size={12} className="text-indigo-600" />
                    Visit Option
                  </label>
                  <SearchableDropdown
                    options={[
                      { value: 'NO_VISIT', label: 'Normal Travel', icon: Building2, iconColor: 'text-sky-600' },
                      { value: 'VISIT', label: 'Service Call', icon: Wrench, iconColor: 'text-indigo-600' },
                    ]}
                    value={filterVisitType}
                    onChange={(val) => setFilterVisitType(val)}
                    allOption={{ label: 'All Visit Options', value: 'ALL' }}
                    placeholder="All Visit Options"
                    icon={Briefcase}
                    searchable={false}
                  />
                </div>

                {/* Expense Type */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1 flex items-center gap-1">
                    <Layers size={12} className="text-indigo-600" />
                    Expense Type
                  </label>
                  <SearchableDropdown
                    options={[
                      { value: 'COMBINE', label: 'Combine', icon: Layers, iconColor: 'text-violet-600' },
                      { value: 'LODGING', label: 'Lodging', icon: Bed, iconColor: 'text-indigo-600' },
                      { value: 'FOOD', label: 'Food', icon: Utensils, iconColor: 'text-amber-600' },
                      { value: 'TRAVEL', label: 'Travel', icon: Plane, iconColor: 'text-sky-600' },
                      { value: 'CONVEYANCE', label: 'Local Conveyance', icon: Car, iconColor: 'text-emerald-600' },
                      { value: 'OTHER', label: 'Other Expense', icon: FileText, iconColor: 'text-slate-600' },
                      { value: 'STOCK_PURCHASE', label: 'Stock Purchase', icon: Package, iconColor: 'text-purple-600' },
                    ]}
                    value={filterExpenseType}
                    onChange={(val) => setFilterExpenseType(val)}
                    allOption={{ label: 'All Expense Types', value: 'ALL' }}
                    placeholder="All Expense Types"
                    icon={Layers}
                    searchable={false}
                  />
                </div>

                {/* From Date */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <Calendar size={12} className="text-indigo-600" />
                      From Date
                    </span>
                    {filterFromDate && (
                      <button
                        type="button"
                        onClick={() => setFilterFromDate('')}
                        className="text-[10px] text-rose-500 hover:text-rose-700 font-bold"
                      >
                        Clear
                      </button>
                    )}
                  </label>
                  <input
                    type="date"
                    value={filterFromDate}
                    onChange={(e) => setFilterFromDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                {/* To Date */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <Calendar size={12} className="text-indigo-600" />
                      To Date
                    </span>
                    {filterToDate && (
                      <button
                        type="button"
                        onClick={() => setFilterToDate('')}
                        className="text-[10px] text-rose-500 hover:text-rose-700 font-bold"
                      >
                        Clear
                      </button>
                    )}
                  </label>
                  <input
                    type="date"
                    value={filterToDate}
                    onChange={(e) => setFilterToDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Approvals Table / Grid */}
      {loading ? (
        <div className="bg-white rounded-3xl p-16 text-center border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-3">
          <div className="w-10 h-10 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-bold text-slate-500">Loading pending requests queue...</p>
        </div>
      ) : activeTab === 'loan_payments' ? (
        loanPayments.length === 0 ? (
          <div className="bg-white rounded-3xl p-16 text-center border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-3">
            <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <CheckCircle2 size={32} />
            </div>
            <h3 className="text-lg font-bold text-slate-900 m-0">No Pending Loan Payments!</h3>
            <p className="text-xs font-medium text-slate-400 max-w-sm">
              CEO-approved employee loan applications awaiting payment will appear here.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {loanPayments
              .filter((l) => {
                const q = searchTerm.trim().toLowerCase();
                if (!q) return true;
                return (
                  String(l.applicationNo || '').toLowerCase().includes(q) ||
                  String(l.employeeName || '').toLowerCase().includes(q) ||
                  String(l.employeeCode || '').toLowerCase().includes(q) ||
                  String(l.department || '').toLowerCase().includes(q)
                );
              })
              .map((loan) => {
                const isFullRepayVerify =
                  String(loan.status || '').toUpperCase() === 'PAID' &&
                  String(loan.fullRepaymentRequest?.status || '').toUpperCase() === 'PENDING_VERIFICATION';
                const pendingPartial = String(loan.status || '').toUpperCase() === 'PAID'
                  ? (loan.partialRepayments || []).find((p) => String(p.status || '').toUpperCase() === 'PENDING_VERIFICATION')
                  : null;
                const isPartialRepayVerify = Boolean(pendingPartial);
                const fullReq = loan.fullRepaymentRequest || {};
                return (
                <div key={loan._id} className="bg-white rounded-3xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-3 py-1 rounded-full text-[11px] font-extrabold bg-cyan-50 text-cyan-700 border border-cyan-200">
                        {loan.applicationNo}
                      </span>
                      <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${isFullRepayVerify || isPartialRepayVerify ? 'bg-indigo-50 text-indigo-700' : 'bg-amber-50 text-amber-700'}`}>
                        {isFullRepayVerify
                          ? 'Full Repay • Verify & Close'
                          : isPartialRepayVerify
                            ? 'Partial Repay • Revise EMI'
                            : 'CEO Approved • Payment Pending'}
                      </span>
                    </div>
                    <div>
                      <h4 className="text-base font-extrabold text-slate-900 m-0">{loan.employeeName}</h4>
                      <p className="text-xs font-semibold text-slate-500 mt-0.5">
                        {loan.employeeCode || '-'} • {loan.designation || '-'} • {loan.department || '-'}
                      </p>
                    </div>
                    {isFullRepayVerify ? (
                      <div className="space-y-2 bg-emerald-50/70 rounded-2xl p-3 border border-emerald-200">
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <p className="text-[10px] font-bold text-slate-500 uppercase m-0">Outstanding</p>
                            <p className="text-sm font-extrabold text-slate-900 m-0">
                              ₹{Number(fullReq.outstandingAmount || 0).toLocaleString('en-IN')}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-500 uppercase m-0">Interest</p>
                            <p className="text-sm font-extrabold text-slate-900 m-0">
                              ₹{Number(fullReq.interestApplied || 0).toLocaleString('en-IN')}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-emerald-700 uppercase m-0">Total Paid</p>
                            <p className="text-sm font-extrabold text-emerald-700 m-0">
                              ₹{Number(fullReq.totalAmount || 0).toLocaleString('en-IN')}
                            </p>
                          </div>
                        </div>
                        {fullReq.proofUrl && (
                          <a
                            href={fullReq.proofUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:underline"
                          >
                            <FileText size={14} />
                            View Employee Payment Screenshot
                          </a>
                        )}
                      </div>
                    ) : isPartialRepayVerify ? (
                      <div className="space-y-2 bg-indigo-50/70 rounded-2xl p-3 border border-indigo-200">
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <p className="text-[10px] font-bold text-slate-500 uppercase m-0">Partial Pay</p>
                            <p className="text-sm font-extrabold text-slate-900 m-0">
                              ₹{Number(pendingPartial.amount || 0).toLocaleString('en-IN')}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-500 uppercase m-0">New Balance</p>
                            <p className="text-sm font-extrabold text-slate-900 m-0">
                              ₹{Number(pendingPartial.newOutstanding || 0).toLocaleString('en-IN')}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-indigo-700 uppercase m-0">Revised EMI</p>
                            <p className="text-sm font-extrabold text-indigo-700 m-0">
                              ₹{Number(pendingPartial.revisedEmi || 0).toLocaleString('en-IN')}
                            </p>
                          </div>
                        </div>
                        {pendingPartial.proofUrl && (
                          <a
                            href={pendingPartial.proofUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:underline"
                          >
                            <FileText size={14} />
                            View Employee Payment Screenshot
                          </a>
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-2 bg-slate-50 rounded-2xl p-3 border border-slate-100">
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase m-0">Sanctioned</p>
                          <p className="text-sm font-extrabold text-slate-900 m-0">
                            ₹{Number(loan.sanctionedAmount || loan.requestedAmount || 0).toLocaleString('en-IN')}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase m-0">Tenure</p>
                          <p className="text-sm font-extrabold text-slate-900 m-0">{loan.tenureMonths} Mo</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase m-0">EMI / Mo</p>
                          <p className="text-sm font-extrabold text-cyan-700 m-0">
                            ₹{Number(loan.monthlyEmi || 0).toLocaleString('en-IN')}
                          </p>
                        </div>
                      </div>
                    )}
                    <div className="text-xs text-slate-500 space-y-1">
                      <p className="m-0">
                        <span className="font-bold text-slate-700">Dept VP:</span>{' '}
                        {loan.vpApproval?.decidedBy?.name || loan.vpApproval?.approver?.name || 'Approved'}
                      </p>
                      <p className="m-0">
                        <span className="font-bold text-slate-700">CEO:</span>{' '}
                        {loan.ceoApproval?.decidedBy?.name || loan.ceoApproval?.approver?.name || 'Approved'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                    <button
                      onClick={() => setLoanJourneyModal(loan)}
                      className="px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 font-bold text-xs hover:bg-slate-100 cursor-pointer"
                    >
                      Journey
                    </button>
                    {isFullRepayVerify ? (
                      <>
                        <button
                          onClick={() => {
                            setLoanPayModal({ mode: 'reject_full_repay', loan });
                            setLoanPayRef('');
                            setLoanPayRemark('');
                            setLoanPayProof(null);
                          }}
                          className="px-3.5 py-2.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 font-bold text-xs hover:bg-rose-100 cursor-pointer"
                        >
                          Reject Proof
                        </button>
                        <button
                          onClick={() => {
                            setLoanPayModal({ mode: 'verify_full_repay', loan });
                            setLoanPayRef('');
                            setLoanPayRemark('');
                            setLoanPayProof(null);
                          }}
                          className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs hover:bg-emerald-700 cursor-pointer"
                        >
                          Verify &amp; Close Loan
                        </button>
                      </>
                    ) : isPartialRepayVerify ? (
                      <>
                        <button
                          onClick={() => {
                            setLoanPayModal({ mode: 'reject_partial_repay', loan, partial: pendingPartial });
                            setLoanPayRef('');
                            setLoanPayRemark('');
                            setLoanPayProof(null);
                          }}
                          className="px-3.5 py-2.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 font-bold text-xs hover:bg-rose-100 cursor-pointer"
                        >
                          Reject Proof
                        </button>
                        <button
                          onClick={() => {
                            setLoanPayModal({ mode: 'verify_partial_repay', loan, partial: pendingPartial });
                            setLoanPayRef('');
                            setLoanPayRemark('');
                            setLoanPayProof(null);
                          }}
                          className="flex-1 py-2.5 rounded-xl bg-indigo-600 text-white font-bold text-xs hover:bg-indigo-700 cursor-pointer"
                        >
                          Verify &amp; Revise EMI
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => {
                          setLoanPayModal({ mode: 'pay', loan });
                          setLoanPayRef('');
                          setLoanPayRemark('');
                          setLoanPayProof(null);
                        }}
                        className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs hover:bg-emerald-700 cursor-pointer"
                      >
                        Mark Paid
                      </button>
                    )}
                  </div>
                </div>
                );
              })}
          </div>
        )
      ) : activeTab === 'loan_history' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 bg-white p-3 rounded-2xl border border-slate-200">
            {[
              { id: 'ALL', label: 'All' },
              { id: 'VP_PENDING', label: 'VP Pending' },
              { id: 'CEO_PENDING', label: 'CEO Pending' },
              { id: 'ACCOUNTS_PENDING', label: 'Accounts Pending' },
              { id: 'PAID', label: 'Paid' },
              { id: 'CLOSED', label: 'Closed' },
              { id: 'REJECTED', label: 'Rejected' },
            ].map((st) => (
              <button
                key={st.id}
                onClick={() => setLoanHistoryStatus(st.id)}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-all ${
                  loanHistoryStatus === st.id
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
          {(() => {
            const q = searchTerm.trim().toLowerCase();
            const filteredLoans = loanHistory.filter((l) => {
              if (loanHistoryStatus !== 'ALL' && String(l.status || '').toUpperCase() !== loanHistoryStatus) return false;
              if (!q) return true;
              return (
                String(l.applicationNo || '').toLowerCase().includes(q) ||
                String(l.employeeName || '').toLowerCase().includes(q) ||
                String(l.employeeCode || '').toLowerCase().includes(q) ||
                String(l.department || '').toLowerCase().includes(q)
              );
            });
            if (filteredLoans.length === 0) {
              return (
                <div className="bg-white rounded-3xl p-16 text-center border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-3">
                  <div className="w-16 h-16 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center">
                    <History size={30} />
                  </div>
                  <h3 className="text-lg font-bold text-slate-900 m-0">No Loan History Found</h3>
                  <p className="text-xs font-medium text-slate-400 max-w-sm">
                    Submitted employee loan applications and their approval journeys will appear here.
                  </p>
                </div>
              );
            }
            return (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {filteredLoans.map((loan) => {
                  const st = String(loan.status || '').toUpperCase();
                  const statusBadge = st === 'PAID' || st === 'CLOSED'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : st === 'REJECTED'
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : st === 'ACCOUNTS_PENDING'
                        ? 'bg-cyan-50 text-cyan-700 border-cyan-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200';
                  return (
                    <div key={loan._id} className="bg-white rounded-3xl border border-slate-200 p-5 shadow-sm space-y-4">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="px-3 py-1 rounded-full text-[11px] font-extrabold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          {loan.applicationNo}
                        </span>
                        <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${statusBadge}`}>
                          {st.replace('_', ' ')}
                        </span>
                      </div>
                      <div>
                        <h4 className="text-base font-extrabold text-slate-900 m-0">{loan.employeeName}</h4>
                        <p className="text-xs font-semibold text-slate-500 mt-0.5">
                          {loan.employeeCode || '-'} • {loan.designation || '-'} • {loan.department || '-'}
                        </p>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 rounded-2xl p-3 border border-slate-100">
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase m-0">Loan Taken</p>
                          <p className="text-sm font-extrabold text-slate-900 m-0">
                            ₹{Number(loan.sanctionedAmount || loan.requestedAmount || 0).toLocaleString('en-IN')}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase m-0">EMI / Mo</p>
                          <p className="text-sm font-extrabold text-indigo-700 m-0">
                            ₹{Number(loan.monthlyEmi || 0).toLocaleString('en-IN')}
                          </p>
                        </div>
                        {(() => {
                          const prog = getLoanRepaymentProgress(loan);
                          return (
                            <>
                              <div>
                                <p className="text-[10px] font-bold text-slate-400 uppercase m-0">EMIs Paid</p>
                                <p className="text-sm font-extrabold text-emerald-700 m-0">
                                  {prog?.paidEmis ?? 0} / {loan.tenureMonths}
                                </p>
                              </div>
                              <div>
                                <p className="text-[10px] font-bold text-slate-400 uppercase m-0">Remaining</p>
                                <p className="text-sm font-extrabold text-amber-700 m-0">
                                  {prog?.remainingEmis ?? loan.tenureMonths} Mo
                                </p>
                              </div>
                            </>
                          );
                        })()}
                      </div>
                      <LoanJourneyTimeline loan={loan} />
                      <LoanRepaymentScheduleTable loan={loan} />
                      {loan.accountsApproval?.paymentProofUrl && (
                        <a
                          href={loan.accountsApproval.paymentProofUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:underline"
                        >
                          <FileText size={14} />
                          View Payment Screenshot
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      ) : displayItems.length === 0 ? (
        <div className="bg-white rounded-3xl p-16 text-center border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-3">
          <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 size={32} />
          </div>
          <h3 className="text-lg font-bold text-slate-900 m-0">
            {activeTab === 'expense_history'
              ? 'No Expense History Found'
              : activeTab === 'approved_claims'
                ? 'No Approved Claims Pending Payment!'
                : activeTab === 'rm_pending_claims'
                  ? 'No Reporting Manager Pending Claims!'
                  : 'All Pending Approvals Cleared!'}
          </h3>
          <p className="text-xs font-medium text-slate-400 max-w-sm">
            {activeTab === 'expense_history'
              ? 'There are currently no approved or rejected expense claims recorded.'
              : activeTab === 'approved_claims'
                ? 'There are currently no approved expense claims awaiting payment.'
                : activeTab === 'rm_pending_claims'
                  ? 'There are currently no claims waiting on Reporting Manager approval.'
                  : 'There are currently no pending approval requests matching your selection.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Bulk Pay Toolbar for Approved Claims */}
          {selectableApprovedItems.length > 0 && (activeTab === 'approved_claims' || activeTab === 'all') && (
            <div className="bg-emerald-50/80 border border-emerald-200/90 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-xs">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allVisibleApprovedSelected}
                    onChange={toggleSelectAllApproved}
                    className="w-4 h-4 rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500 cursor-pointer accent-emerald-600"
                  />
                  <span className="text-xs font-extrabold text-emerald-950">
                    {allVisibleApprovedSelected
                      ? `Deselect All (${selectableApprovedItems.length})`
                      : `Select All Approved (${selectableApprovedItems.length})`}
                  </span>
                </label>

                {selectedApprovedItems.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-1 rounded-xl bg-white border border-emerald-200 text-[11px] font-extrabold text-emerald-800">
                      {selectedApprovedItems.length} Selected • Total Payable: ₹{selectedApprovedTotalPayable.toLocaleString('en-IN')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedApprovedIds([])}
                      className="text-[11px] font-bold text-slate-500 hover:text-rose-600 px-2 py-1 rounded-lg hover:bg-white/80 transition-colors cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={openBulkPayModal}
                disabled={selectedApprovedItems.length === 0}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white rounded-xl font-bold text-xs shadow-sm shadow-emerald-200 transition-all flex items-center gap-1.5 active:scale-95 cursor-pointer"
              >
                <CheckCircle2 size={15} />
                {selectedApprovedItems.length > 0
                  ? `Mark Selected as Paid (${selectedApprovedItems.length})`
                  : 'Mark Selected as Paid'}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {displayItems.map((item) => {
            const isSelectableApproved = isApprovedPayableClaim(item);
            const isCardSelected = isSelectableApproved && selectedApprovedIdSet.has(String(item._id));
            return (
            <motion.div
              key={item._id}
              layout
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={() => setDetailItem(item)}
              className={`bg-white rounded-3xl p-6 shadow-sm hover:shadow-xl transition-all flex flex-col justify-between space-y-4 group cursor-pointer relative border ${
                isCardSelected
                  ? 'border-emerald-500 ring-2 ring-emerald-200 bg-emerald-50/20'
                  : 'border-slate-200/80 hover:border-indigo-300'
              }`}
            >
              <div>
                {/* Header Tag & Company Badge */}
                <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    {isSelectableApproved && (
                      <input
                        type="checkbox"
                        checked={isCardSelected}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggleSelectApprovedClaim(item._id)}
                        title="Select claim for bulk payment"
                        aria-label={`Select ${item.empCode || item.title} for payment`}
                        className="w-4 h-4 rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500 cursor-pointer accent-emerald-600 shrink-0"
                      />
                    )}
                    <span className={`text-[10px] font-extrabold px-3 py-1 rounded-full tracking-wider border ${
                      item.type === 'rm_pending_expense'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : item.type === 'accounts_expense' && (item.isAccountsApproved || String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED')
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-indigo-50 text-indigo-600 border-indigo-200'
                    }`}>
                      {item.isMaterialRequest || item.type?.startsWith('close_request') || item.type === 'material'
                        ? '📦 Material Movement'
                        : item.isHistory || item.type === 'expense_history'
                          ? '📋 Expense History'
                          : item.type === 'rm_pending_expense'
                            ? '👤 Reporting Manager Pending'
                            : item.type === 'accounts_expense'
                              ? ((item.isAccountsApproved || String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED')
                                ? '✅ Approved • Payment Pending'
                                : '⏳ Expense Claim • Pending')
                              : '💰 Customer Visit Claim'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold text-slate-500 bg-slate-50 px-2.5 py-1 rounded-xl border border-slate-200/80 flex items-center gap-1">
                      <Clock size={11} className="text-slate-400" />
                      {item.type?.includes('expense') || item.type === 'disburse_claim' || item.category === 'hr' || (item.category === 'accounts' && item.type !== 'close_request_accounts') ? (
                        <>Exp: {formatExpenseDateDisplay(item.expenseDate || item.raw?.claimDate || item.raw?.fromDate || item.date)}</>
                      ) : (
                        <>{formatAppliedDateTime(item.date)}</>
                      )}
                    </span>
                    <div className="p-1 rounded-lg bg-slate-50 text-slate-400 group-hover:text-indigo-600 group-hover:bg-indigo-50 transition-colors">
                      <Eye size={13} />
                    </div>
                  </div>
                </div>

                {/* Title & Applicant */}
                <h4 className="text-base font-bold text-slate-900 group-hover:text-indigo-600 transition-colors leading-snug m-0">
                  {item.title}
                </h4>
                <p className="text-xs font-bold text-slate-500 mt-1">
                  By: <span className="text-slate-800">{item.applicant}</span> ({item.empCode})
                </p>

                {item.type === 'rm_pending_expense' && (
                  <div className="mt-2.5 px-3 py-2 rounded-xl bg-amber-50/90 border border-amber-200/80 flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-amber-800">Reporting Manager:</span>
                    <span className="font-extrabold text-amber-950 truncate">
                      {item.reportingManagerName}
                      {item.reportingManagerCode ? ` (${item.reportingManagerCode})` : ''}
                    </span>
                  </div>
                )}

                {/* Details & Reason Box */}
                <div className="mt-4 p-3.5 bg-slate-50 group-hover:bg-indigo-50/40 rounded-2xl border border-slate-100 group-hover:border-indigo-100/60 transition-colors space-y-1">
                  <p className="text-[11px] font-bold text-indigo-600 m-0 text-center">{item.details}</p>
                  <p className="text-[11px] font-medium text-slate-600 text-center m-0">
                    {item.isHistory && <span className="font-bold text-slate-500">Reason / Remarks: </span>}
                    "{item.reason}"
                  </p>
                  {/* Distinct Proof Pills on Pending Card */}
                  {(item.type === 'expense' || item.type === 'accounts_expense' || item.type === 'hr_expense' || item.type === 'expense_history' || item.type === 'rm_pending_expense') && (() => {
                    const { billProofs, serviceReports, fullPaymentProofs, numberPlatePhotos, startKmPhotos, endKmPhotos } = getClaimProofs(item.raw);
                    const billCount = billProofs.length;
                    const srCount = serviceReports.length;
                    const fpCount = fullPaymentProofs.length;
                    const npCount = numberPlatePhotos?.length || 0;
                    const skCount = startKmPhotos?.length || 0;
                    const ekCount = endKmPhotos?.length || 0;
                    if (billCount === 0 && srCount === 0 && fpCount === 0 && npCount === 0 && skCount === 0 && ekCount === 0) return null;
                    return (
                      <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1.5 border-t border-slate-200/50 mt-1.5">
                        {!isClaimConveyance(item.raw) && billCount > 0 && (
                          <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200">
                            🧾 Bill Proofs ({billCount})
                          </span>
                        )}
                        {npCount > 0 && (
                          <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200">
                            🚗 Vehicle Photo ({npCount})
                          </span>
                        )}
                        {skCount > 0 && (
                          <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                            ⏱️ Start KM ({skCount})
                          </span>
                        )}
                        {ekCount > 0 && (
                          <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200">
                            🏁 End KM ({ekCount})
                          </span>
                        )}
                        {srCount > 0 && (
                          <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                            📑 Service Reports ({srCount})
                          </span>
                        )}
                        {fpCount > 0 && (
                          <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-md bg-orange-50 text-orange-800 border border-orange-200">
                            ⚡ Full Payment ({fpCount})
                          </span>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {item.isHistory ? (
                <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                  <span className={`text-xs font-extrabold px-3 py-1.5 rounded-xl border flex items-center gap-1.5 ${item.statusColor}`}>
                    {item.isRejected ? <XCircle size={14} /> : <CheckCircle2 size={14} />}
                    {item.statusBadge}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDetailItem(item);
                    }}
                    className="px-4 py-2 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl border border-slate-200 transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <Eye size={14} />
                    View Details
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-3 pt-2 border-t border-slate-100">
                  {(() => {
                    const isExpensePaidStep =
                      item.type === 'accounts_expense' &&
                      (item.isAccountsApproved ||
                        String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
                        String(item.raw?.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT');
                    const showRejectBtn = !isExpensePaidStep || isSuperAdmin;
                    return (
                      <>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openActionModal(item, isExpensePaidStep ? 'pay' : 'approve');
                          }}
                          className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-md shadow-emerald-100 transition-all flex items-center justify-center gap-1.5 active:scale-95"
                        >
                          <CheckCircle2 size={15} />
                          {item.type === 'split'
                            ? (item.raw?.status === 'store_accepted' ? 'Scan Barcode (Phase 2)' : 'Approve')
                            : item.type === 'accounts_expense'
                              ? (isExpensePaidStep ? 'Mark Paid' : 'Approve')
                              : 'Approve'}
                        </button>

                        {showRejectBtn && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openActionModal(item, 'reject');
                            }}
                            className="flex-1 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded-xl font-bold text-xs border border-rose-200/60 transition-all flex items-center justify-center gap-1.5 active:scale-95"
                          >
                            <XCircle size={15} />
                            Reject
                          </button>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </motion.div>
            );
          })}
          </div>
        </div>
      )}

      {/* ── Request Full Details Modal ── */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {detailItem && (
            <div className={`fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm ${isDetailFullScreen ? 'p-0' : 'p-4'} overflow-y-auto`}>
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 15 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 15 }}
                className={`bg-white shadow-2xl overflow-hidden border border-slate-100 flex flex-col transition-all duration-200 ${isDetailFullScreen ? 'w-screen h-screen max-w-none max-h-none rounded-none my-0' : 'w-full max-w-2xl sm:max-w-3xl lg:max-w-4xl rounded-[2.5rem] my-auto max-h-[90vh]'}`}
              >
                {/* Modal Header */}
                <div className="p-6 md:p-8 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white relative flex-shrink-0">
                  <div className="absolute top-6 right-6 flex items-center gap-2">
                    {(detailItem.type?.includes('expense') || detailItem.type === 'disburse_claim' || detailItem.category === 'hr' || (detailItem.category === 'accounts' && detailItem.type !== 'close_request_accounts')) && (
                      <button
                        type="button"
                        onClick={() => handleDownloadClaimPdf(detailItem, 'header')}
                        disabled={downloadingClaimPdf}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-all active:scale-95 cursor-pointer disabled:opacity-50 shadow-2xs border border-white/10"
                        title="Download Claim PDF"
                      >
                        {activeDownloadBtn === 'header' ? (
                          <Loader2 size={14} className="animate-spin text-white" />
                        ) : (
                          <Download size={14} className="text-white" />
                        )}
                        <span>Download PDF</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setIsDetailFullScreen((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-all active:scale-95 cursor-pointer border border-white/10"
                      title={isDetailFullScreen ? 'Exit Full Screen' : 'Full Screen'}
                    >
                      {isDetailFullScreen ? (
                        <Minimize2 size={14} className="text-white" />
                      ) : (
                        <Maximize2 size={14} className="text-white" />
                      )}
                      <span className="hidden sm:inline">{isDetailFullScreen ? 'Exit Full Screen' : 'Full Screen'}</span>
                    </button>
                    <button
                      onClick={() => setDetailItem(null)}
                      className="p-2 rounded-2xl bg-white/10 hover:bg-white/20 text-white transition-all active:scale-95"
                    >
                      <X size={20} />
                    </button>
                  </div>
                  <div className="flex items-center gap-3 mb-2">
                    <span className={`text-[10px] font-extrabold px-3 py-1 rounded-full tracking-wider ${detailItem.isHistory
                      ? (detailItem.isRejected ? 'bg-rose-400 text-rose-950' : 'bg-emerald-400 text-emerald-950')
                      : detailItem.type === 'rm_pending_expense'
                        ? 'bg-amber-400 text-amber-950'
                        : detailItem.category === 'hr' ? 'bg-amber-400 text-amber-950' :
                        (detailItem.category === 'store' || detailItem.isMaterialRequest || detailItem.type?.startsWith('close_request') || detailItem.type === 'material') ? 'bg-indigo-400 text-indigo-950' :
                          (detailItem.type === 'disburse_claim' || detailItem.raw?.paymentStatus === 'AWAITING_DISBURSEMENT' || detailItem.raw?.status === 'ACCOUNTS_APPROVED')
                            ? 'bg-amber-400 text-amber-950'
                            : 'bg-emerald-400 text-emerald-950'
                      }`}>
                      {detailItem.isHistory
                        ? (detailItem.isRejected ? '❌ Rejected Expense Claim' : '✅ Approved Expense Claim')
                        : detailItem.type === 'rm_pending_expense'
                          ? `👤 Pending Reporting Manager (${detailItem.reportingManagerName || 'Manager'})`
                          : detailItem.category === 'hr' ? '👥 HR Expense Review' :
                          (detailItem.category === 'store' || detailItem.isMaterialRequest || detailItem.type?.startsWith('close_request') || detailItem.type === 'material') ? '📦 Material Movement Request' :
                            (detailItem.type === 'disburse_claim' || detailItem.raw?.paymentStatus === 'AWAITING_DISBURSEMENT' || detailItem.raw?.status === 'ACCOUNTS_APPROVED')
                              ? '⏳ Awaiting Disbursement'
                              : '💰 Accounts & Expense Claim'}
                    </span>
                    <span className="text-xs text-slate-300 flex items-center gap-1.5 font-bold bg-white/10 px-3 py-1 rounded-full">
                      <Clock size={13} />
                      <span>
                        {detailItem.type?.includes('expense') || detailItem.type === 'disburse_claim' || detailItem.category === 'hr' || (detailItem.category === 'accounts' && detailItem.type !== 'close_request_accounts') ? (
                          <>Exp: {formatExpenseDateDisplay(detailItem.expenseDate || detailItem.raw?.claimDate || detailItem.raw?.fromDate || detailItem.date)}</>
                        ) : (
                          <>Applied: {formatAppliedDateTime(detailItem.date)}</>
                        )}
                      </span>
                    </span>
                  </div>
                  <h2 className="text-2xl font-bold tracking-tight text-white m-0">{detailItem.title}</h2>
                  <p className="text-xs text-slate-300 font-medium mt-1 m-0">Reference ID: {detailItem.empCode || detailItem._id}</p>
                </div>

                {/* Modal Body */}
                <div className="p-6 md:p-8 overflow-y-auto space-y-6 flex-1 text-left bg-slate-50/50">
                  {/* Applicant Profile Card (for non-expense items; ExpenseClaimDetailContent renders full employee cards in Section 2) */}
                  {!['expense', 'accounts_expense', 'hr_expense', 'expense_history', 'disburse_claim', 'rm_pending_expense'].includes(detailItem.type) && (
                    <div className="bg-slate-50 border border-slate-200/80 rounded-3xl p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                      <div className="flex items-center gap-4">
                        <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-indigo-600 to-indigo-400 text-white font-bold text-xl flex items-center justify-center shadow-lg shadow-indigo-100 shrink-0">
                          {safeText(detailItem.applicant)?.charAt(0) || 'U'}
                        </div>
                        <div>
                          <h4 className="text-base font-extrabold text-slate-900 m-0">{safeText(detailItem.applicant)}</h4>
                          {safeText(detailItem.raw?.user?.department || detailItem.raw?.submittedBy?.department || detailItem.raw?.department || detailItem.raw?.requester?.department) && (
                            <p className="text-xs font-semibold text-slate-500 m-0 mt-1 flex items-center gap-1">
                              <Building2 size={13} className="text-slate-400" />
                              <span>{safeText(detailItem.raw?.user?.department || detailItem.raw?.submittedBy?.department || detailItem.raw?.department || detailItem.raw?.requester?.department)}</span>
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ── Category 1: HR Leave Specific Info ── */}
                  {detailItem.type === 'leave' && (
                    <div className="space-y-5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="p-4 bg-amber-50/60 rounded-2xl border border-amber-200/60">
                          <span className="text-[10px] font-extrabold text-amber-700 block mb-1">Leave Type</span>
                          <span className="text-sm font-extrabold text-amber-950">{detailItem.raw?.leaveType || 'Leave'}</span>
                        </div>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Duration</span>
                          <span className="text-sm font-extrabold text-slate-800">
                            {detailItem.raw?.duration || 'Full Day'}
                            {detailItem.raw?.startTime ? ` (${detailItem.raw.startTime} - ${detailItem.raw.endTime || ''})` : ''}
                          </span>
                        </div>
                        <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                          <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Total Days</span>
                          <span className="text-sm font-extrabold text-indigo-950">
                            {detailItem.raw?.durationDays || (detailItem.raw?.duration === 'Half Day' ? 0.5 : 1)} Day(s)
                          </span>
                        </div>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                        <span className="text-[10px] font-extrabold text-slate-400 block">Requested Leave Dates</span>
                        <div className="flex items-center gap-3 text-xs font-bold text-slate-800">
                          <Calendar size={16} className="text-indigo-600" />
                          <span>
                            {new Date(detailItem.raw?.startDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', weekday: 'short' })}
                          </span>
                          <span className="text-slate-400">→</span>
                          <span>
                            {new Date(detailItem.raw?.endDate || detailItem.raw?.startDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', weekday: 'short' })}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-[11px] font-extrabold text-slate-400 tracking-wider">Leave Application Reason</label>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <p className="text-xs font-medium text-slate-700 leading-relaxed">
                            "{detailItem.raw?.reason || 'No specific reason provided.'}"
                          </p>
                        </div>
                      </div>

                      {detailItem.raw?.appliedOn && (
                        <div className="flex justify-between items-center text-[11px] text-slate-400 font-bold px-1">
                          <span>Applied on: {new Date(detailItem.raw.appliedOn).toLocaleString('en-GB')}</span>
                          <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-extrabold">STATUS: PENDING</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Category 2: Expense Claim Specific Info ── */}
                  {['expense', 'accounts_expense', 'hr_expense', 'expense_history', 'disburse_claim', 'rm_pending_expense'].includes(detailItem.type) && (
                    <ExpenseClaimDetailContent claim={detailItem.raw || detailItem} />
                  )}

                  {/* ── Category 3: Store Material Info ── */}
                  {detailItem.type === 'material' && (
                    <div className="space-y-4">
                      {/* Materials List */}
                      {detailItem.raw?.materials && detailItem.raw.materials.length > 0 ? (
                        <div className="space-y-2">
                          <span className="text-[11px] font-extrabold text-slate-500 block tracking-wider">
                            Requested Materials Breakdown ({detailItem.raw.materials.length} Item{detailItem.raw.materials.length > 1 ? 's' : ''})
                          </span>
                          <div className="space-y-2.5">
                            {detailItem.raw.materials.map((mat, mIdx) => (
                              <div key={mIdx} className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <h5 className="text-sm font-extrabold text-slate-900 m-0">{mat.name || 'Material'}</h5>
                                    {mat.description && <p className="text-xs text-slate-500 m-0 mt-0.5">{mat.description}</p>}
                                  </div>
                                  <span className="text-xs font-extrabold px-3 py-1 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-100">
                                    Qty: {mat.quantity || 1} {mat.unit || 'Nos'}
                                  </span>
                                </div>

                                {/* Barcodes Breakdown if Assigned */}
                                {mat.barcodes && mat.barcodes.length > 0 && (
                                  <div className="pt-2 border-t border-slate-200/60">
                                    <span className="text-[10px] font-bold text-slate-400 block mb-1.5">Assigned Barcode(s):</span>
                                    <div className="flex flex-wrap gap-1.5">
                                      {mat.barcodes.map((bc, bIdx) => {
                                        const bcCode = typeof bc === 'object' ? bc.barcode : bc;
                                        const bcStatus = typeof bc === 'object' ? bc.status : 'Active';
                                        return (
                                          <span key={bIdx} className="inline-flex items-center gap-1 bg-white px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-mono font-bold text-slate-800">
                                            🏷️ {bcCode}
                                            {bcStatus && <span className="text-[9px] font-sans font-extrabold text-emerald-600 bg-emerald-50 px-1.5 py-0.2 rounded">{bcStatus}</span>}
                                          </span>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 gap-3">
                          <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                            <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Material Name</span>
                            <span className="text-sm font-extrabold text-indigo-950">{detailItem.raw?.materialName || 'Material Item'}</span>
                          </div>
                          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                            <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Quantity</span>
                            <span className="text-sm font-extrabold text-slate-800">{detailItem.raw?.quantity || 1} {detailItem.raw?.unit || 'units'}</span>
                          </div>
                        </div>
                      )}

                      {/* Metadata Grid */}
                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <p className="text-slate-500 font-bold m-0">Transaction Ref: <span className="text-slate-800 font-mono font-bold">{detailItem.raw?.transactionId || detailItem.raw?._id}</span></p>
                        {detailItem.raw?.customerName && (
                          <p className="text-slate-500 font-bold m-0">Customer Name: <span className="text-indigo-700 font-extrabold">{detailItem.raw.customerName}</span></p>
                        )}
                        {detailItem.raw?.purpose && (
                          <p className="text-slate-500 font-bold m-0">Purpose: <span className="text-indigo-700 font-extrabold bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200">{detailItem.raw.purpose}</span></p>
                        )}
                        <p className="text-slate-500 font-bold m-0">Document Type: <span className="text-slate-800">{detailItem.raw?.documentType || 'RDC'} ({detailItem.raw?.documentNumber || 'Auto-assigned'})</span></p>
                        <p className="text-slate-500 font-bold m-0">Priority: <span className="text-indigo-600 font-extrabold capitalize">{detailItem.raw?.priority || 'Normal'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Expected Return: <span className="text-slate-800">{detailItem.raw?.expectedReturnDate ? formatAppliedDateTime(detailItem.raw.expectedReturnDate) : 'Not Specified'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Department: <span className="text-slate-800">{safeText(detailItem.raw?.department) || 'General'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Current Stage: <span className="text-emerald-700 font-extrabold capitalize">{detailItem.raw?.status}</span></p>
                      </div>

                      {/* Purpose / Remarks */}
                      <div className="p-4 bg-indigo-50/40 rounded-2xl border border-indigo-100/80 space-y-1 text-xs">
                        <span className="text-[10px] font-extrabold text-indigo-700 block tracking-wider">Purpose / Remarks</span>
                        <p className="text-slate-700 font-medium m-0">
                          "{detailItem.raw?.description || detailItem.raw?.remarks || detailItem.raw?.purpose || detailItem.raw?.notes || 'No remarks specified'}"
                        </p>
                      </div>

                      {/* Logistics Handover Info */}
                      {(detailItem.raw?.handler || detailItem.raw?.store) && (
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                          <p className="text-slate-500 font-bold m-0">Assigned Handler: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.handler?.fullName || detailItem.raw?.handler?.name || detailItem.raw?.handler) || 'Direct Delivery'}</span></p>
                          <p className="text-slate-500 font-bold m-0">Fulfilling Store: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.store?.fullName || detailItem.raw?.store?.name || detailItem.raw?.store) || 'Gokul Shirgaon Store'}</span></p>
                        </div>
                      )}

                      {/* Attached Photo Evidence */}
                      {detailItem.raw?.photos && detailItem.raw.photos.length > 0 && (
                        <div className="space-y-2">
                          <span className="text-[11px] font-extrabold text-slate-500 block tracking-wider">
                            Geo-Tagged Photo Evidence ({detailItem.raw.photos.length})
                          </span>
                          <div className="flex flex-wrap gap-2">
                            {detailItem.raw.photos.map((p, pIdx) => {
                              const pUrl = typeof p === 'object' ? p.url : p;
                              return (
                                <a
                                  key={pIdx}
                                  href={pUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 rounded-xl text-[11px] font-extrabold text-indigo-600 transition-all shadow-sm"
                                >
                                  <span>📷 Photo #{pIdx + 1}</span>
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Attached Documents & Job Cards */}
                      {((detailItem.raw?.jobCardPhotos && detailItem.raw.jobCardPhotos.length > 0) || detailItem.raw?.jobCardPhoto ||
                        (detailItem.raw?.previousJobCardPhotos && detailItem.raw.previousJobCardPhotos.length > 0) || detailItem.raw?.previousJobCardPhoto ||
                        (detailItem.raw?.warrantyFormPhotos && detailItem.raw.warrantyFormPhotos.length > 0) || detailItem.raw?.warrantyFormPhoto) && (
                          <div className="space-y-2">
                            <span className="text-[11px] font-extrabold text-slate-700 block tracking-wider">
                              Attached Documents & Job Cards
                            </span>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              {((detailItem.raw?.jobCardPhotos && detailItem.raw.jobCardPhotos.length > 0)
                                ? detailItem.raw.jobCardPhotos
                                : (detailItem.raw?.jobCardPhoto ? [detailItem.raw.jobCardPhoto] : [])
                              ).map((photoUrl, idx, arr) => (
                                <div key={`jc-${idx}`} className="p-3 bg-white rounded-2xl border border-slate-200 flex items-center gap-3 shadow-sm">
                                  <a href={photoUrl} target="_blank" rel="noopener noreferrer">
                                    <img src={photoUrl} alt="Job Card" className="w-14 h-14 rounded-xl object-cover border border-slate-200 shadow-sm" />
                                  </a>
                                  <div className="flex-1 min-w-0">
                                    <span className="text-[10px] font-bold text-indigo-600 block">Document</span>
                                    <p className="text-xs font-extrabold text-slate-800 truncate m-0">Job Card {arr.length > 1 ? `#${idx + 1}` : ''}</p>
                                    <a href={photoUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] font-extrabold text-indigo-600 hover:underline">
                                      View Full Photo ↗
                                    </a>
                                  </div>
                                </div>
                              ))}
                              {((detailItem.raw?.previousJobCardPhotos && detailItem.raw.previousJobCardPhotos.length > 0)
                                ? detailItem.raw.previousJobCardPhotos
                                : (detailItem.raw?.previousJobCardPhoto ? [detailItem.raw.previousJobCardPhoto] : [])
                              ).map((photoUrl, idx, arr) => (
                                <div key={`pjc-${idx}`} className="p-3 bg-white rounded-2xl border border-slate-200 flex items-center gap-3 shadow-sm">
                                  <a href={photoUrl} target="_blank" rel="noopener noreferrer">
                                    <img src={photoUrl} alt="Job Card" className="w-14 h-14 rounded-xl object-cover border border-slate-200 shadow-sm" />
                                  </a>
                                  <div className="flex-1 min-w-0">
                                    <span className="text-[10px] font-bold text-indigo-600 block">Warranty Document</span>
                                    <p className="text-xs font-extrabold text-slate-800 truncate m-0">Job Card {arr.length > 1 ? `#${idx + 1}` : ''}</p>
                                    <a href={photoUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] font-extrabold text-indigo-600 hover:underline">
                                      View Full Photo ↗
                                    </a>
                                  </div>
                                </div>
                              ))}
                              {((detailItem.raw?.warrantyFormPhotos && detailItem.raw.warrantyFormPhotos.length > 0)
                                ? detailItem.raw.warrantyFormPhotos
                                : (detailItem.raw?.warrantyFormPhoto ? [detailItem.raw.warrantyFormPhoto] : [])
                              ).map((photoUrl, idx, arr) => (
                                <div key={`wf-${idx}`} className="p-3 bg-white rounded-2xl border border-amber-200/80 bg-amber-50/30 flex items-center gap-3 shadow-sm">
                                  <a href={photoUrl} target="_blank" rel="noopener noreferrer">
                                    <img src={photoUrl} alt="Warranty Form" className="w-14 h-14 rounded-xl object-cover border border-amber-200 shadow-sm" />
                                  </a>
                                  <div className="flex-1 min-w-0">
                                    <span className="text-[10px] font-bold text-amber-600 block">Warranty Document</span>
                                    <p className="text-xs font-extrabold text-slate-800 truncate m-0">Warranty Form {arr.length > 1 ? `#${idx + 1}` : ''}</p>
                                    <a href={photoUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] font-extrabold text-amber-600 hover:underline">
                                      View Full Photo ↗
                                    </a>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                      {/* Attached Documents */}
                      {detailItem.raw?.documents && detailItem.raw.documents.length > 0 && (
                        <div className="space-y-2">
                          <span className="text-[11px] font-extrabold text-slate-500 block tracking-wider">
                            Attached Documents ({detailItem.raw.documents.length})
                          </span>
                          <div className="flex flex-wrap gap-2">
                            {detailItem.raw.documents.map((d, dIdx) => (
                              <a
                                key={dIdx}
                                href={d.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-[11px] font-extrabold text-slate-700 transition-all shadow-sm"
                              >
                                <FileText size={13} className="text-indigo-600" />
                                <span>{d.name || `Document #${dIdx + 1}`}</span>
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Category 3b: Custody Transfer Info ── */}
                  {detailItem.type === 'transfer' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                          <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Barcode Serial</span>
                          <span className="text-sm font-extrabold text-indigo-950 font-mono">{detailItem.raw?.barcode || 'N/A'}</span>
                        </div>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Transfer Type</span>
                          <span className="text-sm font-extrabold text-slate-800 capitalize">{detailItem.raw?.type?.replace('_', ' ') || 'Internal'}</span>
                        </div>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <p className="text-slate-500 font-bold m-0">From Employee: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.fromUser?.fullName || detailItem.raw?.fromUser?.name || detailItem.raw?.fromUser)}</span></p>
                        <p className="text-slate-500 font-bold m-0">To Employee: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.toUser?.fullName || detailItem.raw?.toUser?.name || detailItem.raw?.toUser)}</span></p>
                        <p className="text-slate-500 font-bold m-0">From Department: <span className="text-slate-800">{safeText(detailItem.raw?.fromDepartment?.name || detailItem.raw?.fromDepartment)}</span></p>
                        <p className="text-slate-500 font-bold m-0">To Department: <span className="text-slate-800">{safeText(detailItem.raw?.toDepartment?.name || detailItem.raw?.toDepartment)}</span></p>
                        <p className="text-slate-500 font-bold m-0">Transaction Ref: <span className="text-slate-800 font-mono">{detailItem.raw?.transactionId || 'N/A'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Current Status: <span className="text-indigo-600 font-extrabold capitalize">{detailItem.raw?.status}</span></p>
                      </div>

                      <div className="p-4 bg-indigo-50/40 rounded-2xl border border-indigo-100/80 space-y-1 text-xs">
                        <span className="text-[10px] font-extrabold text-indigo-700 block tracking-wider">Transfer Reason / Remarks</span>
                        <p className="text-slate-700 font-medium m-0">
                          "{detailItem.raw?.remarks || detailItem.raw?.reason || 'No remarks specified'}"
                        </p>
                      </div>

                      {detailItem.raw?.photos && detailItem.raw.photos.length > 0 && (
                        <div className="space-y-2">
                          <span className="text-[11px] font-extrabold text-slate-500 block tracking-wider">
                            Attached Photos ({detailItem.raw.photos.length})
                          </span>
                          <div className="flex flex-wrap gap-2">
                            {detailItem.raw.photos.map((p, pIdx) => {
                              const pUrl = typeof p === 'object' ? p.url : p;
                              return (
                                <a
                                  key={pIdx}
                                  href={pUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 rounded-xl text-[11px] font-extrabold text-indigo-600 transition-all shadow-sm"
                                >
                                  <span>📷 Photo #{pIdx + 1}</span>
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Category 3c: Store Return Info ── */}
                  {detailItem.type === 'return' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                          <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Barcode Serial</span>
                          <span className="text-sm font-extrabold text-indigo-950 font-mono">{detailItem.raw?.barcode || 'N/A'}</span>
                        </div>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Stage</span>
                          <span className="text-sm font-extrabold text-slate-800 capitalize">{detailItem.raw?.status?.replace('_', ' ') || 'Pending'}</span>
                        </div>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <p className="text-slate-500 font-bold m-0">Returning Employee: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.fromUser?.fullName || detailItem.raw?.fromUser?.name || detailItem.raw?.fromUser)}</span></p>
                        <p className="text-slate-500 font-bold m-0">Assigned Handler: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.returnHandler?.fullName || detailItem.raw?.returnHandler?.name || detailItem.raw?.returnHandler) || 'Unassigned (Direct Return)'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Target Store: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.store?.fullName || detailItem.raw?.store?.name || detailItem.raw?.store) || 'Gokul Shirgaon Store'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Transaction Ref: <span className="text-slate-800 font-mono">{detailItem.raw?.transactionId || 'N/A'}</span></p>
                      </div>

                      <div className="p-4 bg-indigo-50/40 rounded-2xl border border-indigo-100/80 space-y-1 text-xs">
                        <span className="text-[10px] font-extrabold text-indigo-700 block tracking-wider">Return Reason / Notes</span>
                        <p className="text-slate-700 font-medium m-0">
                          "{detailItem.raw?.remarks || detailItem.raw?.reason || 'No remarks specified'}"
                        </p>
                      </div>

                      {detailItem.raw?.photos && detailItem.raw.photos.length > 0 && (
                        <div className="space-y-2">
                          <span className="text-[11px] font-extrabold text-slate-500 block tracking-wider">
                            Attached Photos ({detailItem.raw.photos.length})
                          </span>
                          <div className="flex flex-wrap gap-2">
                            {detailItem.raw.photos.map((p, pIdx) => {
                              const pUrl = typeof p === 'object' ? p.url : p;
                              return (
                                <a
                                  key={pIdx}
                                  href={pUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 rounded-xl text-[11px] font-extrabold text-indigo-600 transition-all shadow-sm"
                                >
                                  <span>📷 Photo #{pIdx + 1}</span>
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Category 3d: Reel / Lot Split Info ── */}
                  {detailItem.type === 'split' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                          <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Parent Barcode</span>
                          <span className="text-sm font-extrabold text-indigo-950 font-mono">{detailItem.raw?.barcode || 'N/A'}</span>
                        </div>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Material Name</span>
                          <span className="text-sm font-extrabold text-slate-800">{detailItem.raw?.materialName || 'Material Item'}</span>
                        </div>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <p className="text-slate-500 font-bold m-0">Requester: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.requester?.fullName || detailItem.raw?.requester?.name || detailItem.raw?.requester)}</span></p>
                        <p className="text-slate-500 font-bold m-0">Target Split Name: <span className="text-indigo-600 font-extrabold">{detailItem.raw?.requestedMaterialName || detailItem.raw?.materialName || 'New Split Piece'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Transaction Ref: <span className="text-slate-800 font-mono">{detailItem.raw?.transactionId || 'N/A'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Status: <span className="text-amber-600 font-extrabold capitalize">{detailItem.raw?.status}</span></p>
                      </div>

                      <div className="p-4 bg-indigo-50/40 rounded-2xl border border-indigo-100/80 space-y-1 text-xs">
                        <span className="text-[10px] font-extrabold text-indigo-700 block tracking-wider">Split Reason</span>
                        <p className="text-slate-700 font-medium m-0">
                          "{detailItem.raw?.reason || 'No reason specified'}"
                        </p>
                      </div>
                    </div>
                  )}

                  {/* ── Category 3e: Warranty Exchange Info ── */}
                  {detailItem.type === 'exchange' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                          <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Defective / Old Barcode</span>
                          <span className="text-sm font-extrabold text-indigo-950 font-mono">{detailItem.raw?.oldBarcode || 'N/A'}</span>
                        </div>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <span className="text-[10px] font-extrabold text-slate-500 block mb-1">
                            {detailItem.raw?.newBarcodeMode === 'existing' ? 'Scanned Replacement Barcode' : 'TDL Replacement Barcode'}
                          </span>
                          <span className="text-sm font-extrabold text-slate-800 font-mono">
                            {detailItem.raw?.newBarcode || (detailItem.raw?.newBarcodeMode === 'existing' ? 'N/A' : 'Pending TDL Auto-Generation (2-Phase)')}
                          </span>
                        </div>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <p className="text-slate-500 font-bold m-0">Requester: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.requester?.fullName || detailItem.raw?.requester?.name || detailItem.raw?.requester)}</span></p>
                        <p className="text-slate-500 font-bold m-0">Status: <span className="text-amber-600 font-extrabold capitalize">{detailItem.raw?.status}</span></p>
                      </div>

                      <div className="p-4 bg-indigo-50/40 rounded-2xl border border-indigo-100/80 space-y-1 text-xs">
                        <span className="text-[10px] font-extrabold text-indigo-700 block tracking-wider">Warranty / Exchange Reason</span>
                        <p className="text-slate-700 font-medium m-0">
                          "{detailItem.raw?.warrantyReason || detailItem.raw?.reason || 'Warranty replacement request'}"
                        </p>
                      </div>

                      {detailItem.raw?.photos && detailItem.raw.photos.length > 0 && (
                        <div className="space-y-2">
                          <span className="text-[11px] font-extrabold text-slate-500 block tracking-wider">
                            Defect Photos ({detailItem.raw.photos.length})
                          </span>
                          <div className="flex flex-wrap gap-2">
                            {detailItem.raw.photos.map((p, pIdx) => {
                              const pUrl = typeof p === 'object' ? p.url : p;
                              return (
                                <a
                                  key={pIdx}
                                  href={pUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 rounded-xl text-[11px] font-extrabold text-indigo-600 transition-all shadow-sm"
                                >
                                  <span>📷 Photo #{pIdx + 1}</span>
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Category 3f: Barcode Merge Info ── */}
                  {detailItem.type === 'merge' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                          <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Target Material Name</span>
                          <span className="text-sm font-extrabold text-indigo-950">{detailItem.raw?.requestedMaterialName || 'Consolidated Material'}</span>
                        </div>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Parent Barcode Mode</span>
                          <span className="text-sm font-extrabold text-slate-800 capitalize">{detailItem.raw?.parentBarcodeMode || 'New Barcode'}</span>
                        </div>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2 text-xs">
                        <p className="text-slate-500 font-bold m-0">Requester: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.requester?.fullName || detailItem.raw?.requester?.name || detailItem.raw?.requester)}</span></p>
                        <p className="text-slate-500 font-bold m-0">Selected Parent Barcode: <span className="text-indigo-600 font-extrabold font-mono">{detailItem.raw?.selectedParentBarcode || 'Auto Generated'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Barcodes Being Merged ({(detailItem.raw?.mergeBarcodes || []).length}):</p>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {(detailItem.raw?.mergeBarcodes || []).map((bc, bIdx) => (
                            <span key={bIdx} className="inline-flex items-center gap-1 bg-white px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-mono font-bold text-slate-800">
                              🏷️ {bc}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="p-4 bg-indigo-50/40 rounded-2xl border border-indigo-100/80 space-y-1 text-xs">
                        <span className="text-[10px] font-extrabold text-indigo-700 block tracking-wider">Consolidation Reason</span>
                        <p className="text-slate-700 font-medium m-0">
                          "{detailItem.raw?.reason || 'No reason specified'}"
                        </p>
                      </div>

                      {detailItem.raw?.photos && detailItem.raw.photos.length > 0 && (
                        <div className="space-y-2">
                          <span className="text-[11px] font-extrabold text-slate-500 block tracking-wider">
                            Attached Photos ({detailItem.raw.photos.length})
                          </span>
                          <div className="flex flex-wrap gap-2">
                            {detailItem.raw.photos.map((p, pIdx) => {
                              const pUrl = typeof p === 'object' ? p.url : p;
                              return (
                                <a
                                  key={pIdx}
                                  href={pUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 rounded-xl text-[11px] font-extrabold text-indigo-600 transition-all shadow-sm"
                                >
                                  <span>📷 Photo #{pIdx + 1}</span>
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Category 4: Customer Visit Info ── */}
                  {detailItem.type === 'visit' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-200">
                          <span className="text-[10px] font-extrabold text-emerald-700 block mb-1">Customer Name</span>
                          <span className="text-sm font-extrabold text-emerald-950">{detailItem.raw?.customerName || 'Customer'}</span>
                        </div>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Contact</span>
                          <span className="text-sm font-extrabold text-slate-800">{detailItem.raw?.customerPhone || 'N/A'}</span>
                        </div>
                      </div>
                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-1 text-xs">
                        <p className="text-slate-500 font-bold m-0">Location: <span className="text-slate-800">{detailItem.raw?.location || 'Client Location'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Purpose: <span className="text-slate-800">{detailItem.raw?.purpose || 'Sales visit verification'}</span></p>
                      </div>
                    </div>
                  )}

                  {/* ── Category 5: Material Close / Conversion (DC FOC, Invoice, DC Internal) ── */}
                  {(detailItem.type === 'close_request_accounts' || detailItem.type === 'close_request_store') && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                          <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Document Type</span>
                          <span className="text-sm font-extrabold text-indigo-950">{detailItem.raw?.documentType || 'DC FOC'}</span>
                        </div>
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                          <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Barcode Unit</span>
                          <span className="text-sm font-extrabold text-slate-800">{detailItem.raw?.barcode}</span>
                        </div>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2 text-xs">
                        <p className="text-slate-500 font-bold m-0">Customer / Client: <span className="text-slate-800">{detailItem.raw?.customerName || 'N/A'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Transaction Ref: <span className="text-slate-800">{detailItem.raw?.transactionId || 'N/A'}</span></p>
                        <p className="text-slate-500 font-bold m-0">Current Stage: <span className="text-indigo-600 font-extrabold">{detailItem.raw?.status === 'pending_accounts_approval' ? 'Accounts Audit (Pending)' : detailItem.raw?.status === 'pending_store_acceptance' ? 'Store Physical Acceptance (Pending)' : detailItem.raw?.status}</span></p>
                        <p className="text-slate-500 font-bold m-0">Requester Remarks: <span className="text-slate-700">"{detailItem.raw?.remarks || 'No remarks provided'}"</span></p>
                      </div>

                      {/* Attached Photos / Proofs */}
                      {detailItem.raw?.photos && detailItem.raw.photos.length > 0 && (
                        <div className="space-y-2">
                          <span className="text-[11px] font-extrabold text-slate-500 block">Geo-Tagged Live Photos:</span>
                          <div className="flex flex-wrap gap-2">
                            {detailItem.raw.photos.map((p, pIdx) => (
                              <a
                                key={pIdx}
                                href={p.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 rounded-xl text-[11px] font-extrabold text-indigo-600 transition-all shadow-sm"
                              >
                                <span>📷 Photo #{pIdx + 1} {p.capturedAt ? `(${new Date(p.capturedAt).toLocaleTimeString()})` : ''}</span>
                              </a>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Attached Invoice Details (if approved by Accounts) */}
                      {(detailItem.raw?.invoiceNumber || detailItem.raw?.invoiceUrl) && (
                        <div className="p-4 bg-emerald-50/60 rounded-2xl border border-emerald-200/60 space-y-2 text-xs">
                          <span className="text-[10px] font-extrabold text-emerald-800 tracking-wider block">Accounts Invoice Documentation</span>
                          {detailItem.raw?.invoiceNumber && (
                            <p className="text-slate-700 font-bold m-0">Invoice / Ref No: <span className="text-emerald-900 font-extrabold">{detailItem.raw.invoiceNumber}</span></p>
                          )}
                          {detailItem.raw?.invoiceUrl && (
                            <div className="pt-1">
                              <a
                                href={detailItem.raw.invoiceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-emerald-100/50 border border-emerald-300 rounded-xl text-[11px] font-extrabold text-emerald-700 transition-all shadow-sm"
                              >
                                <FileText size={13} />
                                <span>View Uploaded Tax Invoice / Challan</span>
                              </a>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Modal Footer Actions */}
                <div className="p-4 sm:p-5 bg-slate-50 border-t border-slate-100 flex flex-nowrap items-center justify-between gap-2 overflow-x-auto flex-shrink-0">
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setDetailItem(null)}
                      className="px-3.5 sm:px-4 py-2.5 rounded-xl font-bold text-xs text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 transition-all whitespace-nowrap shrink-0 cursor-pointer shadow-2xs"
                    >
                      Close Details
                    </button>
                    {(detailItem.type?.includes('expense') || detailItem.type === 'disburse_claim' || detailItem.category === 'hr' || (detailItem.category === 'accounts' && detailItem.type !== 'close_request_accounts')) && (
                      <button
                        type="button"
                        onClick={() => handleDownloadClaimPdf(detailItem, 'bottom')}
                        disabled={downloadingClaimPdf}
                        className="inline-flex items-center gap-1.5 px-3.5 sm:px-4 py-2.5 rounded-xl font-bold text-xs text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm shadow-indigo-100 transition-all cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {activeDownloadBtn === 'bottom' ? (
                          <Loader2 size={14} className="animate-spin text-white" />
                        ) : (
                          <Download size={14} className="text-white" />
                        )}
                        <span>Download Claim (PDF)</span>
                      </button>
                    )}
                  </div>
                  {(detailItem.isHistory || detailItem.type === 'expense_history') ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 whitespace-nowrap shrink-0 ${detailItem.statusColor}`}>
                        {detailItem.isRejected ? <XCircle size={15} /> : <CheckCircle2 size={15} />}
                        {detailItem.statusBadge}
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 shrink-0">
                      {(() => {
                        const isDetailPaidStep =
                          detailItem.type === 'accounts_expense' &&
                          (detailItem.isAccountsApproved ||
                            String(detailItem.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
                            String(detailItem.raw?.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT');
                        const showRejectBtn = !isDetailPaidStep || isSuperAdmin;
                        return (
                          <>
                            {showRejectBtn && (
                              <button
                                type="button"
                                onClick={() => {
                                  const itm = detailItem;
                                  setDetailItem(null);
                                  openActionModal(itm, 'reject');
                                }}
                                className="px-3.5 sm:px-4 py-2.5 rounded-xl font-bold text-xs text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <XCircle size={15} />
                                <span>Reject Request</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const itm = detailItem;
                                setDetailItem(null);
                                openActionModal(itm, isDetailPaidStep ? 'pay' : 'approve');
                              }}
                              className="px-4 sm:px-5 py-2.5 rounded-xl font-bold text-xs text-white bg-emerald-600 hover:bg-emerald-700 shadow-md shadow-emerald-100 transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <CheckCircle2 size={15} />
                              <span>
                                {detailItem.type === 'split'
                                  ? (detailItem.raw?.status === 'store_accepted' ? 'Scan Barcode (Phase 2)' : 'Approve')
                                  : detailItem.type === 'accounts_expense'
                                    ? (isDetailPaidStep
                                      ? `Mark Paid (₹${roundRupee(detailItem.raw?.payableAmount || detailItem.raw?.grandAllowed || detailItem.raw?.grandRequested || 0)})`
                                      : `Approve Claim (₹${roundRupee(detailItem.raw?.payableAmount || detailItem.raw?.grandAllowed || detailItem.raw?.grandRequested || 0)})`)
                                    : 'Approve Request'}
                              </span>
                            </button>
                          </>
                        );
                      })()}
                    </div>
                  )}
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Confirmation Modal */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {selectedItem && (
            <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4">
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                className="bg-white w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl shadow-2xl p-6 md:p-8 space-y-6 my-auto"
              >
                <div className="flex justify-between items-start">
                  <div className="flex items-center gap-3">
                    <div className={`w-12 h-12 rounded-2xl flex items-center justify-center ${(actionType === 'approve' || actionType === 'pay') ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}>
                      {(actionType === 'approve' || actionType === 'pay') ? <CheckCircle2 size={24} /> : <XCircle size={24} />}
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-slate-900 m-0">
                        {selectedItem.type === 'split' && actionType === 'approve'
                          ? (splitPhase === 1 ? 'Phase 1: Accept Split Request' : 'Phase 2: Barcode Assignment')
                          : selectedItem.type === 'rm_pending_expense' && actionType === 'approve'
                            ? 'Approve Reporting Manager Stage'
                            : selectedItem.type === 'accounts_expense' && actionType === 'approve'
                              ? 'Step 1: Approve Expense Claim'
                            : selectedItem.type === 'accounts_expense' && actionType === 'pay'
                              ? (selectedItem.isBulkPay
                                ? `Step 2: Mark ${selectedItem.bulkItems?.length || 0} Claim${(selectedItem.bulkItems?.length || 0) > 1 ? 's' : ''} as Paid`
                                : 'Step 2: Mark Claim as Paid')
                              : actionType === 'approve'
                                ? 'Approve Request'
                                : 'Reject Request'}
                      </h3>
                      <p className="text-xs font-bold text-slate-400 mt-0.5">{selectedItem.title}</p>
                    </div>
                  </div>

                  <button
                    onClick={resetActionModal}
                    disabled={processing}
                    className="p-2 text-slate-400 hover:text-slate-700 bg-slate-50 rounded-xl transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <X size={18} />
                  </button>
                </div>

                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100 space-y-1.5 text-xs">
                  <p className="font-bold text-slate-800 m-0">Applicant: {selectedItem.applicant}</p>
                  <p className="text-slate-600 m-0">{selectedItem.details}</p>
                  {selectedItem.isBulkPay && Array.isArray(selectedItem.bulkItems) && selectedItem.bulkItems.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-slate-200/70 max-h-32 overflow-y-auto space-y-1 pr-1">
                      {selectedItem.bulkItems.map((bItem) => (
                        <div key={bItem._id} className="flex items-center justify-between gap-2 text-[11px] bg-white px-2.5 py-1.5 rounded-xl border border-slate-200/70">
                          <span className="font-bold text-slate-700 truncate">
                            {bItem.empCode} • {bItem.applicant}
                          </span>
                          <span className="font-extrabold text-emerald-700 shrink-0">
                            ₹{getClaimPayableAmount(bItem.raw).toLocaleString('en-IN')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Split Phase 1 Confirmation Box */}
                {selectedItem.type === 'split' && actionType === 'approve' && splitPhase === 1 && (
                  <div className="space-y-4">
                    <div className="p-4 bg-emerald-50/80 border border-emerald-200 rounded-2xl space-y-2.5 text-xs">
                      <div className="flex items-center gap-2 text-emerald-900 font-extrabold tracking-wider text-[11px]">
                        <CheckCircle2 size={16} className="text-emerald-600" />
                        Phase 1: Accept Split & Generate Tally Stock Journal
                      </div>
                      <p className="text-slate-600 font-medium leading-relaxed m-0">
                        Accepting this request will immediately generate an <strong>Autofill Stock Journal</strong> voucher in Tally Prime:
                      </p>
                      <div className="p-3 bg-white/95 border border-emerald-100 rounded-xl space-y-1.5 font-medium">
                        <div className="flex justify-between">
                          <span className="text-slate-500">Outward (Consumption):</span>
                          <span className="font-mono font-bold text-slate-800">
                            Deduct {selectedItem.raw?.newQuantity || 1} {selectedItem.raw?.unit || 'Nos'} from parent barcode {selectedItem.raw?.barcode}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-500">Inward (Production):</span>
                          <span className="font-bold text-indigo-700">
                            Pre-allocated stock in destination godown (TDL creates new barcode)
                          </span>
                        </div>
                      </div>
                      <p className="text-[11px] text-emerald-700 font-bold m-0 flex items-center gap-1">
                        <ArrowRight size={13} />
                        Once accepted, Phase 2 will open immediately to scan the printed barcode sticker.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-bold text-slate-500 tracking-wider block">
                        Store Acceptance Remark (Optional)
                      </label>
                      <textarea
                        value={adminNote}
                        onChange={(e) => setAdminNote(e.target.value)}
                        rows={2}
                        placeholder="Optional notes for Phase 1 acceptance..."
                        className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white transition-all resize-none"
                      />
                    </div>
                  </div>
                )}

                {/* Split Phase 2 Form: STRICTLY 2 FIELDS (1. Barcode Scan Only, 2. Split Remark) */}
                {selectedItem.type === 'split' && actionType === 'approve' && splitPhase === 2 && (
                  <div className="space-y-4">
                    <div className="p-3.5 bg-indigo-50/80 border border-indigo-200 rounded-2xl flex items-center justify-between">
                      <div>
                        <span className="text-[10px] font-extrabold text-indigo-700 tracking-wider block">
                          Phase 2: Scan Barcode & Complete Split
                        </span>
                        <span className="text-xs font-bold text-slate-700">
                          Tally Voucher: <span className="font-mono text-indigo-900 font-extrabold">{selectedItem.raw?.tallyVoucherNumber || 'Generated'}</span>
                        </span>
                      </div>
                      <span className="px-2.5 py-1 bg-indigo-600 text-white font-extrabold text-[10px] rounded-full tracking-wider">
                        Scan Required
                      </span>
                    </div>

                    {/* FIELD 1: BARCODE SCAN ONLY */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-extrabold text-slate-800 flex items-center gap-1.5">
                          <Barcode size={16} className="text-indigo-600" />
                          1. Barcode (Scan Only) <span className="text-rose-500">*</span>
                        </label>
                        <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-100">
                          Scanner Ready
                        </span>
                      </div>
                      <div className="relative">
                        <input
                          type="text"
                          autoFocus
                          value={newSplitBarcode}
                          onChange={(e) => setNewSplitBarcode(e.target.value.toUpperCase())}
                          placeholder="Scan printed barcode sticker here..."
                          className="w-full pl-3.5 pr-10 py-3 bg-white border-2 border-indigo-300 rounded-xl text-sm font-extrabold text-indigo-950 font-mono tracking-wider outline-none focus:border-indigo-600 shadow-sm"
                        />
                        {newSplitBarcode && (
                          <button
                            type="button"
                            onClick={() => setNewSplitBarcode('')}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
                          >
                            <X size={14} />
                          </button>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-500 font-medium m-0">
                        Scan the physical sticker created by Tally TDL. Submitting will activate this barcode for the requester.
                      </p>
                    </div>

                    {/* FIELD 2: TYPE REMARK FOR SPLIT */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-extrabold text-slate-800 block">
                        2. Type Remark for Split <span className="text-rose-500">*</span>
                      </label>
                      <textarea
                        value={adminNote}
                        onChange={(e) => setAdminNote(e.target.value)}
                        rows={3}
                        placeholder="Type remark for this split..."
                        className="w-full p-3.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white transition-all resize-none"
                      />
                    </div>
                  </div>
                )}

                {/* Accounts Invoice & Document Attachment Section (ONLY for Invoice type) */}
                {selectedItem.type === 'close_request_accounts' && actionType === 'approve' && String(selectedItem?.raw?.documentType || '').toLowerCase() === 'invoice' && (
                  <div className="p-4 bg-indigo-50/70 rounded-2xl border border-indigo-100 space-y-3 text-xs">
                    <div className="flex items-center gap-2 text-indigo-900 font-extrabold text-[11px] tracking-wider">
                      <Package size={14} className="text-indigo-600" />
                      Accounts Invoice Documentation
                    </div>
                    <p className="text-[11px] text-slate-500 font-medium m-0">
                      Enter the generated tax invoice reference number and attach the invoice document copy before forwarding to Store.
                    </p>

                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-700 block">
                        Tax Invoice / Reference Number (Optional)
                      </label>
                      <input
                        type="text"
                        value={invoiceNumber}
                        onChange={(e) => setInvoiceNumber(e.target.value)}
                        placeholder="e.g. INV-2026-0042"
                        className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 transition-all"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-700 block">
                        Upload Invoice / Challan Document (PDF, Word, Excel, Images, Any Format)
                      </label>

                      {invoiceUrl ? (
                        <div className="flex items-center justify-between p-2.5 bg-white border border-emerald-200 rounded-xl">
                          <div className="flex items-center gap-2 truncate">
                            <CheckCircle2 size={16} className="text-emerald-600 flex-shrink-0" />
                            <a
                              href={invoiceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs font-bold text-indigo-600 hover:underline truncate"
                            >
                              {invoiceFileName || 'Uploaded Invoice Document'}
                            </a>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setInvoiceUrl('');
                              setInvoiceFileName('');
                            }}
                            className="p-1 text-slate-400 hover:text-rose-600 rounded-lg transition-colors ml-2 flex-shrink-0"
                            title="Remove document"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ) : (
                        <div className="relative">
                          <input
                            type="file"
                            id="invoice-file-upload"
                            accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,image/*,*/*"
                            onChange={handleInvoiceUpload}
                            disabled={uploadingInvoice}
                            className="hidden"
                          />
                          <label
                            htmlFor="invoice-file-upload"
                            className={`w-full p-3 bg-white border-2 border-dashed rounded-xl flex items-center justify-center gap-2 cursor-pointer transition-all ${uploadingInvoice
                              ? 'border-indigo-300 bg-indigo-50/50 text-indigo-600 cursor-wait'
                              : 'border-slate-300 hover:border-indigo-400 hover:bg-slate-50 text-slate-600'
                              }`}
                          >
                            {uploadingInvoice ? (
                              <>
                                <div className="w-4 h-4 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                                <span className="text-xs font-bold">Uploading document...</span>
                              </>
                            ) : (
                              <>
                                <UploadCloud size={16} className="text-indigo-600" />
                                <span className="text-xs font-bold">Attach Invoice / Bill Document (PDF, Word, Excel, Any Format)</span>
                              </>
                            )}
                          </label>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Accounts DC FOC Notice (No Document Required) */}
                {selectedItem.type === 'close_request_accounts' && actionType === 'approve' && String(selectedItem?.raw?.documentType || '').toLowerCase() !== 'invoice' && (
                  <div className="p-4 bg-emerald-50/70 rounded-2xl border border-emerald-200/80 space-y-1.5 text-xs">
                    <div className="flex items-center gap-2 text-emerald-900 font-extrabold text-[11px] tracking-wider">
                      <CheckCircle2 size={14} className="text-emerald-600" />
                      Delivery Challan (DC FOC) Approval
                    </div>
                    <p className="text-[11px] text-slate-600 font-medium m-0">
                      No invoice or document upload is required for DC FOC requests. Confirming approval will forward this request directly to Store for physical verification.
                    </p>
                  </div>
                )}

                {/* Accounts Expense Step 1: Approve Claim Notice */}
                {selectedItem.type === 'accounts_expense' && actionType === 'approve' && (
                  <div className="p-4 bg-emerald-50/70 rounded-2xl border border-emerald-200/80 space-y-1.5 text-xs">
                    <div className="flex items-center gap-2 text-emerald-900 font-extrabold text-[11px] tracking-wider">
                      <CheckCircle2 size={14} className="text-emerald-600" />
                      Step 1: Approve Expense Claim
                    </div>
                    <p className="text-[11px] text-slate-600 font-medium m-0">
                      Payable Amount: <strong className="text-emerald-800">₹{roundRupee(selectedItem.raw?.payableAmount || selectedItem.raw?.grandAllowed || selectedItem.raw?.grandRequested || 0)}</strong>. Confirming approval requires an approval remark and moves this claim to <strong>Step 2 (Mark Paid)</strong>.
                    </p>
                    <p className="text-[11px] text-amber-800 bg-amber-50/90 border border-amber-200/80 rounded-xl px-2.5 py-1.5 font-semibold m-0">
                      💡 Petty Cash balance is <strong>not</strong> added when approved — the amount is added to Petty Cash only after the claim is marked as <strong>Paid</strong> in Step 2.
                    </p>
                  </div>
                )}

                {/* Accounts Expense Step 2: Mark Paid with Paid Date & Payment Confirmation Proof */}
                {selectedItem.type === 'accounts_expense' && actionType === 'pay' && (
                  <div className="p-4 bg-emerald-50/70 rounded-2xl border border-emerald-200/80 space-y-3 text-xs">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-emerald-900 font-extrabold text-[11px] tracking-wider">
                        <CheckCircle2 size={14} className="text-emerald-600" />
                        Step 2: Record Payment &amp; Mark as Paid
                      </div>
                      <span className="px-2.5 py-0.5 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-200 text-[11px] font-extrabold">
                        {selectedItem.isBulkPay ? 'Total Payable' : 'Payable'}: ₹{roundRupee(selectedItem.raw?.payableAmount || selectedItem.raw?.grandAllowed || selectedItem.raw?.grandRequested || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <p className="text-[11px] text-emerald-800 font-medium m-0">
                      {selectedItem.isBulkPay
                        ? <>The same <strong>Paid Date</strong>, <strong>Payment Confirmation Proof</strong>, and <strong>Payment Remark</strong> will be applied to all <strong>{selectedItem.bulkItems?.length || 0} selected claims</strong>, marking each as <strong>Paid</strong> and crediting each settled amount back to the employee&apos;s Petty Cash wallet (if enabled).</>
                        : <>Confirming payment marks the claim as <strong>Paid</strong> and credits the settled amount back to the employee&apos;s Petty Cash wallet (if enabled).</>}
                    </p>

                    <div className="space-y-1">
                      <label className="text-[11px] font-extrabold text-slate-800 block">
                        Paid Date <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="date"
                        value={paymentDate}
                        max={new Date().toISOString().split('T')[0]}
                        onChange={(e) => setPaymentDate(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-emerald-500 transition-all"
                        required
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-extrabold text-slate-800 block">
                        Upload Payment Confirmation Proof <span className="text-rose-500">*</span>
                      </label>
                      {paymentProofUrl ? (
                        <div className="flex items-center justify-between p-2.5 bg-white border border-emerald-300 rounded-xl shadow-2xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
                            <a
                              href={paymentProofUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs font-bold text-indigo-600 hover:underline truncate"
                            >
                              {paymentProofName || 'Uploaded Payment Proof'}
                            </a>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setPaymentProofUrl('');
                              setPaymentProofName('');
                              setPaymentProofType('');
                              setPaymentProofSize(0);
                            }}
                            className="p-1 text-slate-400 hover:text-rose-600 rounded-lg transition-colors ml-2 shrink-0"
                            title="Remove proof"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ) : (
                        <div className="relative">
                          <input
                            type="file"
                            id="payment-proof-file-upload"
                            accept="image/*,.pdf,application/pdf"
                            onChange={handlePaymentProofUpload}
                            disabled={uploadingPaymentProof}
                            className="hidden"
                          />
                          <label
                            htmlFor="payment-proof-file-upload"
                            className={`w-full p-3 bg-white border-2 border-dashed rounded-xl flex items-center justify-center gap-2 cursor-pointer transition-all ${uploadingPaymentProof
                              ? 'border-emerald-300 bg-emerald-50/50 text-emerald-700 cursor-wait'
                              : 'border-emerald-300 hover:border-emerald-500 hover:bg-white text-slate-700'
                              }`}
                          >
                            {uploadingPaymentProof ? (
                              <>
                                <div className="w-4 h-4 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin" />
                                <span className="text-xs font-bold">Uploading payment confirmation proof...</span>
                              </>
                            ) : (
                              <>
                                <UploadCloud size={16} className="text-emerald-600" />
                                <span className="text-xs font-bold">Upload Payment Confirmation Proof (Image / PDF) *</span>
                              </>
                            )}
                          </label>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Generic Remarks textarea (Only shown for non-split approvals or rejections) */}
                {!(selectedItem.type === 'split' && actionType === 'approve') && (
                  <div className="space-y-2">
                    <label className="text-[11px] font-extrabold text-slate-700 tracking-wider block">
                      {actionType === 'reject'
                        ? <>Rejection Reason / Remarks <span className="text-rose-500">*</span></>
                        : (selectedItem.type === 'accounts_expense' || selectedItem.type === 'rm_pending_expense') && actionType === 'approve'
                          ? <>Approval Remark <span className="text-rose-500">*</span></>
                          : selectedItem.type === 'accounts_expense' && actionType === 'pay'
                            ? <>Payment Remark <span className="text-rose-500">*</span></>
                            : 'Admin Remarks / Notes (Optional)'}
                    </label>
                    <textarea
                      value={adminNote}
                      onChange={(e) => setAdminNote(e.target.value)}
                      rows={3}
                      placeholder={
                        (selectedItem.type === 'accounts_expense' || selectedItem.type === 'rm_pending_expense') && actionType === 'approve'
                          ? 'Enter approval remark (required)...'
                          : selectedItem.type === 'accounts_expense' && actionType === 'pay'
                            ? 'Enter payment remark (required)...'
                            : `Enter remarks for ${actionType === 'approve' ? 'approval' : actionType === 'pay' ? 'payment' : 'rejection'}...`
                      }
                      className="w-full p-4 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 focus:bg-white transition-all resize-none"
                    />
                  </div>
                )}

                <div className="flex justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={resetActionModal}
                    disabled={processing}
                    className="px-5 py-2.5 rounded-xl font-bold text-xs text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    onClick={handleAction}
                    disabled={
                      processing ||
                      uploadingInvoice ||
                      uploadingPaymentProof ||
                      (selectedItem.type === 'split' && actionType === 'approve' && splitPhase === 2 && !newSplitBarcode.trim()) ||
                      (selectedItem.type === 'accounts_expense' && actionType === 'approve' && !adminNote.trim()) ||
                      (selectedItem.type === 'accounts_expense' && actionType === 'pay' && (!paymentDate || !paymentProofUrl || !adminNote.trim())) ||
                      (selectedItem.type === 'accounts_expense' && actionType === 'reject' && !adminNote.trim()) ||
                      (selectedItem.type === 'rm_pending_expense' && !adminNote.trim())
                    }
                    className={`px-6 py-2.5 rounded-xl font-bold text-xs text-white transition-all shadow-md active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${(actionType === 'approve' || actionType === 'pay')
                      ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-100'
                      : 'bg-rose-600 hover:bg-rose-700 shadow-rose-100'
                      }`}
                  >
                    {processing
                      ? (selectedItem.isBulkPay && bulkPayProgress.total > 0
                        ? `Processing (${bulkPayProgress.current}/${bulkPayProgress.total})...`
                        : 'Processing...')
                      : selectedItem.type === 'split' && actionType === 'approve'
                        ? (splitPhase === 1 ? 'Accept & Generate Tally Voucher' : 'Complete Split & Activate Barcode')
                        : selectedItem.type === 'accounts_expense' && actionType === 'approve'
                          ? 'Confirm Approval'
                          : selectedItem.type === 'accounts_expense' && actionType === 'pay'
                            ? (selectedItem.isBulkPay
                              ? `Confirm & Mark ${selectedItem.bulkItems?.length || 0} Paid`
                              : 'Confirm & Mark Paid')
                            : actionType === 'approve'
                              ? 'Confirm Approval'
                              : 'Confirm Rejection'}
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {loanPayModal && createPortal(
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-extrabold text-slate-900 m-0">
              {loanPayModal.mode === 'reject'
                ? 'Reject Loan Payment'
                : loanPayModal.mode === 'verify_full_repay'
                  ? 'Verify Full Repayment & Close Loan'
                  : loanPayModal.mode === 'reject_full_repay'
                    ? 'Reject Full Repayment Proof'
                    : loanPayModal.mode === 'verify_partial_repay'
                      ? 'Verify Partial Repayment & Revise EMI'
                      : loanPayModal.mode === 'reject_partial_repay'
                        ? 'Reject Partial Repayment Proof'
                        : 'Mark Loan as Paid'}
            </h3>
            <p className="text-xs font-semibold text-slate-500 m-0">
              {loanPayModal.loan.applicationNo} • {loanPayModal.loan.employeeName} (₹
              {Number(
                loanPayModal.mode === 'verify_full_repay' || loanPayModal.mode === 'reject_full_repay'
                  ? loanPayModal.loan.fullRepaymentRequest?.totalAmount || 0
                  : loanPayModal.mode === 'verify_partial_repay' || loanPayModal.mode === 'reject_partial_repay'
                    ? loanPayModal.partial?.amount || 0
                    : loanPayModal.loan.sanctionedAmount || loanPayModal.loan.requestedAmount || 0
              ).toLocaleString('en-IN')})
            </p>
            {(loanPayModal.mode === 'verify_full_repay' || loanPayModal.mode === 'reject_full_repay') && loanPayModal.loan.fullRepaymentRequest?.proofUrl && (
              <a
                href={loanPayModal.loan.fullRepaymentRequest.proofUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:underline"
              >
                <FileText size={14} />
                View Employee Payment Screenshot
              </a>
            )}
            {(loanPayModal.mode === 'verify_partial_repay' || loanPayModal.mode === 'reject_partial_repay') && loanPayModal.partial?.proofUrl && (
              <a
                href={loanPayModal.partial.proofUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:underline"
              >
                <FileText size={14} />
                View Employee Payment Screenshot
              </a>
            )}
            {loanPayModal.mode === 'pay' && (
              <>
                <input
                  type="text"
                  value={loanPayRef}
                  onChange={(e) => setLoanPayRef(e.target.value)}
                  placeholder="Payment Reference / UTR (optional)"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500"
                />
                <div className="space-y-1.5">
                  <label className="text-[11px] font-extrabold text-slate-800 block">
                    Payment Screenshot <span className="text-rose-500">*</span>
                  </label>
                  {loanPayProof?.url ? (
                    <div className="flex items-center justify-between p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl">
                      <a
                        href={loanPayProof.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-bold text-indigo-600 hover:underline truncate"
                      >
                        {loanPayProof.name || 'Uploaded Screenshot'}
                      </a>
                      <button
                        type="button"
                        onClick={() => setLoanPayProof(null)}
                        className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        title="Remove screenshot"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ) : (
                    <div>
                      <input
                        type="file"
                        id="loan-payment-proof-upload"
                        accept="image/*,.pdf,application/pdf"
                        disabled={loanPayUploading}
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          if (file.size > 15 * 1024 * 1024) {
                            toast.error('File size exceeds 15MB limit.');
                            return;
                          }
                          setLoanPayUploading(true);
                          try {
                            const formData = new FormData();
                            formData.append('file', file);
                            let upRes;
                            try {
                              upRes = await api.post('/expense/uploads', formData, {
                                headers: { 'Content-Type': 'multipart/form-data' },
                              });
                            } catch (_) {
                              upRes = await api.post('/upload', formData, {
                                headers: { 'Content-Type': 'multipart/form-data' },
                              });
                            }
                            const dataObj = upRes.data?.data || upRes.data || {};
                            const url = dataObj.url || upRes.data?.fileUrl || '';
                            if (!url) throw new Error('No URL returned from server.');
                            setLoanPayProof({
                              url,
                              name: dataObj.name || file.name,
                              type: dataObj.type || file.type || '',
                              size: dataObj.size || file.size || 0,
                            });
                            toast.success('Payment screenshot uploaded!');
                          } catch (err) {
                            toast.error(err?.response?.data?.message || 'Failed to upload screenshot.');
                          } finally {
                            setLoanPayUploading(false);
                          }
                        }}
                      />
                      <label
                        htmlFor="loan-payment-proof-upload"
                        className={`w-full p-3 border-2 border-dashed rounded-xl flex items-center justify-center gap-2 cursor-pointer text-xs font-bold transition-all ${
                          loanPayUploading
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-700 cursor-wait'
                            : 'border-emerald-300 hover:border-emerald-500 text-slate-700 bg-slate-50'
                        }`}
                      >
                        <UploadCloud size={16} className="text-emerald-600" />
                        <span>{loanPayUploading ? 'Uploading screenshot...' : 'Upload Payment Screenshot'}</span>
                      </label>
                    </div>
                  )}
                </div>
              </>
            )}
            <textarea
              rows={3}
              value={loanPayRemark}
              onChange={(e) => setLoanPayRemark(e.target.value)}
              placeholder={
                loanPayModal.mode === 'reject' || loanPayModal.mode === 'reject_full_repay' || loanPayModal.mode === 'reject_partial_repay'
                  ? 'Rejection reason (required)'
                  : loanPayModal.mode === 'verify_full_repay' || loanPayModal.mode === 'verify_partial_repay'
                    ? 'Verification remark (required)'
                    : 'Payment remark (required)'
              }
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 outline-none focus:border-indigo-500"
            />
            <div className="flex items-center gap-2 pt-1">
              <button
                disabled={loanPayBusy}
                onClick={() => setLoanPayModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 font-bold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                disabled={loanPayBusy || loanPayUploading}
                onClick={async () => {
                  const text = loanPayRemark.trim();
                  if (text.length < 3) {
                    toast.error('Please enter a remark (at least 3 characters).');
                    return;
                  }
                  if (loanPayModal.mode === 'pay' && !loanPayProof?.url) {
                    toast.error('Please upload a payment screenshot before confirming.');
                    return;
                  }
                  setLoanPayBusy(true);
                  try {
                    const res = loanPayModal.mode === 'reject'
                      ? await api.post(`/loans/${loanPayModal.loan._id}/reject`, { remark: text })
                      : loanPayModal.mode === 'verify_full_repay'
                        ? await api.post(`/loans/${loanPayModal.loan._id}/verify-full-repay`, { action: 'VERIFY', remark: text })
                        : loanPayModal.mode === 'reject_full_repay'
                          ? await api.post(`/loans/${loanPayModal.loan._id}/verify-full-repay`, { action: 'REJECT', remark: text })
                          : loanPayModal.mode === 'verify_partial_repay'
                            ? await api.post(`/loans/${loanPayModal.loan._id}/verify-partial-repay`, { action: 'VERIFY', repayId: loanPayModal.partial?._id, remark: text })
                            : loanPayModal.mode === 'reject_partial_repay'
                              ? await api.post(`/loans/${loanPayModal.loan._id}/verify-partial-repay`, { action: 'REJECT', repayId: loanPayModal.partial?._id, remark: text })
                              : await api.post(`/loans/${loanPayModal.loan._id}/payment`, {
                                  paymentReference: loanPayRef.trim(),
                                  paymentProofUrl: loanPayProof.url,
                                  paymentProof: loanPayProof,
                                  remark: text,
                                });
                    if (res.data?.success) {
                      toast.success(res.data.message || 'Updated successfully');
                      setLoanPayModal(null);
                      await Promise.all([
                        fetchLoanPaymentsData(getReqConfig(selectedCompanyId)),
                        fetchLoanHistoryData(getReqConfig(selectedCompanyId)),
                      ]);
                    } else {
                      toast.error(res.data?.message || 'Action failed');
                    }
                  } catch (err) {
                    toast.error(err?.response?.data?.message || 'Failed to update loan');
                  } finally {
                    setLoanPayBusy(false);
                  }
                }}
                className={`flex-1 py-2.5 rounded-xl text-white font-bold text-xs cursor-pointer ${
                  loanPayModal.mode === 'reject' || loanPayModal.mode === 'reject_full_repay' || loanPayModal.mode === 'reject_partial_repay'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {loanPayBusy
                  ? 'Processing...'
                  : loanPayModal.mode === 'reject' || loanPayModal.mode === 'reject_full_repay' || loanPayModal.mode === 'reject_partial_repay'
                    ? 'Confirm Reject'
                    : loanPayModal.mode === 'verify_full_repay'
                      ? 'Verify & Close Loan'
                      : loanPayModal.mode === 'verify_partial_repay'
                        ? 'Verify & Revise EMI'
                        : 'Confirm Paid'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {loanJourneyModal && createPortal(
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-lg font-extrabold text-slate-900 m-0">{loanJourneyModal.applicationNo}</h3>
                <p className="text-xs font-semibold text-slate-500 m-0">
                  {loanJourneyModal.employeeName} ({loanJourneyModal.employeeCode || '-'}) • ₹
                  {Number(loanJourneyModal.sanctionedAmount || loanJourneyModal.requestedAmount || 0).toLocaleString('en-IN')}
                </p>
              </div>
              <button
                onClick={() => setLoanJourneyModal(null)}
                className="p-2 rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <LoanJourneyTimeline loan={loanJourneyModal} />
            <LoanRepaymentScheduleTable loan={loanJourneyModal} defaultExpanded />
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default PendingApprovals;
