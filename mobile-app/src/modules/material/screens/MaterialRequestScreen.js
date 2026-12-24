import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  FlatList,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Platform,
  Image,
  Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  FormScreenShell,
  FormSectionCard,
  FormField,
  FormStickyFooter,
  FormHeaderBadge,
  formStyles,
  FORM_UI,
} from '../components/MaterialFormUI';
import {
  Plus,
  Printer,
  Trash2,
  Calendar,
  Send,
  Package,
  Building2,
  RefreshCw,
  UserCheck,
  FileText,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Check,
  Search,
  X,
  QrCode,
} from 'lucide-react-native';
import MaterialHeader from '../components/MaterialHeader';
import MaterialModuleFooter from '../components/MaterialModuleFooter';
import ProductMasterSelectModal from '../components/ProductMasterSelectModal';
import BarcodeScannerModal from '../components/BarcodeScannerModal';
import { formatIndianDate } from '../utils/dateFormat';
import MaterialProofUploader, {
  materialUploadsBusy,
  materialUploadsFailed,
  materialFilesToUrls,
  urlsToMaterialFiles,
} from '../components/MaterialProofUploader';
import MaterialImageZoomModal from '../components/MaterialImageZoomModal';
import materialApi from '../api/materialApi';
import api from '../../../api/axios';
import { getFullProfileImageUrl } from '../../../utils/imageUrl';

const RETURN_CAL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const RETURN_CAL_DAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];

const formatLocalISODate = (date) => {
  if (!(date instanceof Date) || isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const parseISODateLocal = (str) => {
  if (!str || typeof str !== 'string') return null;
  const parts = str.trim().split('-');
  if (parts.length !== 3) return null;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2], 10);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
  const dt = new Date(y, m, d);
  return isNaN(dt.getTime()) ? null : dt;
};

const MAX_RETURN_FUTURE_DAYS = 15;

const formatDisplayDate = (isoStr) => {
  const dt = parseISODateLocal(isoStr);
  if (!dt) return isoStr || '';
  return formatIndianDate(dt, isoStr || '');
};

const createEmptyUnit = () => ({
  customerName: '',
  printerType: '',
  serialNumber: '',
  barcode: '',
});

const syncUnitsToQty = (existingUnits, rawQty) => {
  const parsed = parseInt(String(rawQty || '').trim(), 10);
  const count = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 50) : 1;
  const src = Array.isArray(existingUnits) ? existingUnits : [];
  const next = [];
  for (let i = 0; i < count; i++) {
    const u = src[i] || {};
    next.push({
      customerName: String(u.customerName || ''),
      printerType: String(u.printerType || u.printerInfo?.printerType || ''),
      serialNumber: String(u.serialNumber || u.printerInfo?.serialNumber || ''),
      barcode: String(u.barcode || u.printerInfo?.barcode || ''),
    });
  }
  return next;
};

