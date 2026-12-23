import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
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
  RotateCcw,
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
import { getViewableProofUrl, isPdfProof, openProofDocument } from '../utils/proofUrl';
import ExpenseClaimDetailContent from '../components/ExpenseClaimDetailContent';
import OtherApprovalsTab from '../components/OtherApprovalsTab';
import SearchableDropdown from '../components/SearchableDropdown';
const normStr = (v) => String(v || '').trim().toLowerCase();
const roundRupee = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.floor(num + 0.5 + 1e-9);
};
// Approval-bypass check: ONLY CEO and Departmental VP / Vice President (strictly NEVER AVP or any other role)
const isManagementFiler = (u) => {
  if (!u) return false;
  const role = normStr(u.role);
  const roleCode = String(u.roleCode || '').trim().toUpperCase();
  const desig = normStr(u.designation);
  const levelName = normStr(u.levelRef?.name || u.levelName);
  const levelCode = String(u.levelRef?.code || u.levelCode || '').trim().toUpperCase();

  const isAvp =
    role === 'avp' ||
    /^AVP\b/i.test(roleCode) ||
    /(^|[\s_\-/])(avp|assistant[\s_\-]*vice[\s_\-]*president|associate[\s_\-]*vice[\s_\-]*president|asst\.?[\s_\-]*vp|asst\.?[\s_\-]*vice[\s_\-]*president)($|[\s_\-/])/i.test(desig) ||
    /(^|[\s_\-/])(avp|assistant[\s_\-]*vice[\s_\-]*president|associate[\s_\-]*vice[\s_\-]*president)($|[\s_\-/])/i.test(levelName) ||
    /^AVP\b/i.test(levelCode);
  if (isAvp) return false;

  if (role === 'ceo' || roleCode === 'CEO' || /^CEO[\s_\-\d]/i.test(roleCode)) return true;
  if (/(^|[\s_\-/])(ceo|chief[\s_\-]*executive[\s_\-]*officer)($|[\s_\-/])/i.test(desig)) return true;
  if (/(^|[\s_\-/])ceo($|[\s_\-/])/i.test(levelName) || levelCode === 'CEO') return true;

  if (role === 'vp' || role === 'vice_president' || roleCode === 'VP' || /^VP[\s_\-\d]/i.test(roleCode)) return true;
  if (/(^|[\s_\-/])(vp|vice[\s_\-]*president)($|[\s_\-/])/i.test(desig)) return true;
  if (/(^|[\s_\-/])(vp|vice[\s_\-]*president)($|[\s_\-/])/i.test(levelName) || levelCode === 'VP') return true;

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

  const userRole = (user?.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const userRoleCode = (user?.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');
  const userDesig = (user?.designation || '').trim().toLowerCase();
  const isExecutiveHierarchyUser =
    !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(userRoleCode) && (
      /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(userRoleCode) ||
      (Number.isFinite(Number(user?.roleLevel)) && Number(user?.roleLevel) >= 1) ||
      userDesig === 'management'
    );

  const userAdminType = (user?.adminType || '').trim().toLowerCase();
  const isSuperAdmin = userRole === 'superadmin' || userRole === 'super_admin' || userRoleCode === 'TCSA1' || user?.scope === 'GLOBAL';
  const isCompanyAdmin = userRole === 'company_admin' || userRole === 'companyadmin' || userRoleCode === 'TCCA1' || (userRole === 'admin' && !isExecutiveHierarchyUser);
  const isHRAdmin = userRole === 'hr' || userRole === 'hr_admin' || (userRole === 'department_admin' && userAdminType === 'hr') || userRoleCode === 'TCSF2A' || userRoleCode === 'TCSFA' || userRoleCode === 'HR_ADMIN';
  const isStoreAdmin = userRole === 'store' || userRole === 'store_admin' || userRole === 'store_manager' || (userRole === 'department_admin' && ['store', 'warehouse'].includes(userAdminType)) || userRoleCode === 'STORE_ADMIN' || userRoleCode === 'TCSTR1' || userRoleCode === 'TCST7A';
  const isAccountAdmin = userRole === 'accounts' || userRole === 'account_admin' || userRole === 'accounts_admin' || userRole === 'finance' || (userRole === 'department_admin' && ['accounts', 'account', 'finance'].includes(userAdminType)) || userRoleCode === 'TCACC1' || userRoleCode === 'TCACC2' || userRoleCode === 'ACCOUNT_ADMIN' || userRoleCode === 'ACCOUNTS_ADMIN';

  const isSuperOrCompanyAdmin = isSuperAdmin || isCompanyAdmin;
  const isStoreOnlyAdmin = isStoreAdmin && !isSuperOrCompanyAdmin;

  // Active Category Tab - Store & Material tab is visible to Super Admin, Company Admin, and Store Admin
  const canViewStoreTab = isSuperAdmin || isCompanyAdmin || isStoreAdmin;
  const canViewStoreHistoryTab = isSuperAdmin || isCompanyAdmin || isStoreAdmin;
  const canViewAccountMaterialsTab = isSuperAdmin || isCompanyAdmin || isAccountAdmin;
  const canViewAccountMaterialHistoryTab = isSuperAdmin || isCompanyAdmin || isAccountAdmin;
  const canViewExpenseTab = isSuperAdmin || isCompanyAdmin || isAccountAdmin;
  const canViewRmPendingTab = isSuperAdmin || isCompanyAdmin;
  const canViewOtherApprovalsTab = isSuperAdmin || isCompanyAdmin || isHRAdmin;
  const canActionOtherApprovals = isSuperAdmin || isCompanyAdmin;
  const canViewExpenseHistoryTab = isSuperAdmin || isCompanyAdmin || isAccountAdmin;
  const defaultTab = canViewStoreTab
    ? (isStoreAdmin ? 'store' : 'all')
    : canViewExpenseTab
      ? 'expense_claims'
      : canViewOtherApprovalsTab
        ? 'other_approvals'
        : 'all';
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const locationTab = location.state?.tab;
  const targetClaimId = location.state?.targetClaimId;
  const queryTab = searchParams.get('tab') || locationTab;

  const normalizeTab = (t) => {
    if (isStoreOnlyAdmin) {
      return ['store_history', 'storeHistory'].includes(t) ? 'store_history' : 'store';
    }
    if (!t) return defaultTab;
    if (['rm_pending_claims', 'reporting_manager_pending', 'rm_pending'].includes(t)) {
      return canViewRmPendingTab ? 'rm_pending_claims' : defaultTab;
    }
    if (['other_approvals', 'other', 'otherApprovals'].includes(t)) {
      return canViewOtherApprovalsTab ? 'other_approvals' : defaultTab;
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
    if (['store_history', 'storeHistory'].includes(t)) {
      return canViewStoreHistoryTab ? 'store_history' : defaultTab;
    }
    if (['account_materials_history', 'material_history'].includes(t)) {
      return canViewAccountMaterialHistoryTab ? 'account_materials_history' : defaultTab;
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
  const [storeCloseRequests, setStoreCloseRequests] = useState([]);
  const [accountMaterialHistory, setAccountMaterialHistory] = useState([]);
  const [storeHistoryMaterials, setStoreHistoryMaterials] = useState([]);
  const [storeHistoryTransfers, setStoreHistoryTransfers] = useState([]);
  const [storeHistoryReturns, setStoreHistoryReturns] = useState([]);
  const [storeHistorySplits, setStoreHistorySplits] = useState([]);
  const [storeHistoryExchanges, setStoreHistoryExchanges] = useState([]);
  const [storeHistoryMerges, setStoreHistoryMerges] = useState([]);
  const [storeHistoryCloseRequests, setStoreHistoryCloseRequests] = useState([]);
  const [otherApprovalsPendingCount, setOtherApprovalsPendingCount] = useState(0);

  // Fetch Other Approvals pending count for tab badge (Super Admin, Company Admin, HR Admin only)
  useEffect(() => {
    if (!canViewOtherApprovalsTab) return;
    let cancelled = false;
    const reqCfg = selectedCompanyId
      ? { headers: { 'x-company-id': selectedCompanyId }, params: { status: 'PENDING', companyId: selectedCompanyId } }
      : { params: { status: 'PENDING' } };
    api
      .get('/attendance/other-approvals/admin', reqCfg)
      .then((res) => {
        if (!cancelled && typeof res.data?.pendingCount === 'number') {
          setOtherApprovalsPendingCount(res.data.pendingCount);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [canViewOtherApprovalsTab, selectedCompanyId]);

  // Server-side 15-per-page pagination & exact DB totals (keeps tab badges & Sidebar counts exact)
  const PAGE_SIZE = 15;
  const [loadingMore, setLoadingMore] = useState(false);
  const [expenseMeta, setExpenseMeta] = useState({
    loaded: false,
    pendingPage: 0,
    pendingHasMore: false,
    pendingTotal: 0,
    pendingFilteredTotal: null,
    approvedPage: 0,
    approvedHasMore: false,
    approvedTotal: 0,
    approvedFilteredTotal: null,
    allPage: 0,
    allHasMore: false,
    allFilteredTotal: null,
    accountsApprovalRequired: undefined,
  });
  const [rmMeta, setRmMeta] = useState({ loaded: false, page: 0, hasMore: false, total: 0, filteredTotal: null });
  const [historyMeta, setHistoryMeta] = useState({ loaded: false, countLoaded: false, page: 0, hasMore: false, total: 0, unfilteredTotal: null });
  const [storeMeta, setStoreMeta] = useState({ loaded: false, page: 1, loadedLimit: PAGE_SIZE, total: 0, hasServerMore: false });
  const [storeHistoryMeta, setStoreHistoryMeta] = useState({ loaded: false, page: 1, loadedLimit: PAGE_SIZE, total: 0, hasServerMore: false });
  const [accMatMeta, setAccMatMeta] = useState({ loaded: false, page: 1, total: 0, totalPages: 1, unfilteredTotal: null });
  const [accMatHistoryMeta, setAccMatHistoryMeta] = useState({ loaded: false, page: 1, total: 0, totalPages: 1, unfilteredTotal: null });
  const [tabPages, setTabPages] = useState({
    store: 1,
    store_history: 1,
    account_materials: 1,
    account_materials_history: 1,
    expense_history: 1,
  });
  const [visibleLimits, setVisibleLimits] = useState({
    all: PAGE_SIZE,
    expense_claims: PAGE_SIZE,
    approved_claims: PAGE_SIZE,
    rm_pending_claims: PAGE_SIZE,
    store: PAGE_SIZE,
    store_history: PAGE_SIZE,
    account_materials: PAGE_SIZE,
    account_materials_history: PAGE_SIZE,
    expense_history: PAGE_SIZE,
  });

  // Advanced Filter States for Claims and Approvals
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(true);
  const [filterEmployee, setFilterEmployee] = useState('ALL');
  const [filterCity, setFilterCity] = useState('');
  const [filterExpenseType, setFilterExpenseType] = useState('ALL');
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [filterVisitType, setFilterVisitType] = useState('ALL');
  const [filterFromDate, setFilterFromDate] = useState('');
  const [filterToDate, setFilterToDate] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [allDbEmployees, setAllDbEmployees] = useState([]);
  const [allDbCities, setAllDbCities] = useState([]);

  // Debounce search text (300ms) before hitting server; clear immediately when emptied
  useEffect(() => {
    const trimmed = searchTerm.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), 300);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const activeServerFilters = useMemo(() => {
    const f = {};
    if (debouncedSearch) f.search = debouncedSearch;
    if (filterEmployee && filterEmployee !== 'ALL') f.employee = filterEmployee;
    if (filterCity && filterCity.trim()) f.city = filterCity.trim();
    if (filterExpenseType && filterExpenseType !== 'ALL') f.expenseType = filterExpenseType;
    if (filterVisitType && filterVisitType !== 'ALL') f.visitType = filterVisitType;
    if (filterFromDate) f.dateFrom = filterFromDate;
    if (filterToDate) f.dateTo = filterToDate;
    if (filterStatus && filterStatus !== 'ALL') f.statusFilter = filterStatus;
    return f;
  }, [debouncedSearch, filterEmployee, filterCity, filterExpenseType, filterVisitType, filterFromDate, filterToDate, filterStatus]);

  const hasServerFilters = Object.keys(activeServerFilters).length > 0;
  const serverFilterKey = useMemo(() => JSON.stringify(activeServerFilters), [activeServerFilters]);

  // Load All Database Employees & Expense Cities for Filters (company-scoped)
  useEffect(() => {
    const loadMasterFilters = async () => {
      try {
        const reqCfg = selectedCompanyId && selectedCompanyId !== 'ALL'
          ? { headers: { 'x-company-id': selectedCompanyId }, params: { companyId: selectedCompanyId } }
          : { headers: { 'x-company-id': 'ALL' }, params: { companyId: 'ALL' } };
        const [empRes, cityRes, reportOptsRes] = isStoreOnlyAdmin
          ? await Promise.all([
              api.get('/employees?limit=1000', reqCfg).catch(() => null),
              Promise.resolve(null),
              Promise.resolve(null),
            ])
          : await Promise.all([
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

  const isTwoApprovalEnabled =
    expenseMeta.accountsApprovalRequired !== false &&
    !(
      expenseClaims.length > 0 &&
      expenseClaims.every((c) => c?.permissions?.accountsApprovalRequired === false)
    );

  // Reset status filter if switching to a tab where the current status filter is not applicable
  useEffect(() => {
    if (filterStatus === 'ALL') return;
    const validForTab =
      activeTab === 'expense_history'
        ? ['PAID', 'REJECTED']
        : activeTab === 'approved_claims'
          ? [...(isTwoApprovalEnabled ? ['ACCOUNTS_APPROVED'] : []), 'CONFIRMED']
          : activeTab === 'rm_pending_claims'
            ? ['RM_PENDING']
            : activeTab === 'expense_claims'
              ? ['PENDING_APPROVAL', 'CONFIRMED']
              : [
                  'PENDING_APPROVAL',
                  'CONFIRMED',
                  ...(isTwoApprovalEnabled ? ['ACCOUNTS_APPROVED'] : []),
                  'PAID',
                ];
    if (!validForTab.includes(filterStatus)) {
      setFilterStatus('ALL');
    }
  }, [activeTab, filterStatus, isTwoApprovalEnabled]);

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
  const [confirmingClaimIds, setConfirmingClaimIds] = useState({});
  const [bulkConfirming, setBulkConfirming] = useState(false);
  const [confirmActionDialog, setConfirmActionDialog] = useState(null); // { mode: 'confirm_single' | 'confirm_bulk' | 'revert_single', item?, items? }
  const [adminNote, setAdminNote] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentProofs, setPaymentProofs] = useState([]);
  const [uploadingPaymentProof, setUploadingPaymentProof] = useState(false);
  const [newSplitBarcode, setNewSplitBarcode] = useState('');
  const [splitChildBarcodes, setSplitChildBarcodes] = useState({});
  const [splitPhase, setSplitPhase] = useState(1); // 1 = Accept & Tally Stock Journal, 2 = Scan Barcode & Split Remark
  const [syncingPhaseTally, setSyncingPhaseTally] = useState(false);

  const isPhase1TallyPendingSync = (raw) =>
    Boolean(
      raw && (
        String(raw.tallyOperationState || '').toLowerCase() === 'pending_sync' ||
        String(raw.tallyVoucherNumber || '').trim().toUpperCase() === 'PENDING-SYNC'
      )
    );

  const handleSyncPhaseTally = async () => {
    if (syncingPhaseTally) return;
    setSyncingPhaseTally(true);
    try {
      const reqCfg = getReqConfig(selectedCompanyId);
      const pendingCfg = { ...reqCfg, params: { ...(reqCfg?.params || {}), statusScope: 'pending' } };
      const res = await api.post('/material/tally/pending-sync/run', { retryFailed: true }, reqCfg)
        .catch(() => api.post('/tally/pending-sync/run', { retryFailed: true }, reqCfg));
      const syncedCount = res?.data?.summary?.synced || 0;
      const stillPending = res?.data?.summary?.stillPending || 0;
      let unlockedNow = false;
      if (selectedItem?.type === 'split') {
        const listRes = await api.get('/barcodes/list/splits', pendingCfg).catch(() => api.get('/material/barcodes/list/splits', pendingCfg));
        const rows = listRes?.data?.data || listRes?.data?.requests || [];
        if (Array.isArray(rows)) {
          setSplits(rows);
          const fresh = rows.find((r) => String(r._id) === String(selectedItem._id));
          if (fresh) {
            setSelectedItem((prev) => prev ? { ...prev, raw: fresh } : prev);
            unlockedNow = !isPhase1TallyPendingSync(fresh);
          }
        }
      } else if (selectedItem?.type === 'exchange') {
        const listRes = await api.get('/barcodes/list/exchange-requests', pendingCfg).catch(() => api.get('/material/barcodes/list/exchange-requests', pendingCfg));
        const rows = listRes?.data?.data || listRes?.data?.requests || [];
        if (Array.isArray(rows)) {
          setExchanges(rows);
          const fresh = rows.find((r) => String(r._id) === String(selectedItem._id));
          if (fresh) {
            setSelectedItem((prev) => prev ? { ...prev, raw: fresh } : prev);
            if (fresh.tallyGeneratedBarcode) setNewSplitBarcode(fresh.tallyGeneratedBarcode);
            unlockedNow = !isPhase1TallyPendingSync(fresh);
          }
        }
      } else if (selectedItem?.type === 'merge') {
        const listRes = await api.get('/barcodes/list/merge-requests', pendingCfg).catch(() => api.get('/material/barcodes/list/merge-requests', pendingCfg));
        const rows = listRes?.data?.data || listRes?.data?.requests || [];
        if (Array.isArray(rows)) {
          setMerges(rows);
          const fresh = rows.find((r) => String(r._id) === String(selectedItem._id));
          if (fresh) {
            setSelectedItem((prev) => prev ? { ...prev, raw: fresh } : prev);
            if (fresh.tallyGeneratedBarcode) setNewSplitBarcode(fresh.tallyGeneratedBarcode);
            unlockedNow = !isPhase1TallyPendingSync(fresh);
          }
        }
      }
      if (syncedCount > 0 || unlockedNow) {
        toast.success(syncedCount > 0
          ? `${syncedCount} pending voucher(s) synced to Tally. Phase 2 barcode scan unlocked!`
          : 'Tally voucher is already synced. Phase 2 barcode scan unlocked!');
      } else if (stillPending > 0) {
        toast('Tally Prime is still offline or voucher could not sync yet. Open Tally and click Sync Tally Now again.', { icon: '⚠️' });
      } else {
        toast('Checked Tally sync queue — verify Tally is open if voucher is still Pending Sync.', { icon: 'ℹ️' });
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || err?.message || 'Failed to sync pending Tally voucher.');
    } finally {
      setSyncingPhaseTally(false);
    }
  };
  const [returnCondition, setReturnCondition] = useState('good');
  const [storeDispatchModal, setStoreDispatchModal] = useState(null);
  const [finalChecklistModal, setFinalChecklistModal] = useState(null);
  const [handlerActionModal, setHandlerActionModal] = useState(null);
  const [processing, setProcessing] = useState(false);

  const getSplitChildren = (raw) => {
    if (!raw) return [];
    if (Array.isArray(raw.childItems) && raw.childItems.length > 0) {
      return raw.childItems.map((c, i) => ({
        materialName: typeof c === 'string' ? c : (c.materialName || c.name || `Child #${i + 1}`),
        quantity: typeof c === 'object' && c.quantity ? Number(c.quantity) : 1,
        unit: (typeof c === 'object' && c.unit) || raw.unit || 'Nos',
        price: typeof c === 'object' && c.price !== undefined ? Number(c.price) : (raw.price || 0),
        barcode: (typeof c === 'object' && c.barcode) || '',
      }));
    }
    if (raw.requestedMaterialName) {
      const parts = String(raw.requestedMaterialName).split(/[+,]/).map((s) => s.trim()).filter(Boolean);
      if (parts.length > 1) {
        return parts.map((name) => ({ materialName: name, quantity: 1, unit: raw.unit || 'Nos', price: raw.price || 0, barcode: '' }));
      }
    }
    return [{ materialName: raw.requestedMaterialName || raw.materialName || 'Split Child', quantity: Number(raw.newQuantity || 1), unit: raw.unit || 'Nos', price: raw.price || 0, barcode: raw.newBarcode || '' }];
  };

  const openStoreDispatchModal = (item) => {
    const raw = item?.raw || {};
    const mats = (Array.isArray(raw.materials) && raw.materials.length > 0 ? raw.materials : [{ name: raw.materialName || 'Material', quantity: 1, unit: 'Nos', price: 0 }]).map((m) => {
      const qty = Math.max(1, Number(m.quantity || m.qty || 1));
      const existingBcs = Array.isArray(m.barcodes) ? m.barcodes.map((b) => (typeof b === 'string' ? b : (b?.barcode || b?.code || ''))) : [];
      const barcodes = Array.from({ length: qty }, (_, idx) => existingBcs[idx] || '');
      return { name: m.name || m.materialName || 'Material', quantity: qty, unit: m.unit || 'Nos', price: Number(m.price || m.rate || 0), barcodes };
    });
    const rawDue = raw.dueDate || raw.expectedReturnDate || '';
    setStoreDispatchModal({
      item,
      materials: mats,
      expectedReturnDate: rawDue ? String(rawDue).split('T')[0] : '',
      dispatchMethod: 'direct',
      handlerId: '',
      otherHandlerName: '',
      remarks: '',
    });
  };

  const openFinalChecklistModal = async (item, taskType = 'DISPATCH', explicitTaskId = null) => {
    const raw = item?.raw || {};
    const txnKey = raw.transactionId || raw._id || item?._id;
    const reqCfg = getReqConfig(selectedCompanyId);
    setFinalChecklistModal({
      item,
      taskType,
      taskId: explicitTaskId || raw.storeTaskId || null,
      task: null,
      checklist: [],
      loading: true,
      sendBackMode: false,
      sendBackReason: '',
    });
    try {
      const [confRes, taskRes] = await Promise.all([
        api.get('/store-config', reqCfg).catch(() => null),
        explicitTaskId
          ? api.get(`/material/store-tasks/${explicitTaskId}`, reqCfg).catch(() => null)
          : api.get(`/material/store-tasks/transaction/${txnKey}?taskType=${taskType}`, reqCfg).catch(() => null),
      ]);
      const confData = confRes?.data?.data || confRes?.data || {};
      const taskData = taskRes?.data?.data || taskRes?.data || null;
      const defaultDispatch = [
        'Correct material & quantity verified',
        'Physical condition of material checked',
        'Requester & department details verified',
        'Store entry & serial barcodes confirmed',
        'Packaging & purpose checked',
      ];
      const defaultReturn = [
        'Documents & testing report checked',
        'Material condition verified',
        'Purpose & quantity verified',
        'Material and barcode verified',
      ];
      const resolvedType = (taskData?.taskType || taskType || 'DISPATCH').toUpperCase();
      const template = resolvedType === 'DISPATCH'
        ? (confData?.dispatchChecklist?.length > 0 ? confData.dispatchChecklist : defaultDispatch)
        : (confData?.returnChecklist?.length > 0 ? confData.returnChecklist : defaultReturn);

      setFinalChecklistModal((prev) => prev ? {
        ...prev,
        taskType: resolvedType,
        taskId: taskData?._id || prev.taskId,
        task: taskData,
        checklist: template.map((label) => ({ label, checked: false })),
        loading: false,
      } : null);
      if (!taskData?._id && !explicitTaskId) {
        toast.error('Store task not found for this request.');
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load Final Checklist.');
      setFinalChecklistModal(null);
    }
  };

  const handleSubmitStoreDispatch = async () => {
    if (!storeDispatchModal || processing) return;
    const { item, materials: dispMats, expectedReturnDate, dispatchMethod, handlerId, otherHandlerName, remarks } = storeDispatchModal;
    const raw = item?.raw || {};
    if (dispatchMethod === 'handler') {
      if (!handlerId) {
        toast.error('Please select a handler or choose "Other (External Handler)".');
        return;
      }
      if (handlerId === 'OTHER' && !otherHandlerName.trim()) {
        toast.error('Please enter the external handler name.');
        return;
      }
    }
    const seen = new Set();
    for (const m of dispMats) {
      for (const bc of m.barcodes) {
        const val = String(bc || '').trim();
        if (!val) {
          toast.error(`Please enter all barcodes for "${m.name}".`);
          return;
        }
        if (!/^\d+$/.test(val)) {
          toast.error(`Barcode "${val}" must be numeric only.`);
          return;
        }
        if (seen.has(val)) {
          toast.error(`Duplicate barcode "${val}" found.`);
          return;
        }
        seen.add(val);
      }
    }
    try {
      setProcessing(true);
      const reqCfg = getReqConfig(selectedCompanyId);
      const txnId = raw._id || item._id;
      const curUid = String(user?._id || user?.id || '');
      let taskId = null;
      const existingTaskRes = await api.get(`/material/store-tasks/transaction/${raw.transactionId || txnId}?taskType=DISPATCH`, reqCfg).catch(() => null);
      taskId = existingTaskRes?.data?.data?._id || null;
      if (!taskId) {
        const escRes = await api.post('/material/store-tasks/escalate', {
          transactionId: txnId,
          taskType: 'DISPATCH',
          assignedTo: curUid,
        }, reqCfg);
        taskId = escRes?.data?.data?._id || null;
      }
      if (!taskId) {
        toast.error('Could not initialize store dispatch task.');
        return;
      }
      const receiverId = raw.receiver?._id || raw.receiver || raw.requester?._id || raw.requester;
      await api.post(`/material/store-tasks/${taskId}/submit`, {
        checklistData: {
          receiver: receiverId,
          expectedReturnDate: expectedReturnDate || undefined,
          dispatchMethod,
          handlerId: dispatchMethod === 'handler' ? handlerId : undefined,
          otherHandlerName: (dispatchMethod === 'handler' && handlerId === 'OTHER') ? otherHandlerName.trim() : undefined,
          remarks: remarks.trim(),
          materials: dispMats.map((m) => ({
            name: m.name,
            quantity: m.quantity,
            unit: m.unit,
            price: m.price,
            barcodes: m.barcodes.map((b) => String(b).trim()),
            photos: [],
          })),
          photos: [],
        },
      }, reqCfg);

      setMaterials((prev) => prev.map((m) => (m._id === item._id ? { ...m, status: 'ready_for_dispatch_checklist' } : m)));
      setStoreDispatchModal(null);
      toast.success('Dispatch barcodes submitted! Complete Final Checklist to post Tally voucher & dispatch.');
      openFinalChecklistModal(item, 'DISPATCH', taskId);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to submit dispatch.');
    } finally {
      setProcessing(false);
    }
  };

  const handleApproveFinalChecklist = async () => {
    if (!finalChecklistModal?.taskId || processing) return;
    const { taskId, checklist, item, taskType } = finalChecklistModal;
    if (checklist.length > 0 && !checklist.every((c) => c.checked)) {
      toast.error('Please tick all verification checklist items before approving.');
      return;
    }
    try {
      setProcessing(true);
      const reqCfg = getReqConfig(selectedCompanyId);
      const res = await api.post(`/material/store-tasks/${taskId}/approve`, { checklistResponses: checklist }, reqCfg);
      const vNum = res.data?.voucherNumber || res.data?.tallyVoucherNumber || res.data?.data?.tallyVoucherNumber || '';
      const isPendingSync = Boolean(res.data?.pendingSync || String(vNum).toUpperCase() === 'PENDING-SYNC' || String(res.data?.tallySyncStatus || '').toLowerCase() === 'pending sync');
      if (isPendingSync) {
        toast('Tally is offline — voucher not created (queued in Pending Sync). Process moved forward!', { icon: '⚠️', duration: 5000 });
      } else {
        toast.success(vNum ? `Final Checklist approved! Tally Voucher: ${vNum}` : 'Final Checklist approved & completed!');
      }
      setFinalChecklistModal(null);
      if (taskType === 'RETURN') {
        setReturns((prev) => prev.filter((r) => r._id !== item._id && (!item.raw?.bulkReturnId || r.bulkReturnId !== item.raw.bulkReturnId)));
      } else {
        setMaterials((prev) => prev.filter((m) => m._id !== item._id));
      }
      fetchStoreData(reqCfg);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to approve Final Checklist.');
    } finally {
      setProcessing(false);
    }
  };

  const handleSendBackFinalChecklist = async () => {
    if (!finalChecklistModal?.taskId || processing) return;
    const reason = String(finalChecklistModal.sendBackReason || '').trim();
    if (!reason) {
      toast.error('Please enter a reason to send back.');
      return;
    }
    try {
      setProcessing(true);
      const reqCfg = getReqConfig(selectedCompanyId);
      await api.post(`/material/store-tasks/${finalChecklistModal.taskId}/send-back`, { reason }, reqCfg);
      toast.success('Task sent back for correction.');
      setFinalChecklistModal(null);
      fetchStoreData(reqCfg);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to send back task.');
    } finally {
      setProcessing(false);
    }
  };

  const handleSubmitHandlerAction = async () => {
    if (!handlerActionModal || processing) return;
    const { item, mode, handlerId, otherHandlerName, remarks } = handlerActionModal;
    try {
      setProcessing(true);
      const reqCfg = getReqConfig(selectedCompanyId);
      if (mode === 'direct_dispatch') {
        await api.patch(`/material/transactions/${item._id}/handler-action`, {
          actionType: 'direct_dispatch',
          remarks: remarks.trim() || 'Dispatched direct to requester by Store Admin',
        }, reqCfg).catch(() => api.patch(`/transactions/${item._id}/handler-action`, {
          actionType: 'direct_dispatch',
          remarks: remarks.trim() || 'Dispatched direct to requester by Store Admin',
        }, reqCfg));
        toast.success('Material dispatched directly to requester!');
      } else {
        if (!handlerId) {
          toast.error('Please select a handler.');
          setProcessing(false);
          return;
        }
        if (handlerId === 'OTHER' && !otherHandlerName.trim()) {
          toast.error('Please enter the external handler name.');
          setProcessing(false);
          return;
        }
        await api.put(`/material/transactions/${item._id}/assign-handler`, {
          handlerId,
          otherHandlerName: handlerId === 'OTHER' ? otherHandlerName.trim() : undefined,
          remarks: remarks.trim() || 'Assigned handler by Store Admin',
        }, reqCfg).catch(() => api.put(`/transactions/${item._id}/assign-handler`, {
          handlerId,
          otherHandlerName: handlerId === 'OTHER' ? otherHandlerName.trim() : undefined,
          remarks: remarks.trim() || 'Assigned handler by Store Admin',
        }, reqCfg));
        toast.success(
          handlerId === 'OTHER'
            ? `Dispatched via external handler (${otherHandlerName.trim()}) directly to requester!`
            : 'New handler assigned successfully!'
        );
      }
      setMaterials((prev) => prev.filter((m) => m._id !== item._id));
      setHandlerActionModal(null);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to complete dispatch action.');
    } finally {
      setProcessing(false);
    }
  };

  // Invoice Document Upload State (for close_request_accounts approval — supports multiple PDF/Image uploads)
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceFiles, setInvoiceFiles] = useState([]);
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
    setPaymentProofs([]);
    setUploadingPaymentProof(false);
    setNewSplitBarcode('');
    setSplitPhase(1);
    setInvoiceNumber('');
    setInvoiceFiles([]);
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
    setPaymentProofs([]);
    setUploadingPaymentProof(false);
    setReturnCondition(item?.raw?.condition || 'good');
    if (item?.type === 'split') {
      if (item.raw?.status === 'store_accepted') {
        setSplitPhase(2);
      } else {
        setSplitPhase(1);
      }
      const children = getSplitChildren(item.raw);
      const initMap = {};
      children.forEach((c, idx) => {
        initMap[idx] = (Array.isArray(item.raw?.childBarcodes) && item.raw.childBarcodes[idx]) ||
          (Array.isArray(item.raw?.tallyChildBarcodes) && item.raw.tallyChildBarcodes[idx]) ||
          c.barcode ||
          (idx === 0 ? (item.raw?.newBarcode || '') : '') || '';
      });
      setSplitChildBarcodes(initMap);
      setNewSplitBarcode(initMap[0] || '');
    } else if (item?.type === 'merge') {
      setSplitChildBarcodes({});
      setNewSplitBarcode(item?.raw?.tallyGeneratedBarcode || item?.raw?.newBarcode || '');
    } else {
      setSplitChildBarcodes({});
      setNewSplitBarcode(item?.raw?.newBarcode || item?.raw?.tallyGeneratedBarcode || item?.raw?.childItems?.[0]?.barcode || '');
    }
    setInvoiceNumber(item?.raw?.invoiceNumber || '');
    const existingInvFiles = Array.isArray(item?.raw?.invoiceFiles) && item.raw.invoiceFiles.length > 0
      ? item.raw.invoiceFiles.filter((f) => f && f.url)
      : (item?.raw?.invoiceUrl
          ? [{ name: item?.raw?.invoiceNumber ? `Invoice-${item.raw.invoiceNumber}` : 'Tax Invoice Document', url: item.raw.invoiceUrl, type: '' }]
          : []);
    setInvoiceFiles(existingInvFiles);
    setUploadingInvoice(false);
  };

  const handlePaymentProofUpload = async (e) => {
    const selectedFiles = Array.from(e.target.files || []);
    if (e.target) e.target.value = '';
    if (selectedFiles.length === 0) return;

    const validFiles = [];
    for (const file of selectedFiles) {
      if (file.size > 15 * 1024 * 1024) {
        toast.error(`${file.name} exceeds the 15MB limit.`);
      } else {
        validFiles.push(file);
      }
    }
    if (validFiles.length === 0) return;

    setUploadingPaymentProof(true);
    try {
      const uploaded = [];
      const failedNames = [];

      for (const file of validFiles) {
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
          uploaded.push({
            name: dataObj.name || file.name || 'Payment Confirmation Proof',
            url,
            publicId: dataObj.publicId || '',
            type: dataObj.type || file.type || '',
            size: dataObj.size || file.size || 0,
          });
        } catch (fileErr) {
          console.error(`Payment proof upload failed for ${file.name}:`, fileErr);
          failedNames.push(file.name);
        }
      }

      if (uploaded.length > 0) {
        setPaymentProofs((prev) => {
          const existingUrls = new Set(prev.map((p) => p.url));
          const uniqueNew = uploaded.filter((p) => !existingUrls.has(p.url));
          return [...prev, ...uniqueNew];
        });
        toast.success(
          uploaded.length === 1
            ? 'Payment confirmation proof uploaded successfully!'
            : `${uploaded.length} payment confirmation proofs uploaded successfully!`
        );
      }
      if (failedNames.length > 0) {
        toast.error(`Failed to upload: ${failedNames.join(', ')}`);
      }
    } catch (err) {
      console.error('Payment proof upload failed:', err);
      toast.error(err.response?.data?.message || 'Failed to upload payment confirmation proof.');
    } finally {
      setUploadingPaymentProof(false);
    }
  };

  const handleInvoiceUpload = async (e) => {
    const selectedFiles = Array.from(e.target.files || []);
    if (e.target) e.target.value = '';
    if (selectedFiles.length === 0) return;

    const validFiles = [];
    for (const file of selectedFiles) {
      const mime = String(file.type || '').toLowerCase();
      const nameLower = String(file.name || '').toLowerCase();
      const isAllowedFormat =
        mime === 'application/pdf' ||
        mime.startsWith('image/') ||
        /\.(pdf|png|jpe?g|webp|gif|bmp)$/i.test(nameLower);
      if (!isAllowedFormat) {
        toast.error(`${file.name}: Only PDF and Image formats are allowed for Tax Invoices.`);
        continue;
      }
      if (file.size > 15 * 1024 * 1024) {
        toast.error(`${file.name} exceeds the 15MB limit.`);
        continue;
      }
      validFiles.push(file);
    }
    if (validFiles.length === 0) return;

    setUploadingInvoice(true);
    try {
      const uploaded = [];
      const failedNames = [];

      for (const file of validFiles) {
        try {
          const formData = new FormData();
          formData.append('file', file);

          const res = await api.post('/upload', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
          });

          const dataObj = res.data?.data || res.data || {};
          const url = dataObj.url || res.data?.url || res.data?.fileUrl || '';
          if (!url) throw new Error('No URL returned from server.');
          uploaded.push({
            name: file.name || dataObj.name || 'Tax Invoice',
            url,
            type: file.type || dataObj.type || (String(file.name || '').toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image'),
            size: file.size || dataObj.size || 0,
          });
        } catch (fileErr) {
          console.error(`Invoice upload failed for ${file.name}:`, fileErr);
          failedNames.push(file.name);
        }
      }

      if (uploaded.length > 0) {
        setInvoiceFiles((prev) => {
          const existingUrls = new Set(prev.map((f) => f.url));
          const uniqueNew = uploaded.filter((f) => !existingUrls.has(f.url));
          return [...prev, ...uniqueNew];
        });
        toast.success(
          uploaded.length === 1
            ? 'Tax invoice document uploaded successfully!'
            : `${uploaded.length} tax invoice documents uploaded successfully!`
        );
      }
      if (failedNames.length > 0) {
        toast.error(`Failed to upload: ${failedNames.join(', ')}`);
      }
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
  const inFlightTabsRef = useRef(new Set());
  const lastTabFilterKeyRef = useRef({});
  const handledTargetClaimIdRef = useRef(null);

  const getReqConfig = (targetCompId = selectedCompanyId) => {
    return targetCompId && targetCompId !== 'ALL'
      ? { headers: { 'x-company-id': targetCompId }, params: { companyId: targetCompId } }
      : { headers: { 'x-company-id': 'ALL' }, params: { companyId: 'ALL' } };
  };

  const mergeUniqueById = (prevList, nextList) => {
    const map = new Map();
    (prevList || []).forEach((item) => {
      if (item && item._id) map.set(String(item._id), item);
    });
    (nextList || []).forEach((item) => {
      if (item && item._id) map.set(String(item._id), item);
    });
    return Array.from(map.values());
  };

  const filterValidAccountClaims = (rawList) =>
    (Array.isArray(rawList) ? rawList : []).filter((c) => {
      const st = String(c?.status || '').toUpperCase().trim();
      if (['DRAFT', 'CREATED', 'RETURNED', 'APPROVAL_PENDING'].includes(st)) return false;
      const ma = String(c?.managerApproval?.status || '').toUpperCase().trim();
      const fa = String(c?.financeApproval?.status || '').toUpperCase().trim();
      if (ma === 'PENDING' || ma === 'REJECTED' || fa === 'PENDING' || fa === 'REJECTED') return false;
      return true;
    });

  const fetchPendingVisitsOnce = async (reqConfig, targetCompId = selectedCompanyId, force = false) => {
    if (!canViewExpenseTab) return;
    const visitKey = `${targetCompId}_visits`;
    if (!force && loadedTabsRef.current.has(visitKey)) return;
    try {
      const visitsRes = await api.get('/visits', reqConfig).catch(() => null);
      const vData = visitsRes?.data?.data || visitsRes?.data || [];
      const pendingVisits = Array.isArray(vData)
        ? vData.filter(v => (v.status || '').toLowerCase() === 'pending' || (v.approvalStatus || '').toLowerCase() === 'pending')
        : [];
      setAccountsData(pendingVisits);
      loadedTabsRef.current.add(visitKey);
    } catch (_) {
      setAccountsData([]);
    }
  };

  const fetchExpenseClaimsData = async (
    reqConfig,
    { stage = 'ALL', page = 1, offset = undefined, append = false, includeVisits = false, targetCompId = selectedCompanyId, forceVisits = false, filters = {} } = {}
  ) => {
    if (!canViewExpenseTab) return;
    const isFiltered = Object.keys(filters || {}).length > 0;
    try {
      const claimsReq = api.get('/expense/accounts/pending', {
        ...reqConfig,
        params: {
          ...(reqConfig?.params || {}),
          ...(filters || {}),
          stage,
          page,
          limit: PAGE_SIZE,
          ...(offset !== undefined ? { offset } : {}),
          ...(append ? { skipCounts: 'true' } : {}),
        },
      }).catch(() => null);

      const promises = [claimsReq];
      if (includeVisits) promises.push(fetchPendingVisitsOnce(reqConfig, targetCompId, forceVisits));
      const [claimsRes] = await Promise.all(promises);

      const resBody = claimsRes?.data || {};
      const data = resBody?.data || resBody || [];
      const list = filterValidAccountClaims(data);
      list.sort((a, b) => new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0));

      setExpenseClaims((prev) => {
        if (append) {
          const merged = mergeUniqueById(prev, list);
          merged.sort((a, b) => new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0));
          return merged;
        }
        if (stage === 'PENDING_APPROVAL') {
          const keepApproved = prev.filter((c) => String(c?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED');
          const merged = mergeUniqueById(keepApproved, list);
          merged.sort((a, b) => new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0));
          return merged;
        }
        if (stage === 'APPROVED') {
          const keepPending = prev.filter((c) => String(c?.status || '').toUpperCase() !== 'ACCOUNTS_APPROVED');
          const merged = mergeUniqueById(keepPending, list);
          merged.sort((a, b) => new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0));
          return merged;
        }
        // stage === 'ALL' replaces expenseClaims, so invalidate stage-specific tabs to ensure fresh 15-item pages
        loadedTabsRef.current.delete(`${targetCompId}_expense_claims`);
        loadedTabsRef.current.delete(`${targetCompId}_approved_claims`);
        return list;
      });

      const hasMore = Boolean(resBody.hasMore);

      setExpenseMeta((prev) => {
        const pendingTotal = typeof resBody.pendingApprovalCount === 'number'
          ? resBody.pendingApprovalCount
          : ((append || isFiltered || prev.loaded) ? prev.pendingTotal : list.filter((c) => String(c?.status || '').toUpperCase() !== 'ACCOUNTS_APPROVED').length);
        const approvedTotal = typeof resBody.approvedPendingCount === 'number'
          ? resBody.approvedPendingCount
          : ((append || isFiltered || prev.loaded) ? prev.approvedTotal : list.filter((c) => String(c?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED').length);
        const filteredTotalVal = typeof resBody.filteredTotal === 'number'
          ? resBody.filteredTotal
          : (typeof resBody.total === 'number' ? resBody.total : null);
        return {
          ...prev,
          loaded: true,
          pendingTotal,
          approvedTotal,
          ...(resBody.accountsApprovalRequired !== undefined ? { accountsApprovalRequired: resBody.accountsApprovalRequired } : {}),
          ...(stage === 'PENDING_APPROVAL' ? {
            pendingPage: page,
            pendingHasMore: hasMore,
            ...(!append ? { pendingFilteredTotal: isFiltered ? filteredTotalVal : null } : {}),
          } : {}),
          ...(stage === 'APPROVED' ? {
            approvedPage: page,
            approvedHasMore: hasMore,
            ...(!append ? { approvedFilteredTotal: isFiltered ? filteredTotalVal : null } : {}),
          } : {}),
          ...(stage === 'ALL' ? {
            allPage: page,
            allHasMore: hasMore,
            ...(!append ? { allFilteredTotal: isFiltered ? filteredTotalVal : null } : {}),
          } : {}),
        };
      });

      if (typeof resBody.historyCount === 'number' && !append && !isFiltered) {
        setHistoryMeta((prev) => ({
          ...prev,
          countLoaded: true,
          unfilteredTotal: resBody.historyCount,
          ...(!prev.loaded ? { total: resBody.historyCount } : {}),
        }));
      }
    } catch (_) {
      if (!append) setExpenseClaims([]);
    }
  };

  const fetchRmPendingClaimsData = async (reqConfig, { page = 1, offset = undefined, append = false, filters = {} } = {}) => {
    if (!canViewRmPendingTab) return;
    const isFiltered = Object.keys(filters || {}).length > 0;
    try {
      const res = await api.get('/expense/approvals/reporting-manager-pending', {
        ...reqConfig,
        params: {
          ...(reqConfig?.params || {}),
          ...(filters || {}),
          page,
          limit: PAGE_SIZE,
          ...(offset !== undefined ? { offset } : {}),
          ...(append ? { skipCounts: 'true' } : {}),
        },
      });
      const resBody = res.data || {};
      const data = resBody.data || resBody || [];
      const list = Array.isArray(data) ? [...data] : [];
      list.sort((a, b) => new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0));

      setRmPendingClaims((prev) => {
        if (!append) return list;
        const merged = mergeUniqueById(prev, list);
        merged.sort((a, b) => new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0));
        return merged;
      });
      setRmMeta((prev) => ({
        loaded: true,
        page,
        total: !isFiltered && typeof resBody.total === 'number'
          ? resBody.total
          : (!isFiltered && typeof resBody.count === 'number' ? resBody.count : ((append || isFiltered || prev.loaded) ? prev.total : list.length)),
        filteredTotal: append
          ? prev.filteredTotal
          : (isFiltered
            ? (typeof resBody.filteredTotal === 'number' ? resBody.filteredTotal : (typeof resBody.total === 'number' ? resBody.total : list.length))
            : null),
        hasMore: Boolean(resBody.hasMore),
      }));
    } catch (_) {
      if (!append) setRmPendingClaims([]);
    }
  };

  const fetchExpenseHistoryData = async (
    reqConfig,
    { page = 1, offset = undefined, append = false, filters = {} } = {}
  ) => {
    if (!canViewExpenseHistoryTab) return;
    const f = filters || {};
    const isFiltered = Object.keys(f).length > 0;
    try {
      const upperStatus = String(f.statusFilter || 'ALL').toUpperCase();
      const queryParams = {
        ...(reqConfig?.params || {}),
        ...(f.search ? { search: f.search } : {}),
        ...(f.employee ? { employee: f.employee } : {}),
        ...(f.city ? { city: f.city } : {}),
        ...(f.expenseType ? { expenseType: f.expenseType } : {}),
        ...(f.visitType ? { visitType: f.visitType } : {}),
        ...(f.dateFrom ? { dateFrom: f.dateFrom } : {}),
        ...(f.dateTo ? { dateTo: f.dateTo } : {}),
        page,
        limit: PAGE_SIZE,
        historyOnly: 'true',
        lite: 'true',
        status: upperStatus === 'PAID' || upperStatus === 'REJECTED' ? upperStatus : 'HISTORY',
        ...(offset !== undefined ? { offset } : {}),
        ...(append ? { skipCounts: 'true' } : {}),
      };

      const res = await api.get('/expense/claims', {
        ...reqConfig,
        params: queryParams,
      });
      const resBody = res.data || {};
      const data = resBody.data || resBody || [];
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
      historyList.sort((a, b) => new Date(b.submittedAt || b.createdAt || b.claimDate || 0) - new Date(a.submittedAt || a.createdAt || a.claimDate || 0));

      setExpenseHistory((prev) => {
        if (!append) return historyList;
        const merged = mergeUniqueById(prev, historyList);
        merged.sort((a, b) => new Date(b.submittedAt || b.createdAt || b.claimDate || 0) - new Date(a.submittedAt || a.createdAt || a.claimDate || 0));
        return merged;
      });
      setHistoryMeta((prev) => {
        const nextTotal = typeof resBody.total === 'number'
          ? resBody.total
          : (append ? prev.total : historyList.length);
        const hasMore = typeof resBody.hasMore === 'boolean' ? resBody.hasMore : (page * PAGE_SIZE < nextTotal);
        return {
          loaded: true,
          countLoaded: true,
          page,
          total: nextTotal,
          unfilteredTotal: (!isFiltered && typeof resBody.total === 'number') ? resBody.total : prev.unfilteredTotal,
          hasMore,
        };
      });
    } catch (err) {
      console.error('Failed to fetch expense history:', err);
      if (!append) {
        setExpenseHistory([]);
        setHistoryMeta((prev) => ({ ...prev, loaded: true, page: 1, total: 0, hasMore: false }));
      }
    }
  };

  const fetchStoreData = async (reqConfig, page = 1, customLimit = null) => {
    if (!canViewStoreTab) return;
    const fetchLimit = customLimit || Math.max(PAGE_SIZE, page * PAGE_SIZE);
    const makeCfg = (extra = {}) => ({
      ...reqConfig,
      params: { ...(reqConfig?.params || {}), page: 1, limit: fetchLimit, ...extra },
    });

    const [txRes, trRes, retRes, spRes, exRes, mgRes, clRes] = await Promise.all([
      api.get('/material/transactions', makeCfg({ status: 'pending' })).catch(() => null),
      api.get('/barcodes/list/transfers', makeCfg({ statusScope: 'pending' })).catch(() => null),
      api.get('/barcodes/list/returns', makeCfg({ statusScope: 'pending' })).catch(() => null),
      api.get('/barcodes/list/splits', makeCfg({ statusScope: 'pending' })).catch(() => null),
      api.get('/barcodes/list/exchange-requests', makeCfg({ statusScope: 'pending' })).catch(() => null),
      api.get('/barcodes/list/merge-requests', makeCfg({ statusScope: 'pending' })).catch(() => null),
      api.get('/barcodes/list/close-requests', makeCfg({ statusScope: 'store_pending' })).catch(() => null),
    ]);

    const txData = Array.isArray(txRes?.data?.transactions || txRes?.data?.data) ? (txRes.data.transactions || txRes.data.data) : [];
    const trData = Array.isArray(trRes?.data?.transfers || trRes?.data?.data) ? (trRes.data.transfers || trRes.data.data) : [];
    const retData = Array.isArray(retRes?.data?.data || retRes?.data?.returns) ? (retRes.data.data || retRes.data.returns) : [];
    const spData = Array.isArray(spRes?.data?.data || spRes?.data?.requests) ? (spRes.data.data || spRes.data.requests) : [];
    const exData = Array.isArray(exRes?.data?.data || exRes?.data?.requests) ? (exRes.data.data || exRes.data.requests) : [];
    const mgData = Array.isArray(mgRes?.data?.data || mgRes?.data?.requests) ? (mgRes.data.data || mgRes.data.requests) : [];
    const clData = Array.isArray(clRes?.data?.requests || clRes?.data?.data) ? (clRes.data.requests || clRes.data.data) : [];

    setMaterials(txData);
    setTransfers(trData);
    setReturns(retData);
    setSplits(spData);
    setExchanges(exData);
    setMerges(mgData);
    setStoreCloseRequests(clData);

    const totals = [
      { total: txRes?.data?.pagination?.total ?? txData.length, len: txData.length },
      { total: trRes?.data?.total ?? trData.length, len: trData.length },
      { total: retRes?.data?.total ?? retData.length, len: retData.length },
      { total: spRes?.data?.total ?? spData.length, len: spData.length },
      { total: exRes?.data?.total ?? exData.length, len: exData.length },
      { total: mgRes?.data?.total ?? mgData.length, len: mgData.length },
      { total: clRes?.data?.total ?? clData.length, len: clData.length },
    ];
    const totalSum = totals.reduce((acc, x) => acc + (Number(x.total) || 0), 0);
    const hasServerMore = totals.some((x) => (Number(x.total) || 0) > x.len);
    setStoreMeta({ loaded: true, page, loadedLimit: fetchLimit, total: totalSum, hasServerMore });
  };

  const fetchStoreHistoryData = async (reqConfig, page = 1, customLimit = null) => {
    if (!canViewStoreHistoryTab) return;
    const fetchLimit = customLimit || Math.max(PAGE_SIZE, page * PAGE_SIZE);
    const makeCfg = (extra = {}) => ({
      ...reqConfig,
      params: { ...(reqConfig?.params || {}), page: 1, limit: fetchLimit, ...extra },
    });

    const [txRes, trRes, retRes, spRes, exRes, mgRes, clRes] = await Promise.all([
      api.get('/material/transactions', makeCfg({ status: 'history' })).catch(() => null),
      api.get('/barcodes/list/transfers', makeCfg({ statusScope: 'history' })).catch(() => null),
      api.get('/barcodes/list/returns', makeCfg({ statusScope: 'history' })).catch(() => null),
      api.get('/barcodes/list/splits', makeCfg({ statusScope: 'history' })).catch(() => null),
      api.get('/barcodes/list/exchange-requests', makeCfg({ statusScope: 'history' })).catch(() => null),
      api.get('/barcodes/list/merge-requests', makeCfg({ statusScope: 'history' })).catch(() => null),
      api.get('/barcodes/list/close-requests', makeCfg({ statusScope: 'store_history' })).catch(() => null),
    ]);

    const txData = Array.isArray(txRes?.data?.transactions || txRes?.data?.data) ? (txRes.data.transactions || txRes.data.data) : [];
    const trData = Array.isArray(trRes?.data?.transfers || trRes?.data?.data) ? (trRes.data.transfers || trRes.data.data) : [];
    const retData = Array.isArray(retRes?.data?.data || retRes?.data?.returns) ? (retRes.data.data || retRes.data.returns) : [];
    const spData = Array.isArray(spRes?.data?.data || spRes?.data?.requests) ? (spRes.data.data || spRes.data.requests) : [];
    const exData = Array.isArray(exRes?.data?.data || exRes?.data?.requests) ? (exRes.data.data || exRes.data.requests) : [];
    const mgData = Array.isArray(mgRes?.data?.data || mgRes?.data?.requests) ? (mgRes.data.data || mgRes.data.requests) : [];
    const clData = Array.isArray(clRes?.data?.requests || clRes?.data?.data) ? (clRes.data.requests || clRes.data.data) : [];

    setStoreHistoryMaterials(txData);
    setStoreHistoryTransfers(trData);
    setStoreHistoryReturns(retData);
    setStoreHistorySplits(spData);
    setStoreHistoryExchanges(exData);
    setStoreHistoryMerges(mgData);
    setStoreHistoryCloseRequests(clData);

    const totals = [
      { total: txRes?.data?.pagination?.total ?? txData.length, len: txData.length },
      { total: trRes?.data?.total ?? trData.length, len: trData.length },
      { total: retRes?.data?.total ?? retData.length, len: retData.length },
      { total: spRes?.data?.total ?? spData.length, len: spData.length },
      { total: exRes?.data?.total ?? exData.length, len: exData.length },
      { total: mgRes?.data?.total ?? mgData.length, len: mgData.length },
      { total: clRes?.data?.total ?? clData.length, len: clData.length },
    ];
    const totalSum = totals.reduce((acc, x) => acc + (Number(x.total) || 0), 0);
    const hasServerMore = totals.some((x) => (Number(x.total) || 0) > x.len);
    setStoreHistoryMeta({ loaded: true, page, loadedLimit: fetchLimit, total: totalSum, hasServerMore });
  };

  const fetchAccountMaterialsData = async (reqConfig, { mode = 'pending', page = 1, filters = {} } = {}) => {
    if (!canViewAccountMaterialsTab && !canViewAccountMaterialHistoryTab) return;
    const isHistoryMode = mode === 'history';
    const f = filters || {};
    const isFiltered = Boolean(f.search || f.dateFrom || f.dateTo || (f.statusFilter && f.statusFilter !== 'ALL'));
    try {
      const res = await api.get('/barcodes/list/close-requests', {
        ...reqConfig,
        params: {
          ...(reqConfig?.params || {}),
          statusScope: isHistoryMode ? 'accounts_history' : 'accounts_pending',
          page,
          limit: PAGE_SIZE,
          ...(f.search ? { search: f.search } : {}),
          ...(f.dateFrom ? { dateFrom: f.dateFrom } : {}),
          ...(f.dateTo ? { dateTo: f.dateTo } : {}),
          ...(f.statusFilter && f.statusFilter !== 'ALL' ? { statusFilter: f.statusFilter } : {}),
        },
      }).catch(() => api.get('/barcodes/close-requests/pending', reqConfig));
      const body = res?.data || {};
      const list = Array.isArray(body.requests || body.data) ? (body.requests || body.data) : [];
      const total = typeof body.total === 'number' ? body.total : list.length;
      const totalPages = Math.max(1, body.totalPages || Math.ceil(total / PAGE_SIZE));

      if (isHistoryMode) {
        setAccountMaterialHistory(list);
        setAccMatHistoryMeta((prev) => ({
          loaded: true,
          page,
          total,
          totalPages,
          unfilteredTotal: typeof body.accountsHistoryCount === 'number'
            ? body.accountsHistoryCount
            : (!isFiltered ? total : prev.unfilteredTotal),
        }));
        if (typeof body.accountsPendingCount === 'number') {
          setAccMatMeta((prev) => ({
            ...prev,
            unfilteredTotal: body.accountsPendingCount,
            ...(!prev.loaded ? { total: body.accountsPendingCount, totalPages: Math.max(1, Math.ceil(body.accountsPendingCount / PAGE_SIZE)) } : {}),
          }));
        }
      } else {
        setCloseRequests(list);
        setAccMatMeta((prev) => ({
          loaded: true,
          page,
          total,
          totalPages,
          unfilteredTotal: typeof body.accountsPendingCount === 'number'
            ? body.accountsPendingCount
            : (!isFiltered ? total : prev.unfilteredTotal),
        }));
        if (typeof body.accountsHistoryCount === 'number') {
          setAccMatHistoryMeta((prev) => ({
            ...prev,
            unfilteredTotal: body.accountsHistoryCount,
            ...(!prev.loaded ? { total: body.accountsHistoryCount, totalPages: Math.max(1, Math.ceil(body.accountsHistoryCount / PAGE_SIZE)) } : {}),
          }));
        }
      }
    } catch (_) {
      if (isHistoryMode) {
        setAccountMaterialHistory([]);
        setAccMatHistoryMeta((prev) => ({ ...prev, loaded: true, page: 1, total: 0, totalPages: 1 }));
      } else {
        setCloseRequests([]);
        setAccMatMeta((prev) => ({ ...prev, loaded: true, page: 1, total: 0, totalPages: 1 }));
      }
    }
  };

  const fetchPendingData = useCallback(async (targetCompId = selectedCompanyId, tabToFetch = activeTab, force = false, filters = activeServerFilters, targetPage = 1) => {
    const tabKey = `${targetCompId}_${tabToFetch}`;
    const fKey = JSON.stringify(filters || {});
    if (!force && loadedTabsRef.current.has(tabKey) && lastTabFilterKeyRef.current[tabKey] === fKey) {
      return;
    }
    if (!force && inFlightTabsRef.current.has(`${tabKey}|${fKey}`)) {
      return;
    }

    const flightKey = `${tabKey}|${fKey}`;
    inFlightTabsRef.current.add(flightKey);
    try {
      setLoading(true);
      const reqConfig = getReqConfig(targetCompId);
      const isFiltered = Object.keys(filters || {}).length > 0;

      if (tabToFetch === 'all') {
        const allPromises = [];
        if (canViewExpenseTab) {
          allPromises.push(
            fetchExpenseClaimsData(reqConfig, {
              stage: 'ALL',
              page: 1,
              append: false,
              includeVisits: true,
              targetCompId,
              forceVisits: force && !isFiltered,
              filters,
            })
          );
        }
        if (canViewRmPendingTab && (force && !isFiltered || !loadedTabsRef.current.has(`${targetCompId}_rm_pending_claims`))) {
          allPromises.push(
            fetchRmPendingClaimsData(reqConfig, { page: 1, append: false, filters: {} }).then(() => {
              loadedTabsRef.current.add(`${targetCompId}_rm_pending_claims`);
              lastTabFilterKeyRef.current[`${targetCompId}_rm_pending_claims`] = '{}';
            })
          );
        }
        if (canViewStoreTab && (force && !isFiltered || !loadedTabsRef.current.has(`${targetCompId}_store`))) {
          allPromises.push(
            fetchStoreData(reqConfig, 1).then(() => {
              loadedTabsRef.current.add(`${targetCompId}_store`);
            })
          );
        }
        if (canViewAccountMaterialsTab && (force && !isFiltered || !loadedTabsRef.current.has(`${targetCompId}_account_materials`))) {
          allPromises.push(
            fetchAccountMaterialsData(reqConfig, { mode: 'pending', page: 1, filters: {} }).then(() => {
              loadedTabsRef.current.add(`${targetCompId}_account_materials`);
            })
          );
        }
        await Promise.all(allPromises);
      } else if (tabToFetch === 'expense_claims' || tabToFetch === 'account_claims') {
        const promises = [
          fetchExpenseClaimsData(reqConfig, {
            stage: 'PENDING_APPROVAL',
            page: 1,
            append: false,
            includeVisits: true,
            targetCompId,
            forceVisits: force && !isFiltered,
            filters,
          }),
        ];
        // For Account Admin, load close requests once so Sidebar pending count stays 100% accurate
        if (isAccountAdmin && ((force && !isFiltered) || !loadedTabsRef.current.has(`${targetCompId}_account_materials`))) {
          promises.push(
            fetchAccountMaterialsData(reqConfig, { mode: 'pending', page: 1, filters: {} }).then(() => {
              loadedTabsRef.current.add(`${targetCompId}_account_materials`);
            })
          );
        }
        await Promise.all(promises);
      } else if (tabToFetch === 'approved_claims') {
        await fetchExpenseClaimsData(reqConfig, {
          stage: 'APPROVED',
          page: 1,
          append: false,
          includeVisits: false,
          targetCompId,
          filters,
        });
      } else if (tabToFetch === 'rm_pending_claims') {
        await fetchRmPendingClaimsData(reqConfig, { page: 1, append: false, filters });
      } else if (tabToFetch === 'store') {
        const customLimit = isFiltered ? 200 : null;
        await fetchStoreData(reqConfig, targetPage, customLimit);
      } else if (tabToFetch === 'store_history') {
        const customLimit = isFiltered ? 200 : null;
        await fetchStoreHistoryData(reqConfig, targetPage, customLimit);
      } else if (tabToFetch === 'account_materials') {
        await fetchAccountMaterialsData(reqConfig, { mode: 'pending', page: targetPage, filters });
      } else if (tabToFetch === 'account_materials_history') {
        await fetchAccountMaterialsData(reqConfig, { mode: 'history', page: targetPage, filters });
      } else if (tabToFetch === 'expense_history') {
        await fetchExpenseHistoryData(reqConfig, {
          page: targetPage,
          append: false,
          filters,
        });
      }

      loadedTabsRef.current.add(tabKey);
      lastTabFilterKeyRef.current[tabKey] = fKey;
      setVisibleLimits((prev) => ({ ...prev, [tabToFetch]: PAGE_SIZE }));
      if (['store', 'store_history', 'account_materials', 'account_materials_history', 'expense_history'].includes(tabToFetch)) {
        setTabPages((prev) => ({ ...prev, [tabToFetch]: targetPage }));
      }
    } catch (err) {
      toast.error('Failed to load pending approvals');
    } finally {
      inFlightTabsRef.current.delete(flightKey);
      setLoading(false);
    }
  }, [selectedCompanyId, activeTab, isSuperAdmin, isCompanyAdmin, isHRAdmin, isAccountAdmin, canViewStoreTab, canViewStoreHistoryTab, canViewAccountMaterialsTab, canViewAccountMaterialHistoryTab, canViewExpenseTab, canViewRmPendingTab, canViewExpenseHistoryTab, activeServerFilters]);

  useEffect(() => {
    if (isSuperAdmin) {
      fetchCompanies();
    }
    loadedTabsRef.current.clear();
    lastTabFilterKeyRef.current = {};
    setExpenseClaims([]);
    setRmPendingClaims([]);
    setExpenseHistory([]);
    setStoreCloseRequests([]);
    setAccountMaterialHistory([]);
    setStoreHistoryMaterials([]);
    setStoreHistoryTransfers([]);
    setStoreHistoryReturns([]);
    setStoreHistorySplits([]);
    setStoreHistoryExchanges([]);
    setStoreHistoryMerges([]);
    setStoreHistoryCloseRequests([]);
    setExpenseMeta({
      loaded: false,
      pendingPage: 0,
      pendingHasMore: false,
      pendingTotal: 0,
      pendingFilteredTotal: null,
      approvedPage: 0,
      approvedHasMore: false,
      approvedTotal: 0,
      approvedFilteredTotal: null,
      allPage: 0,
      allHasMore: false,
      allFilteredTotal: null,
      accountsApprovalRequired: undefined,
    });
    setRmMeta({ loaded: false, page: 0, hasMore: false, total: 0, filteredTotal: null });
    setHistoryMeta({ loaded: false, countLoaded: false, page: 0, hasMore: false, total: 0, unfilteredTotal: null });
    setStoreMeta({ loaded: false, page: 1, loadedLimit: PAGE_SIZE, total: 0, hasServerMore: false });
    setStoreHistoryMeta({ loaded: false, page: 1, loadedLimit: PAGE_SIZE, total: 0, hasServerMore: false });
    setAccMatMeta({ loaded: false, page: 1, total: 0, totalPages: 1, unfilteredTotal: null });
    setAccMatHistoryMeta({ loaded: false, page: 1, total: 0, totalPages: 1, unfilteredTotal: null });
    setTabPages({
      store: 1,
      store_history: 1,
      account_materials: 1,
      account_materials_history: 1,
      expense_history: 1,
    });
    setVisibleLimits({
      all: PAGE_SIZE,
      expense_claims: PAGE_SIZE,
      approved_claims: PAGE_SIZE,
      rm_pending_claims: PAGE_SIZE,
      store: PAGE_SIZE,
      store_history: PAGE_SIZE,
      account_materials: PAGE_SIZE,
      account_materials_history: PAGE_SIZE,
      expense_history: PAGE_SIZE,
    });
  }, [selectedCompanyId]);

  // Unified loader for initial mount, tab switch, and server-side filters (always 15 matching items per page)
  useEffect(() => {
    const tabKey = `${selectedCompanyId}_${activeTab}`;
    if (loadedTabsRef.current.has(tabKey) && lastTabFilterKeyRef.current[tabKey] === serverFilterKey) {
      return;
    }
    fetchPendingData(selectedCompanyId, activeTab, true, activeServerFilters, 1);
  }, [selectedCompanyId, activeTab, serverFilterKey]);

  useEffect(() => {
    setSelectedApprovedIds([]);
  }, [activeTab, selectedCompanyId]);

  // Broadcast total pending approvals count using REAL server totals (never truncated to 15!)
  // and only once all pending categories for the user's role have been fetched so Sidebar never loses counts.
  useEffect(() => {
    const needsExpense = canViewExpenseTab;
    const needsStore = canViewStoreTab;
    const needsAccountMat = canViewAccountMaterialsTab;

    const expenseReady = !needsExpense || (expenseMeta.loaded && loadedTabsRef.current.has(`${selectedCompanyId}_visits`));
    const storeReady = !needsStore || loadedTabsRef.current.has(`${selectedCompanyId}_store`);
    const accountMatReady = !needsAccountMat || loadedTabsRef.current.has(`${selectedCompanyId}_account_materials`);

    if (!expenseReady || !storeReady || !accountMatReady) return;

    const expenseServerTotal = canViewExpenseTab
      ? (expenseMeta.pendingTotal + expenseMeta.approvedTotal)
      : 0;
    const rmServerTotal = canViewRmPendingTab && rmMeta.loaded ? rmMeta.total : 0;
    const storeTotalVal = storeMeta.hasServerMore ? Math.max(storeMeta.total, allStoreItems?.length || 0) : (allStoreItems?.length || 0);
    const accMatTotalVal = accMatMeta.unfilteredTotal !== null
      ? accMatMeta.unfilteredTotal
      : (accMatMeta.loaded ? accMatMeta.total : (allAccountMaterialItems?.length || 0));
    const totalPendingCount =
      expenseServerTotal +
      rmServerTotal +
      storeTotalVal +
      (accountsData?.length || 0) +
      accMatTotalVal;

    window.dispatchEvent(
      new CustomEvent('pendingApprovalsCountUpdated', {
        detail: { count: totalPendingCount },
      })
    );
  }, [
    materials,
    transfers,
    returns,
    splits,
    exchanges,
    merges,
    accountsData,
    closeRequests,
    storeCloseRequests,
    storeMeta.total,
    storeMeta.hasServerMore,
    accMatMeta.loaded,
    accMatMeta.total,
    accMatMeta.unfilteredTotal,
    expenseMeta.loaded,
    expenseMeta.pendingTotal,
    expenseMeta.approvedTotal,
    rmMeta.loaded,
    rmMeta.total,
    selectedCompanyId,
    canViewExpenseTab,
    canViewRmPendingTab,
    canViewStoreTab,
    canViewAccountMaterialsTab,
    isAccountAdmin,
  ]);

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
          const isAccClose = selectedItem.type === 'close_request_accounts';
          const primaryInvoiceUrl = invoiceFiles[0]?.url || '';
          const payload = {
            action: actionType === 'approve' ? 'approve' : 'reject',
            rejectionReason: adminNote || (actionType === 'reject' ? (isAccClose ? 'Rejected by Accounts' : 'Rejected by Store / Admin') : undefined),
            remarks: adminNote || (actionType === 'approve' ? (isAccClose ? 'Approved by Accounts Admin' : 'Approved by Store / Admin') : undefined),
            storeRemark: !isAccClose ? (adminNote || undefined) : undefined,
            ...(isAccClose && actionType === 'approve' ? {
              invoiceNumber: invoiceNumber.trim() || undefined,
              documentNumber: invoiceNumber.trim() || undefined,
              invoiceUrl: primaryInvoiceUrl || undefined,
              url: primaryInvoiceUrl || undefined,
              invoiceFiles: invoiceFiles.length > 0 ? invoiceFiles : undefined,
            } : {}),
          };
          const resp = await api.post(`/barcodes/close-requests/${selectedItem._id}/respond`, payload)
            .catch(() => api.post(`/material/barcodes/close-requests/${selectedItem._id}/respond`, payload));
          toast.success(
            isAccClose
              ? (actionType === 'approve' ? 'Material conversion approved and forwarded to Store!' : 'Material conversion request rejected.')
              : `Store material closure request ${actionType === 'approve' ? 'accepted' : 'rejected'}!`
          );
          const nextCloseStatus = actionType === 'approve'
            ? (isAccClose ? 'pending_store_acceptance' : 'approved')
            : 'rejected';
          const returnedDoc = resp?.data?.data || {};
          setCloseRequests(prev => prev.filter(c => c._id !== selectedItem._id));
          setStoreCloseRequests(prev => prev.filter(c => c._id !== selectedItem._id));
          if (isAccClose) {
            setAccMatMeta((prev) => ({
              ...prev,
              total: Math.max(0, prev.total - 1),
              unfilteredTotal: prev.unfilteredTotal !== null ? Math.max(0, prev.unfilteredTotal - 1) : prev.unfilteredTotal,
            }));
          } else {
            setStoreMeta((prev) => ({ ...prev, total: Math.max(0, prev.total - 1) }));
          }
          loadedTabsRef.current.delete(`${selectedCompanyId}_store_history`);
          loadedTabsRef.current.delete(`${selectedCompanyId}_account_materials_history`);
          loadedTabsRef.current.delete(`${selectedCompanyId}_store`);
          loadedTabsRef.current.delete(`${selectedCompanyId}_account_materials`);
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
          loadedTabsRef.current.delete(`${selectedCompanyId}_store_history`);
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
              const acceptRes = await api.put(`/barcodes/return/${selectedItem._id}/accept`, {
                condition: returnCondition || 'good',
                remarks: adminNote || 'Approved and accepted at store by Store Admin'
              }).catch(() => api.put(`/material/barcodes/return/${selectedItem._id}/accept`, {
                condition: returnCondition || 'good',
                remarks: adminNote || 'Approved and accepted at store by Store Admin'
              }));
              const retTaskId = acceptRes?.data?.storeTaskId || acceptRes?.data?.data?.storeTaskId || null;
              if (retTaskId) {
                const itmCopy = selectedItem;
                setReturns(prev => prev.map(r => r._id === selectedItem._id ? { ...r, status: 'ready_for_return_checklist', storeTaskId: retTaskId } : r));
                toast.success('Return accepted for inspection! Opening Final Checklist...');
                resetActionModal();
                openFinalChecklistModal(itmCopy, 'RETURN', retTaskId);
                return;
              }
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
          loadedTabsRef.current.delete(`${selectedCompanyId}_store_history`);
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
            loadedTabsRef.current.delete(`${selectedCompanyId}_store_history`);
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
            const isSplitOffline = Boolean(res.data?.pendingSync || String(voucherNum).trim().toUpperCase() === 'PENDING-SYNC');
            if (isSplitOffline) {
              toast('Phase 1 Accepted Offline — Tally voucher queued as Pending Sync. Sync Tally first to unlock Phase 2 barcode scan.', { icon: '⚠️', duration: 5000 });
            } else {
              toast.success(`Phase 1 Complete: Autofill Stock Journal (${voucherNum}) created in Tally! Opening Phase 2...`);
            }

            // Update local splits list
            setSplits(prev => prev.map(s => (s._id === selectedItem._id ? {
              ...s,
              status: 'store_accepted',
              tallyVoucherNumber: voucherNum,
              tallyOperationState: isSplitOffline ? 'pending_sync' : 'posted',
              storeRemark: adminNote || s.storeRemark
            } : s)));

            // Immediately switch modal to Phase 2 confirmation box
            setSelectedItem(prev => ({
              ...prev,
              raw: {
                ...prev.raw,
                status: 'store_accepted',
                tallyVoucherNumber: voucherNum,
                tallyOperationState: isSplitOffline ? 'pending_sync' : 'posted',
                storeRemark: adminNote || prev.raw?.storeRemark
              },
              details: isSplitOffline
                ? 'Phase 2 Locked: Sync Tally Voucher First (Pending Sync)'
                : `Phase 2: Barcode Scan Required • Tally Voucher: ${voucherNum}`
            }));
            setSplitPhase(2);
            setNewSplitBarcode('');
            setAdminNote('');
            setProcessing(false);
            return; // Keep modal open for Phase 2!
          } else {
            // Phase 2: Barcode Scan (single or multi-child) + Split Remarks
            const splitKids = getSplitChildren(selectedItem.raw);
            const scannedList = splitKids.map((c, idx) => String(splitChildBarcodes[idx] ?? (idx === 0 ? newSplitBarcode : '')).trim());
            const missingIdx = scannedList.findIndex((bc) => !bc);
            if (missingIdx !== -1) {
              toast.error(`Barcode is required for child #${missingIdx + 1} (${splitKids[missingIdx]?.materialName || 'Item'}).`);
              setProcessing(false);
              return;
            }

            const payload = {
              requestId: selectedItem._id,
              action: 'approve',
              phase: 2,
              newBarcode: scannedList[0],
              childBarcodes: scannedList,
              childItems: splitKids.map((c, idx) => ({ ...c, barcode: scannedList[idx] })),
              storeRemark: adminNote || 'Split approved and barcode scanned by Store',
              reason: adminNote || 'Split approved and barcode scanned by Store'
            };
            await api.post('/barcodes/approve-split', payload)
              .catch(() => api.post('/material/barcodes/approve-split', payload));
            toast.success(`Split completed successfully! Barcode(s) ${scannedList.join(', ')} activated.`);
            setSplits(prev => prev.filter(s => s._id !== selectedItem._id));
            loadedTabsRef.current.delete(`${selectedCompanyId}_store_history`);
            resetActionModal();
            return;
          }
        } else if (selectedItem.type === 'exchange') {
          // 2-Phase Warranty Exchange: Phase 1 (Accept & Tally) -> Phase 2 (Scan Replacement Barcode)
          const rawEx = selectedItem.raw || {};
          const needsPhase1 = actionType === 'approve' && rawEx.status === 'pending' && rawEx.newBarcodeMode !== 'existing';
          if (needsPhase1) {
            const p1Res = await api.post(`/barcodes/exchange-requests/${selectedItem._id}/accept`, {
              storeRemark: adminNote || 'Accepted by Store Admin',
            }).catch(() => api.post(`/material/barcodes/exchange-requests/${selectedItem._id}/accept`, {
              storeRemark: adminNote || 'Accepted by Store Admin',
            }));
            const generatedBc =
              p1Res?.data?.tallyNewBarcode ||
              p1Res?.data?.exchangeReq?.newBarcode ||
              p1Res?.data?.exchangeReq?.tallyGeneratedBarcode ||
              p1Res?.data?.tallyGeneratedBarcode ||
              p1Res?.data?.data?.tallyGeneratedBarcode || '';
            const exVNum = p1Res?.data?.tallyVoucherNumber || p1Res?.data?.exchangeReq?.tallyVoucherNumber || '';
            const isExOffline = Boolean(p1Res?.data?.pendingSync || String(exVNum).trim().toUpperCase() === 'PENDING-SYNC');
            setExchanges(prev => prev.map(e => e._id === selectedItem._id ? { ...e, status: 'store_accepted', tallyVoucherNumber: exVNum, tallyOperationState: isExOffline ? 'pending_sync' : 'posted', tallyGeneratedBarcode: generatedBc } : e));
            setSelectedItem(prev => prev ? { ...prev, raw: { ...prev.raw, status: 'store_accepted', tallyVoucherNumber: exVNum, tallyOperationState: isExOffline ? 'pending_sync' : 'posted', tallyGeneratedBarcode: generatedBc } } : prev);
            if (generatedBc) setNewSplitBarcode(generatedBc);
            if (isExOffline) {
              toast('Phase 1 Accepted Offline — Tally voucher queued as Pending Sync. Sync Tally first to unlock Phase 2 barcode scan.', { icon: '⚠️', duration: 5000 });
            } else {
              toast.success('Phase 1 complete (Tally Stock Journal posted). Now scan/confirm the replacement numeric barcode to complete Phase 2.');
            }
            return;
          }
          const finalNewBc = (newSplitBarcode || rawEx.newBarcode || rawEx.tallyGeneratedBarcode || '').trim();
          if (actionType === 'approve' && !finalNewBc) {
            toast.error('Please enter or scan the replacement numeric barcode.');
            return;
          }
          const payload = {
            action: actionType === 'approve' ? 'accept' : 'reject',
            newBarcode: actionType === 'approve' ? finalNewBc : undefined,
            storeRemark: adminNote || (actionType === 'approve' ? 'Approved by Admin' : 'Rejected by Admin'),
            reason: adminNote || (actionType === 'approve' ? 'Approved by Admin' : 'Rejected by Admin')
          };
          await api.post(`/barcodes/exchange-requests/${selectedItem._id}/respond`, payload)
            .catch(() => api.post(`/material/barcodes/exchange-requests/${selectedItem._id}/respond`, payload));
          toast.success(`Warranty exchange request ${actionType === 'approve' ? 'completed' : 'rejected'} successfully!`);
          setExchanges(prev => prev.filter(e => e._id !== selectedItem._id));
          loadedTabsRef.current.delete(`${selectedCompanyId}_store_history`);
        } else if (selectedItem.type === 'merge') {
          // 2-Phase Merge: when parentBarcodeMode === 'new' & pending, Phase 1 posts Tally & transitions to Phase 2
          const rawMerge = selectedItem.raw || {};
          const needsMergePhase1 = actionType === 'approve' && rawMerge.status === 'pending' && rawMerge.parentBarcodeMode === 'new';
          if (needsMergePhase1) {
            const p1Res = await api.post(`/barcodes/merge-requests/${selectedItem._id}/accept`, {
              storeRemark: adminNote || 'Merge Phase 1 accepted by Store',
            }).catch(() => api.post('/barcodes/accept-merge', {
              requestId: selectedItem._id,
              storeRemark: adminNote || 'Merge Phase 1 accepted by Store',
            }));
            const generatedBc = p1Res?.data?.tallyNewBarcode || p1Res?.data?.mergeReq?.tallyGeneratedBarcode || '';
            const vNum = p1Res?.data?.tallyVoucherNumber || p1Res?.data?.mergeReq?.tallyVoucherNumber || '';
            const isMergeOffline = Boolean(p1Res?.data?.pendingSync || String(vNum).trim().toUpperCase() === 'PENDING-SYNC');
            setMerges(prev => prev.map(m => m._id === selectedItem._id ? { ...m, status: 'store_accepted', tallyGeneratedBarcode: generatedBc, tallyVoucherNumber: vNum, tallyOperationState: isMergeOffline ? 'pending_sync' : 'posted' } : m));
            setSelectedItem(prev => prev ? { ...prev, raw: { ...prev.raw, status: 'store_accepted', tallyGeneratedBarcode: generatedBc, tallyVoucherNumber: vNum, tallyOperationState: isMergeOffline ? 'pending_sync' : 'posted' } } : prev);
            if (generatedBc) setNewSplitBarcode(generatedBc);
            if (isMergeOffline) {
              toast('Phase 1 Accepted Offline — Tally voucher queued as Pending Sync. Sync Tally first to unlock Phase 2 barcode scan.', { icon: '⚠️', duration: 5000 });
            } else {
              toast.success('Phase 1 complete (Tally posted). Now scan/enter the new master barcode to complete Phase 2.');
            }
            return;
          }
          const isPhase2Merge = rawMerge.status === 'store_accepted';
          const finalMergeBc = (newSplitBarcode || rawMerge.tallyGeneratedBarcode || '').trim();
          if (isPhase2Merge && actionType === 'approve' && !finalMergeBc) {
            toast.error('Please scan or enter the numeric master barcode to complete Phase 2.');
            return;
          }
          const payload = {
            requestId: selectedItem._id,
            action: actionType === 'approve' ? 'approve' : 'reject',
            ...(isPhase2Merge && actionType === 'approve'
              ? { phase: 2, newBarcode: finalMergeBc }
              : {}),
            storeRemark: adminNote || (actionType === 'approve' ? 'Approved by Admin' : 'Rejected by Admin'),
            reason: adminNote || (actionType === 'approve' ? 'Approved by Admin' : 'Rejected by Admin')
          };
          await api.post('/barcodes/approve-merge', payload)
            .catch(() => api.post('/material/barcodes/approve-merge', payload));
          toast.success(`Merge request ${actionType === 'approve' ? 'approved' : 'rejected'} successfully!`);
          setMerges(prev => prev.filter(m => m._id !== selectedItem._id));
          loadedTabsRef.current.delete(`${selectedCompanyId}_store_history`);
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
          loadedTabsRef.current.delete(`${selectedCompanyId}_store_history`);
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
            setExpenseMeta(prev => ({
              ...prev,
              pendingTotal: Math.max(0, prev.pendingTotal - 1),
              approvedTotal: prev.approvedTotal + 1,
            }));
            loadedTabsRef.current.delete(`${selectedCompanyId}_approved_claims`);
            toast.success('Claim approved! Now ready to Mark Paid with payment proof, paid date, and remark.');
          } else if (actionType === 'pay') {
            // Step 2: Mark Paid with Paid Date, Payment Confirmation Proof, and Required Remark (only after Accounts Approval)
            if (!paymentDate) {
              toast.error('Please select the paid date.');
              setProcessing(false);
              return;
            }
            if (paymentProofs.length === 0) {
              toast.error('Please upload at least one payment confirmation proof.');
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

            const proofObj = paymentProofs[0];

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
                    paymentProofs,
                    paymentProofUrl: proofObj.url,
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
                const paidItems = itemsToPay.filter(ci => paidSet.has(String(ci._id)));
                const paidApprovedCount = paidItems.filter(ci => ci.isAccountsApproved || String(ci.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED').length;
                const paidDirectCount = succeededIds.length - paidApprovedCount;
                setExpenseClaims(prev => prev.filter(e => !paidSet.has(String(e._id))));
                setExpenseMeta(prev => ({
                  ...prev,
                  approvedTotal: Math.max(0, prev.approvedTotal - paidApprovedCount),
                  pendingTotal: Math.max(0, prev.pendingTotal - paidDirectCount),
                  approvedFilteredTotal: prev.approvedFilteredTotal !== null ? Math.max(0, prev.approvedFilteredTotal - paidApprovedCount) : null,
                  pendingFilteredTotal: prev.pendingFilteredTotal !== null ? Math.max(0, prev.pendingFilteredTotal - paidDirectCount) : null,
                  allFilteredTotal: prev.allFilteredTotal !== null ? Math.max(0, prev.allFilteredTotal - succeededIds.length) : null,
                }));
                setSelectedApprovedIds(prev => prev.filter(id => !paidSet.has(String(id))));
                setHistoryMeta(prev => (prev.countLoaded || prev.loaded ? {
                  ...prev,
                  total: prev.total + succeededIds.length,
                  unfilteredTotal: prev.unfilteredTotal !== null ? prev.unfilteredTotal + succeededIds.length : prev.unfilteredTotal,
                } : prev));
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
                paymentProofs,
                paymentProofUrl: proofObj.url,
                paymentProofName: proofObj.name,
                paymentProofType: proofObj.type,
              });
              toast.success('Expense claim marked as Paid successfully!');
              setExpenseClaims(prev => prev.filter(e => e._id !== selectedItem._id));
              setExpenseMeta(prev => ({
                ...prev,
                approvedTotal: isAlreadyAccountsApproved ? Math.max(0, prev.approvedTotal - 1) : prev.approvedTotal,
                pendingTotal: !isAlreadyAccountsApproved ? Math.max(0, prev.pendingTotal - 1) : prev.pendingTotal,
                approvedFilteredTotal: isAlreadyAccountsApproved && prev.approvedFilteredTotal !== null ? Math.max(0, prev.approvedFilteredTotal - 1) : prev.approvedFilteredTotal,
                pendingFilteredTotal: !isAlreadyAccountsApproved && prev.pendingFilteredTotal !== null ? Math.max(0, prev.pendingFilteredTotal - 1) : prev.pendingFilteredTotal,
                allFilteredTotal: prev.allFilteredTotal !== null ? Math.max(0, prev.allFilteredTotal - 1) : null,
              }));
              setSelectedApprovedIds(prev => prev.filter(id => String(id) !== String(selectedItem._id)));
              setHistoryMeta(prev => (prev.countLoaded || prev.loaded ? {
                ...prev,
                total: prev.total + 1,
                unfilteredTotal: prev.unfilteredTotal !== null ? prev.unfilteredTotal + 1 : prev.unfilteredTotal,
              } : prev));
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
            setExpenseMeta(prev => ({
              ...prev,
              approvedTotal: isAlreadyAccountsApproved ? Math.max(0, prev.approvedTotal - 1) : prev.approvedTotal,
              pendingTotal: !isAlreadyAccountsApproved ? Math.max(0, prev.pendingTotal - 1) : prev.pendingTotal,
              approvedFilteredTotal: isAlreadyAccountsApproved && prev.approvedFilteredTotal !== null ? Math.max(0, prev.approvedFilteredTotal - 1) : prev.approvedFilteredTotal,
              pendingFilteredTotal: !isAlreadyAccountsApproved && prev.pendingFilteredTotal !== null ? Math.max(0, prev.pendingFilteredTotal - 1) : prev.pendingFilteredTotal,
              allFilteredTotal: prev.allFilteredTotal !== null ? Math.max(0, prev.allFilteredTotal - 1) : null,
            }));
            setHistoryMeta(prev => (prev.countLoaded || prev.loaded ? {
              ...prev,
              total: prev.total + 1,
              unfilteredTotal: prev.unfilteredTotal !== null ? prev.unfilteredTotal + 1 : prev.unfilteredTotal,
            } : prev));
            loadedTabsRef.current.delete(`${selectedCompanyId}_expense_history`);
          }
        } else if (selectedItem.type === 'close_request_accounts') {
          // Close / Conversion request (DC FOC / Invoice) -> Accounts Approval
          const primaryInvoiceUrl = invoiceFiles[0]?.url || '';
          const payload = {
            action: actionType === 'approve' ? 'approve' : 'reject',
            rejectionReason: adminNote || (actionType === 'reject' ? 'Rejected by Accounts' : undefined),
            invoiceNumber: actionType === 'approve' ? (invoiceNumber.trim() || undefined) : undefined,
            documentNumber: actionType === 'approve' ? (invoiceNumber.trim() || undefined) : undefined,
            invoiceUrl: actionType === 'approve' ? (primaryInvoiceUrl || undefined) : undefined,
            url: actionType === 'approve' ? (primaryInvoiceUrl || undefined) : undefined,
            invoiceFiles: actionType === 'approve' && invoiceFiles.length > 0 ? invoiceFiles : undefined,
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
          setRmMeta(prev => ({ ...prev, total: Math.max(0, prev.total - 1) }));
          if (updatedClaim && String(updatedClaim.status || '').toUpperCase() === 'SUBMITTED') {
            loadedTabsRef.current.delete(`${selectedCompanyId}_expense_claims`);
            loadedTabsRef.current.delete(`${selectedCompanyId}_all`);
            fetchExpenseClaimsData(getReqConfig(selectedCompanyId), { stage: 'PENDING_APPROVAL', page: 1, append: false });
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
          setRmMeta(prev => ({ ...prev, total: Math.max(0, prev.total - 1) }));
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
  const allowedMaterialStatuses = isSuperOrCompanyAdmin
    ? [
        'submitted', 'tl_approved', 'mgt_approved', 'ready_for_dispatch',
        'ready_for_dispatch_checklist', 'ready_for_return_checklist',
        'store_accepted', 'handler_assigned', 'dispatched'
      ]
    : [
        'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist',
        'ready_for_return_checklist', 'store_accepted'
      ];

  const readyReturnChecklistTxnIds = new Set(
    returns
      .filter((r) => r.status === 'ready_for_return_checklist' && r.transactionId)
      .map((r) => String(r.transactionId))
  );

  const currentApproverUid = String(user?._id || user?.id || '');

  const allStoreItems = !canViewStoreTab ? [] : [
    // 1. Material Transactions (Super/Company Admin: all pending/in-flight; Store Admin: Store TL actionable requests only, excluding own requests)
    ...materials.filter(m => {
      if (!allowedMaterialStatuses.includes(m.status)) return false;
      // Avoid duplicating a Return Final Checklist card when Returns list already displays it
      if (m.status === 'ready_for_return_checklist' && m.transactionId && readyReturnChecklistTxnIds.has(String(m.transactionId))) {
        return false;
      }
      if (!isSuperOrCompanyAdmin && currentApproverUid) {
        const reqUid = String(m.requester?._id || m.requester || '');
        if (reqUid && reqUid === currentApproverUid) return false;
      }
      return true;
    }).map(m => {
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

    // 2. Custody Transfers (Super/Company Admin: all pending/approved; Store Admin: exclude own sent transfers and cross-dept transfers still awaiting Management approval)
    ...transfers.filter(t => {
      if (!['pending', 'approved'].includes(t.status)) return false;
      if (isStoreOnlyAdmin) {
        if (t.requiresApproval && t.status === 'pending') return false;
        const fromUid = String(t.fromUser?._id || t.fromUser || '');
        if (currentApproverUid && fromUid && currentApproverUid === fromUid) return false;
      }
      return true;
    }).map(t => {
      const fromName = t.fromUser?.fullName || t.fromUser?.name || 'Sender';
      const toName = t.toUser?.fullName || t.toUser?.name || 'Recipient';
      const statusLabel = t.status === 'approved'
        ? 'Pending Recipient Acceptance'
        : (t.requiresApproval ? 'Pending Management Approval' : 'Pending Recipient Acceptance');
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

    // 3. Store Returns (Super/Company Admin: all pending returns including in-transit handler returns; Store Admin: direct, external-handler, and delivered returns, excluding own outgoing returns)
    ...returns.filter(r => {
      if (['completed', 'accepted', 'rejected', 'cancelled'].includes(r.status)) return false;
      if (isSuperOrCompanyAdmin) return true;
      const hId = String(r.returnHandler?._id || r.returnHandler || '');
      const reqId = String(r.fromUser?._id || r.fromUser || '');
      const isHandlerSelf = Boolean(currentApproverUid && hId && currentApproverUid === hId);
      const isReqSelf = Boolean(currentApproverUid && reqId && currentApproverUid === reqId);
      if (isReqSelf && !isHandlerSelf) return false;
      const isExternalReturnHandler = Boolean(r.otherHandlerName) && !hId;
      const isHandlerUndelivered = !isExternalReturnHandler &&
        (r.returnMethod === 'handler' || Boolean(hId) || ['handler_assigned', 'collected'].includes(r.status)) &&
        !['store_received', 'ready_for_return_checklist', 'submitted_for_check'].includes(r.status);
      if (isHandlerUndelivered && !isHandlerSelf) return false;
      return true;
    }).map(r => {
      const userName = r.fromUser?.fullName || r.fromUser?.name || 'Employee';
      const hasPendingTransfer = r.pendingHandlerTransfer?.status === 'pending';
      const targetHandlerName = r.pendingHandlerTransfer?.toHandler?.fullName || r.pendingHandlerTransfer?.toHandler?.name;
      const externalHandlerName = String(r.otherHandlerName || '').trim();
      const handlerName = r.returnHandler?.fullName || r.returnHandler?.name || targetHandlerName ||
        (externalHandlerName ? `${externalHandlerName} (External)` : 'Direct Return');
      const statusLabel = hasPendingTransfer ? `Handler Transfer Pending (➔ ${targetHandlerName || 'New Handler'})`
        : r.status === 'collected' ? 'Collected by Handler'
          : r.status === 'store_received' ? 'Received at Store (Pending Acceptance)'
            : r.status === 'ready_for_return_checklist' ? 'Return Checklist Pending'
              : r.status === 'handler_assigned' ? `Handler Assigned (${handlerName})`
                : externalHandlerName ? `Returned via External Handler (${externalHandlerName}) — Pending Store Acceptance`
                  : 'Direct Return — Pending Store Acceptance';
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
    ...splits.filter(s => {
      if (!['pending', 'store_accepted'].includes(s.status)) return false;
      if (!isSuperOrCompanyAdmin && currentApproverUid) {
        const reqUid = String(s.requester?._id || s.requester || '');
        if (reqUid && reqUid === currentApproverUid) return false;
      }
      return true;
    }).map(s => {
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

    // 5. Warranty Barcode Exchange Requests (include store_accepted awaiting Phase 2 barcode scan)
    ...exchanges.filter(e => {
      if (!['pending', 'store_accepted'].includes(e.status)) return false;
      if (!isSuperOrCompanyAdmin && currentApproverUid) {
        const reqUid = String(e.requester?._id || e.requester || '');
        if (reqUid && reqUid === currentApproverUid) return false;
      }
      return true;
    }).map(e => {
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

    // 6. Barcode Merge / Consolidation Requests (include Phase 2 store_accepted)
    ...merges.filter(m => {
      if (!['pending', 'store_accepted'].includes(m.status)) return false;
      if (!isSuperOrCompanyAdmin && currentApproverUid) {
        const reqUid = String(m.requester?._id || m.requester || '');
        if (reqUid && reqUid === currentApproverUid) return false;
      }
      return true;
    }).map(m => {
      const reqName = m.requester?.fullName || m.requester?.name || 'Requester';
      const bCount = (m.mergeBarcodes || []).length;
      const isAccepted = m.status === 'store_accepted';
      return {
        _id: m._id,
        category: 'store',
        isMaterialRequest: true,
        type: 'merge',
        title: `Material Merge — ${bCount} Barcodes (${m.selectedParentBarcode || m.mergeBarcodes?.[0] || 'Parent'})`,
        applicant: reqName,
        empCode: m.selectedParentBarcode || 'MERGE',
        companyName: resolveItemCompany(m),
        details: isAccepted
          ? `Phase 2: Barcode Scan Required • Tally Voucher: ${m.tallyVoucherNumber || 'Posted'}`
          : `Consolidating: ${(m.mergeBarcodes || []).join(', ')} • Target: ${m.requestedMaterialName || 'Consolidated Stock'}`,
        reason: m.reason || 'Merge remnants / barcodes into consolidated stock',
        date: m.createdAt,
        raw: m
      };
    }),

    // 7. Conversions & Closures (Super/Company Admin: Store Acceptance + Pending TL/Management Approval; Store Admin: Store Physical Acceptance only, excluding own requests)
    ...storeCloseRequests.filter(c => {
      const allowed = c.status === 'pending_store_acceptance' ||
        (isSuperOrCompanyAdmin && c.status === 'pending');
      if (!allowed) return false;
      if (!isSuperOrCompanyAdmin && currentApproverUid) {
        const reqUid = String(c.requester?._id || c.requester || '');
        if (reqUid && reqUid === currentApproverUid) return false;
      }
      return true;
    }).map(c => {
      const stageLabel = c.status === 'pending_store_acceptance'
        ? 'Store Physical Verification'
        : c.documentType === 'DC Internal'
          ? 'Pending Team Lead Approval'
          : 'Pending Management Approval';
      return {
        _id: c._id,
        category: 'store',
        isMaterialRequest: true,
        type: 'close_request_store',
        title: `Material Movement — ${c.documentType || 'DC FOC'} ${c.status === 'pending_store_acceptance' ? 'Physical Acceptance' : 'Conversion'} (${c.barcode})`,
        applicant: c.requester?.fullName || c.requester?.name || 'Requester Staff',
        empCode: c.barcode || 'BARCODE',
        companyName: resolveItemCompany(c),
        details: `Material Movement: ${c.documentType} • ${stageLabel}`,
        reason: `Customer: ${c.customerName || 'N/A'} • ${c.remarks || 'Awaiting authorization / physical verification'}`,
        date: c.updatedAt || c.createdAt,
        raw: c
      };
    })
  ];

  // Store History Items (strictly Store / Material movement final history — mirrors Mobile App History tab)
  const getStoreHistoryBadge = (rawStatus, extraLabel = '') => {
    const st = String(rawStatus || '').toLowerCase();
    if (st === 'rejected') {
      return { badge: 'Rejected', color: 'bg-rose-50 text-rose-700 border-rose-200', isRejected: true };
    }
    if (st === 'cancelled') {
      return { badge: 'Cancelled', color: 'bg-rose-50 text-rose-700 border-rose-200', isRejected: true };
    }
    if (st === 'closed') {
      return { badge: extraLabel ? `Closed (${extraLabel})` : 'Closed', color: 'bg-emerald-50 text-emerald-700 border-emerald-200', isRejected: false };
    }
    if (st === 'completed') {
      return { badge: 'Completed', color: 'bg-emerald-50 text-emerald-700 border-emerald-200', isRejected: false };
    }
    if (st === 'active') {
      return { badge: 'Active / Delivered', color: 'bg-emerald-50 text-emerald-700 border-emerald-200', isRejected: false };
    }
    if (st === 'partially_returned') {
      return { badge: 'Partially Returned', color: 'bg-amber-50 text-amber-800 border-amber-200', isRejected: false };
    }
    return { badge: extraLabel ? `Approved (${extraLabel})` : 'Approved', color: 'bg-emerald-50 text-emerald-700 border-emerald-200', isRejected: false };
  };

  const allStoreHistoryItems = !canViewStoreHistoryTab ? [] : [
    // 1. Material Requests History
    ...storeHistoryMaterials
      .filter((m) => ['active', 'partially_returned', 'completed', 'closed', 'approved', 'rejected', 'cancelled'].includes(String(m.status || '').toLowerCase()))
      .map((m) => {
        const badgeInfo = getStoreHistoryBadge(m.status);
        const matSummary = m.materials && m.materials.length > 0
          ? m.materials.map((x) => `${x.name} (Qty: ${x.quantity || 1} ${x.unit || ''})`).join(', ')
          : (m.materialName || 'Material Items');
        const reqName = m.requester?.fullName || m.requester?.name || m.requestedBy?.name || 'Requester Staff';
        const reqEmpId = m.requester?.employeeId || m.transactionId || 'Material';
        return {
          _id: `sh-mat-${m._id}`,
          category: 'store_history',
          isMaterialRequest: true,
          isHistory: true,
          isApproved: !badgeInfo.isRejected,
          isRejected: badgeInfo.isRejected,
          statusBadge: badgeInfo.badge,
          statusColor: badgeInfo.color,
          type: 'material',
          title: `Material Request (${m.transactionId || String(m._id).slice(-6).toUpperCase()})`,
          applicant: reqName,
          empCode: reqEmpId,
          companyName: resolveItemCompany(m),
          details: `Status: ${(m.status || '').replace(/_/g, ' ').toUpperCase()}${m.purpose ? ` • Purpose: ${m.purpose}` : ''} • Materials: ${matSummary}`,
          reason: badgeInfo.isRejected
            ? (m.rejectionReason || m.remarks || m.description || 'Material request rejected')
            : (m.storeRemark || m.description || m.remarks || m.purpose || 'Material movement request completed'),
          date: m.updatedAt || m.closedAt || m.dispatchedAt || m.createdAt,
          raw: m,
        };
      }),

    // 2. Custody Transfers History
    ...storeHistoryTransfers
      .filter((t) => ['completed', 'rejected', 'cancelled'].includes(String(t.status || '').toLowerCase()))
      .map((t) => {
        const badgeInfo = getStoreHistoryBadge(t.status);
        const fromName = t.fromUser?.fullName || t.fromUser?.name || 'Sender';
        const toName = t.toUser?.fullName || t.toUser?.name || 'Recipient';
        return {
          _id: `sh-tr-${t._id}`,
          category: 'store_history',
          isMaterialRequest: true,
          isHistory: true,
          isApproved: !badgeInfo.isRejected,
          isRejected: badgeInfo.isRejected,
          statusBadge: badgeInfo.badge,
          statusColor: badgeInfo.color,
          type: 'transfer',
          title: `Custody Transfer — Barcode ${t.barcode || 'N/A'}`,
          applicant: `${fromName} ➔ ${toName}`,
          empCode: t.barcode || 'TRANSFER',
          companyName: resolveItemCompany(t),
          details: `Type: ${(t.type || 'Internal').replace('_', ' ').toUpperCase()}${t.tallyVoucherNumber ? ` • Tally: ${t.tallyVoucherNumber}` : ''}`,
          reason: badgeInfo.isRejected
            ? (t.rejectionReason || t.remarks || 'Transfer rejected')
            : (t.remarks || t.reason || 'Custody transfer completed'),
          date: t.updatedAt || t.approvedAt || t.createdAt,
          raw: t,
        };
      }),

    // 3. Store Returns History
    ...storeHistoryReturns
      .filter((r) => ['completed', 'accepted', 'approved', 'rejected', 'cancelled'].includes(String(r.status || '').toLowerCase()))
      .map((r) => {
        const badgeInfo = getStoreHistoryBadge(r.status);
        const userName = r.fromUser?.fullName || r.fromUser?.name || 'Employee';
        const handlerName = r.returnHandler?.fullName || r.returnHandler?.name ||
          (r.otherHandlerName ? `${r.otherHandlerName} (External)` : 'Direct Return');
        return {
          _id: `sh-ret-${r._id}`,
          category: 'store_history',
          isMaterialRequest: true,
          isHistory: true,
          isApproved: !badgeInfo.isRejected,
          isRejected: badgeInfo.isRejected,
          statusBadge: badgeInfo.badge,
          statusColor: badgeInfo.color,
          type: 'return',
          title: `Store Return — Barcode ${r.barcode || 'N/A'}`,
          applicant: userName,
          empCode: r.barcode || 'RETURN',
          companyName: resolveItemCompany(r),
          details: `${r.materialName ? `${r.materialName} • ` : ''}Handler: ${handlerName}${r.tallyVoucherNumber ? ` • Tally: ${r.tallyVoucherNumber}` : ''}`,
          reason: badgeInfo.isRejected
            ? (r.rejectionReason || r.remarks || r.reason || 'Return rejected')
            : (r.remarks || r.reason || 'Material return completed'),
          date: r.updatedAt || r.receivedAt || r.createdAt,
          raw: r,
        };
      }),

    // 4. Reel / Lot Splits History
    ...storeHistorySplits
      .filter((s) => ['approved', 'completed', 'rejected', 'cancelled'].includes(String(s.status || '').toLowerCase()))
      .map((s) => {
        const badgeInfo = getStoreHistoryBadge(s.status);
        const reqName = s.requester?.fullName || s.requester?.name || 'Requester';
        return {
          _id: `sh-sp-${s._id}`,
          category: 'store_history',
          isMaterialRequest: true,
          isHistory: true,
          isApproved: !badgeInfo.isRejected,
          isRejected: badgeInfo.isRejected,
          statusBadge: badgeInfo.badge,
          statusColor: badgeInfo.color,
          type: 'split',
          title: `Reel/Lot Split — Barcode ${s.barcode || 'N/A'}`,
          applicant: reqName,
          empCode: s.barcode || 'SPLIT',
          companyName: resolveItemCompany(s),
          details: `Material: ${s.materialName || 'Material'}${s.newBarcode ? ` • New Barcode: ${s.newBarcode}` : ''}${s.tallyVoucherNumber ? ` • Tally: ${s.tallyVoucherNumber}` : ''}`,
          reason: s.storeRemark || s.reason || 'Material split processed',
          date: s.updatedAt || s.approvedAt || s.createdAt,
          raw: s,
        };
      }),

    // 5. Warranty Exchanges History
    ...storeHistoryExchanges
      .filter((e) => ['approved', 'completed', 'rejected', 'cancelled'].includes(String(e.status || '').toLowerCase()))
      .map((e) => {
        const badgeInfo = getStoreHistoryBadge(e.status);
        const reqName = e.requester?.fullName || e.requester?.name || 'Requester';
        return {
          _id: `sh-ex-${e._id}`,
          category: 'store_history',
          isMaterialRequest: true,
          isHistory: true,
          isApproved: !badgeInfo.isRejected,
          isRejected: badgeInfo.isRejected,
          statusBadge: badgeInfo.badge,
          statusColor: badgeInfo.color,
          type: 'exchange',
          title: `Warranty Exchange — Old Barcode ${e.oldBarcode || 'N/A'}`,
          applicant: reqName,
          empCode: e.oldBarcode || 'EXCHANGE',
          companyName: resolveItemCompany(e),
          details: `${e.materialName ? `${e.materialName} • ` : ''}${e.newBarcode ? `New Barcode: ${e.newBarcode}` : 'Exchange Processed'}${e.tallyVoucherNumber ? ` • Tally: ${e.tallyVoucherNumber}` : ''}`,
          reason: e.storeRemark || e.warrantyReason || e.reason || 'Warranty exchange processed',
          date: e.updatedAt || e.approvedAt || e.createdAt,
          raw: e,
        };
      }),

    // 6. Material Merges History
    ...storeHistoryMerges
      .filter((m) => ['approved', 'completed', 'rejected', 'cancelled'].includes(String(m.status || '').toLowerCase()))
      .map((m) => {
        const badgeInfo = getStoreHistoryBadge(m.status);
        const reqName = m.requester?.fullName || m.requester?.name || 'Requester';
        const bCount = (m.mergeBarcodes || []).length;
        return {
          _id: `sh-mg-${m._id}`,
          category: 'store_history',
          isMaterialRequest: true,
          isHistory: true,
          isApproved: !badgeInfo.isRejected,
          isRejected: badgeInfo.isRejected,
          statusBadge: badgeInfo.badge,
          statusColor: badgeInfo.color,
          type: 'merge',
          title: `Material Merge — ${bCount} Barcodes (${m.finalParentBarcode || m.selectedParentBarcode || m.mergeBarcodes?.[0] || 'Parent'})`,
          applicant: reqName,
          empCode: m.finalParentBarcode || m.selectedParentBarcode || 'MERGE',
          companyName: resolveItemCompany(m),
          details: `Merged: ${(m.mergeBarcodes || []).join(', ')}${m.tallyVoucherNumber ? ` • Tally: ${m.tallyVoucherNumber}` : ''}`,
          reason: m.storeRemark || m.reason || 'Material merge processed',
          date: m.updatedAt || m.approvedAt || m.createdAt,
          raw: m,
        };
      }),

    // 7. Store Conversions / Closures History
    ...storeHistoryCloseRequests
      .filter((c) => ['approved', 'closed', 'rejected', 'cancelled'].includes(String(c.status || '').toLowerCase()))
      .map((c) => {
        const badgeInfo = getStoreHistoryBadge(c.status, c.documentType || 'Converted');
        return {
          _id: `sh-cl-${c._id}`,
          category: 'store_history',
          isMaterialRequest: true,
          isHistory: true,
          isApproved: !badgeInfo.isRejected,
          isRejected: badgeInfo.isRejected,
          statusBadge: badgeInfo.badge,
          statusColor: badgeInfo.color,
          type: 'close_request_store',
          title: `Material Conversion — ${c.documentType || 'DC'} (${c.barcode})`,
          applicant: c.requester?.fullName || c.requester?.name || 'Requester Staff',
          empCode: c.barcode || 'BARCODE',
          companyName: resolveItemCompany(c),
          details: `${c.materialName ? `${c.materialName} • ` : ''}Document: ${c.documentType || 'N/A'}${c.tallyVoucherNumber ? ` • Tally: ${c.tallyVoucherNumber}` : ''}`,
          reason: badgeInfo.isRejected
            ? (c.rejectionReason || c.remarks || 'Conversion rejected')
            : (c.storeRemark || `Customer: ${c.customerName || 'N/A'} • ${c.remarks || 'Material conversion completed'}`),
          date: c.updatedAt || c.approvedAt || c.createdAt,
          raw: c,
        };
      }),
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

  const allAccountMaterialItems = !canViewAccountMaterialsTab ? [] : closeRequests.filter(c => {
    if (c.status !== 'pending_accounts_approval') return false;
    if (!isSuperOrCompanyAdmin && currentApproverUid) {
      const reqUid = String(c.requester?._id || c.requester || '');
      if (reqUid && reqUid === currentApproverUid) return false;
    }
    return true;
  }).map(c => ({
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

  const allAccountMaterialHistoryItems = !canViewAccountMaterialHistoryTab ? [] : accountMaterialHistory
    .filter(c =>
      ['DC FOC', 'Invoice'].includes(c.documentType) &&
      ['pending_store_acceptance', 'approved', 'closed', 'rejected', 'cancelled'].includes(c.status)
    )
    .map(c => {
      const st = String(c.status || '').toLowerCase();
      const isRejected = st === 'rejected' || st === 'cancelled';
      const isCompleted = st === 'approved' || st === 'closed';
      const statusBadge = isRejected
        ? (st === 'cancelled' ? 'Cancelled' : 'Rejected')
        : isCompleted
          ? `Completed (${c.documentType || 'Converted'})`
          : 'Accounts Approved • Pending Store';
      const statusColor = isRejected
        ? 'bg-rose-50 text-rose-700 border-rose-200'
        : isCompleted
          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
          : 'bg-indigo-50 text-indigo-700 border-indigo-200';
      return {
        _id: c._id,
        category: 'account_materials_history',
        isMaterialRequest: true,
        type: 'close_request_accounts',
        isHistory: true,
        isApproved: !isRejected,
        isRejected,
        statusBadge,
        statusColor,
        title: `Material Movement — ${c.documentType || 'DC FOC'} (${c.barcode})`,
        applicant: c.requester?.fullName || c.requester?.name || 'Requester Staff',
        empCode: c.barcode || 'BARCODE',
        companyName: resolveItemCompany(c),
        details: `${c.materialName ? `${c.materialName} • ` : ''}Document: ${c.documentType || 'N/A'}${c.invoiceNumber ? ` • Inv: ${c.invoiceNumber}` : ''}${c.tallyVoucherNumber ? ` • Tally: ${c.tallyVoucherNumber}` : ''}`,
        reason: isRejected
          ? (c.rejectionReason || c.remarks || 'Conversion request rejected')
          : `Customer: ${c.customerName || 'N/A'} • ${c.remarks || 'Material conversion processed'}`,
        date: c.updatedAt || c.approvedAt || c.createdAt,
        raw: c,
      };
    })
    .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

  const allExpenseClaimItems = !canViewExpenseTab ? [] : [
    ...expenseClaims.map(c => {
      const isAccApproved =
        String(c.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
        String(c.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT';
      const isDirectPay = c.permissions?.accountsApprovalRequired === false;
      return {
        _id: c._id,
        category: 'accounts',
        type: 'accounts_expense',
        isAccountsApproved: isAccApproved,
        isDirectPay,
        title: `Expense Claim (${getResolvedClaimType(c).label}) • ₹${roundRupee(c.payableAmount || c.grandAllowed || c.grandRequested || 0)}`,
        applicant: c.submittedBy?.name || c.submittedByName || c.employeeClaims?.[0]?.employee?.name || 'Employee',
        empCode: c.claimNumber || 'EXP-CLAIM',
        companyName: resolveItemCompany(c),
        details: `${c.employeeCount || 1} Employee(s) • Req: ₹${c.grandRequested} • Allowed: ₹${c.grandAllowed}${c.fullPayment?.requested ? ' • ⚡ Full Payment Requested' : (c.managerApproval?.kind === 'OTHER_EXPENSE' ? ' • 👤 Manager Approval' : '')}`,
        reason: c.trip?.purpose || c.purpose || (c.employeeClaims?.[0]?.items?.[0]?.description) || (isAccApproved ? 'Approved by Accounts • Ready for payment' : (isDirectPay ? 'Accounts Pending • Ready for payment' : 'Pending Accounts approval')),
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
    displayItems = [...allExpenseClaimItems, ...allRmPendingItems, ...allStoreItems, ...allAccountMaterialItems];
  } else if (activeTab === 'expense_claims' || activeTab === 'account_claims') {
    displayItems = pendingApprovalClaimItems;
  } else if (activeTab === 'approved_claims') {
    displayItems = approvedPendingPaymentItems;
  } else if (activeTab === 'rm_pending_claims') {
    displayItems = allRmPendingItems;
  } else if (activeTab === 'store') {
    displayItems = allStoreItems;
  } else if (activeTab === 'store_history') {
    displayItems = allStoreHistoryItems;
  } else if (activeTab === 'account_materials') {
    displayItems = allAccountMaterialItems;
  } else if (activeTab === 'account_materials_history') {
    displayItems = allAccountMaterialHistoryItems;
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

  const isServerFilteredClaim = (item) =>
    item?.type === 'accounts_expense' ||
    item?.type === 'rm_pending_expense' ||
    item?.type === 'expense_history' ||
    item?.type === 'close_request_accounts';
  const isSearchMidDebounce = searchTerm.trim() !== debouncedSearch;

  if (searchTerm) {
    const qSearch = searchTerm.toLowerCase();
    displayItems = displayItems.filter(item => {
      // Server-filtered claims already matched debouncedSearch; only client-filter them mid-typing
      if (isServerFilteredClaim(item) && !isSearchMidDebounce) return true;
      return (
        item.title.toLowerCase().includes(qSearch) ||
        item.applicant.toLowerCase().includes(qSearch) ||
        item.details.toLowerCase().includes(qSearch) ||
        item.reason.toLowerCase().includes(qSearch) ||
        (item.reportingManagerName && item.reportingManagerName.toLowerCase().includes(qSearch)) ||
        (item.reportingManagerCode && item.reportingManagerCode.toLowerCase().includes(qSearch)) ||
        (item.statusBadge && item.statusBadge.toLowerCase().includes(qSearch)) ||
        (item.empCode && item.empCode.toLowerCase().includes(qSearch)) ||
        (item.companyName && item.companyName.toLowerCase().includes(qSearch))
      );
    });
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

  // Apply Advanced Filters to client-side items (server-filtered expense claims already match in MongoDB -> always 15/page)
  if (filterEmployee && filterEmployee !== 'ALL') {
    const qEmp = filterEmployee.toLowerCase().trim();
    displayItems = displayItems.filter(item => {
      if (isServerFilteredClaim(item)) return true;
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
      if (isServerFilteredClaim(item)) return true;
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
    displayItems = displayItems.filter(item => isServerFilteredClaim(item));
  }

  if (filterStatus && filterStatus !== 'ALL') {
    const qStatus = filterStatus.toUpperCase();
    displayItems = displayItems.filter(item => {
      if (qStatus === 'CONFIRMED') {
        return (
          item.type === 'accounts_expense' &&
          Boolean(item.raw?.accountsConfirmation?.confirmed || item.raw?.permissions?.isAccountsConfirmed)
        );
      }
      if (isServerFilteredClaim(item)) return true;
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
    displayItems = displayItems.filter(item => {
      if (isServerFilteredClaim(item)) return true;
      return false;
    });
  }

  if (filterFromDate || filterToDate) {
    displayItems = displayItems.filter(item => {
      if (isServerFilteredClaim(item)) return true;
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
    const timeA = new Date(a.raw?.submittedAt || a.date || a.raw?.updatedAt || a.raw?.createdAt || 0).getTime();
    const timeB = new Date(b.raw?.submittedAt || b.date || b.raw?.updatedAt || b.raw?.createdAt || 0).getTime();
    return timeB - timeA;
  });

  // Numbered Pagination for Store, Store History, Account Material, Material History, Expense History
  const isNumberedPaginatedTab = ['store', 'store_history', 'account_materials', 'account_materials_history', 'expense_history'].includes(activeTab);
  const isSinglePageServerTab = ['account_materials', 'account_materials_history', 'expense_history'].includes(activeTab);
  const activeTabPage = tabPages[activeTab] || 1;
  const currentTabLimit = visibleLimits[activeTab] || PAGE_SIZE;

  const visibleItems = isNumberedPaginatedTab
    ? (isSinglePageServerTab
        ? displayItems
        : displayItems.slice((activeTabPage - 1) * PAGE_SIZE, activeTabPage * PAGE_SIZE))
    : displayItems.slice(0, currentTabLimit);

  const serverHasMoreForTab =
    activeTab === 'all'
      ? expenseMeta.allHasMore
      : (activeTab === 'expense_claims' || activeTab === 'account_claims')
        ? expenseMeta.pendingHasMore
        : activeTab === 'approved_claims'
          ? expenseMeta.approvedHasMore
          : activeTab === 'rm_pending_claims'
            ? rmMeta.hasMore
            : activeTab === 'expense_history'
              ? historyMeta.hasMore
              : false;

  const clientHasMoreForTab = displayItems.length > visibleItems.length;
  const hasMoreForTab = clientHasMoreForTab || serverHasMoreForTab;

  const hasClientFilterOnStore = Boolean(
    searchTerm.trim() ||
    (filterEmployee && filterEmployee !== 'ALL') ||
    (filterStatus && filterStatus !== 'ALL') ||
    filterFromDate ||
    filterToDate
  );

  const storeBadgeCount = storeMeta.hasServerMore ? Math.max(storeMeta.total, allStoreItems.length) : allStoreItems.length;
  const storeHistoryBadgeCount = storeHistoryMeta.loaded
    ? (storeHistoryMeta.hasServerMore ? Math.max(storeHistoryMeta.total, allStoreHistoryItems.length) : allStoreHistoryItems.length)
    : null;
  const accMatBadgeCount = accMatMeta.unfilteredTotal !== null
    ? accMatMeta.unfilteredTotal
    : (accMatMeta.loaded ? accMatMeta.total : allAccountMaterialItems.length);
  const accMatHistoryBadgeCount = accMatHistoryMeta.unfilteredTotal !== null
    ? accMatHistoryMeta.unfilteredTotal
    : (accMatHistoryMeta.loaded ? accMatHistoryMeta.total : allAccountMaterialHistoryItems.length);

  const totalForCurrentTab = (() => {
    if (isSearchMidDebounce) return Math.max(displayItems.length, visibleItems.length);
    if (activeTab === 'store') {
      if (hasClientFilterOnStore) return displayItems.length;
      return storeMeta.hasServerMore ? Math.max(storeMeta.total, displayItems.length) : displayItems.length;
    }
    if (activeTab === 'store_history') {
      if (hasClientFilterOnStore) return displayItems.length;
      return storeHistoryMeta.hasServerMore ? Math.max(storeHistoryMeta.total, displayItems.length) : displayItems.length;
    }
    if (activeTab === 'account_materials') {
      return accMatMeta.loaded ? Math.max(displayItems.length, accMatMeta.total) : displayItems.length;
    }
    if (activeTab === 'account_materials_history') {
      return accMatHistoryMeta.loaded ? Math.max(displayItems.length, accMatHistoryMeta.total) : displayItems.length;
    }
    if (activeTab === 'expense_claims' || activeTab === 'account_claims') {
      if (hasServerFilters && typeof expenseMeta.pendingFilteredTotal === 'number') {
        const matchingVisits = displayItems.filter((i) => i.type === 'visit').length;
        return Math.max(displayItems.length, expenseMeta.pendingFilteredTotal + matchingVisits);
      }
      return expenseMeta.loaded ? (expenseMeta.pendingTotal + allAccountClaimItems.length) : displayItems.length;
    }
    if (activeTab === 'approved_claims') {
      if (hasServerFilters && typeof expenseMeta.approvedFilteredTotal === 'number') {
        return Math.max(displayItems.length, expenseMeta.approvedFilteredTotal);
      }
      return expenseMeta.loaded ? expenseMeta.approvedTotal : displayItems.length;
    }
    if (activeTab === 'rm_pending_claims') {
      if (hasServerFilters && typeof rmMeta.filteredTotal === 'number') {
        return Math.max(displayItems.length, rmMeta.filteredTotal);
      }
      return rmMeta.loaded ? rmMeta.total : displayItems.length;
    }
    if (activeTab === 'expense_history') {
      return historyMeta.loaded ? Math.max(displayItems.length, historyMeta.total) : displayItems.length;
    }
    if (activeTab === 'all') {
      if (hasServerFilters && typeof expenseMeta.allFilteredTotal === 'number') {
        const nonExpenseMatching = displayItems.filter((i) => i.type !== 'accounts_expense').length;
        return Math.max(displayItems.length, expenseMeta.allFilteredTotal + nonExpenseMatching);
      }
      const expTot = expenseMeta.loaded ? (expenseMeta.pendingTotal + expenseMeta.approvedTotal) : expenseClaims.length;
      const rmTot = canViewRmPendingTab ? (rmMeta.loaded ? rmMeta.total : allRmPendingItems.length) : 0;
      return expTot + rmTot + allAccountClaimItems.length + storeBadgeCount + accMatBadgeCount;
    }
    return displayItems.length;
  })();

  const totalPagesForTab = Math.max(1, Math.ceil(totalForCurrentTab / PAGE_SIZE));

  const handlePageChange = async (nextPage) => {
    if (loadingMore || loading) return;
    const clampedPage = Math.max(1, Math.min(totalPagesForTab, nextPage));
    if (clampedPage === activeTabPage) return;

    setTabPages((prev) => ({ ...prev, [activeTab]: clampedPage }));
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    const reqConfig = getReqConfig(selectedCompanyId);
    const neededItems = clampedPage * PAGE_SIZE;

    if (activeTab === 'store') {
      if (!hasClientFilterOnStore && storeMeta.hasServerMore && neededItems > storeMeta.loadedLimit) {
        setLoadingMore(true);
        try {
          await fetchStoreData(reqConfig, clampedPage);
        } finally {
          setLoadingMore(false);
        }
      }
      return;
    }

    if (activeTab === 'store_history') {
      if (!hasClientFilterOnStore && storeHistoryMeta.hasServerMore && neededItems > storeHistoryMeta.loadedLimit) {
        setLoadingMore(true);
        try {
          await fetchStoreHistoryData(reqConfig, clampedPage);
        } finally {
          setLoadingMore(false);
        }
      }
      return;
    }

    setLoadingMore(true);
    try {
      if (activeTab === 'account_materials') {
        await fetchAccountMaterialsData(reqConfig, { mode: 'pending', page: clampedPage, filters: activeServerFilters });
      } else if (activeTab === 'account_materials_history') {
        await fetchAccountMaterialsData(reqConfig, { mode: 'history', page: clampedPage, filters: activeServerFilters });
      } else if (activeTab === 'expense_history') {
        await fetchExpenseHistoryData(reqConfig, { page: clampedPage, append: false, filters: activeServerFilters });
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const getPaginationWindow = (current, total) => {
    if (total <= 7) {
      return Array.from({ length: total }, (_, idx) => idx + 1);
    }
    const pages = [1];
    const start = Math.max(2, current - 1);
    const end = Math.min(total - 1, current + 1);
    if (start > 2) pages.push('...');
    for (let p = start; p <= end; p++) pages.push(p);
    if (end < total - 1) pages.push('...');
    pages.push(total);
    return pages;
  };

  const handleLoadMore = async () => {
    if (loadingMore || loading) return;
    const nextLimit = currentTabLimit + PAGE_SIZE;
    setVisibleLimits((prev) => ({ ...prev, [activeTab]: nextLimit }));

    // Only hit the DB if we need more server records to fill the next 15 items
    const needsServerFetch = serverHasMoreForTab && displayItems.length < nextLimit;
    if (!needsServerFetch) return;

    setLoadingMore(true);
    try {
      const reqConfig = getReqConfig(selectedCompanyId);
      if (activeTab === 'all' && expenseMeta.allHasMore) {
        await fetchExpenseClaimsData(reqConfig, {
          stage: 'ALL',
          page: (expenseMeta.allPage || 1) + 1,
          offset: expenseClaims.length,
          append: true,
          includeVisits: false,
          targetCompId: selectedCompanyId,
          filters: activeServerFilters,
        });
      } else if ((activeTab === 'expense_claims' || activeTab === 'account_claims') && expenseMeta.pendingHasMore) {
        const loadedPendingClaims = expenseClaims.filter(
          (c) => String(c?.status || '').toUpperCase() !== 'ACCOUNTS_APPROVED'
        ).length;
        await fetchExpenseClaimsData(reqConfig, {
          stage: 'PENDING_APPROVAL',
          page: (expenseMeta.pendingPage || 1) + 1,
          offset: loadedPendingClaims,
          append: true,
          includeVisits: false,
          targetCompId: selectedCompanyId,
          filters: activeServerFilters,
        });
      } else if (activeTab === 'approved_claims' && expenseMeta.approvedHasMore) {
        const loadedApprovedClaims = expenseClaims.filter(
          (c) => String(c?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED'
        ).length;
        await fetchExpenseClaimsData(reqConfig, {
          stage: 'APPROVED',
          page: (expenseMeta.approvedPage || 1) + 1,
          offset: loadedApprovedClaims,
          append: true,
          includeVisits: false,
          targetCompId: selectedCompanyId,
          filters: activeServerFilters,
        });
      } else if (activeTab === 'rm_pending_claims' && rmMeta.hasMore) {
        await fetchRmPendingClaimsData(reqConfig, {
          page: (rmMeta.page || 1) + 1,
          offset: rmPendingClaims.length,
          append: true,
          filters: activeServerFilters,
        });
      } else if (activeTab === 'expense_history' && historyMeta.hasMore) {
        await fetchExpenseHistoryData(reqConfig, {
          page: (historyMeta.page || 1) + 1,
          offset: expenseHistory.length,
          append: true,
          filters: activeServerFilters,
        });
      }
    } finally {
      setLoadingMore(false);
    }
  };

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

  const isClaimAccountsConfirmed = (item) =>
    item?.type === 'accounts_expense' &&
    Boolean(item.raw?.accountsConfirmation?.confirmed || item.raw?.permissions?.isAccountsConfirmed);

  const isApprovedPayableClaim = (item) =>
    item?.type === 'accounts_expense' &&
    (item.isAccountsApproved ||
      item.isDirectPay ||
      item.raw?.permissions?.canMarkPaid === true ||
      String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
      String(item.raw?.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT');

  const isSelectableExpenseClaim = (item) =>
    item?.type === 'accounts_expense' &&
    (isApprovedPayableClaim(item) ||
      item.raw?.permissions?.canAccountsConfirm === true ||
      item.raw?.permissions?.canAccountsUnconfirm === true);

  const getClaimPayableAmount = (raw = {}) => {
    const claimed = Number(raw.grandRequested || raw.amount || 0);
    const allowed = Number(raw.payableAmount || raw.grandAllowed || 0);
    const payable = allowed > 0 ? (claimed > 0 ? Math.min(allowed, claimed) : allowed) : (claimed > 0 ? claimed : 0);
    return roundRupee(payable > 0 ? payable : (claimed > 0 ? claimed : 0));
  };

  const selectableApprovedItems = visibleItems.filter(isSelectableExpenseClaim);
  const selectedApprovedIdSet = new Set(selectedApprovedIds.map(String));
  const selectedApprovedItems = selectableApprovedItems.filter((item) =>
    selectedApprovedIdSet.has(String(item._id))
  );
  const selectedPayableItems = selectedApprovedItems.filter(isApprovedPayableClaim);
  const selectedConfirmableItems = selectedApprovedItems.filter(
    (item) => !isClaimAccountsConfirmed(item) && item.raw?.permissions?.canAccountsConfirm !== false
  );
  const allSelectedConfirmed =
    selectedApprovedItems.length > 0 &&
    selectedConfirmableItems.length === 0 &&
    selectedApprovedItems.every(isClaimAccountsConfirmed);
  const allVisibleApprovedSelected =
    selectableApprovedItems.length > 0 &&
    selectedApprovedItems.length === selectableApprovedItems.length;
  const selectedApprovedTotalPayable = selectedApprovedItems.reduce(
    (sum, item) => sum + getClaimPayableAmount(item.raw),
    0
  );

  const applyUpdatedClaimToState = (updatedClaim) => {
    if (!updatedClaim?._id) return;
    const targetId = String(updatedClaim._id);
    setExpenseClaims((prev) =>
      prev.map((c) => (String(c._id) === targetId ? { ...c, ...updatedClaim } : c))
    );
    setDetailItem((prev) =>
      prev && String(prev.raw?._id || prev._id) === targetId
        ? { ...prev, raw: { ...prev.raw, ...updatedClaim } }
        : prev
    );
  };

  const runConfirmSingleClaim = async (item) => {
    const id = String(item?._id || '');
    if (!id || confirmingClaimIds[id]) return;
    setConfirmingClaimIds((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await api.post(`/expense/claims/${id}/accounts-confirm`);
      if (res.data?.data) {
        applyUpdatedClaimToState(res.data.data);
      }
      toast.success('Claim confirmed for payment. Employee editing is now locked.');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to confirm claim.');
    } finally {
      setConfirmingClaimIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const runUnconfirmSingleClaim = async (item) => {
    const id = String(item?._id || '');
    if (!id || confirmingClaimIds[id]) return;
    if (!isClaimAccountsConfirmed(item)) {
      toast.error('Only confirmed claims can have their confirmation removed.');
      return;
    }
    setConfirmingClaimIds((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await api.post(`/expense/claims/${id}/accounts-unconfirm`);
      if (res.data?.data) {
        applyUpdatedClaimToState(res.data.data);
      }
      toast.success('Confirmation removed. Employee can edit this claim again.');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to remove confirmation.');
    } finally {
      setConfirmingClaimIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const runBulkConfirmClaims = async (itemsToConfirm) => {
    if (!Array.isArray(itemsToConfirm) || itemsToConfirm.length === 0) {
      toast.error('Please select at least one unconfirmed claim to confirm.');
      return;
    }
    setBulkConfirming(true);
    try {
      const claimIds = itemsToConfirm.map((i) => String(i._id));
      const res = await api.post('/expense/claims/accounts-confirm-bulk', { claimIds });
      const updatedList = Array.isArray(res.data?.data) ? res.data.data : [];
      if (updatedList.length > 0) {
        const byId = new Map(updatedList.map((c) => [String(c._id), c]));
        setExpenseClaims((prev) =>
          prev.map((c) => (byId.has(String(c._id)) ? { ...c, ...byId.get(String(c._id)) } : c))
        );
      }
      toast.success(`${updatedList.length || claimIds.length} claim(s) confirmed for payment!`);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to confirm selected claims.');
    } finally {
      setBulkConfirming(false);
    }
  };

  const handleConfirmSingleClaim = (item) => {
    const id = String(item?._id || '');
    if (!id || confirmingClaimIds[id]) return;
    setConfirmActionDialog({ mode: 'confirm_single', item });
  };

  const handleUnconfirmSingleClaim = (item) => {
    const id = String(item?._id || '');
    if (!id || confirmingClaimIds[id]) return;
    if (!isClaimAccountsConfirmed(item)) {
      toast.error('Only confirmed claims can have their confirmation removed.');
      return;
    }
    setConfirmActionDialog({ mode: 'revert_single', item });
  };

  const handleBulkConfirmClaims = () => {
    if (selectedConfirmableItems.length === 0) {
      toast.error('Please select at least one unconfirmed claim to confirm.');
      return;
    }
    setConfirmActionDialog({ mode: 'confirm_bulk', items: [...selectedConfirmableItems] });
  };

  const executeConfirmActionDialog = async () => {
    const dlg = confirmActionDialog;
    if (!dlg) return;
    if (dlg.mode === 'confirm_single' && dlg.item) {
      await runConfirmSingleClaim(dlg.item);
    } else if (dlg.mode === 'revert_single' && dlg.item) {
      await runUnconfirmSingleClaim(dlg.item);
    } else if (dlg.mode === 'confirm_bulk' && Array.isArray(dlg.items)) {
      await runBulkConfirmClaims(dlg.items);
    }
    setConfirmActionDialog(null);
  };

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
    if (selectedPayableItems.length === 0) {
      toast.error('Please select at least one approved/payable claim to mark as paid.');
      return;
    }
    const uniqueApplicants = [...new Set(selectedPayableItems.map((i) => i.applicant).filter(Boolean))];
    const totalReq = selectedPayableItems.reduce((s, i) => s + Number(i.raw?.grandRequested || i.raw?.amount || 0), 0);
    const totalAllowed = selectedPayableItems.reduce((s, i) => s + Number(i.raw?.grandAllowed || 0), 0);
    const totalPayable = selectedPayableItems.reduce((s, i) => s + getClaimPayableAmount(i.raw), 0);

    openActionModal(
      {
        _id: 'BULK_PAY',
        category: 'accounts',
        type: 'accounts_expense',
        isBulkPay: true,
        bulkItems: selectedPayableItems,
        title: `${selectedPayableItems.length} Approved Expense Claim${selectedPayableItems.length > 1 ? 's' : ''} • ₹${totalPayable.toLocaleString('en-IN')}`,
        applicant:
          uniqueApplicants.length === 1
            ? uniqueApplicants[0]
            : `${uniqueApplicants.length} Employees (${uniqueApplicants.slice(0, 3).join(', ')}${uniqueApplicants.length > 3 ? ` +${uniqueApplicants.length - 3} more` : ''})`,
        details: `${selectedPayableItems.length} Claim(s) Selected • Req: ₹${totalReq.toLocaleString('en-IN')} • Allowed: ₹${totalAllowed.toLocaleString('en-IN')}`,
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
                : isStoreOnlyAdmin
                  ? 'Store Admin Authorization Queue. Review and action all Store Team Lead material requests, returns, splits, exchanges, merges, and physical closures.'
                  : `Review and approve pending request queues for ${isHRAdmin ? 'HR Expense Reviews' : 'Accounts & Claims'}.`}
          </p>
        </div>

        <div className="relative z-10 flex flex-wrap items-center gap-3">
          <button
            onClick={() => {
              loadedTabsRef.current.clear();
              lastTabFilterKeyRef.current = {};
              fetchPendingData(selectedCompanyId, activeTab, true, activeServerFilters);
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
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
          {(isSuperAdmin || isCompanyAdmin) && (
            <button
              onClick={() => setActiveTab('all')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'all' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <Layers size={15} />
              All Approvals ({(expenseMeta.loaded ? (expenseMeta.pendingTotal + expenseMeta.approvedTotal + allAccountClaimItems.length) : allExpenseClaimItems.length) + (canViewRmPendingTab ? (rmMeta.loaded ? rmMeta.total : allRmPendingItems.length) : 0) + storeBadgeCount + accMatBadgeCount})
            </button>
          )}

          {canViewExpenseTab && (
            <button
              onClick={() => setActiveTab('expense_claims')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'expense_claims' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <DollarSign size={15} />
              Expense Claims ({expenseMeta.loaded ? (expenseMeta.pendingTotal + allAccountClaimItems.length) : pendingApprovalClaimItems.length})
            </button>
          )}

          {canViewExpenseTab && ((expenseMeta.loaded ? expenseMeta.approvedTotal : approvedPendingPaymentItems.length) > 0 || (expenseMeta.accountsApprovalRequired !== false && !(allExpenseClaimItems.length > 0 && allExpenseClaimItems.every(i => i.isDirectPay || i.raw?.permissions?.accountsApprovalRequired === false)))) && (
            <button
              onClick={() => setActiveTab('approved_claims')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'approved_claims' ? 'bg-teal-600 text-white shadow-lg shadow-teal-100' : 'bg-teal-50/70 text-teal-800 hover:bg-teal-100/80 border border-teal-200/60'}`}
            >
              <CheckCircle2 size={15} />
              Approved • Payment Pending ({expenseMeta.loaded ? expenseMeta.approvedTotal : approvedPendingPaymentItems.length})
            </button>
          )}

          {canViewRmPendingTab && (
            <button
              onClick={() => setActiveTab('rm_pending_claims')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'rm_pending_claims' ? 'bg-amber-600 text-white shadow-lg shadow-amber-100' : 'bg-amber-50/80 text-amber-800 hover:bg-amber-100/80 border border-amber-200/70'}`}
            >
              <Users size={15} />
              Reporting Manager Pending ({rmMeta.loaded ? rmMeta.total : allRmPendingItems.length})
            </button>
          )}

          {canViewOtherApprovalsTab && (
            <button
              onClick={() => setActiveTab('other_approvals')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'other_approvals' ? 'bg-violet-600 text-white shadow-lg shadow-violet-100' : 'bg-violet-50/80 text-violet-800 hover:bg-violet-100/80 border border-violet-200/70'}`}
            >
              <ShieldCheck size={15} />
              Other Approvals ({otherApprovalsPendingCount})
            </button>
          )}

          {canViewStoreTab && (
            <button
              onClick={() => setActiveTab('store')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'store' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <ArrowRightLeft size={15} />
              Store & Material ({storeBadgeCount})
            </button>
          )}

          {canViewStoreHistoryTab && (
            <button
              onClick={() => setActiveTab('store_history')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'store_history' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <History size={15} />
              Store History{storeHistoryBadgeCount !== null ? ` (${storeHistoryBadgeCount})` : ''}
            </button>
          )}

          {canViewAccountMaterialsTab && (
            <button
              onClick={() => setActiveTab('account_materials')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'account_materials' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <Package size={15} />
              Account Material ({accMatBadgeCount})
            </button>
          )}

          {canViewAccountMaterialHistoryTab && (
            <button
              onClick={() => setActiveTab('account_materials_history')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'account_materials_history' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <History size={15} />
              Material History ({accMatHistoryBadgeCount})
            </button>
          )}

          {canViewExpenseHistoryTab && (
            <button
              onClick={() => setActiveTab('expense_history')}
              className={`px-5 py-2.5 rounded-2xl font-bold text-xs transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'expense_history' ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-100' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <History size={15} />
              Expense History ({historyMeta.unfilteredTotal !== null ? historyMeta.unfilteredTotal : ((historyMeta.loaded || historyMeta.countLoaded) ? historyMeta.total : allExpenseHistoryItems.length)})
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
          {activeTab !== 'other_approvals' && (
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
          )}
        </div>
      </div>



      {/* Advanced Collapsible Filter Panel */}
      <AnimatePresence>
        {showAdvancedFilters && activeTab !== 'other_approvals' && (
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
                        : (activeTab === 'store_history' || activeTab === 'account_materials_history')
                          ? [
                              { value: 'PAID', label: 'Approved / Completed', icon: CheckCircle2, iconColor: 'text-emerald-600' },
                              { value: 'REJECTED', label: 'Rejected / Cancelled', icon: XCircle, iconColor: 'text-rose-600' },
                            ]
                        : activeTab === 'approved_claims'
                          ? [
                              ...(isTwoApprovalEnabled
                                ? [{ value: 'ACCOUNTS_APPROVED', label: 'Approved • Payment Pending', icon: CheckCircle2, iconColor: 'text-teal-600' }]
                                : []),
                              { value: 'CONFIRMED', label: 'Confirm', icon: ShieldCheck, iconColor: 'text-emerald-600' },
                            ]
                          : activeTab === 'rm_pending_claims'
                            ? [
                                { value: 'RM_PENDING', label: 'Reporting Manager Pending', icon: Clock, iconColor: 'text-amber-600' },
                              ]
                            : activeTab === 'expense_claims'
                            ? [
                                { value: 'PENDING_APPROVAL', label: 'Pending', icon: Clock, iconColor: 'text-amber-600' },
                                { value: 'CONFIRMED', label: 'Confirm', icon: ShieldCheck, iconColor: 'text-emerald-600' },
                              ]
                            : [
                                { value: 'PENDING_APPROVAL', label: 'Pending', icon: Clock, iconColor: 'text-amber-600' },
                                { value: 'CONFIRMED', label: 'Confirm', icon: ShieldCheck, iconColor: 'text-emerald-600' },
                                ...(isTwoApprovalEnabled
                                  ? [{ value: 'ACCOUNTS_APPROVED', label: 'Approved • Payment Pending', icon: CheckCircle2, iconColor: 'text-teal-600' }]
                                  : []),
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
      {activeTab === 'other_approvals' && canViewOtherApprovalsTab ? (
        <OtherApprovalsTab
          selectedCompanyId={selectedCompanyId}
          canAction={canActionOtherApprovals}
          isHRAdmin={isHRAdmin}
          externalSearch={searchTerm}
          onPendingCountChange={setOtherApprovalsPendingCount}
        />
      ) : loading ? (
        <div className="bg-white rounded-3xl p-16 text-center border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-3">
          <div className="w-10 h-10 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-bold text-slate-500">Loading pending requests queue...</p>
        </div>
      ) : displayItems.length === 0 ? (
        <div className="bg-white rounded-3xl p-16 text-center border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-3">
          <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 size={32} />
          </div>
          <h3 className="text-lg font-bold text-slate-900 m-0">
            {activeTab === 'expense_history'
              ? 'No Expense History Found'
              : activeTab === 'store_history'
                ? 'No Store History Found'
                : activeTab === 'account_materials_history'
                  ? 'No Material History Found'
                  : activeTab === 'approved_claims'
                    ? 'No Approved Claims Pending Payment!'
                    : activeTab === 'rm_pending_claims'
                      ? 'No Reporting Manager Pending Claims!'
                      : 'All Pending Approvals Cleared!'}
          </h3>
          <p className="text-xs font-medium text-slate-400 max-w-sm">
            {activeTab === 'expense_history'
              ? 'There are currently no approved or rejected expense claims recorded.'
              : activeTab === 'store_history'
                ? 'There are currently no completed, approved, or rejected store material requests recorded.'
                : activeTab === 'account_materials_history'
                  ? 'There are currently no processed DC FOC or Invoice material conversion records.'
                  : activeTab === 'approved_claims'
                    ? 'There are currently no approved expense claims awaiting payment.'
                    : activeTab === 'rm_pending_claims'
                      ? 'There are currently no claims waiting on Reporting Manager approval.'
                      : 'There are currently no pending approval requests matching your selection.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Bulk Pay Toolbar for Payable Claims */}
          {selectableApprovedItems.length > 0 && (activeTab === 'approved_claims' || activeTab === 'expense_claims' || activeTab === 'all') && (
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
                      : selectableApprovedItems.some((i) => i.isDirectPay || i.raw?.permissions?.accountsApprovalRequired === false)
                        ? `Select All (${selectableApprovedItems.length})`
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

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleBulkConfirmClaims}
                  disabled={bulkConfirming || selectedConfirmableItems.length === 0}
                  className={`px-4 py-2 rounded-xl font-bold text-xs shadow-sm transition-all flex items-center gap-1.5 active:scale-95 cursor-pointer ${
                    allSelectedConfirmed
                      ? 'bg-yellow-400 text-yellow-950 border border-yellow-500 shadow-yellow-200 cursor-default'
                      : 'bg-amber-500 hover:bg-amber-600 disabled:opacity-45 disabled:cursor-not-allowed text-white shadow-amber-200'
                  }`}
                >
                  {bulkConfirming ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}
                  {allSelectedConfirmed
                    ? `Confirmed (${selectedApprovedItems.length})`
                    : selectedConfirmableItems.length > 0
                      ? `Confirm Selected (${selectedConfirmableItems.length})`
                      : 'Confirm Selected'}
                </button>

                <button
                  type="button"
                  onClick={openBulkPayModal}
                  disabled={selectedPayableItems.length === 0}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white rounded-xl font-bold text-xs shadow-sm shadow-emerald-200 transition-all flex items-center gap-1.5 active:scale-95 cursor-pointer"
                >
                  <CheckCircle2 size={15} />
                  {selectedPayableItems.length > 0
                    ? `Mark Selected as Paid (${selectedPayableItems.length})`
                    : 'Mark Selected as Paid'}
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {visibleItems.map((item) => {
            const isSelectableApproved = isSelectableExpenseClaim(item);
            const isCardSelected = isSelectableApproved && selectedApprovedIdSet.has(String(item._id));
            const isCardConfirmed = isClaimAccountsConfirmed(item);
            return (
            <div
              key={item._id}
              onClick={() => setDetailItem(item)}
              className={`bg-white rounded-3xl p-6 shadow-sm hover:shadow-xl transition-shadow flex flex-col justify-between space-y-4 group cursor-pointer relative ${
                isCardConfirmed
                  ? isCardSelected
                    ? 'border-2 border-yellow-500 ring-2 ring-yellow-300 bg-yellow-50/30'
                    : 'border-2 border-yellow-400 ring-2 ring-yellow-200/80 bg-yellow-50/20'
                  : isCardSelected
                    ? 'border border-emerald-500 ring-2 ring-emerald-200 bg-emerald-50/20'
                    : 'border border-slate-200/80 hover:border-indigo-300'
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
                        title="Select claim for confirm / bulk payment"
                        aria-label={`Select ${item.empCode || item.title}`}
                        className="w-4 h-4 rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500 cursor-pointer accent-emerald-600 shrink-0"
                      />
                    )}
                    <span className={`text-[10px] font-extrabold px-3 py-1 rounded-full tracking-wider border ${
                      item.type === 'rm_pending_expense'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : isCardConfirmed
                          ? 'bg-yellow-100 text-yellow-900 border-yellow-400'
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
                            : isCardConfirmed
                              ? '🔒 Confirmed for Payment'
                              : item.type === 'accounts_expense'
                                ? ((item.isAccountsApproved || String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED')
                                  ? '✅ Approved • Payment Pending'
                                  : (item.isDirectPay || item.raw?.permissions?.accountsApprovalRequired === false)
                                    ? '⏳ Accounts Pending'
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
                    {isCardConfirmed && item.type === 'accounts_expense' && item.raw?.permissions?.canAccountsUnconfirm !== false && (
                      <button
                        type="button"
                        disabled={Boolean(confirmingClaimIds[String(item._id)])}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleUnconfirmSingleClaim(item);
                        }}
                        title="Revert payment confirmation"
                        aria-label="Revert payment confirmation"
                        className="p-1 rounded-lg bg-yellow-100 hover:bg-yellow-200 text-yellow-900 border border-yellow-400 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {confirmingClaimIds[String(item._id)] ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
                      </button>
                    )}
                  </div>
                </div>

                {/* Title & Applicant */}
                <h4 className="text-base font-bold text-slate-900 group-hover:text-indigo-600 transition-colors leading-snug m-0">
                  {item.title}
                </h4>
                <p className="text-xs font-bold text-slate-500 mt-1">
                  By: <span className="text-slate-800">{item.applicant}</span> ({item.empCode})
                </p>

                {item.type === 'rm_pending_expense' && (() => {
                  const vpSlots = Array.isArray(item.raw?.managerApproval?.approvers) ? item.raw.managerApproval.approvers : [];
                  if (vpSlots.length > 0) {
                    const approvedCnt = vpSlots.filter((s) => String(s?.status || '').toUpperCase() === 'APPROVED').length;
                    return (
                      <div className="mt-2.5 px-3 py-2 rounded-xl bg-indigo-50/80 border border-indigo-200/80 space-y-1.5 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-indigo-800">
                            {vpSlots.length > 1 ? `Cross-VP Approvals (${approvedCnt}/${vpSlots.length})` : 'Dept. VP Approval'}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {vpSlots.map((slot, sIdx) => {
                            const st = String(slot?.status || 'PENDING').toUpperCase();
                            const sName = (slot?.approver && typeof slot.approver === 'object' ? slot.approver.name : '') || slot?.approverName || 'Dept. VP';
                            const cls = st === 'APPROVED'
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                              : st === 'REJECTED'
                                ? 'bg-rose-100 text-rose-800 border-rose-200'
                                : 'bg-amber-100 text-amber-800 border-amber-200';
                            const icon = st === 'APPROVED' ? '✓' : st === 'REJECTED' ? '✕' : '⏳';
                            return (
                              <span key={`rm_vp_${item._id}_${sIdx}`} className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${cls}`}>
                                {icon} {sName} ({st})
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div className="mt-2.5 px-3 py-2 rounded-xl bg-amber-50/90 border border-amber-200/80 flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-amber-800">Reporting Manager:</span>
                      <span className="font-extrabold text-amber-950 truncate">
                        {item.reportingManagerName}
                        {item.reportingManagerCode ? ` (${item.reportingManagerCode})` : ''}
                      </span>
                    </div>
                  );
                })()}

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
                    const isAccApprovedStep =
                      item.type === 'accounts_expense' &&
                      (item.isAccountsApproved ||
                        String(item.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
                        String(item.raw?.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT');
                    const isExpensePaidStep =
                      isAccApprovedStep ||
                      (item.type === 'accounts_expense' &&
                        (item.isDirectPay || item.raw?.permissions?.accountsApprovalRequired === false));
                    const isFinalChecklistCard =
                      (item.type === 'material' && ['ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(item.raw?.status)) ||
                      (item.type === 'return' && item.raw?.status === 'ready_for_return_checklist');
                    const isHandlerDeclinedMat =
                      item.type === 'material' &&
                      (item.raw?.handlerRejected === true ||
                        ['declined', 'rejected'].includes(String(item.raw?.handlerStatus || '').toLowerCase()));
                    const isStoreDirectDispatchMat =
                      item.type === 'material' &&
                      ['mgt_approved', 'ready_for_dispatch', 'store_accepted'].includes(item.raw?.status) &&
                      !isHandlerDeclinedMat;
                    const isPhase2StoreCard =
                      ['split', 'exchange', 'merge'].includes(item.type) &&
                      item.raw?.status === 'store_accepted';

                    if (isFinalChecklistCard) {
                      const fcType = (item.type === 'return' || item.raw?.status === 'ready_for_return_checklist') ? 'RETURN' : 'DISPATCH';
                      return (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openFinalChecklistModal(item, fcType, item.raw?.storeTaskId || null);
                          }}
                          className="flex-1 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs shadow-md shadow-indigo-100 transition-all flex items-center justify-center gap-1.5 active:scale-95"
                        >
                          <ShieldCheck size={15} />
                          Open Final Checklist
                        </button>
                      );
                    }

                    if (isHandlerDeclinedMat) {
                      return (
                        <>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setHandlerActionModal({ item, mode: 'direct_dispatch', handlerId: '', otherHandlerName: '', remarks: '' });
                            }}
                            className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-md shadow-emerald-100 transition-all flex items-center justify-center gap-1.5 active:scale-95"
                          >
                            <CheckCircle2 size={15} />
                            Direct Dispatch
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setHandlerActionModal({ item, mode: 'assign_handler', handlerId: '', otherHandlerName: '', remarks: '' });
                            }}
                            className="flex-1 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs shadow-md shadow-indigo-100 transition-all flex items-center justify-center gap-1.5 active:scale-95"
                          >
                            <Users size={15} />
                            New Handler
                          </button>
                        </>
                      );
                    }

                    const showRejectBtn =
                      (!isAccApprovedStep || isSuperAdmin) &&
                      !isPhase2StoreCard &&
                      !(isStoreDirectDispatchMat && item.raw?.status === 'ready_for_dispatch');
                    return (
                      <>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isStoreDirectDispatchMat) {
                              openStoreDispatchModal(item);
                            } else {
                              openActionModal(item, isExpensePaidStep ? 'pay' : 'approve');
                            }
                          }}
                          className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-md shadow-emerald-100 transition-all flex items-center justify-center gap-1.5 active:scale-95"
                        >
                          <CheckCircle2 size={15} />
                          {isStoreDirectDispatchMat
                            ? 'Process Dispatch'
                            : isPhase2StoreCard
                              ? 'Scan Barcode (Phase 2)'
                              : item.type === 'return'
                                ? 'Process Return'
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
            </div>
            );
          })}
          </div>

          {/* Pagination Footer: Numbered Pagination for Store / Account Material / History tabs, Load More for remaining tabs */}
          {isNumberedPaginatedTab ? (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white rounded-2xl border border-slate-200/80 px-5 py-3.5 shadow-xs">
              <p className="text-xs font-bold text-slate-500 m-0">
                Showing{' '}
                <span className="text-slate-900 font-extrabold">
                  {totalForCurrentTab === 0 ? 0 : (activeTabPage - 1) * PAGE_SIZE + 1}–{Math.min((activeTabPage - 1) * PAGE_SIZE + visibleItems.length, totalForCurrentTab)}
                </span>{' '}
                of <span className="text-indigo-700 font-extrabold">{totalForCurrentTab}</span> item{totalForCurrentTab === 1 ? '' : 's'}
                <span className="text-slate-400 mx-1.5">•</span>
                Page <span className="text-slate-900 font-extrabold">{activeTabPage}</span> of{' '}
                <span className="text-slate-900 font-extrabold">{totalPagesForTab}</span>
              </p>

              <div className="flex items-center gap-1.5 flex-wrap justify-center">
                {loadingMore && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 mr-1">
                    <Loader2 size={13} className="animate-spin" />
                    Loading...
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => handlePageChange(activeTabPage - 1)}
                  disabled={activeTabPage <= 1 || loadingMore}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed text-slate-700 text-xs font-extrabold transition-all cursor-pointer"
                >
                  Prev
                </button>

                {getPaginationWindow(activeTabPage, totalPagesForTab).map((p, idx) =>
                  p === '...' ? (
                    <span key={`ellipsis-${idx}`} className="px-2 text-xs font-bold text-slate-400">
                      ...
                    </span>
                  ) : (
                    <button
                      key={`page-${p}`}
                      type="button"
                      onClick={() => handlePageChange(p)}
                      disabled={loadingMore}
                      className={`min-w-[32px] h-8 px-2.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                        p === activeTabPage
                          ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-200'
                          : 'bg-slate-50 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 border border-slate-200'
                      }`}
                    >
                      {p}
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={() => handlePageChange(activeTabPage + 1)}
                  disabled={activeTabPage >= totalPagesForTab || loadingMore}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed text-slate-700 text-xs font-extrabold transition-all cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white rounded-2xl border border-slate-200/80 px-5 py-3.5 shadow-xs">
              <p className="text-xs font-bold text-slate-500 m-0">
                Showing <span className="text-slate-900 font-extrabold">{visibleItems.length}</span> of{' '}
                <span className="text-indigo-700 font-extrabold">{totalForCurrentTab}</span> item{totalForCurrentTab === 1 ? '' : 's'}
              </p>
              {hasMoreForTab ? (
                <button
                  type="button"
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                  className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-extrabold shadow-sm shadow-indigo-200 transition-all flex items-center gap-2 active:scale-95 cursor-pointer"
                >
                  {loadingMore ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      Loading next {PAGE_SIZE}...
                    </>
                  ) : (
                    <>
                      Load More (Next {Math.min(PAGE_SIZE, Math.max(1, totalForCurrentTab - visibleItems.length))})
                    </>
                  )}
                </button>
              ) : (
                <span className="text-[11px] font-bold text-emerald-600">All items loaded</span>
              )}
            </div>
          )}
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
                        ? ((detailItem.isMaterialRequest || detailItem.type?.startsWith('close_request'))
                            ? (detailItem.statusBadge
                                ? `${detailItem.isRejected ? '❌' : '✅'} ${detailItem.statusBadge}`
                                : (detailItem.isRejected ? '❌ Rejected Material Conversion' : '✅ Approved Material Conversion'))
                            : (detailItem.isRejected ? '❌ Rejected Expense Claim' : '✅ Approved Expense Claim'))
                        : detailItem.type === 'rm_pending_expense'
                          ? `👤 Pending Reporting Manager (${detailItem.reportingManagerName || 'Manager'})`
                          : detailItem.category === 'hr' ? '👥 HR Expense Review' :
                          (detailItem.category === 'store' || detailItem.isMaterialRequest || detailItem.type?.startsWith('close_request') || detailItem.type === 'material') ? '📦 Material Movement Request' :
                            (detailItem.type === 'disburse_claim' || detailItem.raw?.paymentStatus === 'AWAITING_DISBURSEMENT' || detailItem.raw?.status === 'ACCOUNTS_APPROVED')
                              ? '⏳ Awaiting Disbursement'
                              : (detailItem.isDirectPay || detailItem.raw?.permissions?.accountsApprovalRequired === false)
                                ? '⏳ Accounts Pending'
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

                                {/* Per-Unit Customer & Printer Details */}
                                {Array.isArray(mat.units) && mat.units.length > 0 && (
                                  <div className="pt-2 border-t border-slate-200/60 space-y-1.5">
                                    <span className="text-[10px] font-bold text-slate-500 block">Unit Customer & Printer Details:</span>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                      {mat.units.map((u, uIdx) => {
                                        const uCust = String(u?.customerName || '').trim();
                                        const uP = u?.printerInfo || {};
                                        const uType = String(uP.printerType || u?.printerType || '').trim();
                                        const uSn = String(uP.serialNumber || u?.serialNumber || '').trim();
                                        const uBc = String(uP.barcode || u?.barcode || '').trim();
                                        const assignedBc = Array.isArray(mat.barcodes) && mat.barcodes[uIdx]
                                          ? (typeof mat.barcodes[uIdx] === 'object' ? mat.barcodes[uIdx].barcode : mat.barcodes[uIdx])
                                          : '';
                                        if (!uCust && !uType && !uSn && !uBc) return null;
                                        return (
                                          <div key={uIdx} className="p-2.5 bg-white rounded-xl border border-slate-200 text-[11px] space-y-0.5">
                                            <div className="font-extrabold text-indigo-700">
                                              Unit #{uIdx + 1}{assignedBc ? ` • Barcode: ${assignedBc}` : ''}
                                            </div>
                                            {uCust && <div className="text-slate-800 font-bold">Customer: <span className="text-indigo-800">{uCust}</span></div>}
                                            {uType && <div className="text-slate-600">Printer Type: <span className="font-bold text-slate-800">{uType}</span></div>}
                                            {uSn && <div className="text-slate-600">Serial No.: <span className="font-mono font-bold text-slate-800">{uSn}</span></div>}
                                            {uBc && <div className="text-slate-600">Printer Barcode: <span className="font-mono font-bold text-slate-800">{uBc}</span></div>}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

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
                                href={getViewableProofUrl(d, d.name || `Document_${dIdx + 1}.pdf`)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => openProofDocument(d, d.name || `Document_${dIdx + 1}.pdf`, e)}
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
                        <p className="text-slate-500 font-bold m-0">Assigned Handler: <span className="text-slate-800 font-extrabold">{safeText(detailItem.raw?.returnHandler?.fullName || detailItem.raw?.returnHandler?.name || detailItem.raw?.returnHandler) || (detailItem.raw?.otherHandlerName ? `${detailItem.raw.otherHandlerName} (External)` : 'Unassigned (Direct Return)')}</span></p>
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

                  {/* ── Category 5: Material Close / Conversion (DC FOC, Invoice, DC Internal) — Full Mobile-Parity Request Details ── */}
                  {(detailItem.type === 'close_request_accounts' || detailItem.type === 'close_request_store') && (() => {
                    const r = detailItem.raw || {};
                    const reqObj = typeof r.requester === 'object' ? r.requester : null;
                    const reqName = safeText(reqObj?.fullName || reqObj?.name || detailItem.applicant) || 'Requester Staff';
                    const reqEmpId = reqObj?.employeeId || reqObj?.employeeIdCode || '';
                    const reqDept = typeof reqObj?.department === 'object' ? (reqObj.department?.name || '') : (reqObj?.department && !/^[0-9a-fA-F]{24}$/.test(String(reqObj.department)) ? String(reqObj.department) : '');
                    const reqRole = reqObj?.designation || (reqObj?.role ? String(reqObj.role).replace(/_/g, ' ').toUpperCase() : '');
                    const tlName = safeText(r.teamLead?.fullName || r.teamLead?.name);
                    const mgtName = safeText(r.managementApprover?.fullName || r.managementApprover?.name);
                    const storeName = safeText(r.store?.fullName || r.store?.name);
                    const approvedByName = safeText(r.approvedBy?.fullName || r.approvedBy?.name);
                    const fmtDT = (d) => d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'N/A';
                    const fmtD = (d) => d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
                    const stageLabel =
                      r.status === 'pending' ? (r.documentType === 'DC Internal' ? 'Pending Team Lead Approval' : 'Pending Management Approval')
                      : r.status === 'pending_accounts_approval' ? 'Pending Accounts Audit & Approval'
                      : r.status === 'pending_store_acceptance' ? 'Accounts Approved — Pending Store Physical Acceptance'
                      : r.status === 'approved' || r.status === 'closed' ? `Completed (Converted to ${r.documentType || 'Document'})`
                      : r.status === 'rejected' ? 'Rejected'
                      : r.status === 'cancelled' ? 'Cancelled'
                      : (r.status || 'Pending');
                    // Super Admin, Company Admin, Store Admin, and Accounts Admin can see uploaded Invoice No. & PDF/Images
                    const uAdminTypeInv = String(user?.departmentAdminType || user?.adminType || '').toLowerCase().trim();
                    const isDeptStoreOrAccounts = userRole === 'department_admin' && ['store', 'warehouse', 'accounts', 'account', 'finance'].includes(uAdminTypeInv);
                    const canSeeUploadedInvoice = isSuperAdmin || isCompanyAdmin || isStoreAdmin || isAccountAdmin || isDeptStoreOrAccounts;
                    const invDocs = !canSeeUploadedInvoice
                      ? []
                      : (() => {
                          const list = [];
                          const seen = new Set();
                          const pushDoc = (f, fallbackName) => {
                            if (!f) return;
                            const u = typeof f === 'string' ? f.trim() : String(f.url || f.fileUrl || '').trim();
                            if (!u || u === 'N/A' || seen.has(u)) return;
                            seen.add(u);
                            list.push({
                              name: (typeof f === 'object' && f.name) ? f.name : fallbackName,
                              url: u,
                              type: (typeof f === 'object' && f.type) ? f.type : '',
                            });
                          };
                          if (Array.isArray(r.invoiceFiles)) {
                            r.invoiceFiles.forEach((f, idx) => pushDoc(f, r.invoiceNumber ? `Invoice-${r.invoiceNumber}` : `Tax_Invoice_${idx + 1}.pdf`));
                          }
                          if (r.invoiceUrl) {
                            pushDoc({ url: r.invoiceUrl, name: r.invoiceNumber ? `Invoice-${r.invoiceNumber}.pdf` : 'Tax_Invoice.pdf' }, 'Tax_Invoice.pdf');
                          }
                          if (list.length === 0 && Array.isArray(r.documents)) {
                            r.documents.forEach((d, idx) => {
                              const dType = String(d?.type || '').toLowerCase();
                              const dName = String(d?.name || '').toLowerCase();
                              if (dType === 'invoice' || dName.startsWith('invoice-') || dName.includes('tax-invoice') || dName.includes('tax invoice')) {
                                pushDoc(d, `Tax_Invoice_${idx + 1}`);
                              }
                            });
                          }
                          return list;
                        })();
                    const isInvoiceConversion = String(r.documentType || '').toLowerCase() === 'invoice';
                    const jobCards = Array.isArray(r.jobCardPhotos) ? r.jobCardPhotos.filter(Boolean) : [];
                    const prevJobCards = Array.isArray(r.previousJobCardPhotos) ? r.previousJobCardPhotos.filter(Boolean) : [];
                    const warrantyForms = Array.isArray(r.warrantyFormPhotos) ? r.warrantyFormPhotos.filter(Boolean) : [];
                    const hasPrinterInfo = Boolean(r.printerInfo && (r.printerInfo.printerType || r.printerInfo.serialNumber || r.printerInfo.barcode));

                    return (
                      <div className="space-y-4">
                        {/* Rejection Banner */}
                        {(r.status === 'rejected' || r.status === 'cancelled') && (
                          <div className="p-4 bg-rose-50 rounded-2xl border border-rose-200 space-y-1 text-xs">
                            <span className="text-[11px] font-extrabold text-rose-700 tracking-wider block">
                              REQUEST {String(r.status || '').toUpperCase()}
                            </span>
                            <p className="text-rose-900 font-bold m-0">
                              Reason: {r.rejectionReason || r.remarks || 'No specific rejection reason recorded.'}
                            </p>
                            {approvedByName && <p className="text-rose-700 text-[11px] m-0">Actioned By: {approvedByName}</p>}
                            {r.updatedAt && <p className="text-rose-700 text-[11px] m-0">Updated On: {fmtDT(r.updatedAt)}</p>}
                          </div>
                        )}

                        {/* Top Summary Highlights */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          <div className="p-3.5 bg-indigo-50/60 rounded-2xl border border-indigo-200/60">
                            <span className="text-[10px] font-extrabold text-indigo-700 block mb-1">Document Type</span>
                            <span className="text-sm font-extrabold text-indigo-950">{r.documentType || 'DC FOC'}</span>
                          </div>
                          <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                            <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Barcode Serial</span>
                            <span className="text-sm font-extrabold text-slate-900 font-mono">{r.barcode || 'N/A'}</span>
                          </div>
                          <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 col-span-2 sm:col-span-1">
                            <span className="text-[10px] font-extrabold text-slate-500 block mb-1">Transaction Ref</span>
                            <span className="text-sm font-extrabold text-slate-900 font-mono">{r.transactionId || 'N/A'}</span>
                          </div>
                        </div>

                        {/* Section 1: Requester & Approval Routing */}
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2 text-xs">
                          <span className="text-[11px] font-extrabold text-indigo-700 tracking-wider block">
                            1. Requester & Approval Routing
                          </span>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <p className="text-slate-500 font-bold m-0">Initiated By: <span className="text-slate-900 font-extrabold">{reqName}{reqEmpId ? ` (${reqEmpId})` : ''}</span></p>
                            {reqDept && <p className="text-slate-500 font-bold m-0">Department: <span className="text-slate-900 font-extrabold">{reqDept}</span></p>}
                            {reqRole && <p className="text-slate-500 font-bold m-0">Designation / Role: <span className="text-slate-800">{reqRole}</span></p>}
                            <p className="text-slate-500 font-bold m-0">Customer / Client: <span className="text-slate-900 font-extrabold">{r.customerName || 'N/A'}</span></p>
                            {tlName && <p className="text-slate-500 font-bold m-0">Team Lead: <span className="text-slate-900 font-extrabold">{tlName}</span></p>}
                            {mgtName && <p className="text-slate-500 font-bold m-0">Management Approver: <span className="text-slate-900 font-extrabold">{mgtName}</span></p>}
                            {approvedByName && <p className="text-slate-500 font-bold m-0">Approved / Actioned By: <span className="text-emerald-700 font-extrabold">{approvedByName}</span></p>}
                            {storeName && <p className="text-slate-500 font-bold m-0">Store Incharge: <span className="text-slate-900 font-extrabold">{storeName}</span></p>}
                          </div>
                        </div>

                        {/* Section 2: Date & Timestamp Records */}
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2 text-xs">
                          <span className="text-[11px] font-extrabold text-emerald-700 tracking-wider block">
                            2. Date & Timestamp Records
                          </span>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <p className="text-slate-500 font-bold m-0">Request Date & Time: <span className="text-slate-900 font-extrabold">{fmtDT(r.createdAt)}</span></p>
                            {r.approvedAt && <p className="text-slate-500 font-bold m-0">Approved Date & Time: <span className="text-emerald-700 font-extrabold">{fmtDT(r.approvedAt)}</span></p>}
                            {r.dueDate && <p className="text-slate-500 font-bold m-0">Expected Return Date: <span className="text-indigo-700 font-extrabold">{fmtD(r.dueDate)}</span></p>}
                            {r.updatedAt && <p className="text-slate-500 font-bold m-0">Last Updated: <span className="text-slate-800">{fmtDT(r.updatedAt)}</span></p>}
                          </div>
                        </div>

                        {/* Section 3: Material, Barcode, Stage & Tally Info */}
                        <div className="p-4 bg-indigo-50/40 rounded-2xl border border-indigo-100/80 space-y-2 text-xs">
                          <span className="text-[11px] font-extrabold text-indigo-700 tracking-wider block">
                            3. Material, Conversion & Tally Details
                          </span>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {r.materialName && <p className="text-slate-500 font-bold m-0">Material Name: <span className="text-slate-900 font-extrabold">{r.materialName}{r.unit ? ` (${r.unit})` : ''}</span></p>}
                            {r.price !== null && r.price !== undefined && Number(r.price) > 0 && (
                              <p className="text-slate-500 font-bold m-0">Unit Rate / Value: <span className="text-slate-900 font-extrabold">₹{Number(r.price).toLocaleString('en-IN')}</span></p>
                            )}
                            {r.barcodeStatus && <p className="text-slate-500 font-bold m-0">Live Barcode Status: <span className="text-indigo-700 font-extrabold">{r.barcodeStatus}</span></p>}
                            {r.purpose && <p className="text-slate-500 font-bold m-0">Purpose: <span className="text-indigo-700 font-extrabold">{r.purpose}</span></p>}
                            <p className="text-slate-500 font-bold m-0 sm:col-span-2">Current Stage: <span className="text-indigo-700 font-extrabold">{stageLabel}</span></p>
                            {r.tallyVoucherNumber && (
                              <p className="text-slate-500 font-bold m-0 sm:col-span-2">Tally Voucher No: <span className="text-emerald-700 font-mono font-extrabold">{r.tallyVoucherNumber}</span></p>
                            )}
                            {hasPrinterInfo && (
                              <p className="text-slate-500 font-bold m-0 sm:col-span-2">
                                Printer Info: <span className="text-slate-900 font-extrabold">{[r.printerInfo.printerType, r.printerInfo.serialNumber && `SN: ${r.printerInfo.serialNumber}`, r.printerInfo.barcode && `BC: ${r.printerInfo.barcode}`].filter(Boolean).join(' • ')}</span>
                              </p>
                            )}
                          </div>
                          <div className="pt-1 border-t border-indigo-100 space-y-1">
                            <p className="text-slate-600 font-bold m-0">Requester Remarks: <span className="text-slate-800 font-medium">"{r.remarks || 'No remarks provided'}"</span></p>
                            {r.storeRemark && <p className="text-slate-600 font-bold m-0">Store Remark: <span className="text-slate-800 font-medium">"{r.storeRemark}"</span></p>}
                            {r.gps && (r.gps.address || r.gps.lat) && (
                              <p className="text-slate-600 font-bold m-0">
                                GPS Location: <span className="text-sky-700 font-medium">{r.gps.address || `${r.gps.lat}, ${r.gps.lng}`}</span>
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Section 4: Accounts Invoice Documentation (Visible ONLY to Super Admin, Company Admin, Store Admin & Accounts Admin) */}
                        {canSeeUploadedInvoice && (r.invoiceNumber || invDocs.length > 0 || isInvoiceConversion) && (
                          <div className="p-4 bg-emerald-50/60 rounded-2xl border border-emerald-200/60 space-y-2.5 text-xs">
                            <span className="text-[11px] font-extrabold text-emerald-800 tracking-wider block">
                              4. Accounts Invoice Documentation
                            </span>
                            <p className="text-slate-700 font-bold m-0">
                              Invoice / Ref No:{' '}
                              <span className={r.invoiceNumber ? 'text-emerald-900 font-extrabold' : 'text-slate-500 font-semibold'}>
                                {r.invoiceNumber || 'Not entered'}
                              </span>
                            </p>
                            {invDocs.length > 0 ? (
                              <div className="pt-1 flex flex-wrap gap-2.5">
                                {invDocs.map((doc, idx) => {
                                  const docName = doc.name || `Tax_Invoice_${idx + 1}`;
                                  const isImageDoc =
                                    String(doc.type || '').toLowerCase().startsWith('image/') ||
                                    /\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(`${doc.url || ''} ${docName}`);
                                  if (isImageDoc) {
                                    return (
                                      <a
                                        key={doc.url || idx}
                                        href={doc.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="p-2 bg-white hover:bg-emerald-50 border border-emerald-300 rounded-xl flex items-center gap-2.5 shadow-sm transition-all"
                                      >
                                        <img
                                          src={doc.url}
                                          alt={docName}
                                          className="w-12 h-12 rounded-lg object-cover border border-emerald-200 shrink-0"
                                        />
                                        <div className="min-w-0 pr-1">
                                          <p className="text-[11px] font-extrabold text-emerald-800 truncate max-w-[180px] m-0">{docName}</p>
                                          <p className="text-[10px] font-bold text-emerald-600 m-0">View Invoice Image ↗</p>
                                        </div>
                                      </a>
                                    );
                                  }
                                  return (
                                    <a
                                      key={doc.url || idx}
                                      href={getViewableProofUrl(doc.url, docName)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(e) => openProofDocument(doc.url, docName, e)}
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-emerald-100/50 border border-emerald-300 rounded-xl text-[11px] font-extrabold text-emerald-700 transition-all shadow-sm"
                                    >
                                      <FileText size={13} />
                                      <span>{docName}</span>
                                    </a>
                                  );
                                })}
                              </div>
                            ) : (
                              <p className="text-[11px] text-slate-500 m-0">
                                No invoice PDF or image was uploaded for this request.
                              </p>
                            )}
                          </div>
                        )}

                        {/* Section 5: Geo-Tagged Photos, Uploaded Documents & Parent Job Cards */}
                        <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3 text-xs">
                          <span className="text-[11px] font-extrabold text-slate-700 tracking-wider block">
                            Attached Photos, Documents & Job Cards
                          </span>

                          {Array.isArray(r.photos) && r.photos.length > 0 && (
                            <div className="space-y-1.5">
                              <span className="text-[10.5px] font-bold text-slate-500 block">Geo-Tagged Live Photos ({r.photos.length})</span>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                {r.photos.map((p, pIdx) => {
                                  const pUrl = typeof p === 'object' ? p.url : p;
                                  if (!pUrl) return null;
                                  return (
                                    <a
                                      key={`cp-${pIdx}`}
                                      href={pUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="p-2.5 bg-white hover:bg-indigo-50 border border-slate-200 rounded-xl flex items-center gap-2.5 shadow-2xs"
                                    >
                                      <img src={pUrl} alt={`Photo ${pIdx + 1}`} className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0" />
                                      <div className="min-w-0">
                                        <p className="text-[11px] font-extrabold text-indigo-700 m-0">Photo #{pIdx + 1} ↗</p>
                                        {p.capturedAt && <p className="text-[10px] text-slate-500 m-0">{fmtDT(p.capturedAt)}</p>}
                                        {p.gps?.address && <p className="text-[10px] text-slate-500 truncate m-0">{p.gps.address}</p>}
                                      </div>
                                    </a>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {Array.isArray(r.documents) && r.documents.length > 0 && (
                            <div className="space-y-1.5">
                              <span className="text-[10.5px] font-bold text-slate-500 block">Uploaded Documents ({r.documents.length})</span>
                              <div className="flex flex-wrap gap-2">
                                {r.documents.map((d, dIdx) => {
                                  const dUrl = typeof d === 'object' ? d.url : d;
                                  const dName = (typeof d === 'object' && d.name) || `Document_${dIdx + 1}`;
                                  if (!dUrl) return null;
                                  return (
                                    <a
                                      key={`cd-${dIdx}`}
                                      href={getViewableProofUrl(dUrl, dName)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(e) => openProofDocument(dUrl, dName, e)}
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-[11px] font-extrabold text-slate-700 shadow-2xs"
                                    >
                                      <FileText size={13} className="text-indigo-600" />
                                      <span>{dName}</span>
                                    </a>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {(jobCards.length > 0 || prevJobCards.length > 0 || warrantyForms.length > 0) && (
                            <div className="space-y-1.5">
                              <span className="text-[10.5px] font-bold text-slate-500 block">Job Cards & Warranty Proofs</span>
                              <div className="flex flex-wrap gap-2">
                                {jobCards.map((u, i) => (
                                  <a key={`cjc-${i}`} href={getViewableProofUrl(u, `Job_Card_${i + 1}`)} target="_blank" rel="noopener noreferrer" onClick={(e) => openProofDocument(u, `Job_Card_${i + 1}`, e)} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-indigo-50 border border-indigo-200 rounded-xl text-[11px] font-extrabold text-indigo-700 shadow-2xs">
                                    <FileText size={13} />
                                    <span>Job Card {jobCards.length > 1 ? `#${i + 1}` : ''} ↗</span>
                                  </a>
                                ))}
                                {prevJobCards.map((u, i) => (
                                  <a key={`cpjc-${i}`} href={getViewableProofUrl(u, `Prev_Job_Card_${i + 1}`)} target="_blank" rel="noopener noreferrer" onClick={(e) => openProofDocument(u, `Prev_Job_Card_${i + 1}`, e)} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-amber-50 border border-amber-200 rounded-xl text-[11px] font-extrabold text-amber-700 shadow-2xs">
                                    <FileText size={13} />
                                    <span>Prev. Job Card {prevJobCards.length > 1 ? `#${i + 1}` : ''} ↗</span>
                                  </a>
                                ))}
                                {warrantyForms.map((u, i) => (
                                  <a key={`cwf-${i}`} href={getViewableProofUrl(u, `Warranty_Form_${i + 1}`)} target="_blank" rel="noopener noreferrer" onClick={(e) => openProofDocument(u, `Warranty_Form_${i + 1}`, e)} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-emerald-50 border border-emerald-200 rounded-xl text-[11px] font-extrabold text-emerald-700 shadow-2xs">
                                    <FileText size={13} />
                                    <span>Warranty Form {warrantyForms.length > 1 ? `#${i + 1}` : ''} ↗</span>
                                  </a>
                                ))}
                              </div>
                            </div>
                          )}

                          {!(r.photos?.length || r.documents?.length || jobCards.length || prevJobCards.length || warrantyForms.length || invDocs.length) && (
                            <p className="text-slate-400 text-[11px] m-0">No photos or documents attached for this request.</p>
                          )}
                        </div>
                      </div>
                    );
                  })()}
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
                        const isDetailAccApproved =
                          detailItem.type === 'accounts_expense' &&
                          (detailItem.isAccountsApproved ||
                            String(detailItem.raw?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
                            String(detailItem.raw?.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT');
                        const isDetailPaidStep =
                          isDetailAccApproved ||
                          (detailItem.type === 'accounts_expense' &&
                            (detailItem.isDirectPay || detailItem.raw?.permissions?.accountsApprovalRequired === false));
                        const isDetailConfirmed = isClaimAccountsConfirmed(detailItem);
                        const detailIdStr = String(detailItem._id || '');
                        const showRejectBtn = !isDetailAccApproved || isSuperAdmin;
                        return (
                          <>
                            {detailItem.type === 'accounts_expense' && (
                              isDetailConfirmed ? (
                                detailItem.raw?.permissions?.canAccountsUnconfirm !== false && (
                                  <button
                                    type="button"
                                    disabled={Boolean(confirmingClaimIds[detailIdStr])}
                                    onClick={() => handleUnconfirmSingleClaim(detailItem)}
                                    className="px-3.5 sm:px-4 py-2.5 rounded-xl font-extrabold text-xs text-yellow-950 bg-yellow-400 hover:bg-yellow-500 border border-yellow-500 transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                                  >
                                    {confirmingClaimIds[detailIdStr] ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                                    <span>Remove Confirmation</span>
                                  </button>
                                )
                              ) : detailItem.raw?.permissions?.canAccountsConfirm !== false ? (
                                <button
                                  type="button"
                                  disabled={Boolean(confirmingClaimIds[detailIdStr])}
                                  onClick={() => handleConfirmSingleClaim(detailItem)}
                                  className="px-3.5 sm:px-4 py-2.5 rounded-xl font-bold text-xs text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                                >
                                  {confirmingClaimIds[detailIdStr] ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
                                  <span>Confirm</span>
                                </button>
                              ) : null
                            )}
                            {(() => {
                              const isDetailFinalChecklist =
                                (detailItem.type === 'material' && ['ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(detailItem.raw?.status)) ||
                                (detailItem.type === 'return' && detailItem.raw?.status === 'ready_for_return_checklist');
                              const isDetailHandlerDeclined =
                                detailItem.type === 'material' &&
                                (detailItem.raw?.handlerRejected === true ||
                                  ['declined', 'rejected'].includes(String(detailItem.raw?.handlerStatus || '').toLowerCase()));
                              const isDetailDirectDispatch =
                                detailItem.type === 'material' &&
                                ['mgt_approved', 'ready_for_dispatch', 'store_accepted'].includes(detailItem.raw?.status) &&
                                !isDetailHandlerDeclined;
                              const isDetailPhase2 =
                                ['split', 'exchange', 'merge'].includes(detailItem.type) &&
                                detailItem.raw?.status === 'store_accepted';

                              if (isDetailFinalChecklist) {
                                const fcType = (detailItem.type === 'return' || detailItem.raw?.status === 'ready_for_return_checklist') ? 'RETURN' : 'DISPATCH';
                                return (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const itm = detailItem;
                                      setDetailItem(null);
                                      openFinalChecklistModal(itm, fcType, itm.raw?.storeTaskId || null);
                                    }}
                                    className="px-4 sm:px-5 py-2.5 rounded-xl font-bold text-xs text-white bg-indigo-600 hover:bg-indigo-700 shadow-md shadow-indigo-100 transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    <ShieldCheck size={15} />
                                    <span>Open Final Checklist</span>
                                  </button>
                                );
                              }

                              if (isDetailHandlerDeclined) {
                                return (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const itm = detailItem;
                                        setDetailItem(null);
                                        setHandlerActionModal({ item: itm, mode: 'direct_dispatch', handlerId: '', otherHandlerName: '', remarks: '' });
                                      }}
                                      className="px-4 py-2.5 rounded-xl font-bold text-xs text-white bg-emerald-600 hover:bg-emerald-700 transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      <CheckCircle2 size={15} />
                                      <span>Direct Dispatch</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const itm = detailItem;
                                        setDetailItem(null);
                                        setHandlerActionModal({ item: itm, mode: 'assign_handler', handlerId: '', otherHandlerName: '', remarks: '' });
                                      }}
                                      className="px-4 py-2.5 rounded-xl font-bold text-xs text-white bg-indigo-600 hover:bg-indigo-700 transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      <Users size={15} />
                                      <span>Assign New Handler</span>
                                    </button>
                                  </>
                                );
                              }

                              const canShowDetailReject = showRejectBtn && !isDetailPhase2 && !(isDetailDirectDispatch && detailItem.raw?.status === 'ready_for_dispatch');
                              return (
                                <>
                                  {canShowDetailReject && (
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
                                      if (isDetailDirectDispatch) {
                                        openStoreDispatchModal(itm);
                                      } else {
                                        openActionModal(itm, isDetailPaidStep ? 'pay' : 'approve');
                                      }
                                    }}
                                    className="px-4 sm:px-5 py-2.5 rounded-xl font-bold text-xs text-white bg-emerald-600 hover:bg-emerald-700 shadow-md shadow-emerald-100 transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    <CheckCircle2 size={15} />
                                    <span>
                                      {isDetailDirectDispatch
                                        ? 'Process Dispatch'
                                        : isDetailPhase2
                                          ? 'Scan Barcode (Phase 2)'
                                          : detailItem.type === 'return'
                                            ? 'Process Return'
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
                              ? (() => {
                                const isDirect = Boolean(
                                  selectedItem.isDirectPay
                                  || selectedItem.raw?.permissions?.accountsApprovalRequired === false
                                  || (selectedItem.isBulkPay && (selectedItem.bulkItems || []).length > 0 && (selectedItem.bulkItems || []).every((i) => i.isDirectPay || i.raw?.permissions?.accountsApprovalRequired === false))
                                );
                                if (selectedItem.isBulkPay) {
                                  const cnt = selectedItem.bulkItems?.length || 0;
                                  return `${isDirect ? '' : 'Step 2: '}Mark ${cnt} Claim${cnt > 1 ? 's' : ''} as Paid`;
                                }
                                return isDirect ? 'Mark Claim as Paid' : 'Step 2: Mark Claim as Paid';
                              })()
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

                {/* Phase 2 Tally Pending Sync Gate for Split, Exchange (2-phase), and Merge (2-phase) */}
                {actionType === 'approve' && (
                  (selectedItem.type === 'split' && splitPhase === 2) ||
                  (selectedItem.type === 'exchange' && selectedItem.raw?.status === 'store_accepted' && selectedItem.raw?.newBarcodeMode !== 'existing') ||
                  (selectedItem.type === 'merge' && selectedItem.raw?.status === 'store_accepted')
                ) && isPhase1TallyPendingSync(selectedItem.raw) && (
                  <div className="p-4 bg-amber-50 border border-amber-300 rounded-2xl space-y-3 text-xs">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-extrabold text-amber-900 m-0">
                          Tally Voucher Pending Sync — Sync Required Before Phase 2
                        </p>
                        <p className="text-[11px] font-medium text-amber-800 mt-1 mb-0">
                          Phase 1 was accepted while Tally was offline. Sync Tally first to create the Stock Journal voucher and generate the new barcode, then barcode scanning will unlock automatically.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={syncingPhaseTally}
                      onClick={handleSyncPhaseTally}
                      className="w-full py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                    >
                      <RefreshCw size={14} className={syncingPhaseTally ? 'animate-spin' : ''} />
                      {syncingPhaseTally ? 'Syncing Tally Voucher...' : 'Sync Tally Now'}
                    </button>
                  </div>
                )}

                {/* Split Phase 2 Form: STRICTLY 2 FIELDS (1. Barcode Scan Only, 2. Split Remark) */}
                {selectedItem.type === 'split' && actionType === 'approve' && splitPhase === 2 && !isPhase1TallyPendingSync(selectedItem.raw) && (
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

                    {/* FIELD 1: BARCODE SCAN (Supports single or multi-child splits) */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-extrabold text-slate-800 flex items-center gap-1.5">
                          <Barcode size={16} className="text-indigo-600" />
                          1. Barcode(s) (Scan Only) <span className="text-rose-500">*</span>
                        </label>
                        <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-100">
                          Scanner Ready
                        </span>
                      </div>
                      {getSplitChildren(selectedItem.raw).map((child, cIdx) => {
                        const val = splitChildBarcodes[cIdx] ?? (cIdx === 0 ? newSplitBarcode : '');
                        return (
                          <div key={`split-child-${cIdx}`} className="space-y-1">
                            {getSplitChildren(selectedItem.raw).length > 1 && (
                              <span className="text-[11px] font-bold text-slate-600 block">
                                Child #{cIdx + 1}: {child.materialName} ({child.quantity} {child.unit})
                              </span>
                            )}
                            <div className="relative">
                              <input
                                type="text"
                                autoFocus={cIdx === 0}
                                value={val}
                                onChange={(e) => {
                                  const v = e.target.value.toUpperCase();
                                  setSplitChildBarcodes((prev) => ({ ...prev, [cIdx]: v }));
                                  if (cIdx === 0) setNewSplitBarcode(v);
                                }}
                                placeholder={`Scan printed barcode sticker${getSplitChildren(selectedItem.raw).length > 1 ? ` for child #${cIdx + 1}` : ''}...`}
                                className="w-full pl-3.5 pr-10 py-3 bg-white border-2 border-indigo-300 rounded-xl text-sm font-extrabold text-indigo-950 font-mono tracking-wider outline-none focus:border-indigo-600 shadow-sm"
                              />
                              {val && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSplitChildBarcodes((prev) => ({ ...prev, [cIdx]: '' }));
                                    if (cIdx === 0) setNewSplitBarcode('');
                                  }}
                                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
                                >
                                  <X size={14} />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      <p className="text-[10px] text-slate-500 font-medium m-0">
                        Scan the physical sticker(s) created by Tally TDL. Submitting will activate them for the requester.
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

                {/* Warranty Exchange Phase 2 Replacement Barcode Scan */}
                {selectedItem.type === 'exchange' && actionType === 'approve' && ((selectedItem.raw?.status === 'store_accepted' && !isPhase1TallyPendingSync(selectedItem.raw)) || selectedItem.raw?.newBarcodeMode === 'existing') && (
                  <div className="p-4 bg-emerald-50/70 rounded-2xl border border-emerald-200 space-y-2.5 text-xs">
                    <label className="text-xs font-extrabold text-emerald-900 flex items-center gap-1.5">
                      <Barcode size={15} className="text-emerald-600" />
                      Replacement Numeric Barcode <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={newSplitBarcode}
                      onChange={(e) => setNewSplitBarcode(e.target.value.replace(/[^0-9]/g, ''))}
                      placeholder="Scan or enter pure numeric replacement barcode..."
                      className="w-full px-3.5 py-2.5 bg-white border-2 border-emerald-300 rounded-xl text-sm font-extrabold text-emerald-950 font-mono tracking-wider outline-none focus:border-emerald-600"
                    />
                    <p className="text-[10.5px] text-emerald-700 font-medium m-0">
                      Phase 2: Confirms the physical replacement barcode, marks old barcode Exchanged, and activates this replacement unit.
                    </p>
                  </div>
                )}

                {/* Merge Phase 2 Master Barcode Scan */}
                {selectedItem.type === 'merge' && actionType === 'approve' && selectedItem.raw?.status === 'store_accepted' && !isPhase1TallyPendingSync(selectedItem.raw) && (
                  <div className="p-4 bg-indigo-50/70 rounded-2xl border border-indigo-200 space-y-2.5 text-xs">
                    <label className="text-xs font-extrabold text-indigo-900 flex items-center gap-1.5">
                      <Barcode size={15} className="text-indigo-600" />
                      New Master Numeric Barcode (Phase 2) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={newSplitBarcode}
                      onChange={(e) => setNewSplitBarcode(e.target.value.replace(/[^0-9]/g, ''))}
                      placeholder="Scan or enter pure numeric master barcode..."
                      className="w-full px-3.5 py-2.5 bg-white border-2 border-indigo-300 rounded-xl text-sm font-extrabold text-indigo-950 font-mono tracking-wider outline-none focus:border-indigo-600"
                    />
                    <p className="text-[10.5px] text-indigo-700 font-medium m-0">
                      Phase 2: Confirms the new consolidated master barcode sticker and completes the merge.
                    </p>
                  </div>
                )}

                {/* Return Inspection Condition Selector */}
                {selectedItem.type === 'return' && actionType === 'approve' && selectedItem.raw?.pendingHandlerTransfer?.status !== 'pending' && (
                  <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2 text-xs">
                    <label className="text-[11px] font-extrabold text-slate-700 block">Inspected Material Condition</label>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { value: 'good', label: 'Good' },
                        { value: 'damaged', label: 'Damaged' },
                        { value: 'needs_repair', label: 'Needs Repair' },
                      ].map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setReturnCondition(opt.value)}
                          className={`py-2 px-3 rounded-xl font-bold text-xs border transition-all ${
                            returnCondition === opt.value
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[10.5px] text-slate-500 m-0">
                      Accepting will open the Final Return Checklist to complete verification & post Tally Return voucher.
                    </p>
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

                    <div className="space-y-2">
                      <label className="text-[11px] font-bold text-slate-700 block">
                        Upload Tax Invoice Documents (Multiple PDF / Image Files Supported)
                      </label>

                      {invoiceFiles.length > 0 && (
                        <div className="space-y-1.5">
                          {invoiceFiles.map((invFile, idx) => (
                            <div
                              key={invFile.url || idx}
                              className="flex items-center justify-between p-2.5 bg-white border border-emerald-200 rounded-xl"
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                <CheckCircle2 size={15} className="text-emerald-600 flex-shrink-0" />
                                <a
                                  href={getViewableProofUrl(invFile.url, invFile.name || `Tax_Invoice_${idx + 1}.pdf`)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => openProofDocument(invFile.url, invFile.name || `Tax_Invoice_${idx + 1}.pdf`, e)}
                                  className="text-xs font-bold text-indigo-600 hover:underline truncate"
                                >
                                  {invFile.name || `Tax Invoice #${idx + 1}`}
                                </a>
                              </div>
                              <button
                                type="button"
                                onClick={() => setInvoiceFiles((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-1 text-slate-400 hover:text-rose-600 rounded-lg transition-colors ml-2 flex-shrink-0"
                                title="Remove document"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="relative">
                        <input
                          type="file"
                          id="invoice-file-upload"
                          multiple
                          accept="application/pdf,.pdf,image/*"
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
                              <span className="text-xs font-bold">Uploading tax invoice(s)...</span>
                            </>
                          ) : (
                            <>
                              <UploadCloud size={16} className="text-indigo-600" />
                              <span className="text-xs font-bold">
                                {invoiceFiles.length > 0
                                  ? `Add More Tax Invoices (PDF / Images) — ${invoiceFiles.length} attached`
                                  : 'Attach Tax Invoice(s) in PDF or Image Format'}
                              </span>
                            </>
                          )}
                        </label>
                      </div>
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
                        {(selectedItem.isDirectPay
                          || selectedItem.raw?.permissions?.accountsApprovalRequired === false
                          || (selectedItem.isBulkPay && (selectedItem.bulkItems || []).length > 0 && (selectedItem.bulkItems || []).every((i) => i.isDirectPay || i.raw?.permissions?.accountsApprovalRequired === false)))
                          ? 'Record Payment & Mark as Paid'
                          : 'Step 2: Record Payment & Mark as Paid'}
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

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-extrabold text-slate-800 block">
                          Upload Payment Confirmation Proof(s) <span className="text-rose-500">*</span>
                        </label>
                        {paymentProofs.length > 0 && (
                          <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200">
                            {paymentProofs.length} {paymentProofs.length === 1 ? 'file' : 'files'} attached
                          </span>
                        )}
                      </div>

                      {paymentProofs.length > 0 && (
                        <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
                          {paymentProofs.map((proof, idx) => {
                            const isPdf =
                              String(proof.type || '').toLowerCase().includes('pdf') ||
                              String(proof.name || '').toLowerCase().endsWith('.pdf') ||
                              String(proof.url || '').toLowerCase().includes('.pdf');
                            return (
                              <div
                                key={`${proof.url}_${idx}`}
                                className="flex items-center justify-between p-2 bg-white border border-emerald-300 rounded-xl shadow-2xs"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                                  <span className={`text-[9px] font-extrabold px-1.5 py-0.5 rounded shrink-0 ${isPdf ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-indigo-50 text-indigo-700 border border-indigo-200'}`}>
                                    {isPdf ? 'PDF' : 'IMG'}
                                  </span>
                                  <a
                                    href={getViewableProofUrl(proof, proof.name || `Payment_Proof_${idx + 1}.pdf`)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => openProofDocument(proof, proof.name || `Payment_Proof_${idx + 1}.pdf`, e)}
                                    className="text-xs font-bold text-indigo-600 hover:underline truncate"
                                  >
                                    {proof.name || `Payment Proof #${idx + 1}`}
                                  </a>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setPaymentProofs((prev) => prev.filter((_, i) => i !== idx))}
                                  className="p-1 text-slate-400 hover:text-rose-600 rounded-lg transition-colors ml-2 shrink-0 cursor-pointer"
                                  title="Remove proof"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <div className="relative">
                        <input
                          type="file"
                          id="payment-proof-file-upload"
                          accept="image/*,.pdf,application/pdf"
                          multiple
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
                              <span className="text-xs font-bold">Uploading payment confirmation proof(s)...</span>
                            </>
                          ) : (
                            <>
                              <UploadCloud size={16} className="text-emerald-600" />
                              <span className="text-xs font-bold">
                                {paymentProofs.length > 0
                                  ? 'Add More Proofs (Images / PDF)'
                                  : 'Upload Payment Confirmation Proofs (Images / PDF) *'}
                              </span>
                            </>
                          )}
                        </label>
                      </div>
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
                      (actionType === 'approve' && (
                        (selectedItem.type === 'split' && splitPhase === 2) ||
                        (selectedItem.type === 'exchange' && selectedItem.raw?.status === 'store_accepted' && selectedItem.raw?.newBarcodeMode !== 'existing') ||
                        (selectedItem.type === 'merge' && selectedItem.raw?.status === 'store_accepted')
                      ) && isPhase1TallyPendingSync(selectedItem.raw)) ||
                      (selectedItem.type === 'split' && actionType === 'approve' && splitPhase === 2 && getSplitChildren(selectedItem.raw).some((_, idx) => !String(splitChildBarcodes[idx] ?? (idx === 0 ? newSplitBarcode : '')).trim())) ||
                      (selectedItem.type === 'merge' && actionType === 'approve' && selectedItem.raw?.status === 'store_accepted' && !newSplitBarcode.trim()) ||
                      (selectedItem.type === 'accounts_expense' && actionType === 'approve' && !adminNote.trim()) ||
                      (selectedItem.type === 'accounts_expense' && actionType === 'pay' && (!paymentDate || paymentProofs.length === 0 || !adminNote.trim())) ||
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

      {/* Confirmation Box for Accounts Confirm / Bulk Confirm / Revert Confirmation */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {confirmActionDialog && (() => {
            const isRevert = confirmActionDialog.mode === 'revert_single';
            const isBulk = confirmActionDialog.mode === 'confirm_bulk';
            const busy = isBulk
              ? bulkConfirming
              : Boolean(confirmingClaimIds[String(confirmActionDialog.item?._id || '')]);
            const bulkCount = confirmActionDialog.items?.length || 0;
            return (
              <div
                className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
                onClick={() => !busy && setConfirmActionDialog(null)}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: 8 }}
                  onClick={(e) => e.stopPropagation()}
                  className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-slate-200 p-6 space-y-4"
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
                        isRevert
                          ? 'bg-amber-100 text-amber-800 border border-amber-300'
                          : 'bg-yellow-100 text-yellow-800 border border-yellow-400'
                      }`}
                    >
                      {isRevert ? <RotateCcw size={20} /> : <ShieldCheck size={20} />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="text-base font-extrabold text-slate-900 m-0">
                        {isRevert
                          ? 'Revert Payment Confirmation?'
                          : isBulk
                            ? `Confirm ${bulkCount} Selected Claim${bulkCount > 1 ? 's' : ''}?`
                            : 'Confirm Claim for Payment?'}
                      </h3>
                      <p className="text-xs font-medium text-slate-600 mt-1 mb-0 leading-relaxed">
                        {isRevert
                          ? 'Are you sure you want to remove payment confirmation for this claim? Once reverted, the employee will be able to edit this claim again.'
                          : isBulk
                            ? `Are you sure you want to confirm ${bulkCount} selected claim${bulkCount > 1 ? 's' : ''} for payment? Once confirmed, employees will not be able to edit these claims.`
                            : 'Are you sure you want to confirm this claim for payment? Once confirmed, the employee will not be able to edit the claim.'}
                      </p>
                    </div>
                  </div>

                  {!isBulk && confirmActionDialog.item && (
                    <div className="rounded-2xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs space-y-0.5">
                      <div className="font-extrabold text-slate-900">{confirmActionDialog.item.title}</div>
                      <div className="font-semibold text-slate-500">
                        By {confirmActionDialog.item.applicant} ({confirmActionDialog.item.empCode})
                      </div>
                    </div>
                  )}

                  {isBulk && Array.isArray(confirmActionDialog.items) && confirmActionDialog.items.length > 0 && (
                    <div className="rounded-2xl bg-yellow-50/70 border border-yellow-300 px-3.5 py-2.5 max-h-36 overflow-y-auto space-y-1 text-xs">
                      {confirmActionDialog.items.map((it) => (
                        <div key={it._id} className="flex items-center justify-between gap-2">
                          <span className="font-bold text-slate-800 truncate">{it.applicant} ({it.empCode})</span>
                          <span className="font-extrabold text-amber-800 shrink-0">₹{getClaimPayableAmount(it.raw).toLocaleString('en-IN')}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex justify-end gap-2.5 pt-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmActionDialog(null)}
                      className="px-4 py-2 rounded-xl font-bold text-xs text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={executeConfirmActionDialog}
                      className={`px-5 py-2 rounded-xl font-extrabold text-xs transition-all flex items-center gap-1.5 shadow-sm active:scale-95 cursor-pointer disabled:opacity-50 ${
                        isRevert
                          ? 'bg-amber-600 hover:bg-amber-700 text-white'
                          : 'bg-yellow-400 hover:bg-yellow-500 text-yellow-950 border border-yellow-500'
                      }`}
                    >
                      {busy ? <Loader2 size={14} className="animate-spin" /> : (isRevert ? <RotateCcw size={14} /> : <ShieldCheck size={14} />)}
                      {busy
                        ? 'Processing...'
                        : isRevert
                          ? 'OK, Revert Confirmation'
                          : isBulk
                            ? `OK, Confirm (${bulkCount})`
                            : 'OK, Confirm'}
                    </button>
                  </div>
                </motion.div>
              </div>
            );
          })()}
        </AnimatePresence>,
        document.body
      )}

      {/* Store Dispatch Modal (Direct Process — No Escalate option) */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {storeDispatchModal && (
            <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4">
              <motion.div
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                className="bg-white w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-3xl shadow-2xl p-6 space-y-5"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-lg font-extrabold text-slate-900 m-0">Process Store Dispatch</h3>
                    <p className="text-xs font-bold text-slate-500 mt-0.5">{storeDispatchModal.item?.title} • {storeDispatchModal.item?.applicant}</p>
                  </div>
                  <button type="button" onClick={() => !processing && setStoreDispatchModal(null)} className="p-2 bg-slate-100 rounded-xl text-slate-500 hover:text-slate-800">
                    <X size={18} />
                  </button>
                </div>

                {/* Delivery Method */}
                <div className="space-y-2 text-xs">
                  <label className="font-extrabold text-slate-700 block">Dispatch Method</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setStoreDispatchModal((p) => ({ ...p, dispatchMethod: 'direct', handlerId: '', otherHandlerName: '' }))}
                      className={`py-2.5 px-3 rounded-xl font-bold border ${storeDispatchModal.dispatchMethod === 'direct' ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-slate-50 text-slate-700 border-slate-200'}`}
                    >
                      Direct to Requester
                    </button>
                    <button
                      type="button"
                      onClick={() => setStoreDispatchModal((p) => ({ ...p, dispatchMethod: 'handler' }))}
                      className={`py-2.5 px-3 rounded-xl font-bold border ${storeDispatchModal.dispatchMethod === 'handler' ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-slate-50 text-slate-700 border-slate-200'}`}
                    >
                      Via Handler
                    </button>
                  </div>
                </div>

                {storeDispatchModal.dispatchMethod === 'handler' && (
                  <div className="space-y-2.5 text-xs">
                    <div>
                      <label className="font-extrabold text-slate-700 block mb-1">Select Handler *</label>
                      <select
                        value={storeDispatchModal.handlerId}
                        onChange={(e) => setStoreDispatchModal((p) => ({ ...p, handlerId: e.target.value, otherHandlerName: e.target.value === 'OTHER' ? p.otherHandlerName : '' }))}
                        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800"
                      >
                        <option value="">Select Handler...</option>
                        <option value="OTHER">Other (External Handler — Direct to Requester)</option>
                        {allDbEmployees.map((emp) => {
                          const eid = emp._id || emp.id;
                          return <option key={eid} value={eid}>{emp.fullName || emp.name}</option>;
                        })}
                      </select>
                    </div>
                    {storeDispatchModal.handlerId === 'OTHER' && (
                      <div>
                        <label className="font-extrabold text-slate-700 block mb-1">External Handler Name *</label>
                        <input
                          type="text"
                          value={storeDispatchModal.otherHandlerName}
                          onChange={(e) => setStoreDispatchModal((p) => ({ ...p, otherHandlerName: e.target.value }))}
                          placeholder="Enter external handler name..."
                          className="w-full p-2.5 bg-white border border-indigo-300 rounded-xl font-bold text-slate-800"
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Materials & Numeric Barcodes */}
                <div className="space-y-3 text-xs">
                  <label className="font-extrabold text-slate-700 block">Materials & Numeric Barcodes *</label>
                  {storeDispatchModal.materials.map((mat, mIdx) => (
                    <div key={`disp-mat-${mIdx}`} className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
                      <div className="flex justify-between font-extrabold text-slate-800">
                        <span>{mat.name}</span>
                        <span className="text-indigo-700">Qty: {mat.quantity} {mat.unit}</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {mat.barcodes.map((bc, bIdx) => (
                          <input
                            key={`bc-${mIdx}-${bIdx}`}
                            type="text"
                            value={bc}
                            onChange={(e) => {
                              const cleaned = e.target.value.replace(/[^0-9]/g, '');
                              setStoreDispatchModal((prev) => {
                                const nextMats = prev.materials.map((rm, idx) =>
                                  idx !== mIdx ? rm : { ...rm, barcodes: rm.barcodes.map((rb, j) => (j === bIdx ? cleaned : rb)) }
                                );
                                return { ...prev, materials: nextMats };
                              });
                            }}
                            placeholder={`Barcode #${bIdx + 1} (numeric)`}
                            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono font-bold text-slate-900"
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="space-y-1 text-xs">
                  <label className="font-extrabold text-slate-700 block">Remarks (Optional)</label>
                  <textarea
                    rows={2}
                    value={storeDispatchModal.remarks}
                    onChange={(e) => setStoreDispatchModal((p) => ({ ...p, remarks: e.target.value }))}
                    placeholder="Dispatch notes..."
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-slate-800 resize-none"
                  />
                </div>

                <div className="flex justify-end gap-2.5 pt-1">
                  <button type="button" disabled={processing} onClick={() => setStoreDispatchModal(null)} className="px-4 py-2.5 rounded-xl font-bold text-xs bg-slate-100 text-slate-600">
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={processing}
                    onClick={handleSubmitStoreDispatch}
                    className="px-5 py-2.5 rounded-xl font-extrabold text-xs bg-emerald-600 hover:bg-emerald-700 text-white shadow-md disabled:opacity-50"
                  >
                    {processing ? 'Submitting...' : 'Submit & Open Final Checklist'}
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Final Checklist Modal (Store TL / Store Admin Verification & Tally Posting) */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {finalChecklistModal && (
            <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4">
              <motion.div
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                className="bg-white w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl shadow-2xl p-6 space-y-5"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-lg font-extrabold text-slate-900 m-0">
                      Final {finalChecklistModal.taskType === 'RETURN' ? 'Return' : 'Dispatch'} Checklist
                    </h3>
                    <p className="text-xs font-bold text-slate-500 mt-0.5">{finalChecklistModal.item?.title}</p>
                  </div>
                  <button type="button" onClick={() => !processing && setFinalChecklistModal(null)} className="p-2 bg-slate-100 rounded-xl text-slate-500 hover:text-slate-800">
                    <X size={18} />
                  </button>
                </div>

                {finalChecklistModal.loading ? (
                  <div className="py-10 flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
                    <Loader2 size={18} className="animate-spin text-indigo-600" />
                    Loading Final Checklist...
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-extrabold text-slate-700">Verification Checklist</span>
                      <button
                        type="button"
                        onClick={() => {
                          const allChecked = finalChecklistModal.checklist.every((c) => c.checked);
                          setFinalChecklistModal((p) => ({ ...p, checklist: p.checklist.map((c) => ({ ...c, checked: !allChecked })) }));
                        }}
                        className="text-indigo-600 font-extrabold hover:underline"
                      >
                        {finalChecklistModal.checklist.every((c) => c.checked) ? 'Uncheck All' : 'Check All'}
                      </button>
                    </div>

                    <div className="space-y-2">
                      {finalChecklistModal.checklist.map((chk, idx) => (
                        <label key={`chk-${idx}`} className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer text-xs font-bold ${chk.checked ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                          <input
                            type="checkbox"
                            checked={chk.checked}
                            onChange={() => setFinalChecklistModal((p) => ({ ...p, checklist: p.checklist.map((c, i) => (i === idx ? { ...c, checked: !c.checked } : c)) }))}
                            className="w-4 h-4 accent-emerald-600"
                          />
                          <span>{chk.label}</span>
                        </label>
                      ))}
                    </div>

                    {finalChecklistModal.sendBackMode && (
                      <div className="space-y-1.5 text-xs">
                        <label className="font-extrabold text-rose-700 block">Send Back Reason *</label>
                        <textarea
                          rows={2}
                          value={finalChecklistModal.sendBackReason}
                          onChange={(e) => setFinalChecklistModal((p) => ({ ...p, sendBackReason: e.target.value }))}
                          placeholder="Reason for sending back for correction..."
                          className="w-full p-3 bg-rose-50/40 border border-rose-200 rounded-xl font-semibold text-slate-800 resize-none"
                        />
                      </div>
                    )}

                    <div className="flex justify-end gap-2.5 pt-2">
                      {!finalChecklistModal.sendBackMode ? (
                        <>
                          <button
                            type="button"
                            disabled={processing || !finalChecklistModal.taskId}
                            onClick={() => setFinalChecklistModal((p) => ({ ...p, sendBackMode: true }))}
                            className="px-4 py-2.5 rounded-xl font-bold text-xs bg-rose-50 text-rose-600 border border-rose-200"
                          >
                            Send Back
                          </button>
                          <button
                            type="button"
                            disabled={processing || !finalChecklistModal.taskId || !finalChecklistModal.checklist.every((c) => c.checked)}
                            onClick={handleApproveFinalChecklist}
                            className="px-5 py-2.5 rounded-xl font-extrabold text-xs bg-emerald-600 hover:bg-emerald-700 text-white shadow-md disabled:opacity-40"
                          >
                            {processing ? 'Posting to Tally...' : 'Approve & Complete'}
                          </button>
                        </>
                      ) : (
                        <>
                          <button type="button" disabled={processing} onClick={() => setFinalChecklistModal((p) => ({ ...p, sendBackMode: false }))} className="px-4 py-2.5 rounded-xl font-bold text-xs bg-slate-100 text-slate-600">
                            Back
                          </button>
                          <button type="button" disabled={processing} onClick={handleSendBackFinalChecklist} className="px-5 py-2.5 rounded-xl font-extrabold text-xs bg-rose-600 text-white">
                            {processing ? 'Sending Back...' : 'Confirm Send Back'}
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Handler Declined Reassignment / Direct Dispatch Modal */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {handlerActionModal && (
            <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4">
              <motion.div
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                className="bg-white w-full max-w-md rounded-3xl shadow-2xl p-6 space-y-4 text-xs"
              >
                <div className="flex items-start justify-between">
                  <h3 className="text-base font-extrabold text-slate-900 m-0">
                    {handlerActionModal.mode === 'direct_dispatch' ? 'Dispatch Direct to Requester' : 'Assign New Handler'}
                  </h3>
                  <button type="button" onClick={() => !processing && setHandlerActionModal(null)} className="p-1.5 bg-slate-100 rounded-xl text-slate-500">
                    <X size={16} />
                  </button>
                </div>

                {handlerActionModal.mode === 'assign_handler' && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="font-extrabold text-slate-700 block mb-1">Select Handler *</label>
                      <select
                        value={handlerActionModal.handlerId}
                        onChange={(e) => setHandlerActionModal((p) => ({ ...p, handlerId: e.target.value, otherHandlerName: e.target.value === 'OTHER' ? p.otherHandlerName : '' }))}
                        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800"
                      >
                        <option value="">Select Handler...</option>
                        <option value="OTHER">Other (External Handler — Direct to Requester)</option>
                        {allDbEmployees.map((emp) => {
                          const eid = emp._id || emp.id;
                          return <option key={eid} value={eid}>{emp.fullName || emp.name}</option>;
                        })}
                      </select>
                    </div>
                    {handlerActionModal.handlerId === 'OTHER' && (
                      <div>
                        <label className="font-extrabold text-slate-700 block mb-1">External Handler Name *</label>
                        <input
                          type="text"
                          value={handlerActionModal.otherHandlerName}
                          onChange={(e) => setHandlerActionModal((p) => ({ ...p, otherHandlerName: e.target.value }))}
                          placeholder="Enter external handler name..."
                          className="w-full p-2.5 bg-white border border-indigo-300 rounded-xl font-bold text-slate-800"
                        />
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <label className="font-extrabold text-slate-700 block mb-1">Remarks</label>
                  <textarea
                    rows={2}
                    value={handlerActionModal.remarks}
                    onChange={(e) => setHandlerActionModal((p) => ({ ...p, remarks: e.target.value }))}
                    placeholder="Optional notes..."
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-slate-800 resize-none"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button type="button" disabled={processing} onClick={() => setHandlerActionModal(null)} className="px-4 py-2 rounded-xl font-bold bg-slate-100 text-slate-600">
                    Cancel
                  </button>
                  <button type="button" disabled={processing} onClick={handleSubmitHandlerAction} className="px-5 py-2 rounded-xl font-extrabold bg-emerald-600 text-white disabled:opacity-50">
                    {processing ? 'Processing...' : 'Confirm'}
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </div>
  );
};

export default PendingApprovals;