const MaterialRequestScreen = ({ route, navigation }) => {
  const editTransaction = route?.params?.editTransaction;
  const isEditMode = Boolean(editTransaction);

  // Form State matching CreateTransactionPage.jsx web page
  const [expectedReturnDate, setExpectedReturnDate] = useState('');
  const [purpose, setPurpose] = useState(''); // 'Testing' | 'Repair' | 'Demo' | 'Warranty Replacement'
  const [printerTypesList, setPrinterTypesList] = useState([]);
  const [printerTypesLoading, setPrinterTypesLoading] = useState(false);
  const [printerTypeDropdownVisible, setPrinterTypeDropdownVisible] = useState(false);
  const [printerTypeSearchQuery, setPrinterTypeSearchQuery] = useState('');
  const [activePrinterTypeTarget, setActivePrinterTypeTarget] = useState({ matIdx: 0, unitIdx: 0 });
  const [printerScannerVisible, setPrinterScannerVisible] = useState(false);
  const [activeScannerTarget, setActiveScannerTarget] = useState({ matIdx: 0, unitIdx: 0 });
  const [jobCardFiles, setJobCardFiles] = useState([]);
  const [previousJobCardFiles, setPreviousJobCardFiles] = useState([]);
  const [warrantyFormFiles, setWarrantyFormFiles] = useState([]);
  const [previewModalUrl, setPreviewModalUrl] = useState(null);
  const [description, setDescription] = useState('');
  const [userDepartment, setUserDepartment] = useState('');
  const [teamLeadName, setTeamLeadName] = useState('');
  const [hasTeamLead, setHasTeamLead] = useState(false);
  const [deptTLId, setDeptTLId] = useState(null);
  const [isManagerStep1, setIsManagerStep1] = useState(false);
  const [mgtApprovers, setMgtApprovers] = useState([]);
  const [selectedMgt, setSelectedMgt] = useState('');
  const [resolvedOptMgtName, setResolvedOptMgtName] = useState('');
  const [mgtDropdownVisible, setMgtDropdownVisible] = useState(false);
  const [mgtSearchQuery, setMgtSearchQuery] = useState('');
  const [workflowApprovalSteps, setWorkflowApprovalSteps] = useState([]);
  const [selectedApproversByStep, setSelectedApproversByStep] = useState({});
  const [masterCustomers, setMasterCustomers] = useState([]);
  const [customersLoading, setCustomersLoading] = useState(false);
  const [customerDropdownVisible, setCustomerDropdownVisible] = useState(false);
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const [activeCustomerTarget, setActiveCustomerTarget] = useState({ matIdx: 0, unitIdx: 0 });
  const [materials, setMaterials] = useState([
    { name: '', qty: '1', unit: 'Nos', partNo: '', hsnCode: '', imageUrl: '', units: [createEmptyUnit()] },
  ]);

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [editStatus, setEditStatus] = useState(editTransaction?.status || '');
  const [editRejectionReason, setEditRejectionReason] = useState(editTransaction?.rejectionReason || '');
  const [tallyModalVisible, setTallyModalVisible] = useState(false);
  const [datePickerVisible, setDatePickerVisible] = useState(false);
  const [calendarViewDate, setCalendarViewDate] = useState(() => new Date());
  const [activeItemIndex, setActiveItemIndex] = useState(0);

  // Helper: hydrate EVERY form field cleanly from a transaction object (edit mode)
  const applyTransactionToForm = (tx) => {
    if (!tx || typeof tx !== 'object') return;
    setIsSubmitted(false);
    if (tx.status) setEditStatus(tx.status);
    if (tx.rejectionReason !== undefined) setEditRejectionReason(String(tx.rejectionReason || '').trim());

    // 1. Legacy fallback values (used if editing an older transaction without per-unit data)
    const legacyCustomer = String(tx.customerName || '').trim();
    const pInfo = tx.printerInfo || {};
    const legacyPrinterType = String(pInfo.printerType || tx.printerType || '').trim();
    const legacySerialNumber = String(pInfo.serialNumber || tx.printerSerialNumber || '').trim();
    const legacyPrinterBarcode = String(pInfo.barcode || tx.printerBarcode || '').trim();

    // 2. Purpose (normalize case/whitespace to match radio cards exactly)
    const rawPurpose = String(tx.purpose || '').trim();
    const purposeOptions = ['Testing', 'Repair', 'Demo', 'Warranty Replacement'];
    const matchedPurpose = purposeOptions.find((p) => p.toLowerCase() === rawPurpose.toLowerCase()) || rawPurpose;
    setPurpose(matchedPurpose);

    // 4. Proofs / Attachments (Job Card, Previous Job Card, Warranty Form)
    const extractPhotos = (arr, single, fallbackPhotos = []) => {
      const collected = [];
      if (Array.isArray(arr) && arr.length > 0) {
        arr.forEach((p) => {
          const u = typeof p === 'string' ? p : (p?.url || '');
          if (u && !collected.includes(u)) collected.push(u);
        });
      }
      if (single && typeof single === 'string' && !collected.includes(single)) {
        collected.push(single);
      }
      if (collected.length === 0 && Array.isArray(fallbackPhotos) && fallbackPhotos.length > 0) {
        fallbackPhotos.forEach((p) => {
          const u = typeof p === 'string' ? p : (p?.url || '');
          if (u && !collected.includes(u)) collected.push(u);
        });
      }
      return collected;
    };
    const fallbackJobPhotos = Array.isArray(tx.photos)
      ? tx.photos.filter((p) => /job\s*card/i.test(String(p?.metadata?.address || '')))
      : [];
    setJobCardFiles(urlsToMaterialFiles(extractPhotos(tx.jobCardPhotos, tx.jobCardPhoto, fallbackJobPhotos), 'JobCard'));
    setPreviousJobCardFiles(urlsToMaterialFiles(extractPhotos(tx.previousJobCardPhotos, tx.previousJobCardPhoto), 'JobCard'));
    setWarrantyFormFiles(urlsToMaterialFiles(extractPhotos(tx.warrantyFormPhotos, tx.warrantyFormPhoto), 'WarrantyForm'));

    // 5. Remark / Description
    setDescription(String(tx.description || tx.remarks || '').trim());

    // 6. Expected Return Date (preserve exact YYYY-MM-DD without UTC timezone shift)
    const rawDate = tx.expectedReturnDate || tx.dueDate;
    if (rawDate) {
      const strDate = String(rawDate).trim();
      const isoMatch = strDate.match(/^(\d{4}-\d{2}-\d{2})/);
      let resolvedIso = '';
      if (isoMatch) {
        resolvedIso = isoMatch[1];
      } else {
        const d = new Date(rawDate);
        resolvedIso = !isNaN(d.getTime()) ? formatLocalISODate(d) : strDate.split('T')[0];
      }
      const parsedCal = parseISODateLocal(resolvedIso);
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      if (tx.status === 'rejected' && parsedCal && parsedCal < todayStart) {
        const bumpedIso = formatLocalISODate(todayStart);
        setExpectedReturnDate(bumpedIso);
        setCalendarViewDate(todayStart);
      } else {
        setExpectedReturnDate(resolvedIso);
        if (parsedCal) setCalendarViewDate(parsedCal);
      }
    }

    // 7. Department & Step 1 Team Lead (if already saved on transaction)
    if (tx.department) {
      const deptStr = typeof tx.department === 'object'
        ? (tx.department.name || tx.department.departmentName || '')
        : (!/^[0-9a-fA-F]{24}$/.test(String(tx.department).trim()) ? String(tx.department).trim() : '');
      if (deptStr) setUserDepartment(deptStr);
    }
    if (tx.teamLead) {
      const tlId = typeof tx.teamLead === 'object' ? (tx.teamLead._id || tx.teamLead.id || '') : tx.teamLead;
      const tlName = typeof tx.teamLead === 'object' ? (tx.teamLead.fullName || tx.teamLead.name || '') : '';
      if (tlId) setDeptTLId(String(tlId));
      if (tlName) {
        setTeamLeadName(tlName);
        setHasTeamLead(true);
      }
    }

    // 8. Step 2 Management Approver (ensure it is present in mgtApprovers so dropdown NEVER shows blank)
    if (tx.managementApprover) {
      const mObj = typeof tx.managementApprover === 'object' ? tx.managementApprover : null;
      const mId = String(mObj ? (mObj._id || mObj.id || '') : tx.managementApprover).trim();
      if (mId) {
        setSelectedMgt(mId);
        setSelectedApproversByStep((prev) => ({ ...prev, 2: mId }));
        const mName = mObj ? (mObj.fullName || mObj.name || '') : '';
        if (mName) {
          const mCode = mObj.designation || mObj.role || 'Management';
          setMgtApprovers((prev) => {
            if (prev.some((e) => String(e.id) === mId)) return prev;
            return [{ id: mId, label: mName, name: mName, code: mCode }, ...prev];
          });
        }
      }
    }

    // 9. Materials list (Name, Qty, Unit, Part No, HSN, Thumbnail, and Per-Unit Customer & Printer Info)
    if (Array.isArray(tx.materials) && tx.materials.length > 0) {
      const mappedMats = tx.materials.map((m) => {
        const qtyVal = Number(m.quantity ?? m.qty ?? 1) || 1;
        const rawUnits = (Array.isArray(m.units) && m.units.length > 0)
          ? m.units
          : (Array.isArray(m.barcodes) && m.barcodes.length > 0
              ? m.barcodes.map((b) => ({
                  customerName: b?.customerName || legacyCustomer,
                  printerInfo: b?.printerInfo || { printerType: legacyPrinterType, serialNumber: legacySerialNumber, barcode: legacyPrinterBarcode },
                }))
              : Array.from({ length: qtyVal }, () => ({
                  customerName: legacyCustomer,
                  printerType: legacyPrinterType,
                  serialNumber: legacySerialNumber,
                  barcode: legacyPrinterBarcode,
                })));
        return {
          name: String(m.materialName || m.name || '').trim(),
          qty: String(qtyVal),
          unit: m.unit || 'Nos',
          partNo: String(m.partNo || '').trim(),
          hsnCode: String(m.hsnCode || '').trim(),
          imageUrl: m.imageUrl ? (getFullProfileImageUrl(m.imageUrl) || m.imageUrl) : '',
          units: syncUnitsToQty(rawUnits, qtyVal),
        };
      });
      setMaterials(mappedMats);

      // Enrich missing Part No / HSN / Product Thumbnail from Product Master so edit view never shows blank metadata
      if (mappedMats.some((m) => m.name && (!m.partNo || !m.hsnCode || !m.imageUrl))) {
        materialApi.getMasterProducts().then((pRes) => {
          const pList = Array.isArray(pRes) ? pRes : (pRes?.products || pRes?.data || []);
          if (!Array.isArray(pList) || pList.length === 0) return;
          const byName = new Map();
          pList.forEach((p) => {
            const key = String(p?.name || p?.materialName || '').trim().toLowerCase();
            if (key) byName.set(key, p);
          });
          setMaterials((prev) =>
            prev.map((row) => {
              const hit = byName.get(String(row.name || '').trim().toLowerCase());
              if (!hit) return row;
              const rawImg = hit.imageUrl || hit.image || hit.photo || '';
              return {
                ...row,
                partNo: row.partNo || String(hit.partNo || '').trim(),
                hsnCode: row.hsnCode || String(hit.hsnCode || '').trim(),
                unit: row.unit || hit.unit || 'Nos',
                imageUrl: row.imageUrl || (rawImg ? (getFullProfileImageUrl(rawImg) || rawImg) : ''),
              };
            })
          );
        }).catch(() => {});
      }
    }
  };

  // Pre-fill form if editing an existing request before approval (immediate + fresh full fetch by ID)
  useEffect(() => {
    if (!editTransaction) return;
    let active = true;
    applyTransactionToForm(editTransaction);

    const editId = editTransaction._id || editTransaction.id || editTransaction.transactionId;
    if (editId) {
      materialApi.getTransactionById(editId).then((res) => {
        if (!active) return;
        const fullTx = res?.transaction || res?.data || res;
        if (fullTx && typeof fullTx === 'object' && (fullTx._id || fullTx.transactionId)) {
          applyTransactionToForm(fullTx);
        }
      }).catch(() => {});
    }

    return () => {
      active = false;
    };
  }, [editTransaction?._id, editTransaction?.transactionId]);

  // Fetch Dynamic Approval Steps & Customer Master
  useEffect(() => {
    fetchRoutingUsers();
    loadMasterCustomers();
  }, []);

  const loadMasterCustomers = async () => {
    try {
      setCustomersLoading(true);
      const res = await materialApi.getMasterCustomers();
      if (res && res.success && Array.isArray(res.customers)) {
        setMasterCustomers(res.customers);
      }
    } catch (_) {
    } finally {
      setCustomersLoading(false);
    }
  };

  const fetchRoutingUsers = async () => {
    try {
      setLoading(true);

      let currentDept = '';
      let directTLName = '';
      let foundTLId = null;
      let isMgrRule = false;

      // 1. Fetch Workflow Engine Context for active Approval Steps first
      let activeSteps = [];
      try {
        const wfRes = await materialApi.getWorkflowContext('new');
        activeSteps = (wfRes && wfRes.context && wfRes.context.approvalSteps) ? wfRes.context.approvalSteps : [];
        if (activeSteps.length > 0) {
          const s1 = activeSteps[0];
          if (s1 && (s1.approverRule === 'IMMEDIATE_MANAGER' || s1.approverRule === 'REPORTS_TO')) {
            isMgrRule = true;
          }
        }
      } catch (_) {}
      setIsManagerStep1(isMgrRule);

      // 2. Fetch logged-in user profile & department / manager info
      try {
        const meRes = await api.get('/auth/me').catch(() => api.get('/employees/me'));
        const u = meRes.data?.user || meRes.data?.data || meRes.data;
        if (u) {
          currentDept = typeof u.department === 'object'
            ? (u.department?.name || u.department?.departmentName || '')
            : (!/^[0-9a-fA-F]{24}$/.test(String(u.department || '').trim()) ? String(u.department || '').trim() : '');
          if (currentDept) setUserDepartment((prev) => prev || currentDept);

          // Direct reportsTo check (for Immediate Manager or direct supervisor)
          if (u.reportsTo) {
            if (typeof u.reportsTo === 'object' && (u.reportsTo.fullName || u.reportsTo.name)) {
              directTLName = u.reportsTo.fullName || u.reportsTo.name;
              foundTLId = u.reportsTo._id || u.reportsTo.id;
            } else if (typeof u.reportsTo === 'string' && u.reportsTo.length > 5) {
              foundTLId = u.reportsTo;
              try {
                const mgrRes = await api.get(`/employees/${u.reportsTo}`);
                const mgrData = mgrRes.data?.data || mgrRes.data?.employee || mgrRes.data;
                if (mgrData && (mgrData.fullName || mgrData.name)) {
                  directTLName = mgrData.fullName || mgrData.name;
                }
              } catch (_) {}
            }
          }

          if (!directTLName && u.approver) {
            if (typeof u.approver === 'object' && (u.approver.fullName || u.approver.name)) {
              directTLName = u.approver.fullName || u.approver.name;
              foundTLId = u.approver._id || u.approver.id;
            } else if (typeof u.approver === 'string' && u.approver.length > 5) {
              foundTLId = u.approver;
              try {
                const mgrRes = await api.get(`/employees/${u.approver}`);
                const mgrData = mgrRes.data?.data || mgrRes.data?.employee || mgrRes.data;
                if (mgrData && (mgrData.fullName || mgrData.name)) {
                  directTLName = mgrData.fullName || mgrData.name;
                }
              } catch (_) {}
            }
          }
        }
      } catch (_) {}

      // 3. Fallback to candidate resolved in workflow context for Step 1 if available
      if (!directTLName && activeSteps.length > 0 && activeSteps[0].candidates && activeSteps[0].candidates.length > 0) {
        const cand = activeSteps[0].candidates[0];
        if (cand && (cand.name || cand.label)) {
          directTLName = cand.name || cand.label;
          foundTLId = cand.id || cand._id;
        }
      }

      // 4. If Step 1 is ROLE (Team Lead) and not direct manager, look up Team Lead specifically in user's department
      if (!isMgrRule && !directTLName && currentDept) {
        try {
          const deptTLRes = await api.get(`/employees?department=${encodeURIComponent(currentDept)}&allCompanies=true&limit=50`);
          const deptEmployees = deptTLRes.data?.data || deptTLRes.data?.employees || deptTLRes.data || [];
          if (Array.isArray(deptEmployees)) {
            const tlUser = deptEmployees.find(e => 
              (e.role && (e.role.toLowerCase() === 'team_lead' || e.role.toLowerCase() === 'tl')) ||
              (e.roleCode && /TL/i.test(e.roleCode)) ||
              (e.roleLevel === 7 || e.roleLevel === 8)
            );
            if (tlUser) {
              directTLName = tlUser.fullName || tlUser.name || '';
              foundTLId = tlUser._id || tlUser.id;
            }
          }
        } catch (_) {}
      }

      if (directTLName) {
        setTeamLeadName((prev) => (isEditMode && prev ? prev : directTLName));
        setHasTeamLead(true);
        setDeptTLId((prev) => (isEditMode && prev ? prev : foundTLId));
      } else if (!isEditMode) {
        setTeamLeadName('');
        setHasTeamLead(false);
        setDeptTLId(null);
      }

      // 4. Setup workflow steps and selections
      let foundMgtCandidates = [];

      // 4a. Primary source: Hierarchy-resolved Material Request Management Approver (+ Optional User) & Store Config printerTypes
      let resolvedHierarchyMgtId = '';
      try {
        const [storeConfRes, myApproversRes] = await Promise.all([
          api.get('/store-config').catch(() => null),
          materialApi.getMyApprovers().catch(() => null),
        ]);
        const storeConfData = storeConfRes?.data?.data || null;
        const storePrinterTypes = Array.isArray(storeConfData?.printerTypes)
          ? storeConfData.printerTypes.map((p) => String(p || '').trim()).filter(Boolean)
          : [];
        setPrinterTypesList(storePrinterTypes);

        const resolvedMatMgmt = myApproversRes?.data?.materialRequestMgmt || null;
        if (resolvedMatMgmt?.primary?._id) {
          const p = resolvedMatMgmt.primary;
          const pId = String(p._id || p.id);
          resolvedHierarchyMgtId = pId;
          const pName = p.fullName || p.name || 'Management Approver';
          foundMgtCandidates = [{
            id: pId,
            label: pName,
            name: pName,
            code: p.designation || p.role || 'Management',
          }];
          setSelectedMgt(pId);
          setSelectedApproversByStep((prev) => ({ ...prev, 2: pId }));
          setResolvedOptMgtName(resolvedMatMgmt.optional ? (resolvedMatMgmt.optional.fullName || resolvedMatMgmt.optional.name || '') : '');
        } else {
          const storeMgtList = storeConfData?.managementApprovers || [];
          if (Array.isArray(storeMgtList) && storeMgtList.length > 0) {
            foundMgtCandidates = storeMgtList
              .map((emp) => {
                const empId = emp?._id || emp?.id || (typeof emp === 'string' ? emp : null);
                if (!empId) return null;
                const displayName = emp?.fullName || emp?.name || 'Management Approver';
                const tag = emp?.designation || emp?.role || 'Management';
                return {
                  id: String(empId),
                  label: displayName,
                  name: displayName,
                  code: tag,
                };
              })
              .filter(Boolean);
          }
        }
      } catch (_) {}

      if (activeSteps.length > 0) {
        setWorkflowApprovalSteps(activeSteps);
        const initialSelections = {};

        activeSteps.forEach((step, idx) => {
          if (step.candidates && step.candidates.length > 0) {
            initialSelections[step.stepIndex] = step.candidates[0].id;
            if (
              foundMgtCandidates.length === 0 &&
              (idx === 1 || step.approverRule === 'MANAGEMENT_CATEGORY' || (step.stepName && step.stepName.toLowerCase().includes('management')))
            ) {
              foundMgtCandidates = step.candidates.map((c) => ({
                id: String(c.id || c._id),
                label: c.label || c.name || 'Management Approver',
                name: c.name || c.label || 'Management Approver',
                code: c.code || c.roleCode || '',
              }));
            }
          }
        });

        setSelectedApproversByStep((prev) => ({
          ...initialSelections,
          ...(isEditMode ? prev : {}),
          ...(resolvedHierarchyMgtId ? { 2: resolvedHierarchyMgtId } : {}),
        }));

        if (foundMgtCandidates.length === 0 && activeSteps[1] && activeSteps[1].candidates && activeSteps[1].candidates.length > 0) {
          foundMgtCandidates = activeSteps[1].candidates.map((c) => ({
            id: String(c.id || c._id),
            label: c.label || c.name || 'Management Approver',
            name: c.name || c.label || 'Management Approver',
            code: c.code || c.roleCode || '',
          }));
        }
      }

      if (foundMgtCandidates.length > 0) {
        setMgtApprovers((prev) => {
          const merged = [...foundMgtCandidates];
          prev.forEach((existing) => {
            if (existing?.id && !merged.some((m) => String(m.id) === String(existing.id))) {
              merged.unshift(existing);
            }
          });
          return merged;
        });
        setSelectedMgt((prev) => prev || foundMgtCandidates[0].id);
      } else {
        // 5. Fallback ONLY if no management candidates configured in Store Config or workflow context
        try {
          const res = await api.get('/employees?role=management&limit=50').catch(() => api.get('/employees?category=MANAGEMENT&limit=50'));
          const list = res.data?.data || res.data?.employees || res.data || [];
          const formatted = Array.isArray(list) ? list.map(emp => ({
            id: String(emp._id || emp.id),
            label: emp.fullName || emp.name || 'Management Approver',
            name: emp.fullName || emp.name || 'Management Approver',
            code: emp.designation || emp.role || 'Management',
          })) : [];

          if (formatted.length > 0) {
            setMgtApprovers((prev) => {
              const merged = [...formatted];
              prev.forEach((existing) => {
                if (existing?.id && !merged.some((m) => String(m.id) === String(existing.id))) {
                  merged.unshift(existing);
                }
              });
              return merged;
            });
            setSelectedMgt((prev) => prev || formatted[0].id);
          }
        } catch (_) {}
      }
    } catch (err) {
      if (err.response?.status === 401) {
        Alert.alert('Session Expired', 'Please login again to create material requests.', [
          { text: 'OK', onPress: () => navigation.replace && navigation.replace('Login') }
        ]);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleAddMaterial = () => {
    setMaterials([
      ...materials,
      { name: '', qty: '1', unit: 'Nos', partNo: '', hsnCode: '', imageUrl: '', units: [createEmptyUnit()] },
    ]);
  };

  const handleRemoveMaterial = (index) => {
    if (materials.length === 1) return;
    setMaterials(materials.filter((_, idx) => idx !== index));
  };

  const handleMaterialChange = (index, field, value) => {
    setMaterials((prev) =>
      prev.map((row, idx) => {
        if (idx !== index) return row;
        const nextRow = { ...row, [field]: value ?? '' };
        if (field === 'qty') {
          nextRow.units = syncUnitsToQty(row.units, value);
        }
        return nextRow;
      })
    );
  };

  const handleUnitFieldChange = (matIdx, unitIdx, field, value) => {
    setMaterials((prev) =>
      prev.map((row, mIdx) => {
        if (mIdx !== matIdx) return row;
        const units = syncUnitsToQty(row.units, row.qty);
        if (!units[unitIdx]) units[unitIdx] = createEmptyUnit();
        units[unitIdx] = { ...units[unitIdx], [field]: value ?? '' };
        return { ...row, units };
      })
    );
  };

  const handleApplyUnit1ToAll = (matIdx) => {
    setMaterials((prev) => {
      const sourceRow = prev[matIdx];
      if (!sourceRow) return prev;
      const sourceUnits = syncUnitsToQty(sourceRow.units, sourceRow.qty);
      const first = sourceUnits[0] || createEmptyUnit();
      const applyValues = {
        customerName: first.customerName,
        printerType: first.printerType,
        serialNumber: first.serialNumber,
        barcode: first.barcode,
      };
      return prev.map((row, mIdx) => {
        const units = syncUnitsToQty(row.units, row.qty);
        return {
          ...row,
          units: units.map((u, idx) => (mIdx === matIdx && idx === 0 ? u : { ...u, ...applyValues })),
        };
      });
    });
  };

  const openUnitPrinterTypeDropdown = async (matIdx, unitIdx) => {
    setActivePrinterTypeTarget({ matIdx, unitIdx });
    setPrinterTypeSearchQuery('');
    setPrinterTypeDropdownVisible(true);
    if (printerTypesList.length === 0 && !printerTypesLoading) {
      try {
        setPrinterTypesLoading(true);
        const confRes = await api.get('/store-config');
        const list = Array.isArray(confRes?.data?.data?.printerTypes)
          ? confRes.data.data.printerTypes.map((p) => String(p || '').trim()).filter(Boolean)
          : [];
        setPrinterTypesList(list);
      } catch (_) {} finally {
        setPrinterTypesLoading(false);
      }
    }
  };

  const openUnitCustomerDropdown = (matIdx, unitIdx) => {
    setActiveCustomerTarget({ matIdx, unitIdx });
    setCustomerSearchQuery('');
    setCustomerDropdownVisible(true);
    if (masterCustomers.length === 0 && !customersLoading) {
      loadMasterCustomers();
    }
  };

  const handleOpenTallyPicker = (index) => {
    setActiveItemIndex(index);
    setTallyModalVisible(true);
  };

  const handleTallySelected = (selected) => {
    const selectedName = (selected.name || selected.materialName || '').trim();
    const isDuplicate = materials.some(
      (m, idx) => idx !== activeItemIndex && (m.name || '').trim().toLowerCase() === selectedName.toLowerCase()
    );
    if (isDuplicate) {
      Alert.alert('Duplicate Material', `"${selectedName}" is already added. Update its quantity instead of adding a duplicate row.`);
      return;
    }
    const updated = [...materials];
    updated[activeItemIndex] = {
      ...updated[activeItemIndex],
      name: selectedName,
      unit: selected.unit || 'Nos',
      partNo: selected.partNo || '',
      hsnCode: selected.hsnCode || '',
      imageUrl: selected.imageUrl || '',
    };
    setMaterials(updated);
  };

  const handleSubmit = async () => {
    if (submitting || isSubmitted) return;
    if (!expectedReturnDate.trim()) {
      Alert.alert('Validation Error', 'Expected return date is required.');
      return;
    }
    const parsedReturnDate = parseISODateLocal(expectedReturnDate);
    if (!parsedReturnDate) {
      Alert.alert('Validation Error', 'Please select a valid expected return date.');
      return;
    }
    const nowCheck = new Date();
    const todayCheck = new Date(nowCheck.getFullYear(), nowCheck.getMonth(), nowCheck.getDate());
    const maxAllowedReturnDate = new Date(
      todayCheck.getFullYear(),
      todayCheck.getMonth(),
      todayCheck.getDate() + MAX_RETURN_FUTURE_DAYS
    );
    if (parsedReturnDate < todayCheck || parsedReturnDate > maxAllowedReturnDate) {
      Alert.alert(
        'Validation Error',
        `Expected return date must be within the next ${MAX_RETURN_FUTURE_DAYS} days (up to ${formatIndianDate(maxAllowedReturnDate)}).`
      );
      return;
    }
    if (!selectedMgt) {
      Alert.alert('Validation Error', 'Management Approver is required.');
      return;
    }
    if (!purpose) {
      Alert.alert('Validation Error', 'Please select a Purpose for this material request.');
      return;
    }

    const activeProofFiles = ['Testing', 'Repair', 'Demo'].includes(purpose)
      ? jobCardFiles
      : [...previousJobCardFiles, ...warrantyFormFiles];

    if (materialUploadsBusy(activeProofFiles)) {
      Alert.alert('Upload in Progress', 'Please wait for all document uploads to finish before submitting.');
      return;
    }
    if (materialUploadsFailed(activeProofFiles)) {
      Alert.alert('Upload Failed', 'One or more documents failed to upload. Please tap Retry or remove failed files.');
      return;
    }

    const jobCardUrls = materialFilesToUrls(jobCardFiles);
    const previousJobCardUrls = materialFilesToUrls(previousJobCardFiles);
    const warrantyFormUrls = materialFilesToUrls(warrantyFormFiles);

    if (['Testing', 'Repair', 'Demo'].includes(purpose)) {
      if (jobCardUrls.length === 0) {
        Alert.alert('Validation Error', 'Please attach at least one Job Card photo or PDF.');
        return;
      }
    } else if (purpose === 'Warranty Replacement') {
      if (previousJobCardUrls.length === 0) {
        Alert.alert('Validation Error', 'Please attach at least one Job Card photo or PDF for Warranty Replacement.');
        return;
      }
      if (warrantyFormUrls.length === 0) {
        Alert.alert('Validation Error', 'Please attach at least one Warranty Form photo or PDF for Warranty Replacement.');
        return;
      }
    }
    if (!description.trim()) {
      Alert.alert('Validation Error', 'Remark is required.');
      return;
    }

    // Validate all materials (names, positive qty, duplicates, and available Tally stock)
    const seenNames = new Set();
    for (let i = 0; i < materials.length; i++) {
      const mat = materials[i];
      const matName = (mat.name || '').trim();
      if (!matName) {
        Alert.alert('Validation Error', `Material Name is required for Row #${i + 1}`);
        return;
      }
      const normName = matName.toLowerCase();
      if (seenNames.has(normName)) {
        Alert.alert('Duplicate Material', `Material "${matName}" is listed more than once. Combine quantities into a single row.`);
        return;
      }
      seenNames.add(normName);

      const reqQty = Number(mat.qty);
      if (!Number.isFinite(reqQty) || reqQty <= 0) {
        Alert.alert('Validation Error', `Quantity must be greater than 0 for Row #${i + 1}`);
        return;
      }

      const rowUnits = syncUnitsToQty(mat.units, reqQty);
      for (let uIdx = 0; uIdx < rowUnits.length; uIdx++) {
        const u = rowUnits[uIdx];
        if (!String(u.printerType || '').trim()) {
          Alert.alert('Validation Error', `Type of Printer is required for "${matName}" (Unit #${uIdx + 1}).`);
          return;
        }
        if (!String(u.serialNumber || '').trim()) {
          Alert.alert('Validation Error', `Printer Serial Number is required for "${matName}" (Unit #${uIdx + 1}).`);
          return;
        }
      }
    }

    try {
      setSubmitting(true);
      const step1Approver = deptTLId || (hasTeamLead ? (workflowApprovalSteps[0] && selectedApproversByStep[workflowApprovalSteps[0].stepIndex]) : null);
      const step2Approver = selectedMgt || (workflowApprovalSteps[1] && selectedApproversByStep[workflowApprovalSteps[1].stepIndex]) || null;

      const payload = {
        isSimplified: true,
        customerName: '',
        purpose: purpose,
        printerInfo: {
          printerType: '',
          serialNumber: '',
          barcode: '',
        },
        jobCardPhoto: ['Testing', 'Repair', 'Demo'].includes(purpose) ? (jobCardUrls[0] || '') : '',
        jobCardPhotos: ['Testing', 'Repair', 'Demo'].includes(purpose) ? jobCardUrls : [],
        previousJobCardPhoto: purpose === 'Warranty Replacement' ? (previousJobCardUrls[0] || '') : '',
        previousJobCardPhotos: purpose === 'Warranty Replacement' ? previousJobCardUrls : [],
        warrantyFormPhoto: purpose === 'Warranty Replacement' ? (warrantyFormUrls[0] || '') : '',
        warrantyFormPhotos: purpose === 'Warranty Replacement' ? warrantyFormUrls : [],
        expectedReturnDate: expectedReturnDate.trim(),
        dueDate: expectedReturnDate.trim(),
        description: description.trim(),
        remarks: description.trim(),
        teamLeadId: step1Approver,
        managementApproverId: step2Approver,
        selectedApproversByStep: {
          ...selectedApproversByStep,
          1: step1Approver,
          2: selectedMgt
        },
        materials: materials.map((m) => {
          const qtyVal = Number(m.qty) || 1;
          const rowUnits = syncUnitsToQty(m.units, qtyVal).map((u) => ({
            customerName: String(u.customerName || '').trim(),
            printerInfo: {
              printerType: String(u.printerType || '').trim(),
              serialNumber: String(u.serialNumber || '').trim(),
              barcode: String(u.barcode || '').trim(),
            },
          }));
          return {
            name: m.name.trim(),
            materialName: m.name.trim(),
            quantity: qtyVal,
            unit: m.unit || 'Nos',
            partNo: m.partNo || '',
            hsnCode: m.hsnCode || '',
            imageUrl: m.imageUrl || '',
            units: rowUnits,
            barcodes: [],
          };
        }),
        documentType: 'RDC',
      };

      if (isEditMode) {
        const editId = editTransaction._id || editTransaction.id || editTransaction.transactionId;
        const res = await materialApi.updateTransaction(editId, payload);
        if (res && (res.success || res._id || res.transactionId || res.transaction || (res.message && res.message.includes('successfully')))) {
          setIsSubmitted(true);
          // Reset form state so back button never reveals stale form
          setPurpose('');
          setJobCardFiles([]);
          setPreviousJobCardFiles([]);
          setWarrantyFormFiles([]);
          setDescription('');
          setExpectedReturnDate('');
          setMaterials([{ name: '', qty: '1', unit: 'Nos', partNo: '', hsnCode: '', imageUrl: '', units: [createEmptyUnit()] }]);

          const successMsg = `Material Request #${editTransaction.transactionId || ''} updated and resubmitted successfully!`;
          if (Platform.OS === 'web') {
            if (typeof window !== 'undefined' && window.alert) {
              window.alert(successMsg);
            }
            navigation.replace('MaterialListScreen', { tab: 'all' });
          } else {
            Alert.alert(
              'Success',
              successMsg,
              [{ text: 'OK', onPress: () => navigation.replace('MaterialListScreen', { tab: 'all' }) }],
              { cancelable: false }
            );
          }
        } else {
          const errMsg = res?.message || 'Failed to update transaction request.';
          if (Platform.OS === 'web' && typeof window !== 'undefined' && window.alert) {
            window.alert(`Error: ${errMsg}`);
          } else {
            Alert.alert('Error', errMsg);
          }
        }
      } else {
        const res = await materialApi.createTransaction(payload);
        if (res && (res.success || res._id || res.transactionId || res.transaction || (res.message && res.message.includes('successfully')))) {
          setIsSubmitted(true);
          // Reset form state so back button never reveals stale form
          setPurpose('');
          setJobCardFiles([]);
          setPreviousJobCardFiles([]);
          setWarrantyFormFiles([]);
          setDescription('');
          setExpectedReturnDate('');
          setMaterials([{ name: '', qty: '1', unit: 'Nos', partNo: '', hsnCode: '', imageUrl: '', units: [createEmptyUnit()] }]);

          const createdId = res.transaction?.transactionId || res.data?.transactionId || res.transactionId || '';
          const successMsg = `Material Request ${createdId ? '#' + createdId + ' ' : ''}created successfully!`;

          if (Platform.OS === 'web') {
            if (typeof window !== 'undefined' && window.alert) {
              window.alert(successMsg);
            }
            navigation.replace('MaterialListScreen', { tab: 'all' });
          } else {
            Alert.alert(
              'Success',
              successMsg,
              [{ text: 'OK', onPress: () => navigation.replace('MaterialListScreen', { tab: 'all' }) }],
              { cancelable: false }
            );
          }
        } else {
          const errMsg = res?.message || 'Failed to submit transaction request.';
          if (Platform.OS === 'web' && typeof window !== 'undefined' && window.alert) {
            window.alert(`Error: ${errMsg}`);
          } else {
            Alert.alert('Error', errMsg);
          }
        }
      }
    } catch (err) {
      const errMsg = err.response?.data?.message || err.message || 'Submission failed.';
      if (Platform.OS === 'web' && typeof window !== 'undefined' && window.alert) {
        window.alert(`Error: ${errMsg}`);
      } else {
        Alert.alert('Error', errMsg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const isSameApprover = !!(deptTLId && selectedMgt && String(deptTLId) === String(selectedMgt));

  const openReturnDateCalendar = () => {
    const parsed = parseISODateLocal(expectedReturnDate);
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const maxReturnDate = new Date(
      todayStart.getFullYear(),
      todayStart.getMonth(),
      todayStart.getDate() + MAX_RETURN_FUTURE_DAYS
    );
    const initialView =
      parsed && parsed >= todayStart && parsed <= maxReturnDate ? parsed : todayStart;
    setCalendarViewDate(new Date(initialView.getFullYear(), initialView.getMonth(), 1));
    setDatePickerVisible(true);
  };

  const isRejectedEdit = isEditMode && editStatus === 'rejected';

  return (
    <FormScreenShell>
      <MaterialHeader
        title={isRejectedEdit ? 'Edit & Resubmit Request' : (isEditMode ? 'Edit Material Request' : 'Create Material Request')}
        subtitle={
          isRejectedEdit
            ? `Update & resubmit rejected #${editTransaction.transactionId || ''}`
            : (isEditMode
              ? `Edit #${editTransaction.transactionId || ''} before manager approval`
              : 'New outward material requisition (RDC)')
        }
        navigation={navigation}
        rightElement={<FormHeaderBadge label={isRejectedEdit ? 'RESUBMIT' : (isEditMode ? 'EDIT' : 'RDC')} tone={isRejectedEdit ? 'amber' : 'indigo'} />}
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {isRejectedEdit && (
          <View style={{ backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 12, padding: 12, marginBottom: 12 }}>
            <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#dc2626', marginBottom: 3 }}>
              REJECTED REQUEST — EDIT & RESUBMIT
            </Text>
            <Text style={{ fontSize: 12, color: '#991b1b', lineHeight: 17 }}>
              Reason: {editRejectionReason || 'Rejected by Team Lead / Management. Please review and update details before resubmitting.'}
            </Text>
          </View>
        )}

        {/* Section 01: Schedule & Approval Routing */}
        <FormSectionCard step="01" title="Schedule & Approval Routing">
          <FormField label="Expected Return Date" required>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={openReturnDateCalendar}
              style={formStyles.selectBtn}
            >
              <Calendar size={17} color={FORM_UI.primary} />
              <Text
                style={expectedReturnDate ? formStyles.selectText : formStyles.selectPlaceholder}
                numberOfLines={1}
              >
                {expectedReturnDate ? formatDisplayDate(expectedReturnDate) : 'Tap to select return date...'}
              </Text>
              <ChevronDown size={17} color="#64748b" />
            </TouchableOpacity>
          </FormField>

          <FormField
            label={isManagerStep1 ? 'Step 1: Immediate Manager' : 'Step 1: Department Team Lead'}
            hint="Auto-assigned"
          >
            <View style={styles.autoRouteCard}>
              <UserCheck size={18} color={FORM_UI.primary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.autoRouteTitle}>
                  {isManagerStep1
                    ? (hasTeamLead ? `Immediate Manager: ${teamLeadName}` : 'No Immediate Manager Assigned')
                    : (hasTeamLead
                        ? `Team Leader: ${teamLeadName}${userDepartment ? ` (${userDepartment})` : ''}`
                        : (userDepartment ? `No Team Lead in ${userDepartment}` : 'Auto-Assigned Department Team Lead'))}
                </Text>
                <Text style={styles.autoRouteSub}>
                  {hasTeamLead
                    ? (isSameApprover
                        ? 'Approver matches Management: Step 1 auto-merges into single Management Approval.'
                        : (isManagerStep1
                            ? 'Auto-routed to your reporting manager upon request creation.'
                            : 'Auto-routed to your department Team Leader upon request creation.'))
                    : (isManagerStep1
                        ? 'No reporting manager assigned. Request will auto-route to Management Approval.'
                        : `No Team Leader assigned to ${userDepartment || 'your department'}. Request will auto-route to Management Approval.`)}
                </Text>
              </View>
            </View>
          </FormField>

          <FormField label="Step 2: Management Approver" hint="Auto-assigned" required>
            {(() => {
              const selectedApprover = mgtApprovers.find((emp) => String(emp.id) === String(selectedMgt)) || mgtApprovers[0];
              return (
                <View style={[formStyles.selectBtn, { backgroundColor: '#f8fafc' }]}>
                  <UserCheck size={17} color={FORM_UI.primary} />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={selectedApprover ? formStyles.selectText : formStyles.selectPlaceholder}
                      numberOfLines={1}
                    >
                      {loading
                        ? 'Resolving management approver...'
                        : selectedApprover
                          ? selectedApprover.label
                          : 'No Management Approver configured'}
                    </Text>
                    {resolvedOptMgtName ? (
                      <Text style={{ fontSize: 11, color: '#6366f1', fontWeight: '600', marginTop: 2 }} numberOfLines={1}>
                        Optional Approver: {resolvedOptMgtName}
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })()}
          </FormField>
        </FormSectionCard>

        {/* Section 02: Purpose & Required Proofs */}
        <FormSectionCard step="02" title="Purpose & Required Proofs">
          <FormField label="Purpose of Request" required>
            <View style={styles.purposeGrid}>
              {[
                { id: 'Testing', label: 'Testing' },
                { id: 'Repair', label: 'Repair' },
                { id: 'Demo', label: 'Demo' },
                { id: 'Warranty Replacement', label: 'Warranty Repl.' },
              ].map((item) => {
                const isSelected = purpose === item.id;
                return (
                  <TouchableOpacity
                    key={item.id}
                    style={[styles.purposeCard, isSelected && styles.purposeCardActive]}
                    onPress={() => setPurpose(item.id)}
                    activeOpacity={0.8}
                  >
                    <View style={[styles.radioCircle, isSelected && styles.radioCircleActive]}>
                      {isSelected && <View style={styles.radioInnerCircle} />}
                    </View>
                    <Text
                      style={[styles.purposeCardText, isSelected && styles.purposeCardTextActive]}
                      numberOfLines={1}
                    >
                      {item.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </FormField>

          {/* Dynamic Attachments based on Purpose — exact Expense proof uploader UI */}
          {purpose ? (
            <View style={styles.attachmentContainer}>
              {['Testing', 'Repair', 'Demo'].includes(purpose) ? (
                <View style={styles.docUploadCard}>
                  <View style={styles.docHeaderRow}>
                    <FileText size={16} color={FORM_UI.primary} />
                    <Text style={styles.docHeaderTitle}>Job Card *</Text>
                    {materialFilesToUrls(jobCardFiles).length > 0 ? (
                      <View style={styles.attachedBadge}>
                        <CheckCircle2 size={12} color="#059669" />
                        <Text style={styles.attachedBadgeText}>
                          {materialFilesToUrls(jobCardFiles).length} Attached
                        </Text>
                      </View>
                    ) : (
                      <Text style={styles.requiredTag}>Required</Text>
                    )}
                  </View>

                  <MaterialProofUploader
                    files={jobCardFiles}
                    setFiles={setJobCardFiles}
                    prefix="JobCard"
                    title="Add Job Card Photos or PDF"
                    subtitle="Tap to upload or take photo"
                    cameraSub="Use the camera to capture Job Card"
                    pdfSub="Select a PDF Job Card document"
                    onPreview={setPreviewModalUrl}
                  />
                </View>
              ) : (
                <View style={{ gap: 10 }}>
                  {/* 1. Job Card */}
                  <View style={styles.docUploadCard}>
                    <View style={styles.docHeaderRow}>
                      <FileText size={16} color="#d97706" />
                      <Text style={styles.docHeaderTitle}>1. Job Card *</Text>
                      {materialFilesToUrls(previousJobCardFiles).length > 0 ? (
                        <View style={styles.attachedBadge}>
                          <CheckCircle2 size={12} color="#059669" />
                          <Text style={styles.attachedBadgeText}>
                            {materialFilesToUrls(previousJobCardFiles).length} Attached
                          </Text>
                        </View>
                      ) : (
                        <Text style={styles.requiredTag}>Required</Text>
                      )}
                    </View>

                    <MaterialProofUploader
                      files={previousJobCardFiles}
                      setFiles={setPreviousJobCardFiles}
                      prefix="JobCard"
                      title="Add Job Card Photos or PDF"
                      subtitle="Tap to upload or take photo"
                      cameraSub="Use the camera to capture Job Card"
                      pdfSub="Select a PDF Job Card document"
                      onPreview={setPreviewModalUrl}
                    />
                  </View>

                  {/* 2. Warranty Form */}
                  <View style={styles.docUploadCard}>
                    <View style={styles.docHeaderRow}>
                      <FileText size={16} color="#059669" />
                      <Text style={styles.docHeaderTitle}>2. Warranty Form *</Text>
                      {materialFilesToUrls(warrantyFormFiles).length > 0 ? (
                        <View style={styles.attachedBadge}>
                          <CheckCircle2 size={12} color="#059669" />
                          <Text style={styles.attachedBadgeText}>
                            {materialFilesToUrls(warrantyFormFiles).length} Attached
                          </Text>
                        </View>
                      ) : (
                        <Text style={styles.requiredTag}>Required</Text>
                      )}
                    </View>

                    <MaterialProofUploader
                      files={warrantyFormFiles}
                      setFiles={setWarrantyFormFiles}
                      prefix="WarrantyForm"
                      title="Add Warranty Form Photos or PDF"
                      subtitle="Tap to upload or take photo"
                      cameraSub="Use the camera to capture Warranty Form"
                      pdfSub="Select a PDF Warranty Form document"
                      onPreview={setPreviewModalUrl}
                    />
                  </View>
                </View>
              )}
            </View>
          ) : null}

          <FormField label="Remark" required last>
            <TextInput
              style={formStyles.textArea}
              placeholder="Describe site requirement or fault details..."
              placeholderTextColor="#94a3b8"
              multiline
              numberOfLines={3}
              value={description}
              onChangeText={setDescription}
            />
          </FormField>
        </FormSectionCard>

        {/* Section 03: Materials Needed (with Per-Unit Customer & Printer Info) */}
        <FormSectionCard
          step="03"
          title="Materials Needed"
          required
          rightAction={
            <TouchableOpacity onPress={handleAddMaterial} style={formStyles.pillActionBtn}>
              <Plus size={14} color={FORM_UI.primary} />
              <Text style={formStyles.pillActionText}>Add Row</Text>
            </TouchableOpacity>
          }
        >
          {materials.map((mat, idx) => {
            const rowUnits = syncUnitsToQty(mat.units, mat.qty);
            return (
            <View key={idx} style={[styles.itemCard, idx === materials.length - 1 && { marginBottom: 0 }]}>
              <View style={styles.itemRowHeader}>
                <Text style={styles.itemIndexText}>Item #{idx + 1}</Text>
                {materials.length > 1 && (
                  <TouchableOpacity onPress={() => handleRemoveMaterial(idx)} style={styles.trashBtn}>
                    <Trash2 size={15} color="#dc2626" />
                  </TouchableOpacity>
                )}
              </View>

              {/* Product Master Selector Trigger */}
              <View style={styles.tallyPickerBtn}>
                {mat.imageUrl ? (
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => setPreviewModalUrl(mat.imageUrl)}
                  >
                    <Image
                      source={{ uri: mat.imageUrl }}
                      style={styles.selectedProductThumb}
                      resizeMode="cover"
                    />
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => handleOpenTallyPicker(idx)}
                  style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
                >
                  {!mat.imageUrl ? <Package size={17} color={FORM_UI.primary} /> : null}
                  <Text
                    style={[styles.tallyPickerText, !mat.name && { color: '#94a3b8', fontWeight: '500' }]}
                    numberOfLines={2}
                  >
                    {mat.name ? mat.name : 'Select material from Product Master...'}
                  </Text>
                  <ChevronDown size={16} color="#64748b" />
                </TouchableOpacity>
              </View>

              {/* Selected Product Master Metadata (Part No, HSN No, Unit) */}
              {mat.name ? (
                <View style={styles.productMetaStrip}>
                  <View style={styles.productMetaPill}>
                    <Text style={styles.productMetaLabel}>Part: </Text>
                    <Text style={styles.productMetaValue}>{mat.partNo || '—'}</Text>
                  </View>
                  <View style={styles.productMetaPill}>
                    <Text style={styles.productMetaLabel}>HSN: </Text>
                    <Text style={styles.productMetaValue}>{mat.hsnCode || '—'}</Text>
                  </View>
                  <View style={styles.productMetaPill}>
                    <Text style={styles.productMetaLabel}>Unit: </Text>
                    <Text style={styles.productMetaValue}>{mat.unit || 'Nos'}</Text>
                  </View>
                </View>
              ) : null}

              <View style={styles.qtyRow}>
                <View style={styles.inputCol}>
                  <Text style={styles.fieldLabel}>Quantity *</Text>
                  <TextInput
                    style={styles.itemInput}
                    placeholder="1"
                    placeholderTextColor="#94a3b8"
                    keyboardType="numeric"
                    value={String(mat.qty)}
                    onChangeText={(val) => handleMaterialChange(idx, 'qty', val)}
                  />
                </View>
              </View>

              {/* Per-Quantity Customer & Printer Info Sub-Cards */}
              <View style={{ marginTop: 10, gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155' }}>
                    Customer & Printer Details ({rowUnits.length} {rowUnits.length === 1 ? 'Unit' : 'Units'})
                  </Text>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => handleApplyUnit1ToAll(idx)}
                    style={{
                      backgroundColor: '#4f46e5',
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 8,
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#ffffff' }}>Apply to All</Text>
                  </TouchableOpacity>
                </View>

                {rowUnits.map((unitObj, uIdx) => (
                  <View
                    key={`u-${uIdx}`}
                    style={{
                      backgroundColor: '#f8fafc',
                      borderWidth: 1,
                      borderColor: '#e2e8f0',
                      borderRadius: 10,
                      padding: 10,
                      gap: 8,
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#4f46e5' }}>
                      Unit #{uIdx + 1}
                    </Text>

                    {/* Per-Unit Customer Name (Optional) */}
                    <View style={{ gap: 4 }}>
                      <Text style={styles.fieldLabel}>Customer Name (Optional)</Text>
                      <View style={formStyles.selectBtn}>
                        <TouchableOpacity
                          activeOpacity={0.8}
                          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
                          onPress={() => openUnitCustomerDropdown(idx, uIdx)}
                        >
                          <Building2 size={15} color={FORM_UI.primary} />
                          <Text
                            style={unitObj.customerName ? formStyles.selectText : formStyles.selectPlaceholder}
                            numberOfLines={1}
                          >
                            {unitObj.customerName || 'Select customer...'}
                          </Text>
                        </TouchableOpacity>
                        {unitObj.customerName ? (
                          <TouchableOpacity
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            onPress={() => handleUnitFieldChange(idx, uIdx, 'customerName', '')}
                          >
                            <X size={15} color="#94a3b8" />
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            onPress={() => openUnitCustomerDropdown(idx, uIdx)}
                          >
                            <ChevronDown size={15} color="#64748b" />
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>

                    {/* Per-Unit Type of Printer (Required) */}
                    <View style={{ gap: 4 }}>
                      <Text style={styles.fieldLabel}>Type of Printer *</Text>
                      <View style={formStyles.selectBtn}>
                        <TouchableOpacity
                          activeOpacity={0.8}
                          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
                          onPress={() => openUnitPrinterTypeDropdown(idx, uIdx)}
                        >
                          <Printer size={15} color={FORM_UI.primary} />
                          <Text
                            style={unitObj.printerType ? formStyles.selectText : formStyles.selectPlaceholder}
                            numberOfLines={1}
                          >
                            {unitObj.printerType || 'Select type of printer...'}
                          </Text>
                        </TouchableOpacity>
                        {unitObj.printerType ? (
                          <TouchableOpacity
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            onPress={() => handleUnitFieldChange(idx, uIdx, 'printerType', '')}
                          >
                            <X size={15} color="#94a3b8" />
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            onPress={() => openUnitPrinterTypeDropdown(idx, uIdx)}
                          >
                            <ChevronDown size={15} color="#64748b" />
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>

                    {/* Per-Unit Printer Serial Number (Required) */}
                    <View style={{ gap: 4 }}>
                      <Text style={styles.fieldLabel}>Printer Serial Number *</Text>
                      <TextInput
                        style={styles.itemInput}
                        placeholder="Enter printer serial number..."
                        placeholderTextColor="#94a3b8"
                        value={unitObj.serialNumber}
                        onChangeText={(val) => handleUnitFieldChange(idx, uIdx, 'serialNumber', val)}
                        autoCapitalize="characters"
                      />
                    </View>

                    {/* Per-Unit Printer Barcode (Optional) */}
                    <View style={{ gap: 4 }}>
                      <Text style={styles.fieldLabel}>Printer Barcode (Optional)</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <TextInput
                          style={[styles.itemInput, { flex: 1 }]}
                          placeholder="Enter or scan printer barcode..."
                          placeholderTextColor="#94a3b8"
                          value={unitObj.barcode}
                          onChangeText={(val) => handleUnitFieldChange(idx, uIdx, 'barcode', val)}
                          autoCapitalize="characters"
                        />
                        <TouchableOpacity
                          style={styles.scanMiniBtn}
                          onPress={() => {
                            setActiveScannerTarget({ matIdx: idx, unitIdx: uIdx });
                            setPrinterScannerVisible(true);
                          }}
                          activeOpacity={0.8}
                        >
                          <QrCode size={17} color={FORM_UI.primary} />
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                ))}
              </View>
            </View>
            );
          })}
        </FormSectionCard>
      </ScrollView>

      {/* Sticky Action Bar */}
      <FormStickyFooter
        onCancel={() => navigation.goBack()}
        cancelLabel="Cancel"
        onSubmit={handleSubmit}
        submitLabel={isEditMode ? 'Update & Resubmit' : 'Create Material Request'}
        submitIcon={<Send size={16} color="#ffffff" />}
        submitTone="primary"
        submitting={submitting}
        submitDisabled={submitting || isSubmitted}
      />

      {/* Product Master Modal */}
      <ProductMasterSelectModal
        visible={tallyModalVisible}
        onClose={() => setTallyModalVisible(false)}
        onSelect={handleTallySelected}
      />

      {/* Optional Printer Barcode Scanner Modal */}
      <BarcodeScannerModal
        visible={printerScannerVisible}
        onClose={() => setPrinterScannerVisible(false)}
        onScanSuccess={(code) => {
          handleUnitFieldChange(activeScannerTarget.matIdx, activeScannerTarget.unitIdx, 'barcode', String(code || '').trim());
          setPrinterScannerVisible(false);
        }}
        title="Scan Printer Barcode"
      />

      {/* Custom Calendar Modal (App Calendar UI — Current Date & Future Dates Selectable) */}
      <Modal
        visible={datePickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setDatePickerVisible(false)}
      >
        {(() => {
          const viewYear = calendarViewDate.getFullYear();
          const viewMonth = calendarViewDate.getMonth();
          const firstDay = new Date(viewYear, viewMonth, 1).getDay();
          const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
          const daysInPrevMonth = new Date(viewYear, viewMonth, 0).getDate();

          const cells = [];
          for (let i = firstDay - 1; i >= 0; i--) {
            cells.push({ day: daysInPrevMonth - i, isCurrentMonth: false });
          }
          for (let d = 1; d <= daysInMonth; d++) {
            cells.push({ day: d, isCurrentMonth: true });
          }
          const remainder = cells.length % 7;
          if (remainder !== 0) {
            for (let d = 1; d <= 7 - remainder; d++) {
              cells.push({ day: d, isCurrentMonth: false });
            }
          }

          const weeks = [];
          for (let i = 0; i < cells.length; i += 7) {
            weeks.push(cells.slice(i, i + 7));
          }

          const now = new Date();
          const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
          const maxReturnDate = new Date(
            todayStart.getFullYear(),
            todayStart.getMonth(),
            todayStart.getDate() + MAX_RETURN_FUTURE_DAYS
          );
          const isPrevMonthDisabled =
            viewYear < todayStart.getFullYear() ||
            (viewYear === todayStart.getFullYear() && viewMonth <= todayStart.getMonth());
          const nextMonthFirst = new Date(viewYear, viewMonth + 1, 1);
          const isNextMonthDisabled = nextMonthFirst > maxReturnDate;

          const selectedDateObj = parseISODateLocal(expectedReturnDate);
          const activeDayName =
            selectedDateObj instanceof Date && !isNaN(selectedDateObj.getTime())
              ? RETURN_CAL_DAYS[selectedDateObj.getDay()].slice(0, 3).toUpperCase()
              : '';

          return (
            <View
              style={{
                flex: 1,
                backgroundColor: 'rgba(15,23,42,0.6)',
                justifyContent: 'center',
                alignItems: 'center',
                padding: 18,
              }}
            >
              <View
                style={{
                  backgroundColor: '#ffffff',
                  borderRadius: 28,
                  width: '100%',
                  maxWidth: 370,
                  overflow: 'hidden',
                  borderWidth: 1,
                  borderColor: '#e2e8f0',
                  elevation: 12,
                }}
              >
                {/* Calendar Top Banner */}
                <View style={{ backgroundColor: '#4f46e5', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 16 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 10, fontWeight: 'bold', color: 'rgba(255,255,255,0.75)', letterSpacing: 1.5 }}>
                      SELECT EXPECTED RETURN DATE
                    </Text>
                    <TouchableOpacity
                      onPress={() => setDatePickerVisible(false)}
                      style={{ backgroundColor: 'rgba(255,255,255,0.18)', padding: 6, borderRadius: 999 }}
                    >
                      <X size={16} color="#ffffff" />
                    </TouchableOpacity>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, flexWrap: 'wrap', gap: 6 }}>
                    <Text style={{ fontSize: 19, fontWeight: '800', color: '#ffffff' }}>
                      {selectedDateObj instanceof Date && !isNaN(selectedDateObj.getTime())
                        ? `${activeDayName}, ${formatIndianDate(selectedDateObj)}`
                        : 'Choose a date'}
                    </Text>
                    <View style={{ backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }}>
                      <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#ffffff' }}>
                        Next {MAX_RETURN_FUTURE_DAYS} Days
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={{ padding: 16 }}>
                  {/* Month & Year Navigation Bar */}
                  <View
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 14,
                      backgroundColor: '#f8fafc',
                      padding: 6,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: '#f1f5f9',
                    }}
                  >
                    <TouchableOpacity
                      disabled={isPrevMonthDisabled}
                      onPress={() => setCalendarViewDate(new Date(viewYear, viewMonth - 1, 1))}
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 12,
                        backgroundColor: '#ffffff',
                        justifyContent: 'center',
                        alignItems: 'center',
                        borderWidth: 1,
                        borderColor: '#e2e8f0',
                        opacity: isPrevMonthDisabled ? 0.4 : 1,
                      }}
                    >
                      <ChevronLeft size={16} color="#334155" />
                    </TouchableOpacity>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f172a', letterSpacing: 0.3 }}>
                      {RETURN_CAL_MONTHS[viewMonth]} {viewYear}
                    </Text>
                    <TouchableOpacity
                      disabled={isNextMonthDisabled}
                      onPress={() => setCalendarViewDate(new Date(viewYear, viewMonth + 1, 1))}
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 12,
                        backgroundColor: '#ffffff',
                        justifyContent: 'center',
                        alignItems: 'center',
                        borderWidth: 1,
                        borderColor: '#e2e8f0',
                        opacity: isNextMonthDisabled ? 0.4 : 1,
                      }}
                    >
                      <ChevronRight size={16} color="#334155" />
                    </TouchableOpacity>
                  </View>

                  {/* Weekday Header Row */}
                  <View
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      marginBottom: 8,
                      paddingBottom: 8,
                      borderBottomWidth: 1,
                      borderBottomColor: '#f1f5f9',
                    }}
                  >
                    {['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((dLabel, idx) => (
                      <View key={dLabel} style={{ width: '14.28%', alignItems: 'center' }}>
                        <Text
                          style={{
                            fontSize: 10,
                            fontWeight: '800',
                            color: idx === 0 ? '#ef4444' : '#64748b',
                          }}
                        >
                          {dLabel}
                        </Text>
                      </View>
                    ))}
                  </View>

                  {/* Calendar Grid — Only Today through Today + 15 days enabled */}
                  {weeks.map((week, wIdx) => (
                    <View key={wIdx} style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                      {week.map((cellObj, cIdx) => {
                        const dayNum = cellObj.day;
                        if (!cellObj.isCurrentMonth) {
                          return (
                            <View
                              key={cIdx}
                              style={{
                                width: '13.4%',
                                height: 40,
                                borderRadius: 12,
                                justifyContent: 'center',
                                alignItems: 'center',
                              }}
                            >
                              <Text style={{ fontSize: 12, fontWeight: '600', color: '#e2e8f0' }}>
                                {dayNum}
                              </Text>
                            </View>
                          );
                        }

                        const cellDate = new Date(viewYear, viewMonth, dayNum);
                        const isDisabled = cellDate < todayStart || cellDate > maxReturnDate;
                        const isToday =
                          todayStart.getFullYear() === viewYear &&
                          todayStart.getMonth() === viewMonth &&
                          todayStart.getDate() === dayNum;
                        const isSelected =
                          selectedDateObj instanceof Date &&
                          selectedDateObj.getFullYear() === viewYear &&
                          selectedDateObj.getMonth() === viewMonth &&
                          selectedDateObj.getDate() === dayNum;

                        return (
                          <TouchableOpacity
                            key={cIdx}
                            disabled={isDisabled}
                            activeOpacity={0.75}
                            onPress={() => {
                              setExpectedReturnDate(formatLocalISODate(cellDate));
                              setDatePickerVisible(false);
                            }}
                            style={{
                              width: '13.4%',
                              height: 40,
                              borderRadius: 12,
                              justifyContent: 'center',
                              alignItems: 'center',
                              backgroundColor: isSelected
                                ? '#4f46e5'
                                : isDisabled
                                  ? '#f8fafc'
                                  : '#eef2ff',
                              borderWidth: isSelected ? 0 : 1,
                              borderColor: isSelected
                                ? '#4f46e5'
                                : isDisabled
                                  ? '#f1f5f9'
                                  : isToday
                                    ? '#4f46e5'
                                    : '#c7d2fe',
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 13,
                                fontWeight: isSelected || !isDisabled ? '800' : '600',
                                color: isSelected
                                  ? '#ffffff'
                                  : isDisabled
                                    ? '#cbd5e1'
                                    : '#4338ca',
                              }}
                            >
                              {dayNum}
                            </Text>
                            {isToday && !isSelected && (
                              <View
                                style={{
                                  position: 'absolute',
                                  bottom: 4,
                                  width: 4,
                                  height: 4,
                                  borderRadius: 2,
                                  backgroundColor: '#4f46e5',
                                }}
                              />
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ))}

                  {/* Legend & Footer */}
                  <View
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginTop: 10,
                      paddingTop: 12,
                      borderTopWidth: 1,
                      borderTopColor: '#f1f5f9',
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#4f46e5' }} />
                        <Text style={{ fontSize: 10, fontWeight: '700', color: '#64748b' }}>Selected</Text>
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#eef2ff', borderWidth: 1, borderColor: '#c7d2fe' }} />
                        <Text style={{ fontSize: 10, fontWeight: '700', color: '#4f46e5' }}>Allowed</Text>
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0' }} />
                        <Text style={{ fontSize: 10, fontWeight: '700', color: '#94a3b8' }}>Locked</Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      onPress={() => setDatePickerVisible(false)}
                      style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 10, backgroundColor: '#f1f5f9' }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Close</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </View>
          );
        })()}
      </Modal>

      {/* Printer Type Dropdown Modal (fetched from Store Configuration) */}
      <Modal
        visible={printerTypeDropdownVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPrinterTypeDropdownVisible(false)}
      >
        <TouchableOpacity
          style={styles.dropdownBackdrop}
          activeOpacity={1}
          onPress={() => setPrinterTypeDropdownVisible(false)}
        />
        <View style={styles.dropdownSheet}>
          <View style={styles.dropdownHandle} />
          <View style={styles.dropdownHeader}>
            <Text style={styles.dropdownHeaderTitle}>Select Type of Printer</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <TouchableOpacity
                onPress={async () => {
                  try {
                    setPrinterTypesLoading(true);
                    const confRes = await api.get('/store-config');
                    const list = Array.isArray(confRes?.data?.data?.printerTypes)
                      ? confRes.data.data.printerTypes.map((p) => String(p || '').trim()).filter(Boolean)
                      : [];
                    setPrinterTypesList(list);
                  } catch (_) {} finally {
                    setPrinterTypesLoading(false);
                  }
                }}
                disabled={printerTypesLoading}
                style={styles.dropdownCloseBtn}
              >
                {printerTypesLoading ? (
                  <ActivityIndicator size="small" color="#4f46e5" />
                ) : (
                  <RefreshCw size={17} color="#4f46e5" />
                )}
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setPrinterTypeDropdownVisible(false)}
                style={styles.dropdownCloseBtn}
              >
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.dropdownSearchBox}>
            <Search size={16} color="#94a3b8" />
            <TextInput
              style={styles.dropdownSearchInput}
              placeholder="Search printer type..."
              placeholderTextColor="#94a3b8"
              value={printerTypeSearchQuery}
              onChangeText={setPrinterTypeSearchQuery}
            />
          </View>

          {printerTypesLoading && printerTypesList.length === 0 ? (
            <View style={styles.dropdownEmptyBox}>
              <ActivityIndicator size="small" color="#4f46e5" />
              <Text style={[styles.dropdownEmptyText, { marginTop: 8 }]}>Loading printer types...</Text>
            </View>
          ) : (
            <FlatList
              style={styles.dropdownList}
              keyboardShouldPersistTaps="handled"
              data={printerTypesList.filter((pt) => {
                const q = printerTypeSearchQuery.trim().toLowerCase();
                return !q || pt.toLowerCase().includes(q);
              })}
              keyExtractor={(item, idx) => `${item}-${idx}`}
              renderItem={({ item }) => {
                const currentUnitPrinter = materials[activePrinterTypeTarget.matIdx]?.units?.[activePrinterTypeTarget.unitIdx]?.printerType || '';
                const isSelected = currentUnitPrinter === item;
                return (
                  <TouchableOpacity
                    style={[styles.dropdownItem, isSelected && styles.dropdownItemActive]}
                    onPress={() => {
                      handleUnitFieldChange(activePrinterTypeTarget.matIdx, activePrinterTypeTarget.unitIdx, 'printerType', item);
                      setPrinterTypeDropdownVisible(false);
                    }}
                  >
                    <View style={[styles.dropdownItemIcon, isSelected && styles.dropdownItemIconActive]}>
                      <Printer size={16} color={isSelected ? '#ffffff' : '#4f46e5'} />
                    </View>
                    <Text
                      style={[styles.dropdownItemText, isSelected && styles.dropdownItemTextActive, { flex: 1 }]}
                      numberOfLines={1}
                    >
                      {item}
                    </Text>
                    {isSelected ? <Check size={18} color="#4f46e5" /> : null}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <View style={styles.dropdownEmptyBox}>
                  <Text style={styles.dropdownEmptyText}>
                    {printerTypesList.length === 0
                      ? 'No printer types configured in Store Configuration yet.'
                      : 'No matching printer types found.'}
                  </Text>
                </View>
              }
            />
          )}
        </View>
      </Modal>

      {/* Customer Master Dropdown Modal */}
      <Modal
        visible={customerDropdownVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCustomerDropdownVisible(false)}
      >
        <TouchableOpacity
          style={styles.dropdownBackdrop}
          activeOpacity={1}
          onPress={() => setCustomerDropdownVisible(false)}
        />
        <View style={styles.dropdownSheet}>
          <View style={styles.dropdownHandle} />
          <View style={styles.dropdownHeader}>
            <Text style={styles.dropdownHeaderTitle}>Select Customer (Customer Master)</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <TouchableOpacity
                onPress={loadMasterCustomers}
                disabled={customersLoading}
                style={styles.dropdownCloseBtn}
              >
                {customersLoading ? (
                  <ActivityIndicator size="small" color="#4f46e5" />
                ) : (
                  <RefreshCw size={17} color="#4f46e5" />
                )}
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setCustomerDropdownVisible(false)}
                style={styles.dropdownCloseBtn}
              >
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.dropdownSearchBox}>
            <Search size={16} color="#94a3b8" />
            <TextInput
              style={styles.dropdownSearchInput}
              placeholder="Search customer name, code, city, or GST..."
              placeholderTextColor="#94a3b8"
              value={customerSearchQuery}
              onChangeText={setCustomerSearchQuery}
            />
          </View>

          {customersLoading && masterCustomers.length === 0 ? (
            <View style={styles.dropdownEmptyBox}>
              <ActivityIndicator size="small" color="#4f46e5" />
              <Text style={[styles.dropdownEmptyText, { marginTop: 8 }]}>Loading Customer Master...</Text>
            </View>
          ) : (
            <FlatList
              style={styles.dropdownList}
              keyboardShouldPersistTaps="handled"
              data={masterCustomers.filter((cust) => {
                const q = customerSearchQuery.trim().toLowerCase();
                if (!q) return true;
                const name = String(cust.customerName || cust.name || '').toLowerCase();
                const code = String(cust.customerCode || '').toLowerCase();
                const city = String(cust.registeredOffice?.city || '').toLowerCase();
                const gst = String(cust.financialInfo?.gstNumber || '').toLowerCase();
                return name.includes(q) || code.includes(q) || city.includes(q) || gst.includes(q);
              })}
              keyExtractor={(item, idx) => String(item._id || item.id || item.customerName || idx)}
              renderItem={({ item }) => {
                const cName = String(item.customerName || item.name || '').trim();
                const currentUnitCust = materials[activeCustomerTarget.matIdx]?.units?.[activeCustomerTarget.unitIdx]?.customerName || '';
                const isSelected = currentUnitCust === cName;
                const metaParts = [
                  item.customerCode ? `Code: ${item.customerCode}` : '',
                  item.registeredOffice?.city || '',
                  item.financialInfo?.gstNumber ? `GST: ${item.financialInfo.gstNumber}` : '',
                ].filter(Boolean);
                return (
                  <TouchableOpacity
                    style={[styles.dropdownItem, isSelected && styles.dropdownItemActive]}
                    onPress={() => {
                      handleUnitFieldChange(activeCustomerTarget.matIdx, activeCustomerTarget.unitIdx, 'customerName', cName);
                      setCustomerDropdownVisible(false);
                    }}
                  >
                    <View style={[styles.dropdownItemIcon, isSelected && styles.dropdownItemIconActive]}>
                      <Building2 size={16} color={isSelected ? '#ffffff' : '#4f46e5'} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text
                        style={[styles.dropdownItemText, isSelected && styles.dropdownItemTextActive]}
                        numberOfLines={1}
                      >
                        {cName}
                      </Text>
                      {metaParts.length > 0 ? (
                        <Text style={styles.customerMetaSub} numberOfLines={1}>
                          {metaParts.join(' • ')}
                        </Text>
                      ) : null}
                    </View>
                    {isSelected ? <Check size={18} color="#4f46e5" /> : null}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <View style={styles.dropdownEmptyBox}>
                  <Text style={styles.dropdownEmptyText}>No matching customers found in Customer Master.</Text>
                </View>
              }
            />
          )}
        </View>
      </Modal>

      {/* Management Approver Dropdown Modal */}
      <Modal
        visible={mgtDropdownVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setMgtDropdownVisible(false)}
      >
        <TouchableOpacity
          style={styles.dropdownBackdrop}
          activeOpacity={1}
          onPress={() => setMgtDropdownVisible(false)}
        />
        <View style={styles.dropdownSheet}>
          <View style={styles.dropdownHandle} />
          <View style={styles.dropdownHeader}>
            <Text style={styles.dropdownHeaderTitle}>Select Management Approver</Text>
            <TouchableOpacity
              onPress={() => setMgtDropdownVisible(false)}
              style={styles.dropdownCloseBtn}
            >
              <X size={20} color="#64748b" />
            </TouchableOpacity>
          </View>

          {mgtApprovers.length > 4 ? (
            <View style={styles.dropdownSearchBox}>
              <Search size={16} color="#94a3b8" />
              <TextInput
                style={styles.dropdownSearchInput}
                placeholder="Search management approver..."
                placeholderTextColor="#94a3b8"
                value={mgtSearchQuery}
                onChangeText={setMgtSearchQuery}
              />
            </View>
          ) : null}

          <ScrollView style={styles.dropdownList} keyboardShouldPersistTaps="handled">
            {(() => {
              const q = mgtSearchQuery.trim().toLowerCase();
              const filteredMgt = q
                ? mgtApprovers.filter((emp) =>
                    String(emp.label || '').toLowerCase().includes(q)
                  )
                : mgtApprovers;

              if (filteredMgt.length === 0) {
                return (
                  <View style={styles.dropdownEmptyBox}>
                    <Text style={styles.dropdownEmptyText}>
                      {mgtApprovers.length === 0
                        ? 'No management approvers found. Please configure Management Approvers in Store Configuration.'
                        : 'No matching management approvers found.'}
                    </Text>
                  </View>
                );
              }

              return filteredMgt.map((emp) => {
                const isSelected = String(selectedMgt) === String(emp.id);
                return (
                  <TouchableOpacity
                    key={emp.id}
                    style={[styles.dropdownItem, isSelected && styles.dropdownItemActive]}
                    onPress={() => {
                      setSelectedMgt(emp.id);
                      setSelectedApproversByStep((prev) => ({ ...prev, 2: emp.id }));
                      setMgtDropdownVisible(false);
                    }}
                  >
                    <View style={[styles.dropdownItemIcon, isSelected && styles.dropdownItemIconActive]}>
                      <UserCheck size={16} color={isSelected ? '#ffffff' : '#4f46e5'} />
                    </View>
                    <Text
                      style={[styles.dropdownItemText, isSelected && styles.dropdownItemTextActive]}
                      numberOfLines={1}
                    >
                      {emp.label}
                    </Text>
                    {isSelected ? <Check size={18} color="#4f46e5" /> : null}
                  </TouchableOpacity>
                );
              });
            })()}
          </ScrollView>
        </View>
      </Modal>

      {/* Fullscreen Zoomable Image Preview Modal */}
      <MaterialImageZoomModal
        visible={Boolean(previewModalUrl)}
        uri={previewModalUrl}
        title="Document Preview"
        onClose={() => setPreviewModalUrl(null)}
      />

      {/* Material Module Footer */}
      <MaterialModuleFooter navigation={navigation} currentScreen="create" />
    </FormScreenShell>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  scrollContent: {
    padding: 16,
  },
  label: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#64748b',
    letterSpacing: 0.8,
    marginBottom: 8,
    marginTop: 12,
  },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 12,
    height: 48,
    gap: 8,
    marginBottom: 8,
  },
  input: {
    flex: 1,
    fontSize: 14,
    color: '#0f172a',
  },
  dropdownTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 12,
    height: 48,
    gap: 10,
    marginBottom: 8,
  },
  dropdownTriggerText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: '#0f172a',
  },
  dropdownBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
  },
  dropdownSheet: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 28,
    maxHeight: '70%',
  },
  dropdownHandle: {
    width: 42,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#cbd5e1',
    alignSelf: 'center',
    marginBottom: 12,
  },
  dropdownHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  dropdownHeaderTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  dropdownCloseBtn: {
    padding: 4,
  },
  dropdownSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 42,
    gap: 8,
    marginBottom: 10,
  },
  dropdownSearchInput: {
    flex: 1,
    fontSize: 14,
    color: '#0f172a',
  },
  dropdownList: {
    maxHeight: 320,
  },
  dropdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
    marginBottom: 6,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
  },
  dropdownItemActive: {
    backgroundColor: '#eef2ff',
    borderColor: '#4f46e5',
  },
  dropdownItemIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#eef2ff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dropdownItemIconActive: {
    backgroundColor: '#4f46e5',
  },
  dropdownItemText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: '#1e293b',
  },
  dropdownItemTextActive: {
    color: '#312e81',
    fontWeight: '700',
  },
  dropdownEmptyBox: {
    paddingVertical: 24,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  dropdownEmptyText: {
    fontSize: 13,
    color: '#64748b',
    textAlign: 'center',
    lineHeight: 19,
  },
  textAreaBox: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 12,
    marginBottom: 8,
  },
  textAreaInput: {
    fontSize: 14,
    color: '#0f172a',
    minHeight: 64,
    textAlignVertical: 'top',
  },
  materialsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  addBtnText: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#4f46e5',
  },
  scanMiniBtn: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#eef2ff',
    borderWidth: 1,
    borderColor: '#c7d2fe',
    alignItems: 'center',
    justifyContent: 'center',
  },
  autoRouteCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 11,
    backgroundColor: '#eef2ff',
    borderColor: '#c7d2fe',
    borderWidth: 1,
    borderRadius: 10,
  },
  autoRouteTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#312e81',
  },
  autoRouteSub: {
    fontSize: 11.5,
    color: '#4338ca',
    marginTop: 2,
    lineHeight: 16,
  },
  itemCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 11,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 9,
  },
  itemRowHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  itemIndexText: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#334155',
  },
  trashBtn: {
    padding: 4,
  },
  tallyPickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 52,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    gap: 10,
  },
  tallyPickerText: {
    flex: 1,
    fontSize: 14,
    fontWeight: 'bold',
    color: '#1e293b',
  },
  qtyRow: {
    flexDirection: 'row',
    gap: 8,
  },
  inputCol: {
    flex: 1,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
    marginBottom: 4,
  },
  itemInput: {
    backgroundColor: '#ffffff',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 10,
    height: 42,
    fontSize: 13,
    color: '#0f172a',
  },
  disabledInput: {
    backgroundColor: '#f8fafc',
    color: '#64748b',
  },
  submitBtn: {
    height: 52,
    backgroundColor: '#16a34a',
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 20,
    marginBottom: 30,
  },
  submitBtnText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: 'bold',
  },
  // Purpose & Attachment Styles
  purposeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  purposeCard: {
    width: '48.5%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    paddingVertical: 11,
    paddingHorizontal: 11,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
    gap: 8,
  },
  purposeCardActive: {
    borderColor: '#4f46e5',
    backgroundColor: '#eef2ff',
  },
  radioCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: '#94a3b8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioCircleActive: {
    borderColor: '#4f46e5',
  },
  radioInnerCircle: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#4f46e5',
  },
  purposeCardText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
  },
  purposeCardTextActive: {
    color: '#312e81',
    fontWeight: '700',
  },
  attachmentContainer: {
    marginBottom: 12,
  },
  docUploadCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 11,
    padding: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  docHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  docHeaderTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  attachedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#dcfce7',
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 8,
  },
  attachedBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#16a34a',
  },
  requiredTag: {
    fontSize: 11,
    fontWeight: '700',
    color: '#dc2626',
    backgroundColor: '#fee2e2',
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: 6,
  },
  btnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  uploadBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#eff6ff',
    borderWidth: 1.5,
    borderColor: '#bfdbfe',
    borderStyle: 'dashed',
    borderRadius: 10,
    paddingVertical: 12,
    gap: 6,
  },
  uploadBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563eb',
  },
  cameraBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    borderRadius: 10,
    paddingVertical: 12,
    gap: 6,
  },
  cameraBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#ffffff',
  },
  previewContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#f8fafc',
    padding: 10,
    borderRadius: 10,
  },
  thumbImage: {
    width: 64,
    height: 64,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
  },
  multiThumbCard: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    padding: 6,
    alignItems: 'center',
    gap: 6,
  },
  multiThumbActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  previewActions: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  actionBtnSecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    gap: 4,
  },
  actionBtnSecondaryText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  actionBtnDanger: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff1f2',
    borderWidth: 1,
    borderColor: '#fecdd3',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    gap: 4,
  },
  actionBtnDangerText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#dc2626',
  },
  imageModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.95)',
  },
  imageModalSafe: {
    flex: 1,
  },
  imageModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  imageModalTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#ffffff',
  },
  imageModalCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageModalBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  imageModalImg: {
    width: '100%',
    height: '100%',
  },
  selectedProductThumb: {
    width: 38,
    height: 38,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  productMetaStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 10,
  },
  productMetaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  productMetaLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
  },
  productMetaValue: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1e293b',
  },
  customerMetaSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  calendarSheet: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 16,
    paddingBottom: 32,
  },
  calendarSheetActions: {
    flexDirection: 'row',
    marginTop: 8,
  },
  calendarSheetBtn: {
    flex: 1,
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calendarSheetCancel: {
    backgroundColor: '#f1f5f9',
    marginRight: 8,
  },
  calendarSheetOk: {
    backgroundColor: '#4f46e5',
    marginLeft: 8,
  },
  calendarSheetCancelText: {
    color: '#0f172a',
    fontWeight: '700',
    fontSize: 15,
  },
  calendarSheetOkText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 15,
  },
});

export default MaterialRequestScreen;
