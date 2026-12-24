import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import {
  AlertTriangle,
  ArrowRightLeft,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  GitMerge,
  Image as ImageIcon,
  Package,
  QrCode,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  ShieldCheck,
  Trash2,
  Truck,
  User,
  X,
  XCircle
} from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import PdfPreviewModal from '../../hr/expense/components/PdfPreviewModal';
import { resolveProofImageUrl } from '../../../utils/imageUrl';
import materialApi from '../api/materialApi';
import { filterEligibleHandlers, extractUsersArray } from '../utils/handlerFilter';
import { saveCachedPendingCount } from '../utils/pendingCount';
import BarcodeScannerModal from '../components/BarcodeScannerModal';
import MaterialHeader from '../components/MaterialHeader';
import MaterialImageZoomModal, { isImageAttachment } from '../components/MaterialImageZoomModal';
import MaterialModuleFooter from '../components/MaterialModuleFooter';
import StatusBadge from '../components/StatusBadge';
import { formatIndianDate, formatIndianDateTime } from '../utils/dateFormat';

const extractAttachmentUrl = (entry) => {
  if (!entry) return '';
  const raw = typeof entry === 'string' ? entry : (entry.url || entry.uri || entry.secure_url || '');
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return resolveProofImageUrl(trimmed) || trimmed;
};

const extractAttachmentName = (entry, fallback = 'Document') => {
  if (entry && typeof entry === 'object' && entry.name) return String(entry.name).trim();
  const url = extractAttachmentUrl(entry);
  if (!url) return fallback;
  try {
    const clean = decodeURIComponent(url.split('/').pop().split('?')[0] || '');
    return clean || fallback;
  } catch (_) {
    return fallback;
  }
};

const isPdfAttachment = (entry) => {
  if (!entry) return false;
  const url = extractAttachmentUrl(entry).toLowerCase();
  const name = extractAttachmentName(entry, '').toLowerCase();
  const mime = typeof entry === 'object' ? String(entry.mime || entry.mimeType || entry.type || '').toLowerCase() : '';
  return mime.includes('pdf') || /\.pdf($|\?)/i.test(name) || /\.pdf($|\?)/i.test(url) || (/\/raw\/upload\//i.test(url) && !isImageAttachment(entry));
};

const ProofAttachmentTile = ({ url, label, labelColor = '#2563eb', isPdf, onOpenImage, onOpenPdf }) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [url]);

  if (!url) return null;

  return (
    <TouchableOpacity
      activeOpacity={0.82}
      onPress={() => {
        if (isPdf) {
          onOpenPdf({ url, name: label || 'Document.pdf' });
        } else {
          onOpenImage(url, label || 'Photo Preview');
        }
      }}
      style={{ alignItems: 'center', width: 92, gap: 5 }}
    >
      <View
        style={{
          width: 86,
          height: 86,
          borderRadius: 10,
          overflow: 'hidden',
          backgroundColor: isPdf ? '#fef2f2' : '#f1f5f9',
          borderWidth: 1,
          borderColor: isPdf ? '#fecaca' : '#cbd5e1',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {isPdf ? (
          <View style={{ alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <FileText size={28} color="#dc2626" />
            <View style={{ backgroundColor: '#dc2626', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 }}>
              <Text style={{ color: '#ffffff', fontSize: 9, fontWeight: '800' }}>PDF</Text>
            </View>
          </View>
        ) : !imgFailed ? (
          <Image
            source={{ uri: url }}
            style={{ width: '100%', height: '100%' }}
            resizeMode="cover"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <View style={{ alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <ImageIcon size={24} color="#64748b" />
            <Text style={{ fontSize: 9, color: '#64748b', fontWeight: '700' }}>Tap to view</Text>
          </View>
        )}
        <View
          style={{
            position: 'absolute',
            bottom: 4,
            right: 4,
            width: 20,
            height: 20,
            borderRadius: 10,
            backgroundColor: 'rgba(15, 23, 42, 0.72)',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Eye size={11} color="#ffffff" />
        </View>
      </View>
      <Text style={{ fontSize: 11, fontWeight: '700', color: labelColor, textAlign: 'center' }} numberOfLines={2}>
        {label}
      </Text>
    </TouchableOpacity>
  );
};

const PendingTransactionsScreen = ({ navigation, route }) => {
  const lastHandledNotifTsRef = useRef(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);

  // Raw data lists
  const [txns, setTxns] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [splits, setSplits] = useState([]);
  const [returns, setReturns] = useState([]);
  const [closeRequests, setCloseRequests] = useState([]);
  const [exchanges, setExchanges] = useState([]);
  const [merges, setMerges] = useState([]);
  const [usersList, setUsersList] = useState([]);
  const [allCompanyUsers, setAllCompanyUsers] = useState([]);

  // History-tab-only server-backed pagination state (Pending Actions tab remains unpaginated & untouched)
  const HISTORY_PAGE_SIZE = 15;
  const [historyTxns, setHistoryTxns] = useState([]);
  const [historyTransfers, setHistoryTransfers] = useState([]);
  const [historySplits, setHistorySplits] = useState([]);
  const [historyReturns, setHistoryReturns] = useState([]);
  const [historyCloseRequests, setHistoryCloseRequests] = useState([]);
  const [historyExchanges, setHistoryExchanges] = useState([]);
  const [historyMerges, setHistoryMerges] = useState([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLoadedLimit, setHistoryLoadedLimit] = useState(HISTORY_PAGE_SIZE);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyServerHasMore, setHistoryServerHasMore] = useState(false);

  // Search & Filter state
  const [search, setSearch] = useState('');
  const [statusTab, setStatusTab] = useState('pending'); // 'pending' | 'history'
  const [requestType, setRequestType] = useState('all');

  // Action Modal State
  const [modalVisible, setModalVisible] = useState(false);
  const [modalActionType, setModalActionType] = useState('approve');
  const [modalTitle, setModalTitle] = useState('');
  const [modalItem, setModalItem] = useState(null);
  const [actionRemarks, setActionRemarks] = useState('');
  const [actionSubmitting, setActionSubmitting] = useState(false);

  // Store Escalate State
  const [escalateVisible, setEscalateVisible] = useState(false);
  const [selectedTxnForEscalate, setSelectedTxnForEscalate] = useState(null);
  const [escalateTaskType, setEscalateTaskType] = useState('DISPATCH');
  const [selectedEscalateEmployee, setSelectedEscalateEmployee] = useState(null);
  const [storeTeamLead, setStoreTeamLead] = useState(null);
  const [escalateProcessingMyself, setEscalateProcessingMyself] = useState(false);
  const [escalateSubmittingAssign, setEscalateSubmittingAssign] = useState(false);

  // Store approval fields matching Screen 2 spec
  const [actionNewBarcode, setActionNewBarcode] = useState('');
  const [actionQuantity, setActionQuantity] = useState('1');
  const [actionUnit, setActionUnit] = useState('Nos');
  const [actionRate, setActionRate] = useState('');
  const [actionGodown, setActionGodown] = useState('Main Store');
  const [actionSelectedHandlerId, setActionSelectedHandlerId] = useState('');
  const [actionOtherHandlerName, setActionOtherHandlerName] = useState('');
  const [handlerPickerDropdownOpen, setHandlerPickerDropdownOpen] = useState(false);
  const [handlerSearchQuery, setHandlerSearchQuery] = useState('');

  // 2-Phase Split Approval State
  const [splitPhase, setSplitPhase] = useState(1); // 1 = Phase 1 (Accept & Tally Stock Journal), 2 = Phase 2 (Scan Barcode & Remark)
  const [splitTallyVoucherNumber, setSplitTallyVoucherNumber] = useState('');
  const [childScannedBarcodes, setChildScannedBarcodes] = useState({});
  const [activeScanningChildIndex, setActiveScanningChildIndex] = useState(null);
  const [syncingPhaseTally, setSyncingPhaseTally] = useState(false);

  const isPhase1PendingSync = (item) =>
    Boolean(
      item && (
        String(item.tallyOperationState || '').toLowerCase() === 'pending_sync' ||
        String(item.tallyVoucherNumber || '').trim().toUpperCase() === 'PENDING-SYNC'
      )
    );

  const handleSyncPhaseTally = async () => {
    if (syncingPhaseTally) return;
    setSyncingPhaseTally(true);
    try {
      const res = await materialApi.runPendingTallySync();
      if (res?.success === false) {
        Alert.alert('Sync Failed', res?.message || 'Could not reach Tally sync service.');
        return;
      }
      await fetchApprovals();
      const synced = res?.summary?.synced || 0;
      const stillPending = res?.summary?.stillPending || 0;
      if (synced > 0) {
        setReturnDetailModalVisible(false);
        Alert.alert('Tally Synced', `${synced} pending voucher(s) synced to Tally. Phase 2 barcode scanning is now unlocked!`);
      } else if (stillPending > 0) {
        Alert.alert('Tally Still Offline', 'Tally Prime is currently offline or voucher could not sync yet. Open Tally and tap Sync Tally again to unlock Phase 2.');
      } else {
        setReturnDetailModalVisible(false);
        Alert.alert('Tally Sync Checked', 'Pending sync queue is clear. If this voucher was synced automatically, Phase 2 barcode scanning is now unlocked.');
      }
    } catch (err) {
      Alert.alert('Sync Failed', err?.message || 'Could not reach Tally sync service.');
    } finally {
      setSyncingPhaseTally(false);
    }
  };

  // Helper to parse each individual child material lot for split approvals
  const getSplitChildItems = (item) => {
    if (!item) return [];

    let list = [];
    if (Array.isArray(item.childItems) && item.childItems.length > 0) {
      list = item.childItems.map((c, i) => ({
        materialName: typeof c === 'string' ? c : (c.materialName || c.name || `Child Material #${i + 1}`),
        quantity: typeof c === 'object' && c.quantity ? Number(c.quantity) : 1,
        unit: (typeof c === 'object' && c.unit) || item.unit || 'Nos',
        price: typeof c === 'object' && c.price !== undefined ? Number(c.price) : (item.price || 0),
        barcode: (typeof c === 'object' && c.barcode) || '',
      }));
    } else if (item.requestedMaterialName) {
      const parts = item.requestedMaterialName.split(/[+,]/).map((s) => s.trim()).filter(Boolean);
      if (parts.length > 1) {
        list = parts.map((p, i) => ({
          materialName: p,
          quantity: 1,
          unit: item.unit || 'Nos',
          price: item.price || 0,
          barcode: '',
        }));
      }
    }

    if (list.length === 0) {
      const qty = Math.max(1, Number(item.newQuantity) || 1);
      if (qty > 1 && (!item.unit || ['nos', 'pcs', 'unit', 'units', 'box', 'boxes'].includes(String(item.unit).toLowerCase()))) {
        list = Array.from({ length: qty }, (_, i) => ({
          materialName: `${item.requestedMaterialName || item.materialName || 'Child Material Lot'} (Unit ${i + 1})`,
          quantity: 1,
          unit: item.unit || 'Nos',
          price: (item.price || 0) / qty,
          barcode: i === 0 ? (item.newBarcode || '') : '',
        }));
      } else {
        list = [
          {
            materialName: item.requestedMaterialName || item.materialName || 'Child Material Lot #1',
            quantity: item.newQuantity || 1,
            unit: item.unit || 'Nos',
            price: item.price || 0,
            barcode: item.newBarcode || '',
          },
        ];
      }
    }

    // CRITICAL: If ANY item in list has "+" in its materialName, expand it into separate child items!
    const expanded = [];
    list.forEach((entry) => {
      if (entry.materialName && entry.materialName.includes('+')) {
        const parts = entry.materialName.split('+').map((s) => s.trim()).filter(Boolean);
        parts.forEach((p) => {
          expanded.push({
            ...entry,
            materialName: p,
            quantity: 1,
            barcode: '',
          });
        });
      } else {
        expanded.push(entry);
      }
    });

    return expanded;
  };

  // Return Detail Modal State
  const [returnDetailModalVisible, setReturnDetailModalVisible] = useState(false);
  const [selectedReturnItem, setSelectedReturnItem] = useState(null);
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState(null);
  const [previewPhotoTitle, setPreviewPhotoTitle] = useState('Photo Preview');
  const [previewPdfFile, setPreviewPdfFile] = useState(null);
  const [scannerVisible, setScannerVisible] = useState(false);

  useEffect(() => {
    const init = async () => {
      await loadUser();
      await fetchApprovals();
    };
    init();

    const unsubscribe = navigation?.addListener ? navigation.addListener('focus', () => {
      loadUser();
      fetchApprovals();
    }) : null;

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [navigation]);

  useEffect(() => {
    if (currentUser) {
      fetchApprovals();
    }
  }, [currentUser?._id, currentUser?.id]);

  const loadUser = async () => {
    try {
      const userStr = await AsyncStorage.getItem('user');
      if (userStr) {
        setCurrentUser(JSON.parse(userStr));
      }
    } catch (err) {
      console.warn('Error loading stored user profile', err);
    }
  };

  // Load History tab requests strictly based on pagination (only when History tab is active)
  const fetchHistoryPage = async (targetPage = 1) => {
    const safePage = Math.max(1, targetPage);
    const fetchLimit = Math.max(HISTORY_PAGE_SIZE, safePage * HISTORY_PAGE_SIZE);
    try {
      setHistoryLoading(true);
      const pgParams = { page: 1, limit: fetchLimit };
      const histParams = { statusScope: 'history', page: 1, limit: fetchLimit };
      const [
        txnRes,
        transferRes,
        splitRes,
        returnRes,
        closeRes,
        exchangeRes,
        mergeRes,
      ] = await Promise.all([
        materialApi.getTransactions(pgParams).catch(() => ({ data: [] })),
        materialApi.getAllTransfers(histParams).catch(() => ({ data: [] })),
        materialApi.getAllSplits(histParams).catch(() => ({ data: [] })),
        materialApi.getAllReturns(histParams).catch(() => ({ data: [] })),
        materialApi.getAllCloseRequests(pgParams).catch(() => ({ data: [] })),
        materialApi.getAllExchanges(histParams).catch(() => ({ data: [] })),
        materialApi.getAllMerges(histParams).catch(() => ({ data: [] })),
      ]);

      const extractArr = (res) => {
        if (!res) return [];
        if (Array.isArray(res)) return res;
        if (Array.isArray(res.data)) return res.data;
        if (Array.isArray(res.requests)) return res.requests;
        if (Array.isArray(res.transfers)) return res.transfers;
        if (Array.isArray(res.transactions)) return res.transactions;
        if (res.data && Array.isArray(res.data.data)) return res.data.data;
        if (res.data && Array.isArray(res.data.requests)) return res.data.requests;
        if (res.data && Array.isArray(res.data.transfers)) return res.data.transfers;
        return [];
      };

      const hTxns = extractArr(txnRes);
      const hTransfers = extractArr(transferRes);
      const hSplits = extractArr(splitRes);
      const hReturns = extractArr(returnRes);
      const hCloses = extractArr(closeRes);
      const hExchanges = extractArr(exchangeRes);
      const hMerges = extractArr(mergeRes);

      setHistoryTxns(hTxns);
      setHistoryTransfers(hTransfers);
      setHistorySplits(hSplits);
      setHistoryReturns(hReturns);
      setHistoryCloseRequests(hCloses);
      setHistoryExchanges(hExchanges);
      setHistoryMerges(hMerges);
      setHistoryLoadedLimit(fetchLimit);
      setHistoryPage(safePage);
      setHistoryLoaded(true);

      const hasMoreAny = [
        { total: txnRes?.pagination?.total ?? txnRes?.total ?? hTxns.length, len: hTxns.length },
        { total: transferRes?.total ?? hTransfers.length, len: hTransfers.length },
        { total: splitRes?.total ?? hSplits.length, len: hSplits.length },
        { total: returnRes?.total ?? hReturns.length, len: hReturns.length },
        { total: closeRes?.total ?? hCloses.length, len: hCloses.length },
        { total: exchangeRes?.total ?? hExchanges.length, len: hExchanges.length },
        { total: mergeRes?.total ?? hMerges.length, len: hMerges.length },
      ].some((x) => (Number(x.total) || 0) > x.len);
      setHistoryServerHasMore(hasMoreAny);
    } catch (err) {
      console.warn('Error fetching history page:', err);
    } finally {
      setHistoryLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (statusTab === 'history' && !historyLoaded && !historyLoading && currentUser) {
      fetchHistoryPage(1);
    }
  }, [statusTab, historyLoaded, currentUser?._id, currentUser?.id]);

  useEffect(() => {
    if (statusTab === 'history') {
      setHistoryPage(1);
    }
  }, [search, requestType]);

  const fetchApprovals = async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const [
        txnRes,
        transferRes,
        splitRes,
        returnRes,
        closeRes,
        exchangeRes,
        mergeRes,
        usersRes,
        allUsersRes,
      ] = await Promise.all([
        materialApi.getTransactions().catch(() => ({ data: [] })),
        materialApi.getAllTransfers({ statusScope: 'pending' }).catch(() => ({ data: [] })),
        materialApi.getAllSplits({ statusScope: 'pending' }).catch(() => ({ data: [] })),
        materialApi.getAllReturns({ statusScope: 'pending' }).catch(() => ({ data: [] })),
        materialApi.getAllCloseRequests().catch(() => ({ data: [] })),
        materialApi.getAllExchanges({ statusScope: 'pending' }).catch(() => ({ data: [] })),
        materialApi.getAllMerges({ statusScope: 'pending' }).catch(() => ({ data: [] })),
        materialApi.getStoreEmployees().catch(() => []),
        materialApi.getUsers().catch(() => []),
      ]);

      const extractArray = (res) => {
        if (!res) return [];
        if (Array.isArray(res)) return res;
        if (Array.isArray(res.data)) return res.data;
        if (Array.isArray(res.employees)) return res.employees;
        if (Array.isArray(res.requests)) return res.requests;
        if (res.data && Array.isArray(res.data.data)) return res.data.data;
        if (res.data && Array.isArray(res.data.employees)) return res.data.employees;
        if (res.data && Array.isArray(res.data.requests)) return res.data.requests;
        if (res.data && Array.isArray(res.data.transfers)) return res.data.transfers;
        if (Array.isArray(res.transfers)) return res.transfers;
        return [];
      };

      const allTxns = extractArray(txnRes);
      const allTransfers = extractArray(transferRes);
      const allSplits = extractArray(splitRes);
      const allReturns = extractArray(returnRes);
      const allCloses = extractArray(closeRes);
      const allExchanges = extractArray(exchangeRes);
      const allMerges = extractArray(mergeRes);

      // usersRes is store configuration employees
      let fetchedUsers = (usersRes && usersRes.data) || usersRes || {};
      let uArr = [];
      let tl = null;
      if (Array.isArray(fetchedUsers)) {
        uArr = fetchedUsers;
      } else if (fetchedUsers.employees) {
        uArr = fetchedUsers.employees;
        tl = fetchedUsers.teamLead || null;
      }
      if (!Array.isArray(uArr)) uArr = [];
      setUsersList(uArr);
      setAllCompanyUsers(extractArray(allUsersRes));
      setStoreTeamLead(tl);

      setTxns(allTxns);
      setTransfers(allTransfers);
      setSplits(allSplits);
      setReturns(allReturns);
      setCloseRequests(allCloses);
      setExchanges(allExchanges);
      setMerges(allMerges);
      setHistoryLoaded(false);
    } catch (err) {
      console.warn('Error fetching pending approvals', err);
      setErrorMsg(err.message || 'Failed to load pending transactions.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const getResolvedEmployee = (item) => {
    if (!item) return { name: 'Staff Employee', employeeId: '', department: '', role: '' };

    let emp = item.requester || item.fromUser || item.user || null;
    let empIdStr = '';
    if (emp && typeof emp === 'object') {
      empIdStr = String(emp._id || emp.id || emp.employeeId || '').trim();
    } else if (typeof emp === 'string') {
      empIdStr = emp.trim();
    }

    let fullUser = null;
    if (empIdStr && Array.isArray(usersList) && usersList.length > 0) {
      fullUser = usersList.find((u) => {
        const uId = String(u._id || u.id || '');
        const uEmpId = String(u.employeeId || '');
        return (uId && uId === empIdStr) || (uEmpId && uEmpId === empIdStr);
      });
    }

    if (!fullUser && currentUser) {
      const cId = String(currentUser?._id || currentUser?.id || '');
      const cEmpId = String(currentUser?.employeeId || '');
      if ((cId && cId === empIdStr) || (cEmpId && cEmpId === empIdStr)) {
        fullUser = currentUser;
      }
    }

    // 1. Department resolution (never return raw 24-char ObjectId strings)
    const isHexId = (s) => typeof s === 'string' && /^[0-9a-fA-F]{24}$/.test(s.trim());
    let deptName = '';
    const userDept = (fullUser && fullUser.department) || (emp && typeof emp === 'object' && emp.department);
    if (userDept) {
      if (typeof userDept === 'object') {
        deptName = userDept.name || userDept.departmentName || '';
      } else if (typeof userDept === 'string' && !isHexId(userDept)) {
        deptName = userDept;
      }
    }
    if (!deptName) {
      const itemDept = item.fromDepartment || item.department;
      if (itemDept) {
        if (typeof itemDept === 'object') {
          deptName = itemDept.name || itemDept.departmentName || '';
        } else if (typeof itemDept === 'string' && !isHexId(itemDept)) {
          deptName = itemDept;
        }
      }
    }

    // 2. Role / Designation resolution
    let roleName = (fullUser && (fullUser.designation || fullUser.role)) ||
      (emp && typeof emp === 'object' && (emp.designation || emp.role)) ||
      '';
    if (roleName) {
      roleName = String(roleName).replace(/_/g, ' ').toUpperCase();
    }

    // 3. Employee ID
    let employeeId = (fullUser && fullUser.employeeId) ||
      (emp && typeof emp === 'object' && (emp.employeeId || emp.employeeIdCode)) ||
      '';

    // 4. Name
    let name = (fullUser && (fullUser.fullName || fullUser.name)) ||
      (emp && typeof emp === 'object' && (emp.fullName || emp.name)) ||
      getReturnUserDisplay(emp);

    return { name, employeeId, department: deptName, role: roleName };
  };

  const handleDeleteRequest = (item) => {
    Alert.alert(
      'Delete Material Request',
      `Are you sure you want to delete material request #${item.transactionId || ''}? This action cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              setActionSubmitting(true);
              const targetId = item._id || item.transactionId;
              const res = await materialApi.deleteTransaction(targetId);
              if (res && res.success !== false) {
                Alert.alert('Deleted', 'Material request deleted successfully.');
                setReturnDetailModalVisible(false);
                fetchApprovals();
              } else {
                Alert.alert('Error', res?.message || 'Failed to delete request.');
              }
            } catch (err) {
              Alert.alert('Error', err.response?.data?.message || err.message);
            } finally {
              setActionSubmitting(false);
            }
          },
        },
      ]
    );
  };

  const getReturnUserDisplay = (userProp) => {
    if (!userProp) return currentUser ? (currentUser?.fullName || currentUser?.name || 'Staff Employee') : 'Staff Employee';
    if (typeof userProp === 'object') {
      const name = userProp.fullName || userProp.name;
      if (name && !/^[0-9a-fA-F]{24}$/.test(String(name))) {
        return name;
      }
    }
    const strId = String(userProp._id || userProp.id || userProp).trim();
    const foundUser = (usersList || []).find((u) => {
      const uId = String(u._id || u.id || '');
      const empId = String(u.employeeId || '');
      return (uId && uId === strId) || (empId && empId === strId);
    });
    if (foundUser && (foundUser.fullName || foundUser.name)) {
      return foundUser.fullName || foundUser.name;
    }
    if (currentUser) {
      const cId = String(currentUser?._id || currentUser?.id || '');
      const cEmpId = String(currentUser?.employeeId || '');
      if ((cId && cId === strId) || (cEmpId && cEmpId === strId)) {
        return currentUser?.fullName || currentUser?.name || 'Staff Employee';
      }
    }
    return strId;
  };

  const formatDateTime = (timestamp) => {
    if (!timestamp) return 'N/A';
    return formatIndianDateTime(timestamp, String(timestamp));
  };

  const resolveUserLabel = (userProp) => {
    if (!userProp) return '';
    const isHexId = (val) => typeof val === 'string' && /^[0-9a-fA-F]{24}$/.test(val.trim());
    if (typeof userProp === 'object') {
      const name = userProp.fullName || userProp.name;
      if (name && !isHexId(String(name))) return String(name).trim();
    }
    const strId = String(typeof userProp === 'object' ? (userProp._id || userProp.id || userProp.employeeId || '') : userProp).trim();
    if (!strId) return '';
    const pool = [...(allCompanyUsers || []), ...(usersList || [])];
    const found = pool.find((u) => {
      const uId = String(u?._id || u?.id || '');
      const empId = String(u?.employeeId || '');
      return (uId && uId === strId) || (empId && empId === strId);
    });
    if (found && (found.fullName || found.name)) {
      return String(found.fullName || found.name).trim();
    }
    if (currentUser) {
      const cId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
      const cEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
      if ((cId && cId === strId) || (cEmpId && cEmpId === strId)) {
        return String(currentUser?.fullName || currentUser?.name || currentUser?.user?.fullName || currentUser?.user?.name || '').trim();
      }
    }
    return isHexId(strId) ? '' : strId;
  };

  const buildActivityHistory = (item) => {
    if (!item || typeof item !== 'object') return [];
    const entries = [];

    const normalizeActionLabel = (rawAction, rawRole) => {
      const a = String(rawAction || '').trim();
      const r = String(rawRole || '').replace(/_/g, ' ').trim();
      if (!a) return r ? `${r} Action` : 'Activity';
      const lower = a.toLowerCase();
      if (lower === 'approved') return r ? `${r} Approved` : 'Approved';
      if (lower === 'rejected') return r ? `${r} Rejected` : 'Rejected';
      if (lower === 'submitted') return 'Request Submitted';
      return a.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
    };

    const resolveRoleText = (rawRole, userObj) => {
      const r = rawRole || (userObj && typeof userObj === 'object' ? (userObj.designation || userObj.role) : '');
      return r ? String(r).replace(/_/g, ' ').trim().toUpperCase() : '';
    };

    const pushEntry = ({ action, actor, role, remark, timestamp, tone }) => {
      const cleanAction = String(action || '').trim();
      const actorName = resolveUserLabel(actor) || (typeof actor === 'string' && !/^[0-9a-fA-F]{24}$/.test(actor.trim()) ? actor.trim() : '');
      const cleanRemark = String(remark || '').trim();
      const roleText = resolveRoleText(role, actor);
      if (!cleanAction && !actorName && !cleanRemark) return;

      const tsMs = timestamp ? new Date(timestamp).getTime() : 0;
      const validTs = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : 0;
      const actionKey = cleanAction.toLowerCase().replace(/[^a-z0-9]/g, '');

      // Merge near-identical entries from approvalChain + timeline (same actor/action within 2 mins)
      const existing = entries.find((e) => {
        const sameActor = (e.actorName || '').toLowerCase() === (actorName || '').toLowerCase();
        const sameTime = validTs && e._tsMs && Math.abs(e._tsMs - validTs) <= 120000;
        const eKey = e.action.toLowerCase().replace(/[^a-z0-9]/g, '');
        const relatedAction = eKey === actionKey ||
          (eKey.includes('approv') && actionKey.includes('approv')) ||
          (eKey.includes('reject') && actionKey.includes('reject')) ||
          (eKey.includes('submit') && actionKey.includes('submit')) ||
          (eKey.includes('creat') && actionKey.includes('submit'));
        return sameTime && relatedAction && (sameActor || !actorName || !e.actorName);
      });

      if (existing) {
        if (!existing.actorName && actorName) existing.actorName = actorName;
        if (!existing.roleText && roleText) existing.roleText = roleText;
        if (cleanRemark && (!existing.remark || cleanRemark.length > existing.remark.length)) {
          existing.remark = cleanRemark;
        }
        return;
      }

      const lowerAct = cleanAction.toLowerCase();
      const resolvedTone = tone || (
        lowerAct.includes('reject') || lowerAct.includes('declin') ? 'danger' :
        lowerAct.includes('approv') || lowerAct.includes('accept') || lowerAct.includes('receiv') || lowerAct.includes('complet') ? 'success' :
        lowerAct.includes('escalat') || lowerAct.includes('transfer') || lowerAct.includes('resubmit') ? 'warning' :
        'info'
      );

      entries.push({
        action: cleanAction || 'Update',
        actorName: actorName || 'System',
        roleText,
        remark: cleanRemark,
        timestamp: timestamp || null,
        _tsMs: validTs,
        tone: resolvedTone,
      });
    };

    // 1. Approval chain records (TL, Management, Store, etc.)
    if (Array.isArray(item.approvalChain)) {
      item.approvalChain.forEach((step) => {
        if (!step) return;
        pushEntry({
          action: normalizeActionLabel(step.action, step.role),
          actor: step.user,
          role: step.role,
          remark: step.remarks || step.remark || step.reason || '',
          timestamp: step.timestamp || step.date || step.createdAt,
        });
      });
    }

    // 2. Timeline records
    if (Array.isArray(item.timeline)) {
      item.timeline.forEach((ev) => {
        if (!ev) return;
        pushEntry({
          action: normalizeActionLabel(ev.action, ''),
          actor: ev.user,
          role: ev.role,
          remark: ev.remarks || ev.description || ev.note || '',
          timestamp: ev.timestamp || ev.date || ev.createdAt,
        });
      });
    }

    // 3. History records (transfers, returns, splits, conversions, exchanges, merges)
    if (Array.isArray(item.history)) {
      item.history.forEach((h) => {
        if (!h) return;
        pushEntry({
          action: normalizeActionLabel(h.action, h.role),
          actor: h.user || h.by,
          role: h.role,
          remark: h.remarks || h.description || h.reason || '',
          timestamp: h.timestamp || h.date || h.createdAt,
        });
      });
    }

    // 4. Explicit fallback fields when not already captured in arrays above
    const hasSubmitted = entries.some((e) => /submit|creat|request/i.test(e.action));
    if (!hasSubmitted && (item.requester || item.fromUser || item.createdAt || item.requestedAt)) {
      pushEntry({
        action: 'Request Created',
        actor: item.requester || item.fromUser,
        role: (item.requester && typeof item.requester === 'object' ? (item.requester.designation || item.requester.role) : '') || 'Requester',
        remark: item.description || item.remarks || item.reason || item.warrantyReason || '',
        timestamp: item.createdAt || item.requestedAt,
        tone: 'info',
      });
    }

    const hasApprovedEntry = entries.some((e) => /approv|accept/i.test(e.action));
    if (!hasApprovedEntry && (item.approvedBy || item.approvedAt)) {
      pushEntry({
        action: 'Approved',
        actor: item.approvedBy || item.store,
        role: item.approvedBy && typeof item.approvedBy === 'object' ? (item.approvedBy.designation || item.approvedBy.role) : '',
        remark: item.storeRemark || item.approvalRemarks || '',
        timestamp: item.approvedAt,
        tone: 'success',
      });
    } else if (item.storeRemark && !entries.some((e) => e.remark && e.remark.includes(String(item.storeRemark).trim()))) {
      pushEntry({
        action: 'Store Remark',
        actor: item.store || item.approvedBy,
        role: 'Store',
        remark: item.storeRemark,
        timestamp: item.approvedAt || item.updatedAt,
        tone: 'info',
      });
    }

    if (item.dispatchedBy || item.dispatchedAt) {
      pushEntry({
        action: 'Dispatched',
        actor: item.dispatchedBy || item.store,
        role: 'Store',
        remark: '',
        timestamp: item.dispatchedAt,
        tone: 'info',
      });
    }

    if (item.receivedAt) {
      pushEntry({
        action: 'Received',
        actor: item.receivedBy || item.receiver || item.requester,
        role: 'Requester',
        remark: '',
        timestamp: item.receivedAt,
        tone: 'success',
      });
    }

    const hasRejectedEntry = entries.some((e) => /reject|declin/i.test(e.action));
    if (!hasRejectedEntry && (item.rejectedBy || item.rejectedAt || item.rejectionReason)) {
      pushEntry({
        action: 'Rejected',
        actor: item.rejectedBy,
        role: item.rejectedBy && typeof item.rejectedBy === 'object' ? (item.rejectedBy.designation || item.rejectedBy.role) : '',
        remark: item.rejectionReason || '',
        timestamp: item.rejectedAt,
        tone: 'danger',
      });
    }

    if (item.pendingHandlerTransfer && (item.pendingHandlerTransfer.fromHandler || item.pendingHandlerTransfer.remarks || item.pendingHandlerTransfer.rejectReason)) {
      const pht = item.pendingHandlerTransfer;
      pushEntry({
        action: `Handler Transfer (${String(pht.status || 'pending').toUpperCase()})`,
        actor: pht.fromHandler,
        role: 'Handler',
        remark: pht.rejectReason || pht.remarks || (pht.toHandler ? `Transfer to ${resolveUserLabel(pht.toHandler)}` : ''),
        timestamp: pht.requestedAt || pht.updatedAt,
        tone: pht.status === 'rejected' ? 'danger' : 'warning',
      });
    }

    // Sort chronologically (oldest first so workflow progression reads top-to-bottom)
    entries.sort((a, b) => (a._tsMs || 0) - (b._tsMs || 0));
    return entries;
  };

  const isHistoryFinalStatus = (status) => {
    if (!status) return false;
    const s = String(status).toLowerCase();
    // 'store_accepted', 'dispatched', and 'in_transit' are intermediate pending states
    // awaiting handler delivery, physical receiving, or requester rejection. Never treat as history final status!
    if (s === 'store_accepted' || s === 'dispatched' || s === 'in_transit') return false;
    // Strictly accepted / approved / completed or rejected final outcomes (store_received stays in Pending until Store TL completes return)
    const isAccepted = ['approved', 'accepted', 'completed', 'closed', 'active'].includes(s);
    const isRejected = s.includes('reject');
    return isAccepted || isRejected;
  };

  const getReturnCardStatus = (item) => {
    if (!item) return 'pending';
    if (item.status === 'completed' || item.status === 'closed') {
      return 'completed';
    }
    return item.status || 'pending';
  };

  const filterBySearch = (item, idKey = 'transactionId') => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    const idMatch = (item[idKey] || item.barcode || item.oldBarcode || '').toLowerCase().includes(q);
    const userMatch = (
      (item.requester && item.requester.fullName) ||
      (item.fromUser && item.fromUser.fullName) ||
      (item.requester && item.requester.name) ||
      ''
    ).toLowerCase().includes(q);
    const matMatch = (
      item.materialName ||
      (item.materials && item.materials[0]?.name) ||
      ''
    ).toLowerCase().includes(q);
    const handlerMatch = (item.otherHandlerName || '').toLowerCase().includes(q);
    return idMatch || userMatch || matMatch || handlerMatch;
  };

  const isTrueSuperOrCompanyAdmin = (user) => {
    if (!user) return false;
    const userRole = String(user.role || user.user?.role || '').toLowerCase();
    const roleCode = String(user.roleCode || user.user?.roleCode || '').toUpperCase();
    return (
      user.isSuperAdmin === true ||
      user.scope === 'GLOBAL' ||
      user.user?.scope === 'GLOBAL' ||
      ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(userRole) ||
      ['TCSA1', 'TCCA1'].includes(roleCode)
    );
  };

  const isAssignedStoreUser = (user, item) => {
    if (!user) return false;
    const userId = String(user._id || user.id || user.user?._id || user.user?.id || '');
    const name = String(user.fullName || user.name || user.user?.fullName || user.user?.name || '').toLowerCase();
    const userRole = String(user.role || user.user?.role || '').toLowerCase();
    const roleCode = String(user.roleCode || user.user?.roleCode || '').toUpperCase();
    const adminType = String(user.adminType || user.departmentAdminType || user.user?.adminType || user.user?.departmentAdminType || '').toLowerCase();

    // Explicit block: Gokul Shirgaon and non-TL store staff are not store approvers
    if (name.includes('gokul')) return false;

    // Super Admin, Company Admin, and Store Admin / Store TL override (NEVER Management users with role === 'admin')
    if (
      isTrueSuperOrCompanyAdmin(user) ||
      ['store_admin', 'store', 'store_manager', 'store_team_lead', 'warehouse'].includes(userRole) ||
      ['TCSTR1', 'TCST7A', 'STORE_ADMIN'].includes(roleCode) ||
      (userRole === 'department_admin' && ['store', 'warehouse'].includes(adminType))
    ) {
      return true;
    }

    // Management users are NEVER Store approvers
    if (userRole === 'management' || userRole === 'admin') {
      return false;
    }

    // Team Lead match: Strictly Team Lead selected in Store Configuration
    if (storeTeamLead) {
      const tlId = typeof storeTeamLead === 'object' ? String(storeTeamLead._id || storeTeamLead.id || '') : String(storeTeamLead);
      if (tlId && tlId === userId) return true;
    }

    // Explicitly check if item is assigned to this store employee
    if (item) {
      const assignedStoreId = String(item.assignedStoreUser?._id || item.assignedStoreUser?.id || item.assignedStoreUser || '');
      const assignedToId = String(item.assignedTo?._id || item.assignedTo?.id || item.assignedTo || '');
      if ((assignedStoreId && assignedStoreId === userId) || (assignedToId && assignedToId === userId)) {
        return true;
      }
    }

    return false;
  };

  const isManagementUser = (user, item) => {
    if (!user) return false;
    const uId = String(user._id || user.id || user.user?._id || user.user?.id || '');
    if (item && item.managementApprover) {
      const mId = String(item.managementApprover._id || item.managementApprover.id || item.managementApprover);
      if (uId && mId && uId === mId) return true;
    }
    if (item && item.optionalManagementApprover) {
      const optId = String(item.optionalManagementApprover._id || item.optionalManagementApprover.id || item.optionalManagementApprover);
      if (uId && optId && uId === optId) return true;
    }
    const userRole = String(user.role || user.user?.role || '').toLowerCase();
    const adminType = String(user.adminType || user.departmentAdminType || user.user?.adminType || user.user?.departmentAdminType || '').toLowerCase();
    if (userRole === 'management' || userRole === 'admin' || adminType === 'management') return true;
    if (isTrueSuperOrCompanyAdmin(user)) return true;
    return false;
  };

  const isAccountsUser = (user) => {
    if (!user) return false;
    const userRole = String(user.role || user.user?.role || '').toLowerCase();
    const adminType = String(user.adminType || user.departmentAdminType || user.user?.adminType || user.user?.departmentAdminType || '').toLowerCase();
    const roleCode = String(user.roleCode || user.user?.roleCode || '').toUpperCase();
    if (['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(userRole)) return true;
    if (userRole === 'department_admin' && (adminType === 'accounts' || adminType === 'account' || adminType === 'finance')) return true;
    if (['ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(roleCode)) return true;
    if (isTrueSuperOrCompanyAdmin(user)) return true;
    return false;
  };

  const getFilteredItems = (tabOverride = statusTab, typeOverride = requestType) => {
    const useHistorySource = tabOverride === 'history';
    const srcTxns = useHistorySource ? historyTxns : txns;
    const srcTransfers = useHistorySource ? historyTransfers : transfers;
    const srcSplits = useHistorySource ? historySplits : splits;
    const srcReturns = useHistorySource ? historyReturns : returns;
    const srcCloseRequests = useHistorySource ? historyCloseRequests : closeRequests;
    const srcExchanges = useHistorySource ? historyExchanges : exchanges;
    const srcMerges = useHistorySource ? historyMerges : merges;

    const list = [];
    const role = String(currentUser?.role || currentUser?.user?.role || '').toLowerCase();
    const userId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
    const userEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
    const adminType = String(currentUser?.adminType || currentUser?.departmentAdminType || currentUser?.user?.adminType || currentUser?.user?.departmentAdminType || '').toLowerCase();
    const roleCode = String(currentUser?.roleCode || currentUser?.user?.roleCode || '').toUpperCase();
    const isSuperOrCompanyAdmin = isTrueSuperOrCompanyAdmin(currentUser);
    const isStore = isAssignedStoreUser(currentUser);
    const storeTlUserId = storeTeamLead
      ? (typeof storeTeamLead === 'object' ? String(storeTeamLead._id || storeTeamLead.id || '') : String(storeTeamLead))
      : '';
    const isStoreTeamLeadUser = Boolean(userId && storeTlUserId && storeTlUserId === userId);
    const isTL = !isStore && !isStoreTeamLeadUser && (
      role === 'team_lead' ||
      role === 'tl' ||
      adminType === 'team_lead' ||
      Boolean(currentUser?.isTeamLead || currentUser?.user?.isTeamLead) ||
      roleCode === 'TCTL1' ||
      (roleCode.includes('TL') && !roleCode.startsWith('TCST'))
    );
    const isMgt = isManagementUser(currentUser);
    const isAcc = isAccountsUser(currentUser);
    const isPureMgt = (role === 'management' || role === 'admin' || adminType === 'management' || isMgt) && !isStore && !isSuperOrCompanyAdmin;

    // 1. Material Requests
    if (['all', 'material'].includes(typeOverride)) {
      const filteredTxns = srcTxns.filter((t) => {
        const status = t.status;
        const senderId = String(typeof t.requester === 'object' ? (t.requester?._id || t.requester?.id || '') : (t.requester || ''));
        const senderEmpId = String(typeof t.requester === 'object' ? (t.requester?.employeeId || '') : '');
        const receiverId = String(typeof t.receiver === 'object' ? (t.receiver?._id || t.receiver?.id || '') : (t.receiver || ''));
        const receiverEmpId = String(typeof t.receiver === 'object' ? (t.receiver?.employeeId || '') : '');
        const handlerId = String(typeof t.handler === 'object' ? (t.handler?._id || t.handler?.id || '') : (t.handler || ''));
        const handlerEmpId = String(typeof t.handler === 'object' ? (t.handler?.employeeId || '') : '');
        const tlId = String(typeof t.teamLead === 'object' ? (t.teamLead?._id || t.teamLead?.id || '') : (t.teamLead || ''));
        const mgtId = String(typeof t.managementApprover === 'object' ? (t.managementApprover?._id || t.managementApprover?.id || '') : (t.managementApprover || ''));
        const optMgtId = String(typeof t.optionalManagementApprover === 'object' ? (t.optionalManagementApprover?._id || t.optionalManagementApprover?.id || '') : (t.optionalManagementApprover || ''));

        const isSender = (userId && senderId && userId === senderId) || (userEmpId && senderId && userEmpId === senderId) || (userEmpId && senderEmpId && userEmpId === senderEmpId);
        const isReceiver = (userId && receiverId && userId === receiverId) || (userEmpId && receiverId && userEmpId === receiverId) || (userEmpId && receiverEmpId && userEmpId === receiverEmpId);
        const isHandler = (userId && handlerId && userId === handlerId) || (userEmpId && handlerId && userEmpId === handlerId) || (userEmpId && handlerEmpId && userEmpId === handlerEmpId);
        const isAssignedTL = userId && tlId && (userId === tlId);
        const isAssignedMgt = userId && mgtId && (userId === mgtId);
        const isAssignedOptMgt = Boolean(userId && optMgtId && userId === optMgtId);
        const isAssignedStore = isAssignedStoreUser(currentUser, t);

        const storeFields = [t.store, t.storeAdmin, t.assignedStoreUser, t.assignedTo].filter(Boolean);
        const assignedStoreIds = storeFields.map(f => String(typeof f === 'object' ? (f._id || f.id || '') : f));
        const hasExplicitAssignments = assignedStoreIds.length > 0;
        const isStoreTeamLead = storeTeamLead && (typeof storeTeamLead === 'object' ? String(storeTeamLead._id || storeTeamLead.id || '') : String(storeTeamLead)) === userId;
        const isExplicitlyAssignedToSomeoneElse = hasExplicitAssignments && !assignedStoreIds.includes(userId) && !isStoreTeamLead;

        if (tabOverride === 'pending') {
          // 1. If status is 'submitted':
          // - If teamLead is assigned: ONLY that assigned TL (or Super/Company Admin) sees it.
          // - If teamLead is NOT assigned (1-step / TL-bypassed): assigned Management Approver sees it, or same-dept TL when dept matches strictly.
          if (status === 'submitted') {
            if (isSender) return false;
            if (isSuperOrCompanyAdmin) return filterBySearch(t, 'transactionId');
            if (tlId) {
              return isAssignedTL ? filterBySearch(t, 'transactionId') : false;
            }
            if (mgtId && (isAssignedMgt || isAssignedOptMgt)) {
              return filterBySearch(t, 'transactionId');
            }
            if (isTL) {
              const userDept = currentUser?.department || currentUser?.user?.department;
              const userDeptId = String(typeof userDept === 'object' ? (userDept?._id || userDept?.id || '') : (userDept || ''));
              const userDeptName = String(typeof userDept === 'object' ? (userDept?.name || userDept?.departmentName || '') : '').toLowerCase();
              const txnDept = t.department;
              const txnDeptId = String(typeof txnDept === 'object' ? (txnDept?._id || txnDept?.id || '') : (txnDept || ''));
              const txnDeptName = String(typeof txnDept === 'object' ? (txnDept?.name || txnDept?.departmentName || '') : '').toLowerCase();

              const sameDept = Boolean(
                (userDeptId && txnDeptId && userDeptId === txnDeptId) ||
                (userDeptName && txnDeptName && userDeptName === txnDeptName)
              );

              if (sameDept) return filterBySearch(t, 'transactionId');
            }
            return false; // Do not show to other departments, Management or Store until TL approves
          }

          // 2. If status is 'tl_approved':
          // Strictly visible ONLY to the assigned Management Approver or their configured Optional Approver (or Super/Company Admin).
          if (status === 'tl_approved') {
            if (isSender) return false;
            if (isSuperOrCompanyAdmin) return filterBySearch(t, 'transactionId');
            if (mgtId) {
              return (isAssignedMgt || isAssignedOptMgt) ? filterBySearch(t, 'transactionId') : false;
            }
            if (isMgt) return filterBySearch(t, 'transactionId');
            return false;
          }

          if (['mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(status)) {
            // Strictly visible only to Store Config Team Lead, Store Admin, assigned Store Staff (pre-checklist only), and Super/Company Admin
            if (isSender) return false;
            if (isPureMgt) return false;
            if (['ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(status)) {
              // Final checklist is strictly actionable by Store TL / Store Admin / Super or Company Admin (not regular assigned store staff who submitted it)
              if (isStoreTeamLead || isStore || isSuperOrCompanyAdmin) {
                return filterBySearch(t, 'transactionId');
              }
              return false;
            }
            if (isStoreTeamLead || isStore || isAssignedStore || isSuperOrCompanyAdmin) {
              return filterBySearch(t, 'transactionId');
            }
            return false;
          }

          // 4. If status is 'dispatched' or 'handler_assigned' or 'in_transit' or 'store_accepted'
          if (['dispatched', 'handler_assigned', 'in_transit', 'store_accepted'].includes(status)) {
            const toHandlerId = String(typeof t.pendingHandlerTransfer?.toHandler === 'object' ? (t.pendingHandlerTransfer?.toHandler?._id || t.pendingHandlerTransfer?.toHandler?.id || '') : (t.pendingHandlerTransfer?.toHandler || ''));
            const toHandlerEmpId = String(typeof t.pendingHandlerTransfer?.toHandler === 'object' ? (t.pendingHandlerTransfer?.toHandler?.employeeId || '') : '');

            const isPendingToHandler = t.pendingHandlerTransfer?.status === 'pending' && ((userId && toHandlerId && userId === toHandlerId) || (userEmpId && toHandlerId && userEmpId === toHandlerId) || (userEmpId && toHandlerEmpId && userEmpId === toHandlerEmpId));

            if (isPendingToHandler) return filterBySearch(t, 'transactionId');
            // Handler sees active delivery states only; once delivered ('dispatched'/'in_transit'), only requester/receiver acts on it
            if (isHandler && ['store_accepted', 'handler_assigned', 'collected'].includes(status)) return filterBySearch(t, 'transactionId');
            if (isPureMgt && !isSender && !isReceiver) return false;
            if ((isSender || isReceiver || isSuperOrCompanyAdmin) && ['dispatched', 'in_transit'].includes(status)) return filterBySearch(t, 'transactionId');
            if ((isAssignedStore || isStore) && (status === 'store_accepted' || t.handlerRejected || t.handlerStatus === 'declined' || t.handlerStatus === 'rejected') && !isHandler) {
              if (isExplicitlyAssignedToSomeoneElse && !isSuperOrCompanyAdmin) return false;
              return filterBySearch(t, 'transactionId');
            }
            return false;
          }

          const isPending = ['submitted', 'tl_approved', 'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist', 'store_accepted', 'handler_assigned', 'dispatched'].includes(status);
          if (!isPending) return false;
        } else {
          // History tab: completed/rejected requests + any request where this user was a past handler (handed off or declined)
          const historyHandlerIds = Array.isArray(t.handlerHistory)
            ? t.handlerHistory.map((h) => String(typeof h === 'object' ? (h?._id || h?.id || '') : (h || '')))
            : [];
          const resolvedFromH = String(typeof t.pendingHandlerTransfer?.fromHandler === 'object' ? (t.pendingHandlerTransfer?.fromHandler?._id || t.pendingHandlerTransfer?.fromHandler?.id || '') : (t.pendingHandlerTransfer?.fromHandler || ''));
          const isPendingParty = t.pendingHandlerTransfer?.status === 'pending' && (
            (userId && resolvedFromH && userId === resolvedFromH) ||
            (userId && String(typeof t.pendingHandlerTransfer?.toHandler === 'object' ? (t.pendingHandlerTransfer?.toHandler?._id || t.pendingHandlerTransfer?.toHandler?.id || '') : (t.pendingHandlerTransfer?.toHandler || '')) === userId)
          );
          const isPastHandler = !isHandler && !isPendingParty && Boolean(
            userId && (
              historyHandlerIds.includes(userId) ||
              (t.pendingHandlerTransfer?.status !== 'pending' && resolvedFromH && userId === resolvedFromH)
            )
          );
          const isDeliveredHandler = isHandler && ['dispatched', 'in_transit'].includes(status);
          if (isPastHandler || isDeliveredHandler) {
            return filterBySearch(t, 'transactionId');
          }

          // Show approved/rejected requests in History immediately for the particular TL, MG, or Optional User who acted on them
          const hasMyApproval = Array.isArray(t.approvalChain) && t.approvalChain.some((a) => {
            if (!['approved', 'rejected'].includes(a.action)) return false;
            const aUserId = String(typeof a.user === 'object' ? (a.user?._id || a.user?.id || '') : (a.user || ''));
            return Boolean(userId && aUserId && aUserId === userId);
          });
          const isPostTLStatus = [
            'tl_approved', 'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist',
            'ready_for_return_checklist', 'store_accepted', 'handler_assigned', 'dispatched',
            'active', 'partially_returned', 'closed', 'completed'
          ].includes(status);
          const isPostMgtStatus = [
            'mgt_approved', 'ready_for_dispatch', 'ready_for_dispatch_checklist',
            'ready_for_return_checklist', 'store_accepted', 'handler_assigned', 'dispatched',
            'active', 'partially_returned', 'closed', 'completed'
          ].includes(status);
          if (hasMyApproval || (isAssignedTL && isPostTLStatus) || (isAssignedMgt && isPostMgtStatus)) {
            return filterBySearch(t, 'transactionId');
          }

          const isHistory = isHistoryFinalStatus(status);
          if (!isHistory) return false;
          if (isSuperOrCompanyAdmin || isSender || isReceiver || isAssignedTL || isAssignedMgt || isAssignedStore || isStore || isHandler) {
            return filterBySearch(t, 'transactionId');
          }
          return false;
        }

        return filterBySearch(t, 'transactionId');
      });
      list.push(...filteredTxns.map((t) => {
        if (tabOverride !== 'history') return { ...t, _cardType: 'material' };
        const hId = String(typeof t.handler === 'object' ? (t.handler?._id || t.handler?.id || '') : (t.handler || ''));
        const hEmpId = String(typeof t.handler === 'object' ? (t.handler?.employeeId || '') : '');
        const isCurrentHandler = Boolean(
          (userId && hId && userId === hId) ||
          (userEmpId && hId && userEmpId === hId) ||
          (userEmpId && hEmpId && userEmpId === hEmpId)
        );
        const hHistIds = Array.isArray(t.handlerHistory)
          ? t.handlerHistory.map((h) => String(typeof h === 'object' ? (h?._id || h?.id || '') : (h || '')))
          : [];
        const fromHId = String(typeof t.pendingHandlerTransfer?.fromHandler === 'object' ? (t.pendingHandlerTransfer?.fromHandler?._id || t.pendingHandlerTransfer?.fromHandler?.id || '') : (t.pendingHandlerTransfer?.fromHandler || ''));
        const wasPastHandler = Boolean(
          userId && (
            hHistIds.includes(userId) ||
            (t.pendingHandlerTransfer?.status !== 'pending' && fromHId && userId === fromHId)
          )
        );
        return {
          ...t,
          _cardType: 'material',
          ...(isCurrentHandler || wasPastHandler ? { _historyCategory: 'handler' } : {}),
        };
      }));
    }

    // 2. Barcode Transfers
    if (['all', 'transfer'].includes(typeOverride)) {
      const filteredTransfers = srcTransfers.filter((tr) => {
        const fromId = String(typeof tr.fromUser === 'object' ? (tr.fromUser?._id || tr.fromUser?.id || '') : (tr.fromUser || ''));
        const toId = String(typeof tr.toUser === 'object' ? (tr.toUser?._id || tr.toUser?.id || '') : (tr.toUser || ''));
        const mgmtId = String(typeof tr.managementApprover === 'object' ? (tr.managementApprover?._id || tr.managementApprover?.id || '') : (tr.managementApprover || ''));
        const approvedById = String(typeof tr.approvedBy === 'object' ? (tr.approvedBy?._id || tr.approvedBy?.id || '') : (tr.approvedBy || ''));
        const isSender = userId && fromId && (userId === fromId);
        const isRecipient = userId && toId && (userId === toId);
        const isMgmtApprover = userId && mgmtId && (userId === mgmtId);
        const isApprovedByMe = userId && approvedById && (userId === approvedById);

        const isPending = ['pending', 'approved'].includes(tr.status);
        if (tabOverride === 'pending') {
          if (!isPending) return false;
          if (isSender) return false;
          // If cross-department / requires management approval and currently pending management approval (status === 'pending')
          if (tr.requiresApproval && tr.status === 'pending') {
            // ONLY the designated Management Approver (or Super/Company Admin) sees it in Pending
            if (isMgmtApprover || isSuperOrCompanyAdmin) {
              return filterBySearch(tr, 'barcode');
            }
            return false;
          }

          // Once approved by management (status === 'approved') or if same-department / direct (status === 'pending'/'approved' where !requiresApproval)
          // ONLY the recipient employee sees it in Pending to accept or reject!
          if (isRecipient) {
            return filterBySearch(tr, 'barcode');
          }

          // Must NOT show to sender, other employees, store, etc. in pending actions
          return false;
        }

        // History tab: show immediately to the particular MG who approved a cross-dept transfer (status === 'approved')
        if (tr.requiresApproval && tr.status === 'approved' && (isMgmtApprover || isApprovedByMe) && !isRecipient) {
          return filterBySearch(tr, 'barcode');
        }
        if (isPending || !isHistoryFinalStatus(tr.status)) return false;
        if (isSender || isRecipient || isMgmtApprover || isApprovedByMe || role === 'super_admin' || isSuperOrCompanyAdmin) {
          return filterBySearch(tr, 'barcode');
        }
        return false;
      });
      list.push(...filteredTransfers.map((tr) => ({ ...tr, _cardType: 'transfer' })));
    }

    // 3. Split Requests
    if (['all', 'split'].includes(typeOverride)) {
      const filteredSplits = srcSplits.filter((s) => {
        const sStatus = String(s.status || '').toLowerCase().trim();
        const isPending = ['pending', 'submitted', 'initiated', 'store_accepted'].includes(sStatus);
        if (tabOverride === 'pending' ? !isPending : isPending) return false;

        const isStoreApprover = isAssignedStoreUser(currentUser, s);
        const reqId = String(typeof (s.requester || s.requestedBy) === 'object' ? ((s.requester || s.requestedBy)?._id || (s.requester || s.requestedBy)?.id || '') : (s.requester || s.requestedBy || s.user?._id || s.user?.id || s.user || ''));
        const reqEmpId = String(typeof (s.requester || s.requestedBy) === 'object' ? ((s.requester || s.requestedBy)?.employeeId || '') : '');
        const isRequester = (userId && reqId && userId === reqId) || (userEmpId && reqId && userEmpId === reqId) || (userEmpId && reqEmpId && userEmpId === reqEmpId);

        if (tabOverride === 'pending') {
          // Only Store approvers and universal admins see pending split requests (never the outgoing requester)
          if (isRequester) return false;
          if (isPureMgt) return false;
          if (isStoreApprover || isSuperOrCompanyAdmin) {
            return filterBySearch(s, 'barcode');
          }
          return false;
        }

        // History tab: strictly approved or rejected
        if (!['approved', 'rejected'].includes(sStatus)) return false;
        if (isPureMgt && !isRequester) return false;
        if (isStoreApprover || isSuperOrCompanyAdmin || isRequester) {
          return filterBySearch(s, 'barcode');
        }
        return false;
      });
      list.push(...filteredSplits.map((s) => ({ ...s, _cardType: 'split' })));
    }

    // 4. Returns
    if (['all', 'return'].includes(typeOverride)) {
      const filteredReturns = srcReturns.filter((r) => {
        const isPending = ['pending', 'initiated', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist'].includes(r.status);
        const reqId = String(typeof (r.fromUser || r.requester) === 'object' ? ((r.fromUser || r.requester)?._id || (r.fromUser || r.requester)?.id || '') : (r.fromUser || r.requester || r.user?._id || r.user?.id || r.user || ''));
        const reqEmpId = String(typeof (r.fromUser || r.requester) === 'object' ? ((r.fromUser || r.requester)?.employeeId || '') : '');
        const returnHandlerId = String(typeof r.returnHandler === 'object' ? (r.returnHandler?._id || r.returnHandler?.id || '') : (r.returnHandler || ''));
        const returnHandlerEmpId = String(typeof r.returnHandler === 'object' ? (r.returnHandler?.employeeId || '') : '');
        const toHandlerId = String(typeof r.pendingHandlerTransfer?.toHandler === 'object' ? (r.pendingHandlerTransfer?.toHandler?._id || r.pendingHandlerTransfer?.toHandler?.id || '') : (r.pendingHandlerTransfer?.toHandler || ''));
        const toHandlerEmpId = String(typeof r.pendingHandlerTransfer?.toHandler === 'object' ? (r.pendingHandlerTransfer?.toHandler?.employeeId || '') : '');
        const fromHandlerId = String(typeof r.pendingHandlerTransfer?.fromHandler === 'object' ? (r.pendingHandlerTransfer?.fromHandler?._id || r.pendingHandlerTransfer?.fromHandler?.id || '') : (r.pendingHandlerTransfer?.fromHandler || ''));
        const fromHandlerEmpId = String(typeof r.pendingHandlerTransfer?.fromHandler === 'object' ? (r.pendingHandlerTransfer?.fromHandler?.employeeId || '') : '');
        const prevHandlerId = String(typeof r.previousHandler === 'object' ? (r.previousHandler?._id || r.previousHandler?.id || '') : (r.previousHandler || ''));
        const rejectedById = String(typeof r.rejectedBy === 'object' ? (r.rejectedBy?._id || r.rejectedBy?.id || '') : (r.rejectedBy || ''));
        const retHistoryIds = Array.isArray(r.handlerHistory)
          ? r.handlerHistory.map((h) => String(typeof h === 'object' ? (h?._id || h?.id || '') : (h || '')))
          : [];

        const isRequester = (userId && reqId && userId === reqId) || (userEmpId && reqId && userEmpId === reqId) || (userEmpId && reqEmpId && userEmpId === reqEmpId);
        const isReturnHandler = (userId && returnHandlerId && userId === returnHandlerId) || (userEmpId && returnHandlerId && userEmpId === returnHandlerId) || (userEmpId && returnHandlerEmpId && userEmpId === returnHandlerEmpId);
        const isPendingReturnToHandler = r.pendingHandlerTransfer?.status === 'pending' && ((userId && toHandlerId && userId === toHandlerId) || (userEmpId && toHandlerId && userEmpId === toHandlerId) || (userEmpId && toHandlerEmpId && userEmpId === toHandlerEmpId));
        const isPendingReturnFromHandler = r.pendingHandlerTransfer?.status === 'pending' && ((userId && fromHandlerId && userId === fromHandlerId) || (userEmpId && fromHandlerId && userEmpId === fromHandlerId) || (userEmpId && fromHandlerEmpId && userEmpId === fromHandlerEmpId));
        const isPastReturnHandler = !isReturnHandler && !isPendingReturnToHandler && !isPendingReturnFromHandler && Boolean(
          userId && (
            retHistoryIds.includes(userId) ||
            (prevHandlerId && userId === prevHandlerId) ||
            (rejectedById && userId === rejectedById) ||
            (r.pendingHandlerTransfer?.status !== 'pending' && fromHandlerId && userId === fromHandlerId)
          )
        );
        const isStoreApprover = isAssignedStoreUser(currentUser, r);

        if (tabOverride === 'pending') {
          if (!isPending) return false;
          // Outgoing return initiated by the requester MUST NOT appear in the requester's Pending Actions tab
          if (isRequester && !isReturnHandler && !isPendingReturnToHandler) return false;
          // Management users CAN see returns only when they are the assigned/target Return Handler
          if (isPureMgt && !isReturnHandler && !isPendingReturnToHandler) return false;
          // If return has an internal handler assigned (or is in handler_assigned/collected), Store TL MUST NOT see it until handler delivers to store (store_received / ready_for_return_checklist).
          // External ("Other") non-employee handlers skip handler flow and go straight to Store as 'pending'.
          if (isStoreApprover || isSuperOrCompanyAdmin) {
            if (r.status === 'ready_for_return_checklist' && !isStore && !isStoreTeamLeadUser && !isSuperOrCompanyAdmin) {
              return false; // Final return checklist is strictly for Store TL / Store Admin, not regular assigned store staff
            }
            const isExternalReturnHandler = Boolean(r.otherHandlerName) && !returnHandlerId;
            const isHandlerFlow = !isExternalReturnHandler && (r.returnMethod === 'handler' || (r.returnMethod !== 'direct' && Boolean(returnHandlerId)) || ['handler_assigned', 'collected'].includes(r.status));
            if (isHandlerFlow && !['store_received', 'ready_for_return_checklist'].includes(r.status) && !isReturnHandler && !isPendingReturnToHandler) {
              return false; // Hidden from Store TL until handler accepts & returns to store!
            }
            return filterBySearch(r, 'barcode');
          }

          if (isPendingReturnToHandler) {
            return filterBySearch(r, 'barcode');
          }
          // Return handler only acts before delivering to Store; once store_received/ready_for_return_checklist, Store TL owns it
          if (isReturnHandler && ['pending', 'initiated', 'handler_assigned', 'collected'].includes(r.status)) {
            return filterBySearch(r, 'barcode');
          }
          return false;
        }

        // History tab: completed/rejected returns + delivered returns + any return where this user was a past handler (handed off or declined)
        const isDeliveredReturnHandler = isReturnHandler && ['store_received', 'ready_for_return_checklist'].includes(r.status);
        if (isPastReturnHandler || isDeliveredReturnHandler) {
          return filterBySearch(r, 'barcode');
        }
        if (isPending || !isHistoryFinalStatus(r.status)) return false;
        if (isPureMgt && !isRequester && !isReturnHandler && !isPendingReturnToHandler && !isPendingReturnFromHandler) return false;
        if (isSuperOrCompanyAdmin || isReturnHandler || isStoreApprover || isRequester) {
          return filterBySearch(r, 'barcode');
        }
        return false;
      });

      // Group returns so multiple materials in the same return (by direct requester or handler) appear as ONE consolidated request for Store, Handlers, and Requesters
      const processedReturns = [];
      const returnGroups = {};

      filteredReturns.forEach((r) => {
        const fromId = String(typeof (r.fromUser || r.requester) === 'object' ? ((r.fromUser || r.requester)?._id || (r.fromUser || r.requester)?.id || '') : (r.fromUser || r.requester || ''));
        const returnHandlerId = String(typeof r.returnHandler === 'object' ? (r.returnHandler?._id || r.returnHandler?.id || '') : (r.returnHandler || ''));
        const returnHandlerEmpId = String(typeof r.returnHandler === 'object' ? (r.returnHandler?.employeeId || '') : '');
        const fromRetHId = String(typeof r.pendingHandlerTransfer?.fromHandler === 'object' ? (r.pendingHandlerTransfer?.fromHandler?._id || r.pendingHandlerTransfer?.fromHandler?.id || '') : (r.pendingHandlerTransfer?.fromHandler || ''));
        const prevRetHId = String(typeof r.previousHandler === 'object' ? (r.previousHandler?._id || r.previousHandler?.id || '') : (r.previousHandler || ''));
        const rejById = String(typeof r.rejectedBy === 'object' ? (r.rejectedBy?._id || r.rejectedBy?.id || '') : (r.rejectedBy || ''));
        const retHistArr = Array.isArray(r.handlerHistory)
          ? r.handlerHistory.map((h) => String(typeof h === 'object' ? (h?._id || h?.id || '') : (h || '')))
          : [];
        const isRetHandlerHistory = tabOverride === 'history' && Boolean(
          (userId && returnHandlerId && userId === returnHandlerId) ||
          (userEmpId && returnHandlerId && userEmpId === returnHandlerId) ||
          (userEmpId && returnHandlerEmpId && userEmpId === returnHandlerEmpId) ||
          (userId && (
            retHistArr.includes(userId) ||
            (prevRetHId && userId === prevRetHId) ||
            (!isStore && r.returnMethod === 'handler' && rejById && userId === rejById) ||
            (r.pendingHandlerTransfer?.status !== 'pending' && fromRetHId && userId === fromRetHId)
          ))
        );

        // Group key uniquely identifies the return batch (separate external handler from direct returns)
        const handlerGroupToken = returnHandlerId || (r.otherHandlerName ? `ext_${String(r.otherHandlerName).trim().toLowerCase()}` : 'direct');
        const groupKey = r.bulkReturnId
          ? `BULK_${r.bulkReturnId}_${r.status}`
          : `RET_${fromId}_${handlerGroupToken}_${r.transactionId || 'tx'}_${r.status}_${(r.createdAt || '').slice(0, 16)}`;

        if (!returnGroups[groupKey]) {
          returnGroups[groupKey] = {
            ...r,
            _cardType: 'return',
            ...(isRetHandlerHistory ? { _historyCategory: 'handler' } : {}),
            isBulkGroup: true,
            returnIds: [r._id || r.id],
            barcodes: r.barcode ? [r.barcode] : [],
            materialsList: [{
              barcode: r.barcode,
              materialName: r.materialName || r.barcode,
              condition: r.condition,
              photos: r.photos || [],
            }],
            photos: [...(r.photos || [])],
            barcode: r.barcode,
            assignedStoreUser: r.assignedStoreUser || null,
            assignedTo: r.assignedTo || null,
          };
          processedReturns.push(returnGroups[groupKey]);
        } else {
          const grp = returnGroups[groupKey];
          grp.assignedStoreUser = grp.assignedStoreUser || r.assignedStoreUser || null;
          grp.assignedTo = grp.assignedTo || r.assignedTo || null;
          grp.otherHandlerName = grp.otherHandlerName || r.otherHandlerName || '';
          const curId = r._id || r.id;
          if (curId && !grp.returnIds.includes(curId)) {
            grp.returnIds.push(curId);
            if (r.barcode && !grp.barcodes.includes(r.barcode)) {
              grp.barcodes.push(r.barcode);
            }
            grp.materialsList.push({
              barcode: r.barcode,
              materialName: r.materialName || r.barcode,
              condition: r.condition,
              photos: r.photos || [],
            });
            if (r.photos && Array.isArray(r.photos) && r.photos.length > 0) {
              r.photos.forEach((p) => {
                const pUrl = typeof p === 'string' ? p : p.url;
                const exists = grp.photos.some((gp) => (typeof gp === 'string' ? gp : gp.url) === pUrl);
                if (!exists) grp.photos.push(p);
              });
            }
          }
        }
      });

      list.push(...processedReturns);
    }

    // 5. Conversions / Close Requests (DC Internal, DC FOC, Invoice)
    if (['all', 'conversion'].includes(typeOverride)) {
      const filteredCloses = srcCloseRequests.filter((c) => {
        const isPending = ['pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(c.status);

        const reqId = String(typeof (c.requester || c.requestedBy) === 'object' ? ((c.requester || c.requestedBy)?._id || (c.requester || c.requestedBy)?.id || '') : (c.requester || c.requestedBy || c.user?._id || c.user?.id || c.user || ''));
        const isRequester = userId && reqId && (userId === reqId);
        const mgtApproverId = String(typeof c.managementApprover === 'object' ? (c.managementApprover?._id || c.managementApprover?.id || '') : (c.managementApprover || ''));
        const optMgtApproverId = String(typeof c.optionalManagementApprover === 'object' ? (c.optionalManagementApprover?._id || c.optionalManagementApprover?.id || '') : (c.optionalManagementApprover || ''));
        const isAssignedMgt = userId && mgtApproverId && (userId === mgtApproverId);
        const isAssignedOptMgt = Boolean(userId && optMgtApproverId && userId === optMgtApproverId);
        const closeApprovedById = String(typeof c.approvedBy === 'object' ? (c.approvedBy?._id || c.approvedBy?.id || '') : (c.approvedBy || ''));
        const closeRejectedById = String(typeof c.rejectedBy === 'object' ? (c.rejectedBy?._id || c.rejectedBy?.id || '') : (c.rejectedBy || ''));
        const isApprovedByMe = Boolean(userId && closeApprovedById && userId === closeApprovedById);
        const isRejectedByMe = Boolean(userId && closeRejectedById && userId === closeRejectedById);

        const tlObj = c.teamLead;
        const tlApproverId = String(typeof tlObj === 'object' ? (tlObj?._id || tlObj?.id || '') : (tlObj || ''));
        const tlApproverEmpId = String(typeof tlObj === 'object' ? (tlObj?.employeeId || tlObj?.employeeIdCode || '') : '').toUpperCase().trim();

        const isAssignedTL = Boolean(
          (userId && tlApproverId && userId === tlApproverId) ||
          (userEmpId && tlApproverEmpId && userEmpId === tlApproverEmpId) ||
          (!tlApproverId && c.requester && (String(c.requester.reportsTo?._id || c.requester.reportsTo || c.requester.reportingTo?._id || c.requester.reportingTo || '') === userId))
        );
        const isStoreApprover = isAssignedStoreUser(currentUser, c);

        if (tabOverride === 'pending') {
          if (!isPending) return false;
          if (isRequester) return false;
          // STAGE 1: 'pending' -> Only Team Lead (for DC Internal) or Assigned Management Approver (for DC FOC / Invoice), plus Super/Company Admin
          if (c.status === 'pending') {
            if (isSuperOrCompanyAdmin) return filterBySearch(c, 'barcode');
            if (c.documentType === 'DC Internal') {
              if (isPureMgt) return false;
              if (tlApproverId) {
                return isAssignedTL ? filterBySearch(c, 'barcode') : false;
              }
              const reqDept = String(typeof c.requester === 'object' ? (c.requester?.department?.name || c.requester?.department?._id || c.requester?.department || '') : (c.requester?.department || '')).toLowerCase().trim();
              const myDept = String(currentUser?.department?.name || currentUser?.department?._id || currentUser?.department || currentUser?.user?.department?.name || currentUser?.user?.department?._id || currentUser?.user?.department || '').toLowerCase().trim();
              const isSameDept = Boolean(reqDept && myDept && reqDept === myDept);
              if (isAssignedTL || (isTL && isSameDept)) return filterBySearch(c, 'barcode');
              return false;
            }
            if (['DC FOC', 'Invoice'].includes(c.documentType) && (isAssignedMgt || isAssignedOptMgt || (!mgtApproverId && isMgt))) return filterBySearch(c, 'barcode');
            return false;
          }

          // STAGE 2: 'pending_accounts_approval' -> Only Accounts Admin or Super/Company Admin (Management must NOT see)
          if (c.status === 'pending_accounts_approval') {
            if (isSuperOrCompanyAdmin || (isAcc && !isPureMgt)) return filterBySearch(c, 'barcode');
            return false;
          }

          // STAGE 3: 'pending_store_acceptance' -> ONLY Store Approver or Super/Company Admin (STRICTLY NOT Management, NOT Requester, NOT Accounts)
          if (c.status === 'pending_store_acceptance') {
            if (isSuperOrCompanyAdmin || (isStoreApprover && !isPureMgt)) return filterBySearch(c, 'barcode');
            return false;
          }

          return false;
        }

        // History Tab -> show immediately to the particular TL, MG, or Optional User who approved/rejected this conversion
        if (isRejectedByMe && c.status === 'rejected') {
          return filterBySearch(c, 'barcode');
        }
        const isPostStage1 = ['pending_accounts_approval', 'pending_store_acceptance', 'approved', 'closed'].includes(c.status);
        if (
          isPostStage1 && (
            isApprovedByMe ||
            (c.documentType === 'DC Internal' && isAssignedTL) ||
            (['DC FOC', 'Invoice'].includes(c.documentType) && isAssignedMgt)
          )
        ) {
          return filterBySearch(c, 'barcode');
        }
        if (isPending || !isHistoryFinalStatus(c.status)) return false;
        if (isSuperOrCompanyAdmin || isRequester || isAssignedTL || isAssignedMgt || isApprovedByMe || isStoreApprover || isAcc) {
          return filterBySearch(c, 'barcode');
        }
        return false;
      });
      list.push(...filteredCloses.map((c) => ({ ...c, _cardType: 'conversion' })));
    }

    // 6. Exchange Requests
    if (['all', 'exchange'].includes(typeOverride)) {
      const filteredExchanges = srcExchanges.filter((e) => {
        const eStatus = String(e.status || '').toLowerCase().trim();
        const isPending = ['pending', 'store_accepted'].includes(eStatus);
        if (tabOverride === 'pending' ? !isPending : isPending) return false;

        const isStoreApprover = isAssignedStoreUser(currentUser, e);
        const reqId = String(typeof (e.requester || e.requestedBy) === 'object' ? ((e.requester || e.requestedBy)?._id || (e.requester || e.requestedBy)?.id || '') : (e.requester || e.requestedBy || e.user?._id || e.user?.id || e.user || ''));
        const reqEmpId = String(typeof (e.requester || e.requestedBy) === 'object' ? ((e.requester || e.requestedBy)?.employeeId || '') : '');
        const isRequester = (userId && reqId && userId === reqId) || (userEmpId && reqId && userEmpId === reqId) || (userEmpId && reqEmpId && userEmpId === reqEmpId);

        if (tabOverride === 'pending') {
          if (isRequester) return false;
          if (isPureMgt) return false;
          // Only Store approver and super admin see pending exchanges (never outgoing requester)
          if (isStoreApprover || isSuperOrCompanyAdmin) {
            return filterBySearch(e, 'oldBarcode');
          }
          return false;
        }

        // History tab: strictly accepted or rejected
        if (!isHistoryFinalStatus(e.status)) return false;
        if (isPureMgt && !isRequester) return false;
        if (isStoreApprover || isSuperOrCompanyAdmin || isRequester) {
          return filterBySearch(e, 'oldBarcode');
        }
        return false;
      });
      list.push(...filteredExchanges.map((e) => ({ ...e, _cardType: 'exchange' })));
    }

    // 7. Merge Requests
    if (['all', 'merge'].includes(typeOverride)) {
      const filteredMerges = srcMerges.filter((m) => {
        const mStatus = String(m.status || '').toLowerCase().trim();
        const isPending = ['pending', 'store_accepted'].includes(mStatus);
        if (tabOverride === 'pending' ? !isPending : isPending) return false;

        const isStoreApprover = isAssignedStoreUser(currentUser, m);
        const reqId = String(typeof (m.requester || m.requestedBy) === 'object' ? ((m.requester || m.requestedBy)?._id || (m.requester || m.requestedBy)?.id || '') : (m.requester || m.requestedBy || m.user?._id || m.user?.id || m.user || ''));
        const reqEmpId = String(typeof (m.requester || m.requestedBy) === 'object' ? ((m.requester || m.requestedBy)?.employeeId || '') : '');
        const isRequester = (userId && reqId && userId === reqId) || (userEmpId && reqId && userEmpId === reqId) || (userEmpId && reqEmpId && userEmpId === reqEmpId);

        if (tabOverride === 'pending') {
          if (isRequester) return false;
          if (isPureMgt) return false;
          // Only Store approver and super admin see pending merges (never outgoing requester)
          if (isStoreApprover || isSuperOrCompanyAdmin) {
            return filterBySearch(m, 'transactionId');
          }
          return false;
        }

        // History tab: strictly accepted or rejected
        if (!isHistoryFinalStatus(m.status)) return false;
        if (isPureMgt && !isRequester) return false;
        if (isStoreApprover || isSuperOrCompanyAdmin || isRequester) {
          return filterBySearch(m, 'transactionId');
        }
        return false;
      });
      list.push(...filteredMerges.map((m) => ({ ...m, _cardType: 'merge' })));
    }

    if (tabOverride === 'history') {
      const getHistoryTime = (item) => {
        const raw =
          item?.updatedAt ||
          item?.approvedAt ||
          item?.rejectedAt ||
          item?.completedAt ||
          item?.createdAt ||
          0;
        const ts = new Date(raw).getTime();
        return Number.isNaN(ts) ? 0 : ts;
      };
      list.sort((a, b) => getHistoryTime(b) - getHistoryTime(a));
    }

    return list;
  };

  const allPendingItems = getFilteredItems('pending', 'all');
  const allHistoryItems = getFilteredItems('history', 'all');

  // Keep Material Hub pending badge count in sync with Pending Actions tab
  useEffect(() => {
    if (loading || !currentUser) return;
    const uid = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '').trim();
    if (uid) {
      saveCachedPendingCount(uid, allPendingItems.length);
    }
  }, [loading, currentUser, allPendingItems.length]);

  // Deep-open request detail box when navigated from any notification (Pending OR History)
  useEffect(() => {
    const params = route?.params;
    if (!params?.fromNotification || loading) return;
    const notifTs = params.timestamp || `${params.openTransactionId || ''}_${params.openBarcode || ''}_${params.openCardType || ''}`;
    if (lastHandledNotifTsRef.current === notifTs) return;

    const targetTxn = String(params.openTransactionId || '').trim().toLowerCase();
    const targetBc = String(params.openBarcode || '').trim().toLowerCase();
    const preferredType = String(params.openCardType || '').trim().toLowerCase();
    const bodyText = `${params.openTitle || ''} ${params.openBody || ''}`;
    const fallbackBcMatches = (bodyText.match(/\b\d{6,14}\b/g) || []).map((s) => s.toLowerCase());

    const extractItemBarcodes = (it) => {
      const vals = [];
      const push = (v) => {
        if (!v) return;
        if (typeof v === 'string' || typeof v === 'number') {
          const s = String(v).trim().toLowerCase();
          if (s) vals.push(s);
        } else if (typeof v === 'object') {
          push(v.barcode || v.code);
        }
      };
      push(it?.barcode);
      push(it?.oldBarcode);
      push(it?.newBarcode);
      push(it?.parentBarcode);
      push(it?.originalBarcode);
      push(it?.selectedParentBarcode);
      (it?.barcodes || []).forEach(push);
      (it?.mergeBarcodes || []).forEach(push);
      (it?.sourceBarcodes || []).forEach(push);
      (it?.groupedItems || []).forEach((g) => push(g?.barcode));
      (it?.materials || []).forEach((m) => (m?.barcodes || []).forEach(push));
      return vals;
    };

    const scoreItem = (it) => {
      let score = 0;
      const itemTxn = String(it?.transactionId || '').trim().toLowerCase();
      const itemId = String(it?._id || it?.id || '').trim().toLowerCase();
      const itemBarcodes = extractItemBarcodes(it);

      if (targetBc && itemBarcodes.includes(targetBc)) score += 100;
      if (targetTxn && (itemTxn === targetTxn || itemId === targetTxn)) score += 80;
      if (!targetBc && fallbackBcMatches.length > 0 && fallbackBcMatches.some((bc) => itemBarcodes.includes(bc))) {
        score += 50;
      }
      if (score > 0 && preferredType && String(it?._cardType || '').toLowerCase() === preferredType) {
        score += 30;
      }
      return score;
    };

    const pickBest = (items) => {
      let best = null;
      let bestScore = 0;
      for (const it of items) {
        const sc = scoreItem(it);
        if (sc > bestScore) {
          bestScore = sc;
          best = it;
        }
      }
      return best ? { item: best, score: bestScore } : null;
    };

    const pendingMatch = pickBest(allPendingItems);
    const historyMatch = pickBest(allHistoryItems);

    let chosen = null;
    let chosenTab = null;

    if (pendingMatch && historyMatch) {
      if (historyMatch.score > pendingMatch.score) {
        chosen = historyMatch.item;
        chosenTab = 'history';
      } else {
        chosen = pendingMatch.item;
        chosenTab = 'pending';
      }
    } else if (pendingMatch) {
      chosen = pendingMatch.item;
      chosenTab = 'pending';
    } else if (historyMatch) {
      chosen = historyMatch.item;
      chosenTab = 'history';
    } else {
      // Fallback search across raw loaded datasets so even older history items open their box
      const rawPool = [
        ...txns.map((t) => ({ ...t, _cardType: 'material' })),
        ...transfers.map((tr) => ({ ...tr, _cardType: 'transfer' })),
        ...splits.map((s) => ({ ...s, _cardType: 'split' })),
        ...returns.map((r) => ({ ...r, _cardType: 'return' })),
        ...closeRequests.map((c) => ({ ...c, _cardType: 'conversion' })),
        ...exchanges.map((e) => ({ ...e, _cardType: 'exchange' })),
        ...merges.map((m) => ({ ...m, _cardType: 'merge' })),
      ];
      const rawMatch = pickBest(rawPool);
      if (rawMatch) {
        chosen = rawMatch.item;
        chosenTab = isHistoryFinalStatus(chosen.status) ? 'history' : 'pending';
      }
    }

    if (chosen) {
      lastHandledNotifTsRef.current = notifTs;
      if (chosenTab) setStatusTab(chosenTab);
      setRequestType('all');
      setSelectedReturnItem(chosen);
      setReturnDetailModalVisible(true);
    } else if (!historyLoaded && !historyLoading && !pendingMatch) {
      fetchHistoryPage(1);
    } else if (txns.length > 0 || transfers.length > 0 || returns.length > 0 || splits.length > 0 || closeRequests.length > 0 || exchanges.length > 0 || merges.length > 0) {
      lastHandledNotifTsRef.current = notifTs;
    }
  }, [route?.params, loading, historyLoaded, txns, transfers, splits, returns, closeRequests, exchanges, merges, historyTxns, historyTransfers, historySplits, historyReturns, historyCloseRequests, historyExchanges, historyMerges]);
  const activeTabAllItems = statusTab === 'pending' ? allPendingItems : allHistoryItems;
  const displayedItems =
    requestType === 'all'
      ? activeTabAllItems
      : activeTabAllItems.filter((it) => {
          const bucket = statusTab === 'history' ? (it._historyCategory || it._cardType) : it._cardType;
          return bucket === requestType;
        });

  // Pagination strictly for History tab only (Pending Actions tab displays all pending items without pagination)
  const isHistoryTab = statusTab === 'history';
  const historyTotalLoaded = displayedItems.length;
  const historyKnownPages = Math.max(1, Math.ceil(historyTotalLoaded / HISTORY_PAGE_SIZE));
  const historyTotalPages = historyServerHasMore
    ? Math.max(historyKnownPages, Math.ceil(historyLoadedLimit / HISTORY_PAGE_SIZE) + 1)
    : historyKnownPages;
  const safeHistoryPage = Math.max(1, Math.min(historyPage, historyTotalPages));
  const listData = isHistoryTab
    ? displayedItems.slice((safeHistoryPage - 1) * HISTORY_PAGE_SIZE, safeHistoryPage * HISTORY_PAGE_SIZE)
    : displayedItems;

  const handleHistoryPageChange = (nextPage) => {
    if (historyLoading) return;
    const target = Math.max(1, Math.min(historyTotalPages, nextPage));
    if (target === safeHistoryPage) return;
    const neededCount = target * HISTORY_PAGE_SIZE;
    if (neededCount > historyLoadedLimit && historyServerHasMore) {
      fetchHistoryPage(target);
    } else {
      setHistoryPage(target);
    }
  };

  const categoryCounts = activeTabAllItems.reduce(
    (acc, it) => {
      acc.all += 1;
      const bucket = statusTab === 'history' ? (it._historyCategory || it._cardType) : it._cardType;
      if (bucket && acc[bucket] !== undefined) {
        acc[bucket] += 1;
      }
      return acc;
    },
    { all: 0, handler: 0, material: 0, transfer: 0, split: 0, return: 0, exchange: 0, merge: 0, conversion: 0 }
  );

  // Action Handlers
  const handleOpenActionModal = (item, actionType, title, forcePhase = null) => {
    setModalItem(item);
    setModalActionType(actionType);
    setModalTitle(title);
    setActionRemarks('');
    if (item._cardType === 'split') {
      const targetPhase = forcePhase !== null ? forcePhase : (item.status === 'store_accepted' ? 2 : 1);
      setSplitPhase(targetPhase);
      const vNum = item.tallyVoucherNumber || splitTallyVoucherNumber || '';
      setSplitTallyVoucherNumber(vNum);
      if (targetPhase === 2) {
        setModalTitle('Phase 2: Barcode Assignment');
      } else {
        setModalTitle('Phase 1: Accept Split Request');
      }
      const children = getSplitChildItems(item);
      const initialBarcodes = {};
      children.forEach((c, idx) => {
        const bc = (Array.isArray(item.childBarcodes) && item.childBarcodes[idx]) ||
          (Array.isArray(item.childItems) && item.childItems[idx]?.barcode) ||
          c.barcode ||
          (idx === 0 ? (item.newBarcode || '') : '') || '';
        initialBarcodes[idx] = bc ? String(bc) : '';
      });
      setChildScannedBarcodes(initialBarcodes);
      setActionNewBarcode(initialBarcodes[0] || '');
      setActionRemarks(item.storeRemark || '');
    } else if (item._cardType === 'exchange' && actionType === 'approve') {
      const targetPhase = forcePhase !== null ? forcePhase : (item.status === 'store_accepted' ? 2 : 1);
      setSplitPhase(targetPhase);
      const vNum = item.tallyVoucherNumber || splitTallyVoucherNumber || '';
      setSplitTallyVoucherNumber(vNum);
      if (targetPhase === 2) {
        setModalTitle('Phase 2: Exchange Barcode Assignment');
      } else {
        setModalTitle('Phase 1: Accept Exchange Request');
      }
      const prefillExchBc =
        item.newBarcode && String(item.newBarcode).trim() !== String(item.oldBarcode || '').trim()
          ? String(item.newBarcode).trim()
          : '';
      setActionNewBarcode(prefillExchBc);
      setActionRemarks(item.storeRemark || '');
    } else if (item._cardType === 'merge' && actionType === 'approve') {
      const is2Phase = item.parentBarcodeMode === 'new';
      if (is2Phase) {
        const targetPhase = forcePhase !== null ? forcePhase : (item.status === 'store_accepted' ? 2 : 1);
        setSplitPhase(targetPhase);
        const vNum = item.tallyVoucherNumber || splitTallyVoucherNumber || '';
        setSplitTallyVoucherNumber(vNum);
        if (targetPhase === 2) {
          setModalTitle('Phase 2: Merge Barcode Assignment');
        } else {
          setModalTitle('Phase 1: Accept Merge Request');
        }
      }
      const prefillExchBc =
        item.newBarcode && String(item.newBarcode).trim() !== String(item.oldBarcode || '').trim()
          ? String(item.newBarcode).trim()
          : '';
      setActionNewBarcode(prefillExchBc);
      setActionRemarks(item.storeRemark || '');
    } else {
      setActionNewBarcode(item.newBarcode ? String(item.newBarcode) : '');
    }
    setActionQuantity(item.newQuantity ? String(item.newQuantity) : '1');
    setActionUnit(item.unit || 'Nos');
    setActionRate(item.price || item.rate ? String(item.price || item.rate) : '');
    setActionGodown('Main Store');

    const isHandlerPickerAction = ['assign-return-handler', 'handler-transfer', 'store-assign-handler'].includes(actionType);
    const handlerFilterOpts = {
      currentUser,
      requester: item.requester || item.fromUser || null,
      currentHandler: item.handler || item.returnHandler || null,
      storeTeamLead,
    };

    if (isHandlerPickerAction && allCompanyUsers.length === 0) {
      materialApi.getUsers().then((res) => {
        const loaded = extractUsersArray(res);
        if (loaded.length > 0) {
          setAllCompanyUsers(loaded);
          const filteredLoaded = filterEligibleHandlers(loaded, handlerFilterOpts);
          if (filteredLoaded.length > 0) {
            setActionSelectedHandlerId((prev) => prev || filteredLoaded[0]._id || filteredLoaded[0].id);
          }
        }
      }).catch(() => {});
    }

    const eligibleHandlers = isHandlerPickerAction
      ? filterEligibleHandlers(allCompanyUsers, handlerFilterOpts)
      : filterEligibleHandlers(usersList, handlerFilterOpts);

    if (eligibleHandlers.length > 0) {
      setActionSelectedHandlerId(eligibleHandlers[0]._id || eligibleHandlers[0].id);
    } else {
      setActionSelectedHandlerId('');
    }
    setActionOtherHandlerName('');
    setHandlerSearchQuery('');
    setHandlerPickerDropdownOpen(false);
    setModalVisible(true);
  };

  const handleExecuteModalAction = async () => {
    if (!modalItem || actionSubmitting) return;
    const assertOk = (res, fallbackMsg) => {
      if (res && res.success === false) {
        throw new Error(res.message || fallbackMsg || 'Action failed.');
      }
      return res;
    };
    try {
      setActionSubmitting(true);
      const cardType = modalItem._cardType;
      const itemId = modalItem._id || modalItem.id;

      if (cardType === 'material') {
        if (modalActionType === 'approve') {
          assertOk(await materialApi.approveTransaction(itemId, actionRemarks), 'Approval failed.');
          Alert.alert('Approved', 'Transaction approved successfully!');
        } else if (modalActionType === 'reject') {
          assertOk(await materialApi.rejectTransaction(itemId, actionRemarks), 'Rejection failed.');
          Alert.alert('Rejected', 'Transaction request rejected.');
        } else if (modalActionType === 'handler-accept') {
          assertOk(await materialApi.handlerAction(itemId, { actionType: 'collect', remarks: actionRemarks || 'Accepted handler assignment' }), 'Handler acceptance failed.');
          Alert.alert('Accepted', 'You have accepted the handler assignment!');
        } else if (modalActionType === 'handler-decline') {
          assertOk(await materialApi.handlerAction(itemId, { actionType: 'decline', remarks: actionRemarks || 'Declined handler assignment' }), 'Handler decline failed.');
          Alert.alert('Declined', 'Handler assignment declined.');
        } else if (modalActionType === 'handler-deliver') {
          assertOk(await materialApi.handlerAction(itemId, { actionType: 'dispatch', remarks: actionRemarks }), 'Handler dispatch failed.');
          Alert.alert('Success', 'Material dispatched and sent to requester for physical receipt.');
        } else if (modalActionType === 'accept_handler_transfer') {
          assertOk(await materialApi.handlerAction(itemId, { actionType: 'accept_transfer', remarks: actionRemarks }), 'Handler transfer acceptance failed.');
          Alert.alert('Accepted', 'You have accepted the handler assignment!');
        } else if (modalActionType === 'reject_handler_transfer') {
          assertOk(await materialApi.handlerAction(itemId, { actionType: 'reject_transfer', remarks: actionRemarks }), 'Handler transfer rejection failed.');
          Alert.alert('Rejected', 'Handler assignment request rejected.');
        } else if (modalActionType === 'handler-transfer') {
          if (!actionSelectedHandlerId) {
            Alert.alert('Validation Error', 'Please select a handler.');
            return;
          }
          if (actionSelectedHandlerId === 'OTHER' && !actionOtherHandlerName.trim()) {
            Alert.alert('Validation Error', 'Please enter the external handler name.');
            return;
          }
          assertOk(await materialApi.assignHandler(itemId, {
            handlerId: actionSelectedHandlerId,
            otherHandlerName: actionSelectedHandlerId === 'OTHER' ? actionOtherHandlerName.trim() : undefined,
            remarks: actionRemarks,
          }), 'Handler transfer request failed.');
          Alert.alert(
            'Success',
            actionSelectedHandlerId === 'OTHER'
              ? `Dispatched via external handler (${actionOtherHandlerName.trim()}) directly to requester.`
              : 'Handler reassignment request sent to selected employee.'
          );
        } else if (modalActionType === 'store-accept') {
          assertOk(await materialApi.storeAcceptTransaction(itemId), 'Store acceptance failed.');
          Alert.alert('Accepted', 'Store accepted transaction!');
        } else if (modalActionType === 'store-direct-dispatch') {
          assertOk(await materialApi.handlerAction(itemId, { actionType: 'direct_dispatch', remarks: actionRemarks || 'Dispatched direct to requester' }), 'Direct dispatch failed.');
          Alert.alert('Success', 'Material dispatched directly to requester for physical receipt.');
        } else if (modalActionType === 'store-assign-handler') {
          if (!actionSelectedHandlerId) {
            Alert.alert('Validation Error', 'Please select a handler.');
            return;
          }
          if (actionSelectedHandlerId === 'OTHER' && !actionOtherHandlerName.trim()) {
            Alert.alert('Validation Error', 'Please enter the external handler name.');
            return;
          }
          assertOk(await materialApi.assignHandler(itemId, {
            handlerId: actionSelectedHandlerId,
            otherHandlerName: actionSelectedHandlerId === 'OTHER' ? actionOtherHandlerName.trim() : undefined,
            remarks: actionRemarks || 'Assigned handler for delivery',
          }), 'Handler assignment failed.');
          Alert.alert(
            'Success',
            actionSelectedHandlerId === 'OTHER'
              ? `Dispatched via external handler (${actionOtherHandlerName.trim()}) directly to requester.`
              : 'New handler assigned successfully. Request sent to handler.'
          );
        } else if (modalActionType === 'reject_receipt') {
          assertOk(await materialApi.rejectReceipt(itemId, actionRemarks), 'Receipt rejection failed.');
          Alert.alert('Rejected', 'Material receipt rejected and sent back.');
        }
      } else if (cardType === 'transfer') {
        const isAccept = ['approve', 'accept_transfer'].includes(modalActionType);
        let liveGps = { lat: 0, lng: 0, address: 'GPS unavailable' };
        try {
          const { status } = await Location.requestForegroundPermissionsAsync();
          if (status === 'granted') {
            const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
            if (loc?.coords) {
              let addrStr = `${loc.coords.latitude.toFixed(5)}, ${loc.coords.longitude.toFixed(5)}`;
              try {
                const rev = await Location.reverseGeocodeAsync({
                  latitude: loc.coords.latitude,
                  longitude: loc.coords.longitude,
                });
                if (rev && rev[0]) {
                  const parts = [rev[0].name, rev[0].street, rev[0].city, rev[0].region].filter(Boolean);
                  if (parts.length > 0) addrStr = parts.join(', ');
                }
              } catch (_) {}
              liveGps = { lat: loc.coords.latitude, lng: loc.coords.longitude, address: addrStr };
            }
          }
        } catch (_) {}
        assertOk(await materialApi.handleTransfer({
          transferId: itemId,
          action: isAccept ? 'accept' : 'reject',
          reason: actionRemarks,
          gps: liveGps,
        }), `Transfer ${isAccept ? 'acceptance' : 'rejection'} failed.`);
        Alert.alert('Success', `Transfer ${isAccept ? 'accepted' : 'rejected'} successfully!`);
      } else if (cardType === 'split') {
        if (modalActionType === 'approve') {
          if (splitPhase === 1) {
            const acceptPayload = {
              storeRemark: actionRemarks.trim() || 'Store accepted split request'
            };
            let res;
            try {
              res = await materialApi.acceptSplit(itemId, acceptPayload);
            } catch (err) {
              res = await materialApi.approveSplit({
                requestId: itemId,
                action: 'accept',
                phase: 1,
                ...acceptPayload
              });
            }

            if (res && res.success !== false) {
              const vNum = res.tallyVoucherNumber || res.splitReq?.tallyVoucherNumber || res.data?.tallyVoucherNumber || '';
              const isOfflineQueued = Boolean(res.pendingSync || String(vNum).trim().toUpperCase() === 'PENDING-SYNC');

              const updatedItem = {
                ...modalItem,
                status: 'store_accepted',
                tallyVoucherNumber: vNum,
                tallyOperationState: isOfflineQueued ? 'pending_sync' : 'posted',
                storeRemark: actionRemarks.trim() || modalItem?.storeRemark,
              };
              setSplits((prev) =>
                prev.map((sp) => (String(sp._id || sp.id) === String(itemId) ? { ...sp, ...updatedItem } : sp))
              );

              if (isOfflineQueued) {
                setModalVisible(false);
                setActionRemarks('');
                setActionSubmitting(false);
                fetchApprovals();
                Alert.alert(
                  'Phase 1 Accepted (Pending Tally Sync)',
                  'Tally is offline — Split voucher is queued in Pending Sync.\n\nSync Tally first to create the voucher and barcode, then Phase 2 barcode scanning will unlock.'
                );
                return;
              }

              setSplitPhase(2);
              setSplitTallyVoucherNumber(vNum);
              setModalItem(updatedItem);
              setModalTitle('Phase 2: Barcode Assignment');
              const children = getSplitChildItems(updatedItem);
              const initialBarcodes = {};
              children.forEach((c, idx) => {
                const bc = (Array.isArray(updatedItem.childBarcodes) && updatedItem.childBarcodes[idx]) ||
                  (Array.isArray(updatedItem.childItems) && updatedItem.childItems[idx]?.barcode) ||
                  c.barcode ||
                  (idx === 0 ? (res.splitReq?.newBarcode || res.newBarcode || '') : '') || '';
                initialBarcodes[idx] = bc ? String(bc) : '';
              });
              setChildScannedBarcodes(initialBarcodes);
              setActionNewBarcode(initialBarcodes[0] || '');
              setActionRemarks('');
              setActionSubmitting(false);

              Alert.alert(
                'Phase 1 Accepted',
                `Autofill Stock Journal voucher (${vNum}) created in Tally!\n\nStatus is now Store Accepted.\n\nPlease scan or enter the printed barcode sticker(s) for each child item in Phase 2 to activate.`
              );
              return;
            } else {
              Alert.alert('Phase 1 Error', res?.message || 'Failed to accept split in Phase 1.');
              setActionSubmitting(false);
              return;
            }
          } else {
            const rawChildItems = getSplitChildItems(modalItem);
            const missingChildNames = [];
            const resolvedChildren = rawChildItems.map((c, idx) => {
              const enteredBc = (childScannedBarcodes[idx] || (idx === 0 ? actionNewBarcode : '') || '').trim().toUpperCase();
              if (!enteredBc) {
                missingChildNames.push(`#${idx + 1} (${c.materialName})`);
              }
              return {
                ...c,
                barcode: enteredBc,
              };
            });

            if (missingChildNames.length > 0) {
              Alert.alert(
                'Barcode Required',
                `Please scan or enter a barcode for all child items:\n• ${missingChildNames.join('\n• ')}`
              );
              setActionSubmitting(false);
              return;
            }

            const bcValues = resolvedChildren.map(c => c.barcode);
            const duplicates = bcValues.filter((bc, idx) => bcValues.indexOf(bc) !== idx);
            if (duplicates.length > 0) {
              Alert.alert(
                'Duplicate Barcode',
                `Barcode "${duplicates[0]}" is assigned to multiple child items. Each child item must have a unique barcode.`
              );
              setActionSubmitting(false);
              return;
            }

            const primaryBarcode = resolvedChildren[0].barcode;
            const res = await materialApi.approveSplit({
              requestId: itemId,
              action: 'approve',
              phase: 2,
              newBarcode: primaryBarcode,
              childBarcodes: resolvedChildren.map(c => c.barcode),
              childItems: resolvedChildren,
              storeRemark: actionRemarks.trim() || 'Split approved and barcodes activated by Store',
              reason: actionRemarks.trim() || 'Split approved and barcodes activated by Store',
              quantity: resolvedChildren.reduce((sum, c) => sum + (Number(c.quantity) || 1), 0),
              unit: actionUnit || modalItem?.unit || 'Nos',
              godown: actionGodown || 'Main Store',
            });

            if (res && res.success !== false) {
              const bcListStr = resolvedChildren.map((c, idx) => `• #${idx + 1} ${c.materialName}: ${c.barcode}`).join('\n');
              Alert.alert(
                'Split Completed & Barcodes Active',
                `Child barcode(s) have been successfully activated and linked to parent ${modalItem?.barcode || ''}!\n\n${bcListStr}\n\nRequester now has active custody of these items.`
              );
              setModalVisible(false);
              fetchApprovals();
              const targetTxnId = res.transactionId || modalItem?.transactionId || (modalItem?.transaction?._id || modalItem?.transaction?.transactionId || modalItem?.transaction);
              if (targetTxnId) {
                navigation.navigate('MaterialDetailScreen', { id: targetTxnId });
              }
            } else {
              Alert.alert('Split Activation Error', res?.message || 'Failed to activate child barcodes.');
            }
          }
        } else {
          const res = await materialApi.approveSplit({
            requestId: itemId,
            action: 'reject',
            reason: actionRemarks.trim() || 'Rejected by Store',
            storeRemark: actionRemarks.trim() || 'Rejected by Store',
          });
          if (res && res.success !== false) {
            Alert.alert('Success', 'Split request rejected.');
            setModalVisible(false);
            fetchApprovals();
          } else {
            Alert.alert('Split Rejection Error', res?.message || 'Split rejection failed.');
          }
        }
      } else if (cardType === 'return') {
        const returnIdsToProcess = (modalItem.returnIds && modalItem.returnIds.length > 0) ? modalItem.returnIds : [itemId];
        if (modalActionType === 'assign-return-handler') {
          if (!actionSelectedHandlerId) {
            Alert.alert('Validation Error', 'Please select a handler.');
            return;
          }
          if (actionSelectedHandlerId === 'OTHER' && !actionOtherHandlerName.trim()) {
            Alert.alert('Validation Error', 'Please enter the external handler name.');
            return;
          }
          for (const rId of returnIdsToProcess) {
            assertOk(await materialApi.assignReturnHandler(rId, {
              handlerId: actionSelectedHandlerId,
              otherHandlerName: actionSelectedHandlerId === 'OTHER' ? actionOtherHandlerName.trim() : undefined,
              remarks: actionRemarks.trim(),
            }), 'Return handler assignment failed.');
          }
          Alert.alert(
            'Success',
            actionSelectedHandlerId === 'OTHER'
              ? `Return sent directly to Store via external handler (${actionOtherHandlerName.trim()}) for ${returnIdsToProcess.length} item(s)!`
              : `Return handler reassignment request sent for ${returnIdsToProcess.length} item(s)!`
          );
        } else if (modalActionType === 'accept_return_handler_transfer') {
          for (const rId of returnIdsToProcess) {
            assertOk(await materialApi.returnHandlerAction(rId, {
              actionType: 'accept_transfer',
              remarks: actionRemarks.trim(),
            }), 'Return handler transfer acceptance failed.');
          }
          Alert.alert('Success', `You have accepted the return handler assignment for ${returnIdsToProcess.length} item(s)!`);
        } else if (modalActionType === 'reject_return_handler_transfer') {
          for (const rId of returnIdsToProcess) {
            assertOk(await materialApi.returnHandlerAction(rId, {
              actionType: 'reject_transfer',
              remarks: actionRemarks.trim(),
            }), 'Return handler transfer rejection failed.');
          }
          Alert.alert('Success', `Return handler assignment request rejected for ${returnIdsToProcess.length} item(s).`);
        } else if (modalActionType === 'return-collect') {
          for (const rId of returnIdsToProcess) {
            assertOk(await materialApi.returnHandlerAction(rId, {
              actionType: 'collect',
              remarks: actionRemarks.trim(),
            }), 'Return collection failed.');
          }
          Alert.alert('Success', `Return material(s) (${returnIdsToProcess.length} items) accepted and collected!`);
        } else if (modalActionType === 'return-reject') {
          for (const rId of returnIdsToProcess) {
            assertOk(await materialApi.returnHandlerAction(rId, {
              actionType: 'reject',
              remarks: actionRemarks.trim(),
            }), 'Return rejection failed.');
          }
          Alert.alert('Success', `Return assignment rejected for ${returnIdsToProcess.length} item(s).`);
        } else if (modalActionType === 'return-deliver') {
          for (const rId of returnIdsToProcess) {
            assertOk(await materialApi.returnHandlerAction(rId, {
              actionType: 'deliver',
              remarks: actionRemarks.trim(),
            }), 'Return delivery failed.');
          }
          Alert.alert('Success', `Return material(s) (${returnIdsToProcess.length} items) delivered and sent to Store!`);
        } else {
          if (returnIdsToProcess.length > 1) {
            assertOk(await materialApi.bulkAcceptReturns({
              returnIds: returnIdsToProcess,
              remarks: actionRemarks,
            }), 'Bulk return acceptance failed.');
          } else {
            assertOk(await materialApi.acceptReturn(returnIdsToProcess[0], { remarks: actionRemarks }), 'Return acceptance failed.');
          }
          Alert.alert('Success', `${returnIdsToProcess.length} return item(s) submitted for Store Team Lead final checklist verification.`);
        }
      } else if (cardType === 'conversion') {
        assertOk(await materialApi.respondCloseRequest(itemId, {
          action: modalActionType === 'approve' ? 'approve' : 'reject',
          rejectionReason: actionRemarks,
          storeRemark: actionRemarks,
        }), 'Conversion request action failed.');
        Alert.alert('Success', `Conversion request ${modalActionType === 'approve' ? 'approved' : 'rejected'}!`);
      } else if (cardType === 'exchange') {
        if (modalActionType === 'approve') {
          if (splitPhase === 1) {
            const res = await materialApi.acceptExchange(itemId, {
              storeRemark: actionRemarks.trim(),
              godown: actionGodown || 'Main Store',
            });
            if (res && res.success !== false) {
              const vNum = res.tallyVoucherNumber || res.voucherNumber || res.exchangeReq?.tallyVoucherNumber || 'Auto-generated';
              const isOfflineQueued = Boolean(res.pendingSync || String(vNum).trim().toUpperCase() === 'PENDING-SYNC');
              const rawRepBc = String(res.newBarcode || res.exchangeReq?.newBarcode || modalItem?.newBarcode || '').trim();
              const repBc = rawRepBc && rawRepBc !== String(modalItem?.oldBarcode || '').trim() ? rawRepBc : '';
              const updatedItem = {
                ...modalItem,
                status: 'store_accepted',
                tallyVoucherNumber: vNum,
                tallyOperationState: isOfflineQueued ? 'pending_sync' : 'posted',
                newBarcode: repBc,
                storeRemark: actionRemarks.trim() || modalItem?.storeRemark,
              };
              setExchanges((prev) =>
                prev.map((ex) => (String(ex._id || ex.id) === String(itemId) ? { ...ex, ...updatedItem } : ex))
              );

              if (isOfflineQueued) {
                setModalVisible(false);
                setActionRemarks('');
                setActionSubmitting(false);
                fetchApprovals();
                Alert.alert(
                  'Phase 1 Accepted (Pending Tally Sync)',
                  'Tally is offline — Exchange voucher is queued in Pending Sync.\n\nSync Tally first to create the voucher and replacement barcode, then Phase 2 scanning will unlock.'
                );
                return;
              }

              setModalItem(updatedItem);
              setSplitPhase(2);
              setSplitTallyVoucherNumber(vNum);
              setActionNewBarcode(repBc);
              setModalTitle('Phase 2: Exchange Barcode Assignment');
              setActionRemarks('');
              setActionSubmitting(false);

              Alert.alert(
                'Phase 1 Accepted',
                `Autofill Stock Journal voucher (${vNum}) created in Tally!\n\nStatus is now Store Accepted.\n\nPlease scan or enter the replacement barcode sticker in Phase 2 to complete.`
              );
              return;
            } else {
              Alert.alert('Phase 1 Error', res?.message || 'Failed to accept exchange in Phase 1.');
              setActionSubmitting(false);
              return;
            }
          } else {
            const finalBarcode = (actionNewBarcode || modalItem?.newBarcode || '').trim();
            if (!finalBarcode) {
              Alert.alert('Validation Error', 'Replacement barcode serial is required. Please scan the replacement barcode.');
              setActionSubmitting(false);
              return;
            }
            if (!/^\d+$/.test(finalBarcode)) {
              Alert.alert('Validation Error', 'Replacement barcode serial must be numeric only.');
              setActionSubmitting(false);
              return;
            }
            const res = await materialApi.respondExchange(itemId, {
              action: 'accept',
              phase: 2,
              newBarcode: finalBarcode,
              storeRemark: actionRemarks.trim() || 'Exchange approved with replacement barcode',
              reason: 'Exchange approved with replacement barcode',
            });
            if (res && res.success !== false) {
              Alert.alert('Success', `Exchange request approved with replacement serial ${finalBarcode}!`);
              setModalVisible(false);
              fetchApprovals();
              return;
            } else {
              Alert.alert('Exchange Error', res?.message || 'Failed to complete exchange.');
              setActionSubmitting(false);
              return;
            }
          }
        } else {
          assertOk(await materialApi.respondExchange(itemId, {
            action: 'reject',
            reason: actionRemarks.trim(),
            storeRemark: actionRemarks.trim(),
          }), 'Exchange rejection failed.');
          Alert.alert('Success', 'Exchange request rejected.');
          setModalVisible(false);
          fetchApprovals();
          return;
        }
      } else if (cardType === 'merge') {
        if (modalActionType === 'approve') {
          if (modalItem.parentBarcodeMode === 'new') {
            if (splitPhase === 1) {
              const res = await materialApi.acceptMerge(itemId, {
                storeRemark: actionRemarks.trim(),
                godown: actionGodown || 'Main Store',
              });
              if (res && res.success !== false) {
                const vNum = res.tallyVoucherNumber || res.mergeReq?.tallyVoucherNumber || '';
                const isOfflineQueued = Boolean(res.pendingSync || String(vNum).trim().toUpperCase() === 'PENDING-SYNC');
                const autoBc = res.newBarcode || res.autoBarcode || res.mergeReq?.newBarcode || res.mergeReq?.tallyGeneratedBarcode || '';
                const updatedItem = {
                  ...modalItem,
                  status: 'store_accepted',
                  tallyVoucherNumber: vNum,
                  tallyOperationState: isOfflineQueued ? 'pending_sync' : 'posted',
                  newBarcode: autoBc,
                  storeRemark: actionRemarks.trim() || modalItem?.storeRemark,
                };
                setMerges((prev) =>
                  prev.map((mg) => (String(mg._id || mg.id) === String(itemId) ? { ...mg, ...updatedItem } : mg))
                );

                if (isOfflineQueued) {
                  setModalVisible(false);
                  setActionRemarks('');
                  setActionSubmitting(false);
                  fetchApprovals();
                  Alert.alert(
                    'Phase 1 Accepted (Pending Tally Sync)',
                    'Tally is offline — Merge voucher is queued in Pending Sync.\n\nSync Tally first to create the voucher and master barcode, then Phase 2 scanning will unlock.'
                  );
                  return;
                }

                setModalItem(updatedItem);
                setSplitPhase(2);
                if (autoBc) setActionNewBarcode(autoBc);
                setModalTitle('Phase 2: Merge Barcode Assignment');
                setActionRemarks('');
                setActionSubmitting(false);

                Alert.alert(
                  'Phase 1 Accepted',
                  `Merge request accepted by store!\n\nStatus is now Store Accepted.\n\nPlease scan or enter the master barcode sticker in Phase 2 to complete.`
                );
                return;
              } else {
                Alert.alert('Phase 1 Error', res?.message || 'Failed to accept merge in Phase 1.');
                setActionSubmitting(false);
                return;
              }
            } else {
              const finalBarcode = (actionNewBarcode || modalItem?.newBarcode || '').trim();
              if (!finalBarcode) {
                Alert.alert('Validation Error', 'Master parent barcode serial is required for new mode.');
                setActionSubmitting(false);
                return;
              }
              if (!/^\d+$/.test(finalBarcode)) {
                Alert.alert('Validation Error', 'Master parent barcode serial must be numeric only.');
                setActionSubmitting(false);
                return;
              }
              const res = await materialApi.approveMerge({
                requestId: itemId,
                action: 'approve',
                phase: 2,
                newBarcode: finalBarcode,
                storeRemark: actionRemarks.trim() || 'Merge approved and barcode activated',
              });
              if (res && res.success !== false) {
                Alert.alert('Success', `Merge request approved with master barcode ${finalBarcode}!`);
                setModalVisible(false);
                fetchApprovals();
                return;
              } else {
                Alert.alert('Merge Error', res?.message || 'Failed to complete merge.');
                setActionSubmitting(false);
                return;
              }
            }
          } else {
            const res = await materialApi.approveMerge({
              requestId: itemId,
              action: 'approve',
              newBarcode: actionNewBarcode.trim() || undefined,
              storeRemark: actionRemarks.trim(),
            });
            if (res && res.success !== false) {
              Alert.alert('Success', 'Merge request approved!');
              setModalVisible(false);
              fetchApprovals();
              return;
            } else {
              Alert.alert('Merge Error', res?.message || 'Failed to approve merge.');
              setActionSubmitting(false);
              return;
            }
          }
        } else {
          assertOk(await materialApi.approveMerge({
            requestId: itemId,
            action: 'reject',
            reason: actionRemarks.trim(),
            storeRemark: actionRemarks.trim(),
          }), 'Merge rejection failed.');
          Alert.alert('Success', 'Merge request rejected.');
          setModalVisible(false);
          fetchApprovals();
          return;
        }
      }

      setModalVisible(false);
      setReturnDetailModalVisible(false);
      fetchApprovals();
    } catch (err) {
      Alert.alert('Action Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionSubmitting(false);
    }
  };

  const handleStoreAction = async (item, taskType = 'DISPATCH') => {
    const userId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
    const isStoreTeamLeadUser = storeTeamLead && (String(storeTeamLead._id || storeTeamLead.id || '') === String(userId));

    // Check if user is already assigned
    let isAlreadyAssigned = false;
    if (item.assignedStoreUser) {
      const assignedId = String(typeof item.assignedStoreUser === 'object' ? (item.assignedStoreUser._id || item.assignedStoreUser.id) : item.assignedStoreUser);
      if (assignedId === userId) {
        isAlreadyAssigned = true;
      }
    } else if (item.assignedTo) {
      const assignedToId = String(typeof item.assignedTo === 'object' ? (item.assignedTo._id || item.assignedTo.id) : item.assignedTo);
      if (assignedToId === userId) {
        isAlreadyAssigned = true;
      }
    }

    // If user is not the team lead, skip the modal and proceed to the respective form.
    // Store Team Lead can always access the escalate modal even if previously assigned, to allow re-assignment or newly performing action.
    if (!isStoreTeamLeadUser) {
      if (taskType === 'DISPATCH') {
        const targetId = item._id || item.transactionId;
        navigation.navigate('StoreDispatchScreen', { id: targetId });
      } else {
        const targetReturnId = item.returnIds ? item.returnIds[0] : item._id;
        const targetTxnId = item.transactionId || item._id;
        navigation.navigate('ReceivingFormScreen', {
          id: targetTxnId,
          transactionId: item.transactionId,
          returnId: targetReturnId,
          returnIds: item.returnIds,
          barcode: item.barcode,
          barcodes: item.barcodes || (item.barcode ? [item.barcode] : []),
          mode: 'store-return',
          itemData: item,
        });
      }
      return;
    }

    setSelectedTxnForEscalate(item);
    setEscalateTaskType(taskType);
    setSelectedEscalateEmployee(null);
    setEscalateProcessingMyself(false);
    setEscalateSubmittingAssign(false);
    setEscalateVisible(true);

    // Fetch store employees silently in the background when modal opens
    try {
      const usersRes = await materialApi.getStoreEmployees();
      let fetchedUsers = (usersRes && usersRes.data) || usersRes || {};
      let uArr = [];
      let tl = null;
      if (Array.isArray(fetchedUsers)) {
        uArr = fetchedUsers;
      } else if (fetchedUsers.employees) {
        uArr = fetchedUsers.employees;
        tl = fetchedUsers.teamLead || null;
      }
      if (!Array.isArray(uArr)) uArr = [];
      setUsersList(uArr);
      setStoreTeamLead(tl);
    } catch (e) {
      console.log('Failed to background fetch store employees', e);
    }
  };

  const getCardStatusLine = (item) => {
    const role = currentUser?.role || 'employee';
    const adminType = currentUser?.adminType;
    const userId = currentUser?._id || currentUser?.id;
    const isHandler = (item.handler && (item.handler._id || item.handler) === userId);
    const isRequester = (item.requester && (item.requester._id || item.requester) === userId);

    // Check if Team Lead
    const isStoreTeamLeadUser = storeTeamLead && (String(storeTeamLead._id || storeTeamLead.id || '') === String(userId));

    if (isStoreTeamLeadUser && item.status === 'ready_for_dispatch_checklist') {
      return 'Action Required: TL Final Checklist';
    }

    if (isStoreTeamLeadUser && item.status === 'ready_for_return_checklist') {
      return 'Action Required: Store TL Final Return Checklist';
    }

    if (isStoreTeamLeadUser && item.assignedStoreUser) {
      const assignedId = String(typeof item.assignedStoreUser === 'object' ? (item.assignedStoreUser._id || item.assignedStoreUser.id) : item.assignedStoreUser);
      if (assignedId !== String(userId)) {
        let assignedName = 'Selected Employee';
        if (typeof item.assignedStoreUser === 'object' && (item.assignedStoreUser.fullName || item.assignedStoreUser.name)) {
          assignedName = item.assignedStoreUser.fullName || item.assignedStoreUser.name;
        } else if (usersList && usersList.length > 0) {
          const found = usersList.find(u => String(u._id || u.id) === assignedId);
          if (found) assignedName = found.fullName || found.name;
        }
        return `Assigned to: ${assignedName}`;
      }
    }

    if (item._cardType === 'split') {
      if (item.status === 'pending') {
        return 'Phase 1: Awaiting Store Acceptance & Tally Stock Journal';
      }
      if (item.status === 'store_accepted') {
        return 'Phase 2: Store Accepted — Awaiting Barcode Assignment & Labeling';
      }
      if (item.status === 'approved') {
        return `Split Done: New Barcode ${item.newBarcode || ''}`;
      }
      if (item.status === 'rejected') {
        return `Split Rejected: ${item.storeRemark || item.rejectionReason || 'Declined'}`;
      }
    }

    if (item._cardType === 'exchange') {
      if (item.status === 'pending') {
        return 'Phase 1: Awaiting Store Acceptance & Tally Stock Journal';
      }
      if (item.status === 'store_accepted') {
        return 'Phase 2: Store Accepted — Awaiting Replacement Barcode Assignment';
      }
      if (item.status === 'approved') {
        return `Exchange Done: New Barcode ${item.newBarcode || ''}`;
      }
      if (item.status === 'rejected') {
        return `Exchange Rejected: ${item.storeRemark || item.rejectionReason || 'Declined'}`;
      }
    }

    if (item._cardType === 'merge') {
      if (item.status === 'pending') {
        return 'Awaiting Store Merge Approval & Tally Stock Journal';
      }
      if (item.status === 'store_accepted') {
        return 'Phase 2: Store Accepted — Awaiting Master Barcode Assignment';
      }
      if (item.status === 'approved') {
        return `Merge Done: Parent Barcode ${item.newParentBarcode || item.targetParentBarcode || ''}`;
      }
      if (item.status === 'rejected') {
        return `Merge Rejected: ${item.storeRemark || item.rejectionReason || 'Declined'}`;
      }
    }

    if (item._cardType === 'return') {
      if (item.status === 'completed' || item.status === 'closed') {
        return 'Tracking: Received & Accepted by Store';
      }
      if (item.pendingHandlerTransfer?.status === 'pending') {
        const toName = item.pendingHandlerTransfer?.toHandler?.fullName || item.pendingHandlerTransfer?.toHandler?.name || 'Next Handler';
        return `Action Required: Handler Transfer Pending (${toName})`;
      }
      if (item.status === 'ready_for_return_checklist') {
        return 'Action Required: Store TL Final Return Checklist';
      }
      if (item.status === 'store_received') {
        return 'Action Required: Delivered to Store — Pending Store Acceptance';
      }
      if (item.status === 'collected') {
        return 'Action Required: Handler Accepted — Return to Store or Change Handler';
      }
      if (item.status === 'handler_assigned') {
        const hObj = item.returnHandler;
        const hName = hObj ? (typeof hObj === 'object' ? (hObj.fullName || hObj.name) : 'Handler') : 'Handler';
        return `Action Required: Awaiting Handler Acceptance (${hName})`;
      }
      if (item.otherHandlerName && !item.returnHandler) {
        const extName = String(item.otherHandlerName).trim();
        if (isStoreTeamLeadUser || isAssignedStoreUser(currentUser, item)) {
          return `Action Required: Returned via External Handler (${extName}) — Pending Store Acceptance`;
        }
        return `Tracking: Sent to Store via External Handler (${extName}) — Pending Store Acceptance`;
      }
      if (item.returnMethod === 'direct' || !item.returnHandler) {
        return 'Tracking: Direct Store Return (Pending Store Acceptance)';
      }
      const hObj = item.returnHandler;
      const hName = hObj ? (typeof hObj === 'object' ? (hObj.fullName || hObj.name) : 'Handler') : null;
      if (hName) {
        return `Tracking: Return Handler Assigned (${hName})`;
      }
      return 'Tracking: Direct Store Return (Pending Store Acceptance)';
    }

    if (item._cardType === 'conversion') {
      const doc = item.documentType || 'Conversion';
      if (item.status === 'pending') {
        if (doc === 'DC Internal') return 'Awaiting Team Leader Review';
        return 'Awaiting Management Authorization';
      }
      if (item.status === 'pending_accounts_approval') {
        return 'Awaiting Accounts Admin Review';
      }
      if (item.status === 'pending_store_acceptance') {
        return 'Awaiting Store Physical Acceptance';
      }
      if (item.status === 'approved' || item.status === 'closed') {
        return `Completed: Converted to ${doc}`;
      }
      if (item.status === 'rejected') {
        return `Rejected: ${item.rejectionReason || 'Conversion Rejected'}`;
      }
    }

    if (item._cardType === 'material') {
      const toHId = String(item.pendingHandlerTransfer?.toHandler?._id || item.pendingHandlerTransfer?.toHandler?.id || item.pendingHandlerTransfer?.toHandler || '');
      const fromHId = String(item.pendingHandlerTransfer?.fromHandler?._id || item.pendingHandlerTransfer?.fromHandler?.id || item.pendingHandlerTransfer?.fromHandler || '');
      if (item.pendingHandlerTransfer?.status === 'pending' && userId && toHId === String(userId)) {
        return 'Action Required: Handler Transfer Pending — Accept or Reject';
      }
      if (item.pendingHandlerTransfer?.status === 'pending' && userId && fromHId === String(userId)) {
        return 'Tracking: Awaiting Next Handler Acceptance';
      }
    }

    if (isHandler) {
      if (item.status === 'store_accepted') return 'Action Required: Accept or Reject Handler Request';
      if (item.status === 'handler_assigned') {
        return item.handlerAccepted === true
          ? 'Action Required: Handler Accepted — Send to Requester or Change Handler'
          : 'Action Required: Accept or Reject Handler Request';
      }
    }

    if (role === 'team_lead') {
      if (item.status === 'submitted') return 'Action Required: Review & Approve Request';
      return `Tracking: Awaiting ${item.status === 'tl_approved' ? 'Management Approval' : 'Sourcing'}`;
    }

    if (role === 'department_admin' && adminType === 'management') {
      if (item.status === 'tl_approved') return 'Action Required: Management Approval';
      return `Tracking: Awaiting ${item.status === 'submitted' ? 'TL Approval' : 'Store Processing'}`;
    }

    if (role === 'department_admin' && adminType === 'store') {
      if (['mgt_approved', 'ready_for_dispatch'].includes(item.status)) return 'Action Required: Store Dispatch';
      if (item.status === 'ready_for_dispatch_checklist') return 'Action Required: TL Final Checklist';
      if (item.status === 'ready_for_return_checklist') return 'Action Required: Store TL Final Return Checklist';
      if (item.status === 'store_accepted') return 'Action Required: Assign Sourcing Handler';
      return 'Tracking: Dispatched / In Transit';
    }

    if (isAssignedStoreUser(currentUser, item) && !isStoreTeamLeadUser) {
      if (['mgt_approved', 'ready_for_dispatch'].includes(item.status)) {
        return 'Action Required: Assigned Store Dispatch Task';
      }
      if (item.status === 'ready_for_dispatch_checklist') {
        return 'Tracking: Submitted for Store TL Final Checklist';
      }
      if (item.status === 'ready_for_return_checklist') {
        return 'Tracking: Submitted for Store TL Return Checklist';
      }
    }

    if (role === 'employee' || isRequester) {
      if (item.status === 'submitted') return 'Tracking: Awaiting Team Lead Approval';
      if (item.status === 'tl_approved') return 'Tracking: Awaiting Management Approval';
      if (item.status === 'mgt_approved' || item.status === 'ready_for_dispatch') return 'Tracking: Awaiting Store Sourcing';
      if (item.status === 'ready_for_dispatch_checklist') return 'Tracking: Awaiting TL Final Checklist';
      if (item.status === 'ready_for_return_checklist') return 'Tracking: Awaiting Store TL Final Return Checklist';
      if (item.status === 'store_accepted') return 'Tracking: Sourcing Handler Assigned';
      if (item.status === 'dispatched') {
        return item.otherHandlerName && !item.handler
          ? `Action Required: Dispatched via External Handler (${item.otherHandlerName}) — Receive or Reject Materials`
          : 'Action Required: Receive or Reject Materials';
      }
      return `Tracking: ${(item.status || '').replace('_', ' ').toUpperCase()}`;
    }

    return (item.status || '').replace('_', ' ').toUpperCase();
  };

  // Render role-scoped approval action buttons matching web client RBAC
  // Pure UI helper: Compact 1-Line 2-Phase Stepper on Cards (zero redundant text)
  const renderPhaseStepperStrip = ({ isPhase1Done, voucherNumber }) => (
    <View style={[styles.phaseTrackerBox, isPhase1Done && styles.phaseTrackerBoxPhase2]}>
      <View style={styles.phaseStepperTopRow}>
        <View style={styles.phaseStepItem}>
          <View style={[styles.phaseStepCircle, isPhase1Done ? styles.phaseStepCircleDone : styles.phaseStepCircleActiveGreen]}>
            {isPhase1Done ? (
              <Check size={10} color="#ffffff" />
            ) : (
              <Text style={styles.phaseStepNum}>1</Text>
            )}
          </View>
          <Text style={[styles.phaseStepLabel, isPhase1Done ? styles.phaseStepLabelDone : styles.phaseStepLabelActiveGreen]}>
            {isPhase1Done ? 'Tally Posted' : 'Accept & Tally'}
          </Text>
        </View>

        <View style={[styles.phaseStepConnector, isPhase1Done && styles.phaseStepConnectorDone]} />

        <View style={styles.phaseStepItem}>
          <View style={[styles.phaseStepCircle, isPhase1Done ? styles.phaseStepCircleActiveViolet : styles.phaseStepCircleLocked]}>
            <Text style={[styles.phaseStepNum, !isPhase1Done && styles.phaseStepNumLocked]}>2</Text>
          </View>
          <Text style={[styles.phaseStepLabel, isPhase1Done ? styles.phaseStepLabelActiveViolet : styles.phaseStepLabelLocked]}>
            Scan Barcode
          </Text>
        </View>

        <View style={[styles.phaseStatusPill, isPhase1Done ? styles.phaseStatusPillViolet : styles.phaseStatusPillGreen]}>
          <Text style={[styles.phaseStatusPillText, isPhase1Done ? styles.phaseStatusPillTextViolet : styles.phaseStatusPillTextGreen]}>
            {isPhase1Done ? 'PHASE 2' : 'PHASE 1'}
          </Text>
        </View>
      </View>

      {isPhase1Done && voucherNumber ? (
        <View style={styles.phaseVoucherRow}>
          <FileText size={12} color="#4338ca" />
          <Text style={styles.phaseVoucherText} numberOfLines={1}>
            Tally Voucher: <Text style={styles.phaseVoucherCode}>{voucherNumber}</Text>
          </Text>
        </View>
      ) : null}
    </View>
  );

  // Pure UI helper: Clean 2-column Phase 1 & Phase 2 action button grid on Cards
  const renderPhaseCardButtons = ({
    isPhase1Done,
    isPendingTallySync = false,
    phase1Label,
    phase2Label,
    phase2LockedLabel,
    onPhase1,
    onPhase2,
    onPhase2Locked,
    onSyncTally,
    onReject,
  }) => (
    <View style={styles.phaseActionWrap}>
      <View style={styles.phaseBtnGrid}>
        {/* Phase 1 Button / Completed Pill */}
        {isPhase1Done ? (
          <View style={[styles.phaseBtnDone, isPendingTallySync && { backgroundColor: '#fef3c7', borderColor: '#fcd34d' }]}>
            {isPendingTallySync ? <AlertTriangle size={14} color="#b45309" /> : <CheckCircle2 size={15} color="#059669" />}
            <Text style={[styles.phaseBtnDoneText, isPendingTallySync && { color: '#92400e' }]} numberOfLines={1}>
              {isPendingTallySync ? 'Tally Pending' : 'Phase 1 Done'}
            </Text>
          </View>
        ) : (
          <TouchableOpacity
            style={styles.phaseBtnPrimary}
            activeOpacity={0.82}
            onPress={onPhase1}
          >
            <View style={styles.phaseBtnStepBadge}>
              <Text style={styles.phaseBtnStepBadgeText}>1</Text>
            </View>
            <Text style={styles.phaseBtnPrimaryText} numberOfLines={1}>{phase1Label}</Text>
          </TouchableOpacity>
        )}

        {/* Phase 2 Button (Sync Tally First when Pending Sync, Active Violet when synced, Locked Slate before Phase 1) */}
        {isPhase1Done && isPendingTallySync ? (
          <TouchableOpacity
            style={[styles.phaseBtnViolet, { backgroundColor: '#d97706' }]}
            activeOpacity={0.82}
            disabled={syncingPhaseTally}
            onPress={onSyncTally || handleSyncPhaseTally}
          >
            <RefreshCw size={14} color="#ffffff" />
            <Text style={styles.phaseBtnPrimaryText} numberOfLines={1}>
              {syncingPhaseTally ? 'Syncing...' : 'Sync Tally First'}
            </Text>
          </TouchableOpacity>
        ) : isPhase1Done ? (
          <TouchableOpacity
            style={styles.phaseBtnViolet}
            activeOpacity={0.82}
            onPress={onPhase2}
          >
            <QrCode size={15} color="#ffffff" />
            <Text style={styles.phaseBtnPrimaryText} numberOfLines={1}>{phase2Label}</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={styles.phaseBtnLocked}
            activeOpacity={0.75}
            onPress={onPhase2Locked}
          >
            <View style={styles.phaseBtnStepBadgeLocked}>
              <Text style={styles.phaseBtnStepBadgeTextLocked}>2</Text>
            </View>
            <Text style={styles.phaseBtnLockedText} numberOfLines={1}>{phase2LockedLabel}</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Subtle full-width Reject button before Phase 1 completion */}
      {!isPhase1Done && (
        <TouchableOpacity
          style={styles.phaseBtnReject}
          activeOpacity={0.8}
          onPress={onReject}
        >
          <XCircle size={14} color="#dc2626" />
          <Text style={styles.phaseBtnRejectText}>Reject Request</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  // Pure UI helper: Structured 2-Phase Workflow Panel inside Request Details Modal
  const renderDetailPhaseSection = ({
    isP2,
    isPendingTallySync = false,
    completedHeadline,
    completedSubtext,
    phase1Title,
    phase1Sub,
    phase2Title,
    phase2Sub,
    phase2LockedTitle,
    rejectTitle,
    onPhase1,
    onPhase2,
    onPhase2Locked,
    onSyncTally,
    onReject,
  }) => (
    <View style={[styles.detailPhaseCard, isP2 && styles.detailPhaseCardPhase2]}>
      <View style={styles.detailPhaseHeader}>
        <Text style={styles.detailPhaseHeaderTitle}>2-PHASE STORE WORKFLOW</Text>
        <View style={[styles.phaseStatusPill, isP2 && isPendingTallySync ? { backgroundColor: '#fef3c7' } : isP2 ? styles.phaseStatusPillViolet : styles.phaseStatusPillGreen]}>
          <Text style={[styles.phaseStatusPillText, isP2 && isPendingTallySync ? { color: '#b45309' } : isP2 ? styles.phaseStatusPillTextViolet : styles.phaseStatusPillTextGreen]}>
            {isP2 && isPendingTallySync ? 'TALLY SYNC REQUIRED' : isP2 ? 'PHASE 2 ACTIVE' : 'PHASE 1 PENDING'}
          </Text>
        </View>
      </View>

      {/* Visual Stepper */}
      <View style={styles.detailStepperRow}>
        <View style={styles.phaseStepItem}>
          <View style={[styles.phaseStepCircle, isP2 ? styles.phaseStepCircleDone : styles.phaseStepCircleActiveGreen]}>
            {isP2 ? <Check size={11} color="#ffffff" /> : <Text style={styles.phaseStepNum}>1</Text>}
          </View>
          <Text style={[styles.phaseStepLabel, isP2 ? styles.phaseStepLabelDone : styles.phaseStepLabelActiveGreen]}>
            Phase 1: Store & Tally
          </Text>
        </View>
        <View style={[styles.phaseStepConnector, isP2 && !isPendingTallySync && styles.phaseStepConnectorDone]} />
        <View style={styles.phaseStepItem}>
          <View style={[styles.phaseStepCircle, isP2 && !isPendingTallySync ? styles.phaseStepCircleActiveViolet : styles.phaseStepCircleLocked]}>
            <Text style={[styles.phaseStepNum, (!isP2 || isPendingTallySync) && styles.phaseStepNumLocked]}>2</Text>
          </View>
          <Text style={[styles.phaseStepLabel, isP2 && !isPendingTallySync ? styles.phaseStepLabelActiveViolet : styles.phaseStepLabelLocked]}>
            Phase 2: Barcode Scan
          </Text>
        </View>
      </View>

      {isP2 && isPendingTallySync ? (
        <>
          <View style={[styles.detailPhaseDoneBanner, { backgroundColor: '#fffbeb', borderColor: '#fde68a' }]}>
            <AlertTriangle size={16} color="#d97706" />
            <View style={{ flex: 1 }}>
              <Text style={[styles.detailPhaseDoneTitle, { color: '#92400e' }]}>Tally Voucher Pending Sync</Text>
              <Text style={[styles.detailPhaseDoneSub, { color: '#b45309' }]}>
                Sync Tally first to create the Stock Journal voucher and generate the new barcode before scanning in Phase 2.
              </Text>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.detailPhaseBtnViolet, { backgroundColor: '#d97706' }]}
            activeOpacity={0.85}
            disabled={syncingPhaseTally}
            onPress={onSyncTally || handleSyncPhaseTally}
          >
            <View style={styles.detailPhaseBtnIconWrap}>
              <RefreshCw size={18} color="#ffffff" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.detailPhaseBtnTitle}>{syncingPhaseTally ? 'Syncing Tally...' : 'Sync Tally Now'}</Text>
              <Text style={styles.detailPhaseBtnSub}>Push pending voucher to Tally to unlock Phase 2</Text>
            </View>
            <Text style={styles.detailPhaseBtnArrow}>➔</Text>
          </TouchableOpacity>

          <View style={styles.detailPhaseBtnLocked}>
            <View style={styles.detailPhaseBtnIconLocked}>
              <QrCode size={16} color="#94a3b8" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.detailPhaseBtnTitleLocked}>{phase2LockedTitle}</Text>
              <Text style={styles.detailPhaseBtnSubLocked}>Unlocks automatically once Tally voucher is synced</Text>
            </View>
          </View>
        </>
      ) : isP2 ? (
        <>
          <View style={styles.detailPhaseDoneBanner}>
            <CheckCircle2 size={16} color="#059669" />
            <View style={{ flex: 1 }}>
              <Text style={styles.detailPhaseDoneTitle}>{completedHeadline}</Text>
              <Text style={styles.detailPhaseDoneSub}>{completedSubtext}</Text>
            </View>
          </View>

          <TouchableOpacity
            style={styles.detailPhaseBtnViolet}
            activeOpacity={0.85}
            onPress={onPhase2}
          >
            <View style={styles.detailPhaseBtnIconWrap}>
              <QrCode size={18} color="#ffffff" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.detailPhaseBtnTitle}>{phase2Title}</Text>
              <Text style={styles.detailPhaseBtnSub}>{phase2Sub}</Text>
            </View>
            <Text style={styles.detailPhaseBtnArrow}>➔</Text>
          </TouchableOpacity>
        </>
      ) : (
        <>
          <TouchableOpacity
            style={styles.detailPhaseBtnGreen}
            activeOpacity={0.85}
            onPress={onPhase1}
          >
            <View style={styles.detailPhaseBtnIconWrap}>
              <CheckCircle2 size={18} color="#ffffff" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.detailPhaseBtnTitle}>{phase1Title}</Text>
              <Text style={styles.detailPhaseBtnSub}>{phase1Sub}</Text>
            </View>
            <Text style={styles.detailPhaseBtnArrow}>➔</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.detailPhaseBtnLocked}
            activeOpacity={0.75}
            onPress={onPhase2Locked}
          >
            <View style={styles.detailPhaseBtnIconLocked}>
              <QrCode size={16} color="#94a3b8" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.detailPhaseBtnTitleLocked}>{phase2LockedTitle}</Text>
              <Text style={styles.detailPhaseBtnSubLocked}>Unlocks automatically after Phase 1</Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.detailPhaseRejectBtn}
            activeOpacity={0.8}
            onPress={onReject}
          >
            <XCircle size={16} color="#dc2626" />
            <Text style={styles.detailPhaseRejectText}>{rejectTitle}</Text>
          </TouchableOpacity>
        </>
      )}
    </View>
  );

  const renderActionButtons = (item) => {
    // Allow requester to Edit & Resubmit a TL/Management-rejected material request even in History tab
    if (
      item._cardType === 'material' &&
      item.status === 'rejected' &&
      !item.requesterRejected &&
      !item.rejectedDeliveryStatus
    ) {
      const curId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
      const curEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
      const reqId = String(item.requester?._id || item.requester?.id || item.requester || '');
      const reqEmpId = String(item.requester?.employeeId || '');
      const isOwner = (curId && reqId && curId === reqId) || (curEmpId && reqId && curEmpId === reqId) || (curEmpId && reqEmpId && curEmpId === reqEmpId);
      if (isOwner) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnBlue]}
              activeOpacity={0.82}
              onPress={() => navigation.navigate('MaterialRequestScreen', { editTransaction: item })}
            >
              <Edit3 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Edit & Resubmit</Text>
            </TouchableOpacity>
          </View>
        );
      }
      return null;
    }

    // If in history tab or item is already accepted/rejected, no pending action buttons
    if (statusTab === 'history') {
      return null;
    }
    if (item._cardType === 'split') {
      const sStatus = String(item.status || '').toLowerCase().trim();
      if (!['pending', 'submitted', 'initiated', 'store_accepted'].includes(sStatus)) {
        return null;
      }
    } else if (item._cardType === 'transfer') {
      const trStatus = String(item.status || '').toLowerCase().trim();
      if (!['pending', 'approved'].includes(trStatus)) {
        return null;
      }
    } else if (['dispatched', 'in_transit'].includes(item.status)) {
      // Allow requester or receiver to view action buttons on dispatched items
    } else if (isHistoryFinalStatus(item.status)) {
      return null;
    }

    const role = String(currentUser?.role || currentUser?.user?.role || 'employee').toLowerCase();
    const userId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
    const userEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
    const adminType = String(currentUser?.adminType || currentUser?.departmentAdminType || currentUser?.user?.adminType || currentUser?.user?.departmentAdminType || '').toLowerCase();
    const roleCode = String(currentUser?.roleCode || currentUser?.user?.roleCode || '').toUpperCase();
    const cardType = item._cardType;

    const isSuperOrCompanyAdmin = isTrueSuperOrCompanyAdmin(currentUser);
    const isStore = isAssignedStoreUser(currentUser, item);
    const isTL = !isStore && (
      role === 'team_lead' ||
      role === 'tl' ||
      adminType === 'team_lead' ||
      Boolean(currentUser?.isTeamLead || currentUser?.user?.isTeamLead) ||
      roleCode === 'TCTL1' ||
      (roleCode.includes('TL') && !roleCode.startsWith('TCST'))
    );
    const isMgt = isManagementUser(currentUser, item);
    const isPureMgt = isMgt && !isStore && !isSuperOrCompanyAdmin;
    const isAcc = isAccountsUser(currentUser);

    const handlerId = item.handler ? String(item.handler._id || item.handler.id || item.handler) : '';
    const handlerEmpId = item.handler?.employeeId ? String(item.handler.employeeId) : '';
    const isHandler = (userId && handlerId && userId === handlerId) || (userEmpId && handlerId && userEmpId === handlerId) || (userEmpId && handlerEmpId && userEmpId === handlerEmpId);

    const requesterId = item.requester ? String(item.requester._id || item.requester.id || item.requester) : '';
    const requesterEmpId = item.requester?.employeeId ? String(item.requester.employeeId) : '';
    const isRequester = (userId && requesterId && userId === requesterId) || (userEmpId && requesterId && userEmpId === requesterId) || (userEmpId && requesterEmpId && userEmpId === requesterEmpId);

    const receiverId = item.receiver ? String(item.receiver._id || item.receiver.id || item.receiver) : '';
    const receiverEmpId = item.receiver?.employeeId ? String(item.receiver.employeeId) : '';
    const isReceiver = (userId && receiverId && userId === receiverId) || (userEmpId && receiverId && userEmpId === receiverId) || (userEmpId && receiverEmpId && userEmpId === receiverEmpId);

    // 1. MATERIAL REQUEST ACTIONS
    if (cardType === 'material') {
      const toHandlerId = item.pendingHandlerTransfer?.toHandler ? String(item.pendingHandlerTransfer.toHandler._id || item.pendingHandlerTransfer.toHandler.id || item.pendingHandlerTransfer.toHandler) : '';
      const toHandlerEmpId = item.pendingHandlerTransfer?.toHandler?.employeeId ? String(item.pendingHandlerTransfer.toHandler.employeeId) : '';
      const isPendingToHandler = item.pendingHandlerTransfer?.status === 'pending' && ((userId && toHandlerId && String(toHandlerId) === String(userId)) || (userEmpId && toHandlerId && String(toHandlerId) === String(userEmpId)) || (userEmpId && toHandlerEmpId && String(toHandlerEmpId) === String(userEmpId)));

      // If pending handler transfer target -> Show Accept / Reject
      if (isPendingToHandler) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'accept_handler_transfer', 'Accept Handler Assignment')}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Accept</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnDangerOutline]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'reject_handler_transfer', 'Reject Handler Assignment')}
            >
              <XCircle size={15} color="#dc2626" />
              <Text style={styles.miniBtnDangerText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // Handler actions
      if (isHandler) {
        if (item.pendingHandlerTransfer?.status === 'pending') {
          const toHName = item.pendingHandlerTransfer?.toHandler?.fullName || item.pendingHandlerTransfer?.toHandler?.name || 'Selected Employee';
          return (
            <View style={styles.statusNoticeAmber}>
              <Clock size={14} color="#b45309" />
              <Text style={styles.statusNoticeAmberText}>
                Transfer pending acceptance by {toHName}
              </Text>
            </View>
          );
        }

        const hasAccepted = item.handlerAccepted === true;

        // If handler has NOT accepted yet: Show Accept / Reject buttons (WITHOUT Send to Requester or Change Handler)
        if (!hasAccepted && ['store_accepted', 'handler_assigned'].includes(item.status)) {
          return (
            <View style={styles.actionPairRow}>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnPrimary]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'handler-accept', 'Accept Handler Assignment')}
              >
                <CheckCircle2 size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Accept</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnDangerOutline]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'handler-decline', 'Reject Handler Assignment')}
              >
                <XCircle size={15} color="#dc2626" />
                <Text style={styles.miniBtnDangerText}>Reject</Text>
              </TouchableOpacity>
            </View>
          );
        }

        // ONLY AFTER Handler accepts: Show "Send to Requester" and "Change Handler"
        if (hasAccepted && ['store_accepted', 'handler_assigned', 'collected'].includes(item.status)) {
          return (
            <View style={styles.actionPairRow}>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnBlue]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'handler-deliver', 'Send Material to Requester')}
              >
                <Package size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Send to Requester</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnAmber]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'handler-transfer', 'Change Handler')}
              >
                <ArrowRightLeft size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Change Handler</Text>
              </TouchableOpacity>
            </View>
          );
        }
      }

      // Requester actions on dispatched materials (Receive Material only — Reject hidden for direct dispatch)
      if (['dispatched', 'in_transit'].includes(item.status) && (isRequester || isReceiver || role === 'super_admin')) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => navigation.navigate('ReceivingFormScreen', { id: item._id || item.transactionId, mode: 'receive' })}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Receive Material</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // Store Dispatch - strictly requires management authorization first ('mgt_approved')
      const isDispatchableStatus = ['mgt_approved', 'ready_for_dispatch', 'store_accepted'].includes(item.status);

      if (['ready_for_dispatch_checklist', 'ready_for_return_checklist'].includes(item.status)) {
        const isStoreTeamLeadUser = storeTeamLead && (String(storeTeamLead._id || storeTeamLead.id || '') === String(userId));
        // Strictly ONLY the Store Config Team Lead or Super/Company Admin sees the blue "Open Final Checklist" button
        if (isStoreTeamLeadUser || isSuperOrCompanyAdmin) {
          const isReturnChecklist = item.status === 'ready_for_return_checklist';
          return (
            <View style={styles.actionPairRow}>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnBlue]}
                activeOpacity={0.82}
                onPress={() => navigation.navigate('FinalChecklistScreen', {
                  transactionId: item.transactionId || item._id,
                  id: item._id || item.transactionId,
                  taskType: isReturnChecklist ? 'RETURN' : 'DISPATCH',
                  storeTaskId: item.storeTaskId || (item.storeTask ? (item.storeTask._id || item.storeTask) : null),
                  taskId: item.storeTaskId || (item.storeTask ? (item.storeTask._id || item.storeTask) : null),
                })}
              >
                <CheckCircle2 size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Open Final Checklist</Text>
              </TouchableOpacity>
            </View>
          );
        } else {
          // Requester employee, other team leads, and store staff see yellow tracking text
          return (
            <View style={styles.statusNoticeAmber}>
              <ShieldCheck size={14} color="#b45309" />
              <Text style={styles.statusNoticeAmberText}>Pending TL Final Check</Text>
            </View>
          );
        }
      }

      if (isDispatchableStatus && isStore) {
        const hasHandlerDeclined = item.handlerRejected === true ||
          item.handlerStatus === 'declined' ||
          item.handlerStatus === 'rejected' ||
          (item.timeline && item.timeline.some(t => (t.action || '').toLowerCase().includes('handler declined')));

        if (hasHandlerDeclined) {
          return (
            <View style={styles.phaseActionWrap}>
              <View style={styles.actionPairRow}>
                <TouchableOpacity
                  style={[styles.miniBtn, styles.miniBtnPrimary]}
                  activeOpacity={0.82}
                  onPress={() => handleOpenActionModal(item, 'store-direct-dispatch', 'Dispatch Direct to Requester')}
                >
                  <Truck size={14} color="#ffffff" />
                  <Text style={styles.miniBtnText}>1. Direct Dispatch</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.miniBtn, styles.miniBtnBlue]}
                  activeOpacity={0.82}
                  onPress={() => handleOpenActionModal(item, 'store-assign-handler', 'Assign New Handler')}
                >
                  <User size={14} color="#ffffff" />
                  <Text style={styles.miniBtnText}>2. New Handler</Text>
                </TouchableOpacity>
              </View>
            </View>
          );
        }

        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => handleStoreAction(item, 'DISPATCH')}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Process Store Task</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // Team Lead -> ONLY can approve/reject when status === 'submitted' (and if teamLead is assigned, strictly that TL or Super/Company Admin)
      const itemTlId = item.teamLead ? String(item.teamLead._id || item.teamLead) : '';
      const itemMgtId = item.managementApprover ? String(item.managementApprover._id || item.managementApprover) : '';
      const itemOptMgtId = item.optionalManagementApprover ? String(item.optionalManagementApprover._id || item.optionalManagementApprover) : '';
      const isAssignedTL = Boolean(itemTlId && userId && itemTlId === String(userId));
      const isAssignedMgtBtn = Boolean((itemMgtId && userId && itemMgtId === String(userId)) || (itemOptMgtId && userId && itemOptMgtId === String(userId)));
      const canTLActSubmitted = isSuperOrCompanyAdmin || (itemTlId ? isAssignedTL : (isTL || isAssignedMgtBtn));
      if (canTLActSubmitted && item.status === 'submitted' && !isRequester) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'approve', 'Approve & Forward')}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Approve</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnDangerOutline]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'reject', 'Reject Request')}
            >
              <XCircle size={15} color="#dc2626" />
              <Text style={styles.miniBtnDangerText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // If still in 'submitted' status and current user is not Team Lead, NEVER show approve/reject buttons
      if (item.status === 'submitted') {
        return null;
      }

      // Management -> ONLY the selected Management Approver (or Super/Company Admin) can approve/reject when status === 'tl_approved'
      const canMgtActTlApproved = isSuperOrCompanyAdmin || (itemMgtId ? isAssignedMgtBtn : isMgt);
      if (canMgtActTlApproved && item.status === 'tl_approved' && !isRequester) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'approve', 'Management Approve')}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Mgt Approve</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnDangerOutline]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'reject', 'Reject Request')}
            >
              <XCircle size={15} color="#dc2626" />
              <Text style={styles.miniBtnDangerText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }
    }

    // 2. BARCODE TRANSFERS
    if (cardType === 'transfer') {
      const toUserId = item.toUser ? (item.toUser._id || item.toUser) : null;
      const mgmtId = item.managementApprover ? (item.managementApprover._id || item.managementApprover) : null;
      const isRecipient = userId && toUserId && String(toUserId) === String(userId);
      const isMgmtApprover = userId && mgmtId && String(mgmtId) === String(userId);
      const isSuperAdmin = isTrueSuperOrCompanyAdmin(currentUser);

      if (item.requiresApproval && item.status === 'pending' && (isMgmtApprover || isSuperAdmin)) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'approve', 'Management Approve Transfer')}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Mgt Approve</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnDangerOutline]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'reject', 'Reject Transfer Request')}
            >
              <XCircle size={15} color="#dc2626" />
              <Text style={styles.miniBtnDangerText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }

      if ((item.status === 'approved' || (item.status === 'pending' && !item.requiresApproval)) && (isRecipient || isSuperAdmin)) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => navigation.navigate('ReceivingFormScreen', {
                id: item.transactionId || item._id,
                transferId: item._id || item.id,
                barcode: item.barcode,
                mode: 'transfer-accept',
              })}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Accept Transfer</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnDangerOutline]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'reject_transfer', 'Reject Transfer Request')}
            >
              <XCircle size={15} color="#dc2626" />
              <Text style={styles.miniBtnDangerText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }
    }

    // 3. SPLIT REQUESTS
    if (cardType === 'split') {
      const sStatus = String(item.status || '').toLowerCase().trim();
      const isPhase1Done = sStatus === 'store_accepted';
      const isSplitPending = ['pending', 'submitted', 'initiated', 'store_accepted'].includes(sStatus);

      if (isSplitPending && (isStore || isSuperOrCompanyAdmin) && !isRequester) {
        return renderPhaseCardButtons({
          isPhase1Done,
          isPendingTallySync: isPhase1PendingSync(item),
          phase1Label: 'Phase 1 · Approve',
          phase2Label: 'Phase 2 · Scan',
          phase2LockedLabel: 'Phase 2 · Barcode',
          onPhase1: () => handleOpenActionModal(item, 'approve', 'Phase 1: Accept Split & Tally Stock Journal', 1),
          onPhase2: () => handleOpenActionModal(item, 'approve', 'Phase 2: Barcode Assignment', 2),
          onPhase2Locked: () => {
            Alert.alert(
              'Phase 1 Store Acceptance Required',
              'Please complete Phase 1 first. Store approval will post the Tally Stock Journal voucher and enable barcode assignment.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Start Phase 1 Now',
                  onPress: () => handleOpenActionModal(item, 'approve', 'Phase 1: Accept Split & Tally Stock Journal', 1),
                },
              ]
            );
          },
          onReject: () => handleOpenActionModal(item, 'reject', 'Reject Split Request'),
        });
      }
    }

    // 4. RETURN REQUESTS
    if (cardType === 'return') {
      const isStoreApprover = isAssignedStoreUser(currentUser, item);
      const isStoreTeamLeadUser = storeTeamLead && (String(storeTeamLead._id || storeTeamLead.id || '') === String(userId));
      const rStatus = String(item.status || '').toLowerCase().trim();

      const retHandlerId = String(typeof item.returnHandler === 'object' ? (item.returnHandler?._id || item.returnHandler?.id || '') : (item.returnHandler || ''));
      const retHandlerEmpId = String(typeof item.returnHandler === 'object' ? (item.returnHandler?.employeeId || '') : '');
      const toRetHandlerId = String(typeof item.pendingHandlerTransfer?.toHandler === 'object' ? (item.pendingHandlerTransfer?.toHandler?._id || item.pendingHandlerTransfer?.toHandler?.id || '') : (item.pendingHandlerTransfer?.toHandler || ''));
      const toRetHandlerEmpId = String(typeof item.pendingHandlerTransfer?.toHandler === 'object' ? (item.pendingHandlerTransfer?.toHandler?.employeeId || '') : '');
      const fromRetHandlerId = String(typeof item.pendingHandlerTransfer?.fromHandler === 'object' ? (item.pendingHandlerTransfer?.fromHandler?._id || item.pendingHandlerTransfer?.fromHandler?.id || '') : (item.pendingHandlerTransfer?.fromHandler || ''));
      const fromRetHandlerEmpId = String(typeof item.pendingHandlerTransfer?.fromHandler === 'object' ? (item.pendingHandlerTransfer?.fromHandler?.employeeId || '') : '');

      const isMyReturnHandler = (userId && retHandlerId && userId === retHandlerId) || (userEmpId && retHandlerEmpId && userEmpId === retHandlerEmpId);
      const isTargetReturnHandler = item.pendingHandlerTransfer?.status === 'pending' && ((userId && toRetHandlerId && userId === toRetHandlerId) || (userEmpId && toRetHandlerEmpId && userEmpId === toRetHandlerEmpId));
      const isSenderReturnHandler = item.pendingHandlerTransfer?.status === 'pending' && ((userId && fromRetHandlerId && userId === fromRetHandlerId) || (userEmpId && fromRetHandlerEmpId && userEmpId === fromRetHandlerEmpId));

      // A. Next Handler receiving a Handler Transfer Request -> Accept / Reject
      if (isTargetReturnHandler) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'accept_return_handler_transfer', 'Accept Handler Request')}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Accept</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnDangerOutline]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'reject_return_handler_transfer', 'Reject Handler Request')}
            >
              <XCircle size={15} color="#dc2626" />
              <Text style={styles.miniBtnDangerText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // B. Previous Handler waiting for Next Handler acceptance
      if (isSenderReturnHandler) {
        return (
          <View style={styles.statusNoticeAmber}>
            <Clock size={14} color="#b45309" />
            <Text style={styles.statusNoticeAmberText}>Awaiting Next Handler Acceptance</Text>
          </View>
        );
      }

      // C. Assigned Return Handler (employee OR management user): Step 1 (handler_assigned) -> Accept / Reject
      if (isMyReturnHandler && rStatus === 'handler_assigned') {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'return-collect', 'Accept Return Handler Request')}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Accept</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnDangerOutline]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'return-reject', 'Reject Return Handler Request')}
            >
              <XCircle size={15} color="#dc2626" />
              <Text style={styles.miniBtnDangerText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // D. Assigned Return Handler after Accepting (collected) -> Return to Store (remark only) OR Change Handler
      if (isMyReturnHandler && rStatus === 'collected') {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnBlue]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'return-deliver', 'Return to Store')}
            >
              <Package size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Return to Store</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnAmber]}
              activeOpacity={0.82}
              onPress={() => handleOpenActionModal(item, 'assign-return-handler', 'Change Handler')}
            >
              <ArrowRightLeft size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Change Handler</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // Final Checklist review stage (submitted by employee, awaiting TL final verification)
      if (rStatus === 'ready_for_return_checklist') {
        if (isStoreTeamLeadUser || isSuperOrCompanyAdmin) {
          const targetReturnId = item.returnIds ? item.returnIds[0] : item._id;
          const targetTxnId = item.transactionId || targetReturnId;
          return (
            <View style={styles.actionPairRow}>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnBlue]}
                activeOpacity={0.82}
                onPress={() => navigation.navigate('FinalChecklistScreen', {
                  id: targetTxnId,
                  transactionId: item.transactionId,
                  returnId: targetReturnId,
                  returnIds: item.returnIds,
                  taskType: 'RETURN',
                  storeTaskId: item.storeTaskId || (item.storeTask ? (item.storeTask._id || item.storeTask) : null),
                  taskId: item.storeTaskId || (item.storeTask ? (item.storeTask._id || item.storeTask) : null),
                })}
              >
                <CheckCircle2 size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Open Final Checklist</Text>
              </TouchableOpacity>
            </View>
          );
        } else {
          return (
            <View style={styles.statusNoticeAmber}>
              <ShieldCheck size={14} color="#b45309" />
              <Text style={styles.statusNoticeAmberText}>Pending TL Final Check</Text>
            </View>
          );
        }
      }

      const isPending = ['pending', 'initiated', 'store_received', 'submitted'].includes(rStatus);

      if (isPending && (isStoreApprover || isSuperOrCompanyAdmin) && !isRequester && !isMyReturnHandler) {
        return (
          <View style={styles.actionPairRow}>
            <TouchableOpacity
              style={[styles.miniBtn, styles.miniBtnPrimary]}
              activeOpacity={0.82}
              onPress={() => handleStoreAction(item, 'RETURN')}
            >
              <CheckCircle2 size={15} color="#ffffff" />
              <Text style={styles.miniBtnText}>Process Store Return</Text>
            </TouchableOpacity>
          </View>
        );
      }

      return null;
    }

    // 5. EXCHANGE REQUESTS
    if (cardType === 'exchange') {
      const eStatus = String(item.status || '').toLowerCase().trim();
      const isPhase1Done = eStatus === 'store_accepted';
      const isExchangePending = ['pending', 'store_accepted'].includes(eStatus);
      if (isExchangePending && (isStore || isSuperOrCompanyAdmin) && !isRequester) {
        return renderPhaseCardButtons({
          isPhase1Done,
          isPendingTallySync: isPhase1PendingSync(item),
          phase1Label: 'Phase 1 · Accept',
          phase2Label: 'Phase 2 · Scan',
          phase2LockedLabel: 'Phase 2 · Barcode',
          onPhase1: () => handleOpenActionModal(item, 'approve', 'Phase 1: Accept Exchange & Tally Voucher', 1),
          onPhase2: () => handleOpenActionModal(item, 'approve', 'Phase 2: Barcode Assignment', 2),
          onPhase2Locked: () => {
            Alert.alert(
              'Phase 1 Store Acceptance Required',
              'Please complete Phase 1 first. Store approval will post the Tally voucher and enable barcode assignment.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Start Phase 1 Now',
                  onPress: () => handleOpenActionModal(item, 'approve', 'Phase 1: Accept Exchange & Tally Voucher', 1),
                },
              ]
            );
          },
          onReject: () => handleOpenActionModal(item, 'reject', 'Reject Exchange Request'),
        });
      }
    }

    // 6. MERGE REQUESTS
    if (cardType === 'merge') {
      const mStatus = String(item.status || '').toLowerCase().trim();
      const isMergePending = ['pending', 'store_accepted'].includes(mStatus);
      const is2Phase = item.parentBarcodeMode === 'new';
      const isPhase1Done = mStatus === 'store_accepted';

      if (isMergePending && (isStore || isSuperOrCompanyAdmin) && !isRequester) {
        if (!is2Phase) {
          return (
            <View style={styles.actionPairRow}>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnPrimary]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'approve', 'Approve Merge Request')}
              >
                <GitMerge size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Approve Merge</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnDangerOutline]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'reject', 'Reject Merge Request')}
              >
                <XCircle size={15} color="#dc2626" />
                <Text style={styles.miniBtnDangerText}>Reject</Text>
              </TouchableOpacity>
            </View>
          );
        }

        return renderPhaseCardButtons({
          isPhase1Done,
          isPendingTallySync: isPhase1PendingSync(item),
          phase1Label: 'Phase 1 · Accept',
          phase2Label: 'Phase 2 · Scan',
          phase2LockedLabel: 'Phase 2 · Barcode',
          onPhase1: () => handleOpenActionModal(item, 'approve', 'Phase 1: Accept Merge & Tally Voucher', 1),
          onPhase2: () => handleOpenActionModal(item, 'approve', 'Phase 2: Barcode Assignment', 2),
          onPhase2Locked: () => {
            Alert.alert(
              'Phase 1 Store Acceptance Required',
              'Please complete Phase 1 first. Store approval will post the Tally voucher and enable barcode assignment.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Start Phase 1 Now',
                  onPress: () => handleOpenActionModal(item, 'approve', 'Phase 1: Accept Merge & Tally Voucher', 1),
                },
              ]
            );
          },
          onReject: () => handleOpenActionModal(item, 'reject', 'Reject Merge Request'),
        });
      }
    }

    // 7. CONVERSION REQUESTS
    if (cardType === 'conversion') {
      const isStoreApprover = isAssignedStoreUser(currentUser, item);
      if (item.status === 'pending') {
        const mgtApproverId = String(typeof item.managementApprover === 'object' ? (item.managementApprover?._id || item.managementApprover?.id || '') : (item.managementApprover || ''));
        const optMgtApproverId = String(typeof item.optionalManagementApprover === 'object' ? (item.optionalManagementApprover?._id || item.optionalManagementApprover?.id || '') : (item.optionalManagementApprover || ''));
        const isAssignedMgt = Boolean((userId && mgtApproverId && userId === mgtApproverId) || (userId && optMgtApproverId && userId === optMgtApproverId));

        const tlObj = item.teamLead;
        const tlApproverId = String(typeof tlObj === 'object' ? (tlObj?._id || tlObj?.id || '') : (tlObj || ''));
        const tlApproverEmpId = String(typeof tlObj === 'object' ? (tlObj?.employeeId || tlObj?.employeeIdCode || '') : '').toUpperCase().trim();

        const isAssignedTL = Boolean(
          (userId && tlApproverId && userId === tlApproverId) ||
          (userEmpId && tlApproverEmpId && userEmpId === tlApproverEmpId) ||
          (!tlApproverId && item.requester && (String(item.requester.reportsTo?._id || item.requester.reportsTo || item.requester.reportingTo?._id || item.requester.reportingTo || '') === userId))
        );

        const reqDept = String(typeof item.requester === 'object' ? (item.requester?.department?.name || item.requester?.department?._id || item.requester?.department || '') : (item.requester?.department || '')).toLowerCase().trim();
        const myDept = String(currentUser?.department?.name || currentUser?.department?._id || currentUser?.department || currentUser?.user?.department?.name || currentUser?.user?.department?._id || currentUser?.user?.department || '').toLowerCase().trim();
        const isSameDept = Boolean(reqDept && myDept && reqDept === myDept);
        const canTLApprove = item.documentType === 'DC Internal' && (
          isSuperOrCompanyAdmin ||
          (!isPureMgt && (tlApproverId ? isAssignedTL : (isAssignedTL || (isTL && isSameDept))))
        );
        const canMgtApprove = ['DC FOC', 'Invoice'].includes(item.documentType) && (isSuperOrCompanyAdmin || isAssignedMgt || (!mgtApproverId && isMgt));
        const canApprovePending = canTLApprove || canMgtApprove;
        if (canApprovePending) {
          return (
            <View style={styles.actionPairRow}>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnPrimary]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'approve', 'Approve Conversion')}
              >
                <CheckCircle2 size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Approve</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnDangerOutline]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'reject', 'Reject Conversion')}
              >
                <XCircle size={15} color="#dc2626" />
                <Text style={styles.miniBtnDangerText}>Reject</Text>
              </TouchableOpacity>
            </View>
          );
        }
      } else if (item.status === 'pending_accounts_approval') {
        if (isSuperOrCompanyAdmin || (isAcc && !isPureMgt)) {
          return (
            <View style={styles.actionPairRow}>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnPrimary]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'approve', 'Accounts Approve')}
              >
                <CheckCircle2 size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Accounts Approve</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnDangerOutline]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'reject', 'Accounts Reject')}
              >
                <XCircle size={15} color="#dc2626" />
                <Text style={styles.miniBtnDangerText}>Reject</Text>
              </TouchableOpacity>
            </View>
          );
        }
      } else if (item.status === 'pending_store_acceptance') {
        if (isSuperOrCompanyAdmin || (isStoreApprover && !isPureMgt)) {
          return (
            <View style={styles.actionPairRow}>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnBlue]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'approve', 'Store Physical Acceptance')}
              >
                <CheckCircle2 size={15} color="#ffffff" />
                <Text style={styles.miniBtnText}>Store Accept</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.miniBtn, styles.miniBtnDangerOutline]}
                activeOpacity={0.82}
                onPress={() => handleOpenActionModal(item, 'reject', 'Store Physical Reject')}
              >
                <XCircle size={15} color="#dc2626" />
                <Text style={styles.miniBtnDangerText}>Reject</Text>
              </TouchableOpacity>
            </View>
          );
        }
      }
    }

    return null;
  };

  const handleCardPress = (item) => {
    setSelectedReturnItem(item);
    setReturnDetailModalVisible(true);
  };

  const handleNavigateToDetails = (item) => {
    const targetId = item.transactionId || item._id || item.id;
    navigation.navigate('MaterialDetailScreen', {
      id: targetId,
      initialTxn: item,
    });
  };

  const renderCardItem = ({ item }) => {
    const cardType = item._cardType;
    const assignedHandlerObj = item.handler || item.returnHandler;
    const assignedHandlerName =
      (assignedHandlerObj ? (typeof assignedHandlerObj === 'object' ? (assignedHandlerObj.fullName || assignedHandlerObj.name) : null) : null) ||
      (item.otherHandlerName ? `${item.otherHandlerName} (External)` : null);

    return (
      <TouchableOpacity
        style={styles.card}
        activeOpacity={0.88}
        onPress={() => handleCardPress(item)}
      >
        <View style={styles.cardHeaderRow}>
          <View style={styles.typeBadgeRow}>
            {cardType === 'material' && <Package size={16} color="#2563eb" />}
            {cardType === 'transfer' && <ArrowRightLeft size={16} color="#4f46e5" />}
            {cardType === 'split' && <Scissors size={16} color="#7c3aed" />}
            {cardType === 'return' && <RotateCcw size={16} color="#dc2626" />}
            {cardType === 'conversion' && <FileSpreadsheet size={16} color="#059669" />}
            {cardType === 'exchange' && <RefreshCw size={16} color="#d97706" />}
            {cardType === 'merge' && <GitMerge size={16} color="#0284c7" />}

            <Text style={styles.cardTypeTitle}>
              {cardType === 'material' ? `Material Request #${item.transactionId || item._id}` :
                cardType === 'transfer' ? `Transfer #${item.barcode || item._id}` :
                  cardType === 'split' ? `Split Request #${item.barcode}` :
                    cardType === 'return' ? (item.isBulkGroup && item.barcodes && item.barcodes.length > 1 ? `Bulk Return Request (${item.barcodes.length} Items)` : `Return Voucher #${item.barcode || item._id}`) :
                      cardType === 'conversion' ? `Conversion #${item.barcode}` :
                        cardType === 'exchange' ? `Exchange #${item.oldBarcode}` :
                          `Merge #${item.transactionId || item.selectedParentBarcode || 'LOT'}`}
            </Text>
          </View>

          <StatusBadge status={item.status} />
        </View>

        <View style={styles.divider} />

        <View style={styles.cardBody}>
          {(item.createdAt || item.requestedAt || item.updatedAt) ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 4 }}>
              <Clock size={12} color="#64748b" />
              <Text style={{ fontSize: 11.5, fontWeight: '600', color: '#475569' }}>
                {formatDateTime(item.createdAt || item.requestedAt || item.updatedAt)}
              </Text>
            </View>
          ) : null}

          {cardType === 'return' && item.isBulkGroup && item.barcodes && item.barcodes.length > 1 ? (
            <View style={{ marginBottom: 4 }}>
              <Text style={styles.bodyTextMain}>
                {item.barcodes.length} Return Items in Batch:
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4, marginBottom: 4 }}>
                {item.barcodes.map((bc, bIdx) => (
                  <View key={bIdx} style={{ backgroundColor: '#fee2e2', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, borderWidth: 1, borderColor: '#fca5a5' }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#b91c1c' }}>{bc}</Text>
                  </View>
                ))}
              </View>
            </View>
          ) : (
            <Text style={styles.bodyTextMain}>
              {item.materialName || (item.materials && item.materials[0]?.name) || item.requestedMaterialName || 'Material Items'}
            </Text>
          )}

          {item.purpose ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginVertical: 3 }}>
              <View style={{ backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: '#1d4ed8' }}>
                  Purpose: {item.purpose}
                </Text>
              </View>
              {((item.jobCardPhotos && item.jobCardPhotos.length > 0) || item.jobCardPhoto) ? (
                <View style={{ backgroundColor: '#f0fdf4', borderColor: '#bbf7d0', borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: '#16a34a' }}>
                    📎 Job Card {item.jobCardPhotos?.length > 1 ? `(${item.jobCardPhotos.length})` : ''}
                  </Text>
                </View>
              ) : null}
              {((item.previousJobCardPhotos && item.previousJobCardPhotos.length > 0) || item.previousJobCardPhoto || (item.warrantyFormPhotos && item.warrantyFormPhotos.length > 0) || item.warrantyFormPhoto) ? (
                <View style={{ backgroundColor: '#f0fdf4', borderColor: '#bbf7d0', borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: '#16a34a' }}>📎 Job Card + Warranty</Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <Text style={styles.bodyTextSub}>
            Initiated By: {getReturnUserDisplay(item.requester || item.fromUser)}
          </Text>

          {assignedHandlerName ? (
            <Text style={[styles.bodyTextSub, { color: '#2563eb' }]}>
              Logistics Handler: {assignedHandlerName}
            </Text>
          ) : null}

          {item.tallyVoucherNumber && cardType !== 'merge' && cardType !== 'return' ? (
            <Text style={[styles.bodyTextSub, { color: '#4338ca', fontWeight: '700' }]}>
              Tally Voucher: {item.tallyVoucherNumber}
            </Text>
          ) : null}

          {item.status === 'rejected' && item.rejectionReason ? (
            <View style={{ backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, marginTop: 4 }}>
              <Text style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: '600' }} numberOfLines={2}>
                Rejected: {item.rejectionReason}
              </Text>
            </View>
          ) : null}

          {item.reason || item.remarks || item.warrantyReason ? (
            <Text style={styles.remarksText} numberOfLines={2}>
              "{item.reason || item.remarks || item.warrantyReason}"
            </Text>
          ) : null}

          {/* Handler Rejection Alert for Store User */}
          {(() => {
            const hasDeclined = item.handlerRejected === true ||
              item.handlerStatus === 'declined' ||
              item.handlerStatus === 'rejected' ||
              (item.timeline && item.timeline.some(t => (t.action || '').toLowerCase().includes('handler declined')));
            if (hasDeclined && isAssignedStoreUser(currentUser, item)) {
              const declineEntry = item.timeline?.slice().reverse().find(t => (t.action || '').toLowerCase().includes('handler declined'));
              return (
                <View style={{ backgroundColor: '#fffbeb', borderWidth: 1, borderColor: '#fde68a', borderRadius: 8, padding: 8, marginTop: 6, marginBottom: 4 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#b45309' }}>
                    ⚠️ Handler Declined Dispatch: Request Returned to Store
                  </Text>
                  {declineEntry?.description ? (
                    <Text style={{ fontSize: 10, color: '#92400e', marginTop: 2 }}>
                      {declineEntry.description}
                    </Text>
                  ) : null}
                  <Text style={{ fontSize: 10, color: '#b45309', fontWeight: '600', marginTop: 3 }}>
                    Please select: 1. Direct to Requester or 2. Assign New Handler.
                  </Text>
                </View>
              );
            }
            return null;
          })()}

          {/* Split Two-Phase Notice Banner on Card */}
          {cardType === 'split' && renderPhaseStepperStrip({
            isPhase1Done: item.status === 'store_accepted',
            voucherNumber: item.tallyVoucherNumber || 'Generated',
            hint: item.status === 'store_accepted'
              ? 'Barcode label printed. Tap Phase 2 to scan and activate child lot.'
              : 'Approve Phase 1 to post Tally Stock Journal and unlock barcode scanning.',
          })}

          {/* Exchange Two-Phase Notice Banner on Card */}
          {cardType === 'exchange' && ['pending', 'store_accepted'].includes(item.status) && renderPhaseStepperStrip({
            isPhase1Done: item.status === 'store_accepted',
            voucherNumber: item.tallyVoucherNumber || 'Generated',
            hint: item.status === 'store_accepted'
              ? 'Tally voucher ready. Tap Phase 2 to scan the replacement barcode.'
              : 'Accept Phase 1 to post Tally voucher and unlock barcode assignment.',
          })}

          {/* Merge Two-Phase Notice Banner on Card */}
          {cardType === 'merge' && item.parentBarcodeMode === 'new' && ['pending', 'store_accepted'].includes(item.status) && renderPhaseStepperStrip({
            isPhase1Done: item.status === 'store_accepted',
            voucherNumber: item.tallyVoucherNumber || 'Stock Journal Registered',
            hint: item.status === 'store_accepted'
              ? 'Stock Journal registered. Tap Phase 2 to assign the master barcode.'
              : 'Accept Phase 1 to post Tally voucher and unlock master barcode assignment.',
          })}

          <Text style={styles.statusLineText}>
            {getCardStatusLine(item)}
          </Text>
        </View>

        {(() => {
          const actionsEl = renderActionButtons(item);
          if (!actionsEl) return null;
          return <View style={styles.actionBtnRow}>{actionsEl}</View>;
        })()}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <MaterialHeader
        title="Pending Approvals & Store Hub"
        subtitle="Operational workflow queue & dispatch"
        navigation={navigation}
      />

      {/* Search & Filter Header */}
      <View style={styles.topFilterContainer}>
        <View style={styles.searchRow}>
          <Search size={16} color="#94a3b8" />
          <TextInput
            style={styles.searchInput}
            placeholder="Search by ID, barcode, material, or staff..."
            placeholderTextColor="#94a3b8"
            value={search}
            onChangeText={setSearch}
          />
          {search ? (
            <TouchableOpacity onPress={() => setSearch('')}>
              <X size={16} color="#94a3b8" />
            </TouchableOpacity>
          ) : null}
        </View>

        {/* Pending vs History Tabs with Live Counts */}
        <View style={styles.tabRow}>
          <TouchableOpacity
            style={[styles.tabBtn, statusTab === 'pending' && styles.tabBtnActive]}
            onPress={() => {
              setStatusTab('pending');
              if (requestType === 'handler') setRequestType('all');
            }}
          >
            <View style={styles.tabBtnInner}>
              <Text style={[styles.tabBtnText, statusTab === 'pending' && styles.tabBtnTextActive]}>
                Pending Actions
              </Text>
              <View style={[styles.tabCountBadge, statusTab === 'pending' && styles.tabCountBadgeActive]}>
                <Text style={[styles.tabCountText, statusTab === 'pending' && styles.tabCountTextActive]}>
                  {allPendingItems.length}
                </Text>
              </View>
            </View>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabBtn, statusTab === 'history' && styles.tabBtnActive]}
            onPress={() => {
              setStatusTab('history');
              if (!historyLoaded && !historyLoading) {
                fetchHistoryPage(1);
              }
            }}
          >
            <View style={styles.tabBtnInner}>
              <Text style={[styles.tabBtnText, statusTab === 'history' && styles.tabBtnTextActive]}>
                History
              </Text>
              {historyLoaded ? (
                <View style={[styles.tabCountBadge, statusTab === 'history' && styles.tabCountBadgeActive]}>
                  <Text style={[styles.tabCountText, statusTab === 'history' && styles.tabCountTextActive]}>
                    {allHistoryItems.length}{historyServerHasMore ? '+' : ''}
                  </Text>
                </View>
              ) : null}
            </View>
          </TouchableOpacity>
        </View>

        {/* Category Pills with Live Counts */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll}>
          {[
            { id: 'all', label: 'All' },
            ...(statusTab === 'history' ? [{ id: 'handler', label: 'Handler' }] : []),
            { id: 'material', label: 'Requests' },
            { id: 'transfer', label: 'Transfers' },
            { id: 'split', label: 'Splits' },
            { id: 'return', label: 'Returns' },
            { id: 'exchange', label: 'Exchanges' },
            { id: 'merge', label: 'Merges' },
            { id: 'conversion', label: 'DC / Close' },
          ].filter((type) => {
            const uRole = String(currentUser?.role || currentUser?.user?.role || '').toLowerCase();
            const uAdmin = String(currentUser?.adminType || currentUser?.departmentAdminType || currentUser?.user?.adminType || currentUser?.user?.departmentAdminType || '').toLowerCase();
            const uIsSuper = isTrueSuperOrCompanyAdmin(currentUser);
            const uIsStore = isAssignedStoreUser(currentUser);
            const uIsPureMgt = (uRole === 'management' || uRole === 'admin' || uAdmin === 'management' || isManagementUser(currentUser)) && !uIsStore && !uIsSuper;
            if (uIsPureMgt && ['split', 'exchange', 'merge'].includes(type.id)) {
              return false;
            }
            return true;
          }).map((type) => {
            const count = categoryCounts[type.id] || 0;
            const isActive = requestType === type.id;
            return (
              <TouchableOpacity
                key={type.id}
                style={[styles.typeChip, isActive && styles.typeChipActive]}
                onPress={() => setRequestType(type.id)}
              >
                <Text style={[styles.typeChipText, isActive && styles.typeChipTextActive]}>
                  {type.label}
                </Text>
                <View style={[styles.chipCountPill, isActive && styles.chipCountPillActive]}>
                  <Text style={[styles.chipCountText, isActive && styles.chipCountTextActive]}>
                    {count}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Main List */}
      {errorMsg ? (
        <View style={styles.centerContainer}>
          <XCircle size={48} color="#ef4444" style={{ marginBottom: 16 }} />
          <Text style={{ fontSize: 16, color: '#ef4444', marginBottom: 20, textAlign: 'center', paddingHorizontal: 20 }}>
            {errorMsg}
          </Text>
          <TouchableOpacity
            style={{ backgroundColor: '#3b82f6', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 8, flexDirection: 'row', alignItems: 'center' }}
            onPress={() => fetchApprovals()}
          >
            <RefreshCw size={18} color="#ffffff" style={{ marginRight: 8 }} />
            <Text style={{ color: '#ffffff', fontWeight: 'bold', fontSize: 16 }}>Refresh</Text>
          </TouchableOpacity>
        </View>
      ) : (isHistoryTab ? (historyLoading && !historyLoaded) : loading) ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color="#2563eb" />
        </View>
      ) : (
        <FlatList
          data={listData}
          keyExtractor={(item, index) => item._id || item.id || `item-${index}`}
          renderItem={renderCardItem}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                if (isHistoryTab) {
                  fetchHistoryPage(safeHistoryPage);
                } else {
                  fetchApprovals();
                }
              }}
              colors={['#2563eb']}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Clock size={40} color="#94a3b8" />
              <Text style={styles.emptyText}>No requests found matching criteria.</Text>
            </View>
          }
          ListFooterComponent={
            isHistoryTab && (historyTotalLoaded > 0 || historyServerHasMore) ? (
              <View style={styles.historyPaginationBar}>
                <Text style={styles.historyPaginationInfo}>
                  Page {safeHistoryPage} of {historyTotalPages} • Showing{' '}
                  {historyTotalLoaded === 0 ? 0 : (safeHistoryPage - 1) * HISTORY_PAGE_SIZE + 1}–
                  {Math.min(safeHistoryPage * HISTORY_PAGE_SIZE, historyTotalLoaded)} of{' '}
                  {historyTotalLoaded}{historyServerHasMore ? '+' : ''}
                </Text>
                <View style={styles.historyPaginationBtns}>
                  <TouchableOpacity
                    style={[styles.historyPageBtn, (safeHistoryPage <= 1 || historyLoading) && styles.historyPageBtnDisabled]}
                    disabled={safeHistoryPage <= 1 || historyLoading}
                    onPress={() => handleHistoryPageChange(safeHistoryPage - 1)}
                  >
                    <Text style={[styles.historyPageBtnText, (safeHistoryPage <= 1 || historyLoading) && styles.historyPageBtnTextDisabled]}>
                      Prev
                    </Text>
                  </TouchableOpacity>
                  <View style={styles.historyPageNumPill}>
                    {historyLoading ? (
                      <ActivityIndicator size="small" color="#ffffff" />
                    ) : (
                      <Text style={styles.historyPageNumText}>{safeHistoryPage}</Text>
                    )}
                  </View>
                  <TouchableOpacity
                    style={[styles.historyPageBtn, (safeHistoryPage >= historyTotalPages || historyLoading) && styles.historyPageBtnDisabled]}
                    disabled={safeHistoryPage >= historyTotalPages || historyLoading}
                    onPress={() => handleHistoryPageChange(safeHistoryPage + 1)}
                  >
                    <Text style={[styles.historyPageBtnText, (safeHistoryPage >= historyTotalPages || historyLoading) && styles.historyPageBtnTextDisabled]}>
                      Next
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null
          }
        />
      )}

      {/* Action Approval / Rejection Modal */}
      <Modal visible={modalVisible} transparent animationType="fade" onRequestClose={() => setModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { flex: 1, marginRight: 10 }]} numberOfLines={2}>{modalTitle}</Text>
              <TouchableOpacity
                onPress={() => setModalVisible(false)}
                style={styles.modalCloseIconBtn}
              >
                <X size={18} color="#475569" />
              </TouchableOpacity>
            </View>

            {/* Visual 2-Phase Stepper Header for 2-Phase Store Workflows */}
            {((['split', 'exchange'].includes(modalItem?._cardType) || (modalItem?._cardType === 'merge' && modalItem?.parentBarcodeMode === 'new')) && modalActionType === 'approve') && (
              <View style={styles.modalPhaseStepper}>
                <View style={styles.phaseStepItem}>
                  <View style={[styles.phaseStepCircle, splitPhase === 2 ? styles.phaseStepCircleDone : styles.phaseStepCircleActiveGreen]}>
                    {splitPhase === 2 ? <Check size={11} color="#ffffff" /> : <Text style={styles.phaseStepNum}>1</Text>}
                  </View>
                  <Text style={[styles.phaseStepLabel, splitPhase === 2 ? styles.phaseStepLabelDone : styles.phaseStepLabelActiveGreen]}>
                    Phase 1 · Tally
                  </Text>
                </View>
                <View style={[styles.phaseStepConnector, splitPhase === 2 && styles.phaseStepConnectorDone]} />
                <View style={styles.phaseStepItem}>
                  <View style={[styles.phaseStepCircle, splitPhase === 2 ? styles.phaseStepCircleActiveViolet : styles.phaseStepCircleLocked]}>
                    <Text style={[styles.phaseStepNum, splitPhase !== 2 && styles.phaseStepNumLocked]}>2</Text>
                  </View>
                  <Text style={[styles.phaseStepLabel, splitPhase === 2 ? styles.phaseStepLabelActiveViolet : styles.phaseStepLabelLocked]}>
                    Phase 2 · Barcode
                  </Text>
                </View>
              </View>
            )}

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">

            {/* Split Approval 2-Phase Workflow */}
            {modalItem?._cardType === 'split' && modalActionType === 'approve' && (
              <View style={{ gap: 12 }}>
                {splitPhase === 1 ? (
                  /* Phase 1: Confirmation Box */
                  <View style={{ gap: 10 }}>
                    <View style={{ backgroundColor: '#f0fdf4', borderWidth: 1.5, borderColor: '#86efac', borderRadius: 10, padding: 12, gap: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <CheckCircle2 size={16} color="#16a34a" />
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#166534', letterSpacing: 0.5 }}>
                          PHASE 1: ACCEPT SPLIT & GENERATE TALLY STOCK JOURNAL
                        </Text>
                      </View>
                      {modalItem.status === 'store_accepted' ? (
                        <View style={{ backgroundColor: '#ecfdf5', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#a7f3d0', gap: 6 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#065f46' }}>
                            ✓ Split Request Already Accepted by Store
                          </Text>
                          <Text style={{ fontSize: 11, color: '#047857' }}>
                            Tally Autofill Stock Journal: <Text style={{ fontWeight: '800', fontFamily: 'monospace' }}>{modalItem.tallyVoucherNumber || splitTallyVoucherNumber || 'Posted'}</Text>
                          </Text>
                          <TouchableOpacity
                            style={{ backgroundColor: '#7c3aed', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 6, alignItems: 'center', marginTop: 4 }}
                            onPress={() => {
                              setSplitPhase(2);
                              setModalTitle('Phase 2: Barcode Assignment');
                            }}
                          >
                            <Text style={{ color: '#ffffff', fontSize: 12, fontWeight: '800' }}>Proceed to Phase 2 (Scan Barcode) ➔</Text>
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <>
                          <Text style={{ fontSize: 12, color: '#334155', lineHeight: 17 }}>
                            Accepting this split request will automatically post an <Text style={{ fontWeight: '700', color: '#166534' }}>Autofill Stock Journal</Text> voucher in Tally Prime:
                          </Text>
                          <View style={{ backgroundColor: '#ffffff', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#dcfce7', gap: 4 }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                              <Text style={{ fontSize: 11, color: '#64748b' }}>Outward (Consumption):</Text>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#0f172a' }}>
                                Deduct {modalItem.newQuantity || 1} {modalItem.unit || 'Nos'} from parent {modalItem.barcode}
                              </Text>
                            </View>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                              <Text style={{ fontSize: 11, color: '#64748b' }}>Inward (Production):</Text>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#4f46e5' }}>
                                Allocated to {typeof modalItem.requester === 'object' ? (modalItem.requester.fullName || modalItem.requester.name) : 'Requester'} Godown
                              </Text>
                            </View>
                          </View>
                          <Text style={{ fontSize: 11, color: '#16a34a', fontWeight: '600' }}>
                            ✦ Once accepted, Phase 2 will open immediately to scan the printed barcode sticker.
                          </Text>
                        </>
                      )}
                    </View>

                    {/* Phase 1 Remarks */}
                    <View style={{ gap: 4 }}>
                      <Text style={styles.fieldLabel}>STORE ACCEPTANCE REMARK (OPTIONAL)</Text>
                      <TextInput
                        style={styles.modalTextArea}
                        multiline
                        numberOfLines={2}
                        placeholder="Optional notes for Phase 1 acceptance..."
                        placeholderTextColor="#94a3b8"
                        value={actionRemarks}
                        onChangeText={setActionRemarks}
                      />
                    </View>
                  </View>
                ) : (
                  /* Phase 2: Barcode Assignment & Activation */
                  <View style={{ gap: 12 }}>
                    <View style={{ backgroundColor: '#f5f3ff', borderWidth: 1.5, borderColor: '#c4b5fd', borderRadius: 10, padding: 12, gap: 4 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#6d28d9', letterSpacing: 0.5 }}>
                          PHASE 2: BARCODE ASSIGNMENT
                        </Text>
                        <View style={{ backgroundColor: '#7c3aed', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}>
                          <Text style={{ color: '#ffffff', fontSize: 10, fontWeight: '800' }}>SCAN REQUIRED</Text>
                        </View>
                      </View>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#4c1d95', marginTop: 2 }}>
                        Phase 2: Barcode Scan Required • Tally Voucher: <Text style={{ fontFamily: 'monospace', fontWeight: '800' }}>{splitTallyVoucherNumber || modalItem.tallyVoucherNumber || 'Posted'}</Text>
                      </Text>
                      <Text style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                        Parent Barcode: <Text style={{ fontWeight: '700', color: '#0f172a' }}>{modalItem.barcode}</Text> • Split Qty: <Text style={{ fontWeight: '700', color: '#0f172a' }}>{modalItem.newQuantity || 1} {modalItem.unit || 'Nos'}</Text>
                      </Text>
                    </View>

                    {/* Multi-Child Barcode Scan & Entry Cards */}
                    {(() => {
                      const childList = getSplitChildItems(modalItem);
                      return (
                        <View style={{ gap: 10 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>
                            ASSIGN BARCODES ({childList.length} Child {childList.length > 1 ? 'Items' : 'Item'}) *
                          </Text>
                          {childList.map((child, idx) => {
                            const currentVal = childScannedBarcodes[idx] !== undefined
                              ? childScannedBarcodes[idx]
                              : (idx === 0 ? actionNewBarcode : '');
                            return (
                              <View
                                key={idx}
                                style={{
                                  backgroundColor: '#ffffff',
                                  borderWidth: 1.5,
                                  borderColor: currentVal ? '#a78bfa' : '#e2e8f0',
                                  borderRadius: 10,
                                  padding: 10,
                                  gap: 6,
                                }}
                              >
                                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <View style={{ flex: 1, marginRight: 8 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#1e1b4b' }} numberOfLines={1}>
                                      #{idx + 1}. {child.materialName}
                                    </Text>
                                    <Text style={{ fontSize: 11, color: '#64748b' }}>
                                      Qty: {child.quantity || 1} {child.unit || modalItem.unit || 'Nos'}
                                    </Text>
                                  </View>
                                  <TouchableOpacity
                                    style={{
                                      flexDirection: 'row',
                                      alignItems: 'center',
                                      gap: 4,
                                      backgroundColor: '#7c3aed',
                                      paddingHorizontal: 10,
                                      paddingVertical: 5,
                                      borderRadius: 6,
                                    }}
                                    onPress={() => {
                                      setActiveScanningChildIndex(idx);
                                      setScannerVisible(true);
                                    }}
                                  >
                                    <QrCode size={13} color="#ffffff" />
                                    <Text style={{ color: '#ffffff', fontSize: 11, fontWeight: '800' }}>Camera Scan</Text>
                                  </TouchableOpacity>
                                </View>

                                <View style={{ position: 'relative' }}>
                                  <TextInput
                                    style={[
                                      styles.modalInput,
                                      {
                                        fontSize: 14,
                                        fontWeight: '800',
                                        fontFamily: 'monospace',
                                        color: '#1e1b4b',
                                        paddingRight: 36,
                                        backgroundColor: '#f8fafc',
                                      },
                                    ]}
                                    placeholder={`Barcode for ${child.materialName}`}
                                    placeholderTextColor="#94a3b8"
                                    value={currentVal}
                                    onChangeText={(t) => {
                                      const upper = t.toUpperCase();
                                      setChildScannedBarcodes((prev) => ({
                                        ...prev,
                                        [idx]: upper,
                                      }));
                                      if (idx === 0) {
                                        setActionNewBarcode(upper);
                                      }
                                    }}
                                    autoCapitalize="characters"
                                  />
                                  {Boolean(currentVal) && (
                                    <TouchableOpacity
                                      style={{ position: 'absolute', right: 10, top: 10, padding: 4 }}
                                      onPress={() => {
                                        setChildScannedBarcodes((prev) => ({
                                          ...prev,
                                          [idx]: '',
                                        }));
                                        if (idx === 0) {
                                          setActionNewBarcode('');
                                        }
                                      }}
                                    >
                                      <X size={16} color="#94a3b8" />
                                    </TouchableOpacity>
                                  )}
                                </View>
                              </View>
                            );
                          })}
                          <Text style={{ fontSize: 11, color: '#64748b' }}>
                            Store Admin can scan each child barcode sticker with camera or hardware scanner, or type manually.
                          </Text>
                        </View>
                      );
                    })()}

                    {/* Phase 2 Remarks */}
                    <View style={{ gap: 4 }}>
                      <Text style={styles.fieldLabel}>STORE REMARKS (OPTIONAL)</Text>
                      <TextInput
                        style={styles.modalTextArea}
                        multiline
                        numberOfLines={2}
                        placeholder="Enter any optional remarks..."
                        placeholderTextColor="#94a3b8"
                        value={actionRemarks}
                        onChangeText={setActionRemarks}
                      />
                    </View>
                  </View>
                )}
              </View>
            )}

            {/* Exchange Approval 2-Phase Workflow */}
            {modalItem?._cardType === 'exchange' && modalActionType === 'approve' && (
              <View style={{ gap: 12 }}>
                {splitPhase === 1 ? (
                  /* Phase 1: Confirmation Box */
                  <View style={{ gap: 10 }}>
                    <View style={{ backgroundColor: '#f0fdf4', borderWidth: 1.5, borderColor: '#86efac', borderRadius: 10, padding: 12, gap: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <CheckCircle2 size={16} color="#16a34a" />
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#166534', letterSpacing: 0.5 }}>
                          PHASE 1: ACCEPT EXCHANGE & GENERATE TALLY VOUCHER
                        </Text>
                      </View>
                      {modalItem.status === 'store_accepted' ? (
                        <View style={{ backgroundColor: '#ecfdf5', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#a7f3d0', gap: 6 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#065f46' }}>
                            ✓ Exchange Request Already Accepted by Store
                          </Text>
                          <Text style={{ fontSize: 11, color: '#047857' }}>
                            Tally Voucher: <Text style={{ fontWeight: '800', fontFamily: 'monospace' }}>{modalItem.tallyVoucherNumber || splitTallyVoucherNumber || 'Posted'}</Text>
                          </Text>
                          <TouchableOpacity
                            style={{ backgroundColor: '#7c3aed', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 6, alignItems: 'center', marginTop: 4 }}
                            onPress={() => {
                              setSplitPhase(2);
                              setModalTitle('Phase 2: Exchange Barcode Assignment');
                            }}
                          >
                            <Text style={{ color: '#ffffff', fontSize: 12, fontWeight: '800' }}>Proceed to Phase 2 (Scan Barcode) ➔</Text>
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <>
                          <Text style={{ fontSize: 12, color: '#334155', lineHeight: 17 }}>
                            Accepting this exchange request will post an <Text style={{ fontWeight: '700', color: '#166534' }}>Outward/Inward Voucher</Text> in Tally Prime:
                          </Text>
                          <View style={{ backgroundColor: '#ffffff', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#dcfce7', gap: 4 }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                              <Text style={{ fontSize: 11, color: '#64748b' }}>Outward (Defective):</Text>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#dc2626' }}>
                                Barcode {modalItem.oldBarcode || modalItem.barcode || 'N/A'} (1 Nos)
                              </Text>
                            </View>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                              <Text style={{ fontSize: 11, color: '#64748b' }}>Inward (Replacement):</Text>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#16a34a' }}>
                                For {typeof modalItem.requester === 'object' ? (modalItem.requester.fullName || modalItem.requester.name) : 'Requester'}
                              </Text>
                            </View>
                            {Boolean(modalItem.warrantyReason || modalItem.reason) && (
                              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                                <Text style={{ fontSize: 11, color: '#64748b' }}>Reason:</Text>
                                <Text style={{ fontSize: 11, fontWeight: '600', color: '#475569' }} numberOfLines={1}>
                                  {modalItem.warrantyReason || modalItem.reason}
                                </Text>
                              </View>
                            )}
                          </View>
                          <Text style={{ fontSize: 11, color: '#16a34a', fontWeight: '600' }}>
                            ✦ Once accepted, Phase 2 will open immediately to assign the replacement barcode sticker.
                          </Text>
                        </>
                      )}
                    </View>

                    {/* Phase 1 Remarks */}
                    <View style={{ gap: 4 }}>
                      <Text style={styles.fieldLabel}>STORE ACCEPTANCE REMARK (OPTIONAL)</Text>
                      <TextInput
                        style={styles.modalTextArea}
                        multiline
                        numberOfLines={2}
                        placeholder="Optional notes for Phase 1 acceptance..."
                        placeholderTextColor="#94a3b8"
                        value={actionRemarks}
                        onChangeText={setActionRemarks}
                      />
                    </View>
                  </View>
                ) : (
                  /* Phase 2: Barcode Assignment */
                  <View style={{ gap: 12 }}>
                    <View style={{ backgroundColor: '#f5f3ff', borderWidth: 1.5, borderColor: '#c4b5fd', borderRadius: 10, padding: 12, gap: 6 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: '#6d28d9', letterSpacing: 0.5 }}>
                          PHASE 2: SCAN REPLACEMENT BARCODE
                        </Text>
                        <View style={{ backgroundColor: '#7c3aed', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}>
                          <Text style={{ color: '#ffffff', fontSize: 10, fontWeight: '800' }}>SCAN REQUIRED</Text>
                        </View>
                      </View>
                      <Text style={{ fontSize: 11, color: '#5b21b6' }}>
                        Tally Voucher: <Text style={{ fontFamily: 'monospace', fontWeight: '800' }}>{modalItem.tallyVoucherNumber || splitTallyVoucherNumber || 'Posted'}</Text>
                      </Text>
                    </View>

                    {modalItem?.newBarcodeMode === 'existing' && modalItem?.newBarcode && String(modalItem.newBarcode).trim() !== String(modalItem.oldBarcode || '').trim() ? (
                      <View style={{ backgroundColor: '#f0fdf4', borderWidth: 1, borderColor: '#bbf7d0', borderRadius: 8, padding: 12, gap: 4 }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#166534', letterSpacing: 0.5 }}>REPLACEMENT BARCODE (SCANNED BY REQUESTER)</Text>
                        <Text style={{ fontSize: 18, fontWeight: '800', color: '#15803d' }}>{modalItem.newBarcode}</Text>
                        <Text style={{ fontSize: 11, color: '#16a34a', marginTop: 2 }}>
                          This scanned barcode will be used for the transaction & Tally voucher.
                        </Text>
                      </View>
                    ) : (
                      <View style={{ gap: 8 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Text style={styles.fieldLabel}>REPLACEMENT BARCODE SERIAL ID *</Text>
                          <TouchableOpacity
                            onPress={() => setScannerVisible(true)}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: '#2563eb', borderRadius: 6 }}
                            activeOpacity={0.8}
                          >
                            <QrCode size={14} color="#ffffff" />
                            <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 11 }}>Camera Scan</Text>
                          </TouchableOpacity>
                        </View>
                        <TextInput
                          style={styles.modalInput}
                          placeholder="Scan or enter numeric replacement barcode..."
                          placeholderTextColor="#94a3b8"
                          keyboardType="numeric"
                          value={actionNewBarcode}
                          onChangeText={setActionNewBarcode}
                        />
                        <Text style={{ fontSize: 11, color: '#64748b' }}>
                          Store Admin can scan the replacement barcode sticker with camera/hardware scanner, or type manually.
                        </Text>
                      </View>
                    )}

                    {/* Phase 2 Remarks */}
                    <View style={{ gap: 4 }}>
                      <Text style={styles.fieldLabel}>STORE REMARKS (OPTIONAL)</Text>
                      <TextInput
                        style={styles.modalTextArea}
                        multiline
                        numberOfLines={2}
                        placeholder="Enter any optional remarks..."
                        placeholderTextColor="#94a3b8"
                        value={actionRemarks}
                        onChangeText={setActionRemarks}
                      />
                    </View>
                  </View>
                )}
              </View>
            )}

            {/* Merge Approval 2-Phase Workflow (New Mode) or Single Phase (Existing Mode) */}
            {modalItem?._cardType === 'merge' && modalActionType === 'approve' && (
              modalItem?.parentBarcodeMode === 'new' ? (
                <View style={{ gap: 12 }}>
                  {splitPhase === 1 ? (
                    /* Phase 1: Confirmation Box */
                    <View style={{ gap: 10 }}>
                      <View style={{ backgroundColor: '#f0fdf4', borderWidth: 1.5, borderColor: '#86efac', borderRadius: 10, padding: 12, gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <CheckCircle2 size={16} color="#16a34a" />
                          <Text style={{ fontSize: 12, fontWeight: '800', color: '#166534', letterSpacing: 0.5 }}>
                            PHASE 1: ACCEPT MERGE & GENERATE TALLY VOUCHER
                          </Text>
                        </View>
                        {modalItem.status === 'store_accepted' ? (
                          <View style={{ backgroundColor: '#ecfdf5', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#a7f3d0', gap: 6 }}>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#065f46' }}>
                              ✓ Merge Request Already Accepted by Store
                            </Text>
                            <Text style={{ fontSize: 11, color: '#047857' }}>
                              Autofill Stock Journal registered in Tally Prime.
                            </Text>
                            <TouchableOpacity
                              style={{ backgroundColor: '#7c3aed', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 6, alignItems: 'center', marginTop: 4 }}
                              onPress={() => {
                                setSplitPhase(2);
                                setModalTitle('Phase 2: Merge Barcode Assignment');
                              }}
                            >
                              <Text style={{ color: '#ffffff', fontSize: 12, fontWeight: '800' }}>Proceed to Phase 2 (Assign Master Barcode) ➔</Text>
                            </TouchableOpacity>
                          </View>
                        ) : (
                          <>
                            <Text style={{ fontSize: 12, color: '#334155', lineHeight: 17 }}>
                              Accepting this merge request will post an <Text style={{ fontWeight: '700', color: '#166534' }}>Autofill Stock Journal</Text> in Tally Prime:
                            </Text>
                            <View style={{ backgroundColor: '#ffffff', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#dcfce7', gap: 4 }}>
                              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                                <Text style={{ fontSize: 11, color: '#64748b' }}>Child Barcodes to Merge:</Text>
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#0f172a' }}>
                                  {(modalItem.mergeBarcodes || []).join(', ') || 'Selected Items'}
                                </Text>
                              </View>
                              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                                <Text style={{ fontSize: 11, color: '#64748b' }}>Merged Material Name:</Text>
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#4f46e5' }}>
                                  {modalItem.requestedMaterialName || 'Merged Material'}
                                </Text>
                              </View>
                            </View>
                            <Text style={{ fontSize: 11, color: '#16a34a', fontWeight: '600' }}>
                              ✦ Once accepted, Phase 2 will open immediately to scan or enter the master barcode sticker.
                            </Text>
                          </>
                        )}
                      </View>

                      {/* Phase 1 Remarks */}
                      <View style={{ gap: 4 }}>
                        <Text style={styles.fieldLabel}>STORE ACCEPTANCE REMARK (OPTIONAL)</Text>
                        <TextInput
                          style={styles.modalTextArea}
                          multiline
                          numberOfLines={2}
                          placeholder="Optional notes for Phase 1 acceptance..."
                          placeholderTextColor="#94a3b8"
                          value={actionRemarks}
                          onChangeText={setActionRemarks}
                        />
                      </View>
                    </View>
                  ) : (
                    /* Phase 2: Master Barcode Assignment */
                    <View style={{ gap: 12 }}>
                      <View style={{ backgroundColor: '#f5f3ff', borderWidth: 1.5, borderColor: '#c4b5fd', borderRadius: 10, padding: 12, gap: 6 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#6d28d9', letterSpacing: 0.5 }}>
                            PHASE 2: MASTER BARCODE ASSIGNMENT
                          </Text>
                          <View style={{ backgroundColor: '#7c3aed', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 }}>
                            <Text style={{ color: '#ffffff', fontSize: 10, fontWeight: '800' }}>SCAN / ENTRY</Text>
                          </View>
                        </View>
                        <Text style={{ fontSize: 11, color: '#5b21b6' }}>
                          Stock Journal registered. Scan or enter master barcode sticker.
                        </Text>
                      </View>

                      <View style={{ gap: 6 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Text style={styles.fieldLabel}>MASTER BARCODE SERIAL ID *</Text>
                          <TouchableOpacity
                            onPress={() => setScannerVisible(true)}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#7c3aed', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}
                          >
                            <QrCode size={13} color="#ffffff" />
                            <Text style={{ color: '#ffffff', fontSize: 11, fontWeight: '800' }}>Scan</Text>
                          </TouchableOpacity>
                        </View>
                        <TextInput
                          style={styles.modalInput}
                          placeholder="e.g. 100454 (numeric only)"
                          placeholderTextColor="#94a3b8"
                          keyboardType="numeric"
                          value={actionNewBarcode}
                          onChangeText={setActionNewBarcode}
                        />
                      </View>

                      {/* Phase 2 Remarks */}
                      <View style={{ gap: 4 }}>
                        <Text style={styles.fieldLabel}>STORE REMARKS (OPTIONAL)</Text>
                        <TextInput
                          style={styles.modalTextArea}
                          multiline
                          numberOfLines={2}
                          placeholder="Enter any optional remarks..."
                          placeholderTextColor="#94a3b8"
                          value={actionRemarks}
                          onChangeText={setActionRemarks}
                        />
                      </View>
                    </View>
                  )}
                </View>
              ) : (
                /* Existing Parent Barcode Mode (Single Phase) */
                <View style={{ backgroundColor: '#f0fdf4', borderWidth: 1, borderColor: '#bbf7d0', borderRadius: 8, padding: 12, gap: 4 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#166534', letterSpacing: 0.5 }}>TARGET PARENT BARCODE</Text>
                  <Text style={{ fontSize: 18, fontWeight: '800', color: '#15803d' }}>{modalItem.selectedParentBarcode}</Text>
                  <Text style={{ fontSize: 11, color: '#16a34a', marginTop: 2 }}>
                    Items will be merged into this existing parent barcode.
                  </Text>
                </View>
              )
            )}

            {/* Store Direct Dispatch Info */}
            {modalActionType === 'store-direct-dispatch' && (
              <View style={{ backgroundColor: '#eff6ff', borderWidth: 1, borderColor: '#bfdbfe', borderRadius: 8, padding: 10, marginBottom: 6 }}>
                <Text style={{ fontSize: 12, color: '#1e40af', fontWeight: '600', lineHeight: 17 }}>
                  This will dispatch the material directly to the requester without a handler. The requester will be notified to inspect and receive the material.
                </Text>
              </View>
            )}

            {/* Handler Assignment Inputs (Transfer Job, Assign Return Handler, Store Assign Handler) */}
            {['assign-return-handler', 'handler-transfer', 'store-assign-handler'].includes(modalActionType) && (
              <View style={{ gap: 6 }}>
                <Text style={styles.fieldLabel}>Select Handler *</Text>
                <TouchableOpacity
                  style={styles.modalPickerBtn}
                  onPress={() => setHandlerPickerDropdownOpen(!handlerPickerDropdownOpen)}
                >
                  <Text style={{ fontSize: 13, color: '#0f172a', fontWeight: '600' }} numberOfLines={1}>
                    {actionSelectedHandlerId === 'OTHER'
                      ? (actionOtherHandlerName.trim() ? `Other: ${actionOtherHandlerName.trim()}` : 'Other (External Handler)')
                      : actionSelectedHandlerId
                      ? (() => {
                        const pool = ['assign-return-handler', 'handler-transfer', 'store-assign-handler'].includes(modalActionType) ? allCompanyUsers : usersList;
                        const h = (pool || []).find((u) => (u._id || u.id) === actionSelectedHandlerId);
                        return h ? (h.fullName || h.name) : 'Selected Handler';
                      })()
                      : 'Select Handler...'}
                  </Text>
                  <ChevronDown size={18} color="#64748b" />
                </TouchableOpacity>

                {handlerPickerDropdownOpen && (
                  <View style={styles.dropdownListContainer}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderBottomWidth: 1,
                        borderBottomColor: '#e2e8f0',
                        backgroundColor: '#f8fafc',
                      }}
                    >
                      <Search size={14} color="#64748b" />
                      <TextInput
                        style={{ flex: 1, fontSize: 13, color: '#0f172a', paddingVertical: 4 }}
                        value={handlerSearchQuery}
                        onChangeText={setHandlerSearchQuery}
                        placeholder="Search handler by name, ID or department..."
                        placeholderTextColor="#94a3b8"
                      />
                      {handlerSearchQuery.length > 0 && (
                        <TouchableOpacity onPress={() => setHandlerSearchQuery('')}>
                          <X size={14} color="#64748b" />
                        </TouchableOpacity>
                      )}
                    </View>
                    <ScrollView style={{ maxHeight: 170 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                      {(!handlerSearchQuery.trim() || 'other external non-employee'.includes(handlerSearchQuery.trim().toLowerCase())) && (
                        <TouchableOpacity
                          style={[styles.dropdownItem, actionSelectedHandlerId === 'OTHER' && styles.dropdownItemActive]}
                          onPress={() => {
                            setActionSelectedHandlerId('OTHER');
                            setHandlerPickerDropdownOpen(false);
                            setHandlerSearchQuery('');
                          }}
                        >
                          <Text style={[styles.dropdownItemText, actionSelectedHandlerId === 'OTHER' && styles.dropdownItemTextActive]}>
                            Other (External Handler)
                          </Text>
                          {actionSelectedHandlerId === 'OTHER' && <Check size={14} color="#2563eb" />}
                        </TouchableOpacity>
                      )}
                      {(() => {
                        const q = handlerSearchQuery.trim().toLowerCase();
                        const eligibleHandlers = filterEligibleHandlers(allCompanyUsers, {
                          currentUser,
                          requester: modalItem?.requester || modalItem?.fromUser || null,
                          currentHandler: modalItem?.handler || modalItem?.returnHandler || null,
                          storeTeamLead,
                        }).filter((h) => {
                          if (!q) return true;
                          return (
                            (h.fullName || h.name || '').toLowerCase().includes(q) ||
                            (h.employeeId || '').toLowerCase().includes(q) ||
                            (h.department?.name || h.designation || '').toLowerCase().includes(q)
                          );
                        });

                        if (eligibleHandlers.length === 0) {
                          return (
                            <View style={{ padding: 12 }}>
                              <Text style={{ fontSize: 12, color: '#94a3b8', fontStyle: 'italic' }}>
                                {q ? 'No matching handlers found' : 'No other company handlers available'}
                              </Text>
                            </View>
                          );
                        }

                        return eligibleHandlers.map((h) => {
                          const hid = h._id || h.id;
                          const isSelected = actionSelectedHandlerId === hid;
                          return (
                            <TouchableOpacity
                              key={hid}
                              style={[styles.dropdownItem, isSelected && styles.dropdownItemActive]}
                              onPress={() => {
                                setActionSelectedHandlerId(hid);
                                setActionOtherHandlerName('');
                                setHandlerPickerDropdownOpen(false);
                                setHandlerSearchQuery('');
                              }}
                            >
                              <Text style={[styles.dropdownItemText, isSelected && styles.dropdownItemTextActive]}>
                                {h.fullName || h.name}
                              </Text>
                              {isSelected && <Check size={14} color="#2563eb" />}
                            </TouchableOpacity>
                          );
                        });
                      })()}
                    </ScrollView>
                  </View>
                )}

                {actionSelectedHandlerId === 'OTHER' && (
                  <View style={{ marginTop: 6 }}>
                    <Text style={styles.fieldLabel}>External Handler Name *</Text>
                    <TextInput
                      style={{
                        borderWidth: 1,
                        borderColor: '#cbd5e1',
                        borderRadius: 10,
                        backgroundColor: '#f8fafc',
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        fontSize: 13,
                        color: '#0f172a',
                      }}
                      value={actionOtherHandlerName}
                      onChangeText={setActionOtherHandlerName}
                      placeholder={modalActionType === 'assign-return-handler' ? 'Enter name (goes directly to Store)...' : 'Enter name (goes directly to requester)...'}
                      placeholderTextColor="#94a3b8"
                    />
                  </View>
                )}
              </View>
            )}

            {/* Generic Remarks Field (Only for non-2-phase approvals or rejections) */}
            {!((['split', 'exchange'].includes(modalItem?._cardType) || (modalItem?._cardType === 'merge' && modalItem?.parentBarcodeMode === 'new')) && modalActionType === 'approve') && (
              <>
                <Text style={styles.fieldLabel}>
                  {modalActionType.includes('reject') ? 'REJECTION REASON *' : 'REMARKS / INSTRUCTIONS'}
                </Text>
                <TextInput
                  style={styles.modalTextArea}
                  multiline
                  numberOfLines={3}
                  placeholder={
                    modalActionType.includes('reject')
                      ? 'Please specify a rejection reason...'
                      : 'Enter approval notes or delivery instructions...'
                  }
                  placeholderTextColor="#94a3b8"
                  value={actionRemarks}
                  onChangeText={setActionRemarks}
                />
              </>
            )}

            </ScrollView>

            {(() => {
              const isConfirmDisabled =
                actionSubmitting ||
                (modalItem?._cardType === 'split' && modalActionType === 'approve' && splitPhase === 2 && (
                  (() => {
                    const childList = getSplitChildItems(modalItem);
                    if (!childList.length) return !actionNewBarcode.trim();
                    return childList.some((_, i) => !(childScannedBarcodes[i] || (i === 0 ? actionNewBarcode : ''))?.trim());
                  })()
                )) ||
                (modalItem?._cardType === 'exchange' && modalActionType === 'approve' && splitPhase === 2 && !actionNewBarcode.trim() && !modalItem?.newBarcode) ||
                (modalItem?._cardType === 'merge' && modalActionType === 'approve' && modalItem?.parentBarcodeMode === 'new' && splitPhase === 2 && !actionNewBarcode.trim());
              const isTwoPhaseConfirm = (['split', 'exchange'].includes(modalItem?._cardType) || (modalItem?._cardType === 'merge' && modalItem?.parentBarcodeMode === 'new')) && modalActionType === 'approve';
              return (
                <View style={styles.modalBtnRow}>
                  <TouchableOpacity
                    style={styles.cancelModalBtn}
                    activeOpacity={0.8}
                    onPress={() => setModalVisible(false)}
                  >
                    <Text style={styles.cancelModalBtnText}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.confirmModalBtn,
                      modalActionType.includes('reject')
                        ? { backgroundColor: '#dc2626' }
                        : (isTwoPhaseConfirm ? { backgroundColor: '#4f46e5' } : { backgroundColor: '#16a34a' }),
                      isConfirmDisabled && { opacity: 0.5 },
                    ]}
                    activeOpacity={0.82}
                    onPress={handleExecuteModalAction}
                    disabled={isConfirmDisabled}
                  >
                    {actionSubmitting ? (
                      <ActivityIndicator size="small" color="#ffffff" />
                    ) : (
                      <Text style={styles.confirmModalBtnText} numberOfLines={2}>
                        {modalActionType.includes('reject')
                          ? 'Confirm Rejection'
                          : modalItem?._cardType === 'split'
                            ? (splitPhase === 1 ? 'Accept & Post Tally Journal' : 'Complete Split & Activate')
                            : modalItem?._cardType === 'exchange'
                              ? (splitPhase === 1 ? 'Accept & Post Tally Voucher' : 'Complete Exchange & Assign')
                              : modalItem?._cardType === 'merge' && modalItem?.parentBarcodeMode === 'new'
                                ? (splitPhase === 1 ? 'Accept & Post Tally Voucher' : 'Complete Merge & Assign')
                                : 'Confirm Action'}
                      </Text>
                    )}
                  </TouchableOpacity>
                </View>
              );
            })()}
          </View>
        </View>
      </Modal>

      {/* Comprehensive Request Details Modal */}
      <Modal
        visible={returnDetailModalVisible}
        animationType="slide"
        transparent={false}
        onRequestClose={() => setReturnDetailModalVisible(false)}
      >
        <SafeAreaView style={{ flex: 1, backgroundColor: '#f8fafc' }}>
          <View style={styles.modalHeaderStyle}>
            <TouchableOpacity onPress={() => setReturnDetailModalVisible(false)} style={{ padding: 4 }}>
              <X size={22} color="#0f172a" />
            </TouchableOpacity>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={styles.modalTitle}>Request Details</Text>
              <Text style={styles.modalSubtitle} numberOfLines={1}>
                {selectedReturnItem?._cardType === 'material' ? `Material Request #${selectedReturnItem?.transactionId || selectedReturnItem?._id}` :
                  selectedReturnItem?._cardType === 'transfer' ? `Custody Transfer #${selectedReturnItem?.barcode || selectedReturnItem?._id}` :
                    selectedReturnItem?._cardType === 'split' ? `Split Lot Request #${selectedReturnItem?.barcode}` :
                      selectedReturnItem?._cardType === 'return' ? `Material Return #${selectedReturnItem?.barcode || selectedReturnItem?._id}` :
                        selectedReturnItem?._cardType === 'conversion' ? `Conversion #${selectedReturnItem?.barcode}` :
                          selectedReturnItem?._cardType === 'exchange' ? `Exchange #${selectedReturnItem?.oldBarcode}` :
                            `Merge Lot Request #${selectedReturnItem?.transactionId || selectedReturnItem?.selectedParentBarcode || 'LOT'}`}
              </Text>
            </View>
            {selectedReturnItem && <StatusBadge status={getReturnCardStatus(selectedReturnItem)} />}
          </View>

          <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
            {/* Rejection Alert Banner if request was rejected */}
            {Boolean(selectedReturnItem && String(selectedReturnItem.status || '').toLowerCase().includes('reject')) && (() => {
              const lastRejChain = Array.isArray(selectedReturnItem?.approvalChain)
                ? [...selectedReturnItem.approvalChain].reverse().find((a) => a.action === 'rejected')
                : null;
              const lastRejTimeline = Array.isArray(selectedReturnItem?.timeline)
                ? [...selectedReturnItem.timeline].reverse().find((t) => String(t.action || '').toLowerCase().includes('reject'))
                : null;
              const rejUserObj = selectedReturnItem?.rejectedBy || lastRejChain?.user || lastRejTimeline?.user;
              const rejByLabel = rejUserObj
                ? (typeof rejUserObj === 'object' ? (rejUserObj.fullName || rejUserObj.name) : rejUserObj)
                : '';
              const rejAtVal = selectedReturnItem?.rejectedAt || lastRejChain?.timestamp || lastRejTimeline?.timestamp;
              return (
                <View style={styles.rejectionBanner}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <AlertTriangle size={18} color="#dc2626" />
                    <Text style={styles.rejectionBannerTitle}>REQUEST REJECTED</Text>
                  </View>
                  <Text style={styles.rejectionBannerText}>
                    Reason: {selectedReturnItem?.rejectionReason || lastRejChain?.remarks || selectedReturnItem?.reason || 'No specific rejection reason recorded.'}
                  </Text>
                  {Boolean(rejByLabel) && (
                    <Text style={{ fontSize: 11, color: '#b91c1c', marginTop: 2 }}>
                      Rejected By: {rejByLabel}
                    </Text>
                  )}
                  {Boolean(rejAtVal) && (
                    <Text style={{ fontSize: 11, color: '#b91c1c' }}>
                      Rejected On: {formatDateTime(rejAtVal)}
                    </Text>
                  )}
                </View>
              );
            })()}

            {/* Section 1: From Who User Requests */}
            {(() => {
              const empInfo = getResolvedEmployee(selectedReturnItem);
              const resolvedApprovedAt = selectedReturnItem?.approvedAt || (selectedReturnItem?.approvalChain && selectedReturnItem?.approvalChain.find(a => a.action === 'approved')?.timestamp);
              const tlName = resolveUserLabel(selectedReturnItem?.teamLead);
              const mgtName = resolveUserLabel(selectedReturnItem?.managementApprover);
              const storeName = resolveUserLabel(selectedReturnItem?.store || selectedReturnItem?.assignedStoreUser);
              const handlerName = resolveUserLabel(selectedReturnItem?.handler || selectedReturnItem?.returnHandler) ||
                (selectedReturnItem?.otherHandlerName ? `${selectedReturnItem.otherHandlerName} (External)` : '');
              const rawDueDate = selectedReturnItem?.dueDate || selectedReturnItem?.expectedReturnDate;
              const formattedDueDate = rawDueDate ? formatIndianDate(rawDueDate, String(rawDueDate)) : '';

              return (
                <>
                  <View style={styles.modalSectionCard}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <User size={16} color="#2563eb" />
                      <Text style={styles.modalSectionTitle}>Requester & Approval Routing</Text>
                    </View>

                    <View style={styles.detailRow}>
                      <Text style={styles.detailLabel}>Initiated By:</Text>
                      <Text style={styles.detailValueBold}>
                        {empInfo.name}{empInfo.employeeId ? ` (${empInfo.employeeId})` : ''}
                      </Text>
                    </View>

                    {empInfo.department ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Department:</Text>
                        <Text style={[styles.detailValueBold, { color: '#0f172a' }]}>{empInfo.department}</Text>
                      </View>
                    ) : null}

                    {empInfo.role ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Designation / Role:</Text>
                        <Text style={styles.detailValue}>{empInfo.role}</Text>
                      </View>
                    ) : null}

                    {selectedReturnItem?.customerName ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Customer Name:</Text>
                        <Text style={[styles.detailValueBold, { color: '#0f172a' }]}>{selectedReturnItem.customerName}</Text>
                      </View>
                    ) : null}

                    {selectedReturnItem?.documentType ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Document Type:</Text>
                        <Text style={styles.detailValueBold}>{selectedReturnItem.documentType}</Text>
                      </View>
                    ) : null}

                    {/* Approval Routing (Step 1 TL, Step 2 Management, Store) */}
                    {(selectedReturnItem?._cardType === 'material' || tlName || mgtName || storeName) ? (
                      <View style={{ marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#f1f5f9', gap: 4 }}>
                        {(selectedReturnItem?._cardType === 'material' || tlName) ? (
                          <View style={styles.detailRow}>
                            <Text style={styles.detailLabel}>Step 1 (Team Lead):</Text>
                            <Text style={[styles.detailValueBold, { color: tlName ? '#0f172a' : '#64748b' }]}>
                              {tlName || 'Bypassed (TL Requester)'}
                            </Text>
                          </View>
                        ) : null}

                        {mgtName ? (
                          <View style={styles.detailRow}>
                            <Text style={styles.detailLabel}>Step 2 (Management):</Text>
                            <Text style={[styles.detailValueBold, { color: '#0f172a' }]}>{mgtName}</Text>
                          </View>
                        ) : null}

                        {storeName ? (
                          <View style={styles.detailRow}>
                            <Text style={styles.detailLabel}>Store Incharge:</Text>
                            <Text style={[styles.detailValueBold, { color: '#0f172a' }]}>{storeName}</Text>
                          </View>
                        ) : null}
                      </View>
                    ) : null}

                    {/* If Transfer: Recipient Employee */}
                    {selectedReturnItem?._cardType === 'transfer' && selectedReturnItem?.toUser && (
                      <View style={{ marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#f1f5f9' }}>
                        <Text style={[styles.detailLabel, { color: '#4f46e5', fontWeight: '700', marginBottom: 4 }]}>Recipient Employee:</Text>
                        <Text style={styles.detailValueBold}>
                          {resolveUserLabel(selectedReturnItem.toUser) || (typeof selectedReturnItem.toUser === 'object' ? (selectedReturnItem.toUser.fullName || selectedReturnItem.toUser.name) : selectedReturnItem.toUser)}
                        </Text>
                      </View>
                    )}

                    {/* If Handler assigned (internal employee or external "Other" name) */}
                    {(handlerName && (selectedReturnItem?.returnMethod !== 'direct' || Boolean(selectedReturnItem?.otherHandlerName))) ? (
                      <View style={{ marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#f1f5f9' }}>
                        <Text style={[styles.detailLabel, { color: '#2563eb', fontWeight: '700', marginBottom: 4 }]}>Logistics Transporter Handler:</Text>
                        <Text style={styles.detailValueBold}>{handlerName}</Text>
                      </View>
                    ) : null}
                  </View>

                  {/* Section 2: Actual Date and Time of Request */}
                  <View style={styles.modalSectionCard}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <Calendar size={16} color="#059669" />
                      <Text style={styles.modalSectionTitle}>Date & Timestamp Records</Text>
                    </View>

                    <View style={styles.detailRow}>
                      <Text style={styles.detailLabel}>Actual Request Date & Time:</Text>
                      <Text style={[styles.detailValueBold, { color: '#0f172a' }]}>
                        {formatDateTime(selectedReturnItem?.createdAt || selectedReturnItem?.requestedAt)}
                      </Text>
                    </View>

                    {formattedDueDate ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Expected Return Due Date:</Text>
                        <Text style={[styles.detailValueBold, { color: '#d97706' }]}>{formattedDueDate}</Text>
                      </View>
                    ) : null}

                    {resolvedApprovedAt ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Approved Date & Time:</Text>
                        <Text style={[styles.detailValueBold, { color: '#16a34a' }]}>{formatDateTime(resolvedApprovedAt)}</Text>
                      </View>
                    ) : null}

                    {selectedReturnItem?.dispatchedAt ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Dispatched Date & Time:</Text>
                        <Text style={[styles.detailValueBold, { color: '#2563eb' }]}>{formatDateTime(selectedReturnItem.dispatchedAt)}</Text>
                      </View>
                    ) : null}

                    {selectedReturnItem?.receivedAt ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Received Date & Time:</Text>
                        <Text style={[styles.detailValueBold, { color: '#059669' }]}>{formatDateTime(selectedReturnItem.receivedAt)}</Text>
                      </View>
                    ) : null}

                    {selectedReturnItem?.rejectedAt ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Rejected Date & Time:</Text>
                        <Text style={[styles.detailValueBold, { color: '#dc2626' }]}>{formatDateTime(selectedReturnItem?.rejectedAt)}</Text>
                      </View>
                    ) : null}
                  </View>
                </>
              );
            })()}

            {/* Section 3: Reason, Printer Info & Remarks */}
            <View style={styles.modalSectionCard}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <FileText size={16} color="#475569" />
                <Text style={styles.modalSectionTitle}>Purpose, Printer Info & Remarks</Text>
              </View>

              {selectedReturnItem?.purpose ? (
                <View style={[styles.detailRow, { marginBottom: 6 }]}>
                  <Text style={styles.detailLabel}>Purpose Option:</Text>
                  <View style={{ backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#1d4ed8' }}>
                      {selectedReturnItem.purpose}
                    </Text>
                  </View>
                </View>
              ) : null}

              {/* Printer Information (from Create Material Request) */}
              {(() => {
                const pInfo = selectedReturnItem?.printerInfo || {};
                const pType = String(pInfo.printerType || selectedReturnItem?.printerType || '').trim();
                const pSerial = String(pInfo.serialNumber || selectedReturnItem?.printerSerialNumber || '').trim();
                const pBarcode = String(pInfo.barcode || selectedReturnItem?.printerBarcode || '').trim();
                if (!pType && !pSerial && !pBarcode) return null;
                return (
                  <View style={{ backgroundColor: '#f8fafc', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#e2e8f0', marginBottom: 8, gap: 4 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#334155', marginBottom: 2 }}>
                      Printer Details
                    </Text>
                    {pType ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Type of Printer:</Text>
                        <Text style={styles.detailValueBold}>{pType}</Text>
                      </View>
                    ) : null}
                    {pSerial ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Serial Number:</Text>
                        <Text style={styles.detailValueBold}>{pSerial}</Text>
                      </View>
                    ) : null}
                    {pBarcode ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Printer Barcode:</Text>
                        <Text style={[styles.detailValueBold, { color: '#2563eb' }]}>{pBarcode}</Text>
                      </View>
                    ) : null}
                  </View>
                );
              })()}

              {((selectedReturnItem?.jobCardPhotos && selectedReturnItem.jobCardPhotos.length > 0) || selectedReturnItem?.jobCardPhoto ||
                (selectedReturnItem?.previousJobCardPhotos && selectedReturnItem.previousJobCardPhotos.length > 0) || selectedReturnItem?.previousJobCardPhoto ||
                (selectedReturnItem?.warrantyFormPhotos && selectedReturnItem.warrantyFormPhotos.length > 0) || selectedReturnItem?.warrantyFormPhoto) ? (
                <View style={{ marginTop: 6, marginBottom: 10, gap: 8 }}>
                  <Text style={[styles.detailLabel, { fontWeight: '700', color: '#0f172a' }]}>
                    Attached Documents & Photos (Tap to Preview):
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    {((selectedReturnItem.jobCardPhotos && selectedReturnItem.jobCardPhotos.length > 0)
                      ? selectedReturnItem.jobCardPhotos
                      : (selectedReturnItem.jobCardPhoto ? [selectedReturnItem.jobCardPhoto] : [])
                    ).map((entry, pIdx, arr) => {
                      const url = extractAttachmentUrl(entry);
                      const isPdf = isPdfAttachment(entry);
                      const label = `Job Card${arr.length > 1 ? ` #${pIdx + 1}` : ''}`;
                      return (
                        <ProofAttachmentTile
                          key={`jc-${pIdx}`}
                          url={url}
                          label={label}
                          labelColor="#2563eb"
                          isPdf={isPdf}
                          onOpenImage={(u, t) => {
                            setPreviewPhotoTitle(t);
                            setPreviewPhotoUrl(u);
                          }}
                          onOpenPdf={(pdfObj) =>
                            setPreviewPdfFile({
                              url: pdfObj.url,
                              name: extractAttachmentName(entry, `${label}.pdf`),
                            })
                          }
                        />
                      );
                    })}
                    {((selectedReturnItem.previousJobCardPhotos && selectedReturnItem.previousJobCardPhotos.length > 0)
                      ? selectedReturnItem.previousJobCardPhotos
                      : (selectedReturnItem.previousJobCardPhoto ? [selectedReturnItem.previousJobCardPhoto] : [])
                    ).map((entry, pIdx, arr) => {
                      const url = extractAttachmentUrl(entry);
                      const isPdf = isPdfAttachment(entry);
                      const label = `Prev. Job Card${arr.length > 1 ? ` #${pIdx + 1}` : ''}`;
                      return (
                        <ProofAttachmentTile
                          key={`pjc-${pIdx}`}
                          url={url}
                          label={label}
                          labelColor="#d97706"
                          isPdf={isPdf}
                          onOpenImage={(u, t) => {
                            setPreviewPhotoTitle(t);
                            setPreviewPhotoUrl(u);
                          }}
                          onOpenPdf={(pdfObj) =>
                            setPreviewPdfFile({
                              url: pdfObj.url,
                              name: extractAttachmentName(entry, `${label}.pdf`),
                            })
                          }
                        />
                      );
                    })}
                    {((selectedReturnItem.warrantyFormPhotos && selectedReturnItem.warrantyFormPhotos.length > 0)
                      ? selectedReturnItem.warrantyFormPhotos
                      : (selectedReturnItem.warrantyFormPhoto ? [selectedReturnItem.warrantyFormPhoto] : [])
                    ).map((entry, pIdx, arr) => {
                      const url = extractAttachmentUrl(entry);
                      const isPdf = isPdfAttachment(entry);
                      const label = `Warranty Form${arr.length > 1 ? ` #${pIdx + 1}` : ''}`;
                      return (
                        <ProofAttachmentTile
                          key={`wf-${pIdx}`}
                          url={url}
                          label={label}
                          labelColor="#059669"
                          isPdf={isPdf}
                          onOpenImage={(u, t) => {
                            setPreviewPhotoTitle(t);
                            setPreviewPhotoUrl(u);
                          }}
                          onOpenPdf={(pdfObj) =>
                            setPreviewPdfFile({
                              url: pdfObj.url,
                              name: extractAttachmentName(entry, `${label}.pdf`),
                            })
                          }
                        />
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Request Purpose / Reason:</Text>
              </View>
              <Text style={{ fontSize: 13, color: '#1e293b', fontStyle: 'italic', backgroundColor: '#f8fafc', padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#e2e8f0', marginTop: 2 }}>
                "{selectedReturnItem?.reason || selectedReturnItem?.description || selectedReturnItem?.remarks || selectedReturnItem?.warrantyReason || 'Standard Material Movement Request'}"
              </Text>
              {selectedReturnItem?.description && selectedReturnItem?.remarks && String(selectedReturnItem.description).trim() !== String(selectedReturnItem.remarks).trim() ? (
                <View style={{ marginTop: 6 }}>
                  <Text style={styles.detailLabel}>Additional Remarks:</Text>
                  <Text style={{ fontSize: 12.5, color: '#334155', backgroundColor: '#f8fafc', padding: 8, borderRadius: 8, borderWidth: 1, borderColor: '#e2e8f0', marginTop: 2 }}>
                    {selectedReturnItem.remarks}
                  </Text>
                </View>
              ) : null}
              {selectedReturnItem?.storeRemark ? (
                <View style={{ marginTop: 6 }}>
                  <Text style={styles.detailLabel}>Store Remark:</Text>
                  <Text style={{ fontSize: 12.5, color: '#1e40af', backgroundColor: '#eff6ff', padding: 8, borderRadius: 8, borderWidth: 1, borderColor: '#bfdbfe', marginTop: 2 }}>
                    {selectedReturnItem.storeRemark}
                  </Text>
                </View>
              ) : null}
            </View>

            {/* Section 4: Barcode Information */}
            <View style={styles.modalSectionCard}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <Package size={16} color="#7c3aed" />
                <Text style={styles.modalSectionTitle}>Barcode & Material Information</Text>
              </View>

              {/* Material Request: Multi-material breakdown */}
              {selectedReturnItem?._cardType === 'material' && selectedReturnItem?.materials && (
                <View style={{ gap: 8 }}>
                  {selectedReturnItem.materials.map((mat, mIdx) => (
                    <View key={mIdx} style={{ backgroundColor: '#f8fafc', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#e2e8f0', gap: 4 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: '#0f172a', flex: 1 }}>{mat.name || mat.materialName || `Item #${mIdx + 1}`}</Text>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#2563eb' }}>{mat.quantity || mat.qty || 1} {mat.unit || 'Nos'}</Text>
                      </View>
                      {(mat.partNo || mat.hsnCode) ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                          {mat.partNo ? (
                            <Text style={{ fontSize: 11, color: '#475569', fontWeight: '600' }}>Part No: {mat.partNo}</Text>
                          ) : null}
                          {mat.hsnCode ? (
                            <Text style={{ fontSize: 11, color: '#475569', fontWeight: '600' }}>HSN: {mat.hsnCode}</Text>
                          ) : null}
                        </View>
                      ) : null}
                      {mat.description ? (
                        <Text style={{ fontSize: 11, color: '#64748b' }}>{mat.description}</Text>
                      ) : null}
                      {Array.isArray(mat.units) && mat.units.length > 0 ? (
                        <View style={{ marginTop: 4, gap: 4 }}>
                          <Text style={{ fontSize: 11, color: '#475569', fontWeight: '700' }}>Unit Customer & Printer Details:</Text>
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
                              <View key={uIdx} style={{ backgroundColor: '#ffffff', borderRadius: 6, padding: 7, borderWidth: 1, borderColor: '#e2e8f0', gap: 2 }}>
                                <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#4338ca' }}>
                                  Unit #{uIdx + 1}{assignedBc ? ` • Barcode: ${assignedBc}` : ''}
                                </Text>
                                {uCust ? (
                                  <Text style={{ fontSize: 11, color: '#0f172a', fontWeight: '700' }}>Customer: {uCust}</Text>
                                ) : null}
                                {uType ? (
                                  <Text style={{ fontSize: 11, color: '#334155' }}>Printer Type: {uType}</Text>
                                ) : null}
                                {uSn ? (
                                  <Text style={{ fontSize: 11, color: '#334155' }}>Serial No.: {uSn}</Text>
                                ) : null}
                                {uBc ? (
                                  <Text style={{ fontSize: 11, color: '#334155' }}>Printer Barcode: {uBc}</Text>
                                ) : null}
                              </View>
                            );
                          })}
                        </View>
                      ) : null}
                      {mat.barcodes && mat.barcodes.length > 0 ? (
                        <View style={{ marginTop: 4 }}>
                          <Text style={{ fontSize: 11, color: '#64748b', fontWeight: '600', marginBottom: 4 }}>Assigned Barcode(s):</Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                            {mat.barcodes.map((bObj, bIdx) => {
                              const bCode = typeof bObj === 'object' ? bObj.barcode : bObj;
                              const bStatus = typeof bObj === 'object' ? bObj.status : 'Active';
                              return (
                                <View key={bIdx} style={styles.barcodeTag}>
                                  <Text style={styles.barcodeTagText}>{bCode}</Text>
                                  {bStatus && <Text style={{ fontSize: 9, color: '#64748b' }}>({bStatus})</Text>}
                                </View>
                              );
                            })}
                          </View>
                        </View>
                      ) : (
                        <Text style={{ fontSize: 11, color: '#94a3b8', fontStyle: 'italic', marginTop: 2 }}>Pending store barcode assignment</Text>
                      )}
                    </View>
                  ))}
                </View>
              )}

              {/* Transfer Barcode */}
              {selectedReturnItem?._cardType === 'transfer' && (
                <View style={{ gap: 6 }}>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Barcode Number:</Text>
                    <Text style={[styles.detailValueBold, { color: '#1d4ed8' }]}>{selectedReturnItem.barcode}</Text>
                  </View>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Material Condition:</Text>
                    <Text style={styles.detailValueBold}>{(selectedReturnItem.materialCondition || selectedReturnItem.condition || 'good').toUpperCase()}</Text>
                  </View>
                </View>
              )}

              {/* Split Barcode */}
              {selectedReturnItem?._cardType === 'split' && (
                <View style={{ gap: 6 }}>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Original Lot Barcode:</Text>
                    <Text style={[styles.detailValueBold, { color: '#64748b' }]}>{selectedReturnItem.barcode}</Text>
                  </View>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Split Quantity:</Text>
                    <Text style={styles.detailValueBold}>
                      {selectedReturnItem.newQuantity ??
                        selectedReturnItem.splitQuantity ??
                        selectedReturnItem.quantity ??
                        (Array.isArray(selectedReturnItem.childItems) && selectedReturnItem.childItems.length > 0
                          ? selectedReturnItem.childItems.reduce((sum, c) => sum + (Number(c.quantity) || 1), 0)
                          : 1)}{' '}
                      {selectedReturnItem.unit || 'Nos'}
                    </Text>
                  </View>
                  {selectedReturnItem.status === 'approved' && selectedReturnItem.newBarcode ? (
                    <View style={styles.detailRow}>
                      <Text style={styles.detailLabel}>New Serial Barcode:</Text>
                      <Text style={[styles.detailValueBold, { color: '#16a34a', fontSize: 14 }]}>{selectedReturnItem.newBarcode}</Text>
                    </View>
                  ) : selectedReturnItem.status === 'store_accepted' ? (
                    <>
                      {selectedReturnItem.tallyVoucherNumber ? (
                        <View style={styles.detailRow}>
                          <Text style={styles.detailLabel}>Tally Stock Journal:</Text>
                          <Text style={[styles.detailValueBold, { color: '#4f46e5' }]}>{selectedReturnItem.tallyVoucherNumber}</Text>
                        </View>
                      ) : null}
                      <View style={styles.detailRow}>
                        <Text style={styles.detailLabel}>Child Barcode:</Text>
                        <Text style={[styles.detailValueBold, { color: '#4f46e5' }]}>Phase 2: Awaiting Physical Barcode Scan</Text>
                      </View>
                    </>
                  ) : (
                    <View style={styles.detailRow}>
                      <Text style={styles.detailLabel}>Child Barcode:</Text>
                      <Text style={[styles.detailValueBold, { color: '#64748b' }]}>Phase 1: Awaiting Store Acceptance</Text>
                    </View>
                  )}
                </View>
              )}

              {/* Return Barcode(s) */}
              {selectedReturnItem?._cardType === 'return' && (
                <View style={{ gap: 6 }}>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Return Barcode(s):</Text>
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {(selectedReturnItem.barcodes || (selectedReturnItem.barcode ? [selectedReturnItem.barcode] : [])).map((bCode, bIndex) => (
                      <View key={bIndex} style={{ backgroundColor: '#fee2e2', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#fca5a5' }}>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#b91c1c' }}>{bCode}</Text>
                      </View>
                    ))}
                  </View>
                  {selectedReturnItem.condition && (
                    <View style={[styles.detailRow, { marginTop: 4 }]}>
                      <Text style={styles.detailLabel}>Physical Condition:</Text>
                      <Text style={styles.detailValueBold}>{(selectedReturnItem.condition).toUpperCase()}</Text>
                    </View>
                  )}
                </View>
              )}

              {/* Exchange Barcode */}
              {selectedReturnItem?._cardType === 'exchange' && (
                <View style={{ gap: 6 }}>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Defective / Old Barcode:</Text>
                    <Text style={[styles.detailValueBold, { color: '#dc2626' }]}>{selectedReturnItem.oldBarcode}</Text>
                  </View>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>New Replacement Barcode:</Text>
                    <Text style={[styles.detailValueBold, { color: '#16a34a' }]}>{selectedReturnItem.newBarcode || 'Pending Exchange'}</Text>
                  </View>
                </View>
              )}

              {/* Merge Barcode */}
              {selectedReturnItem?._cardType === 'merge' && (
                <View style={{ gap: 6 }}>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Target Parent Barcode:</Text>
                    <Text style={[styles.detailValueBold, { color: '#0284c7' }]}>{selectedReturnItem.selectedParentBarcode}</Text>
                  </View>
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Merged Child Barcodes:</Text>
                    <Text style={styles.detailValue}>{(selectedReturnItem.mergedBarcodes || []).join(', ') || 'N/A'}</Text>
                  </View>
                </View>
              )}

              {/* Conversion Barcode */}
              {selectedReturnItem?._cardType === 'conversion' && (() => {
                const curUid = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
                const uRole = String(currentUser?.role || currentUser?.user?.role || '').toLowerCase().trim();
                const uRoleNorm = uRole.replace(/[-_ ]/g, '');
                const uRoleCode = String(currentUser?.roleCode || currentUser?.user?.roleCode || '').toUpperCase().trim().replace(/[-\s]/g, '_');
                const uAdminType = String(currentUser?.adminType || currentUser?.departmentAdminType || currentUser?.user?.adminType || currentUser?.user?.departmentAdminType || '').toLowerCase().trim();
                const tlCfgId = storeTeamLead ? String(typeof storeTeamLead === 'object' ? (storeTeamLead._id || storeTeamLead.id || '') : storeTeamLead) : '';
                const isStoreTLOrAdminViewer =
                  Boolean(curUid && tlCfgId && curUid === tlCfgId) ||
                  ['store', 'store_admin', 'store_manager', 'store_team_lead', 'tcstr1'].includes(uRole) ||
                  ['storeadmin', 'storemanager', 'storeteamlead'].includes(uRoleNorm) ||
                  ['STORE_ADMIN', 'TCSTR1', 'TCST7A'].includes(uRoleCode) ||
                  (uRole === 'department_admin' && ['store', 'warehouse'].includes(uAdminType));
                const isAccountsViewer =
                  ['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(uRole) ||
                  ['accountadmin', 'accountsadmin'].includes(uRoleNorm) ||
                  ['ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(uRoleCode) ||
                  (uRole === 'department_admin' && ['accounts', 'account', 'finance'].includes(uAdminType));
                const canSeeInvoiceBox = isStoreTLOrAdminViewer || isAccountsViewer;
                const invFilesList = canSeeInvoiceBox
                  ? (Array.isArray(selectedReturnItem?.invoiceFiles) && selectedReturnItem.invoiceFiles.length > 0
                      ? selectedReturnItem.invoiceFiles.filter((f) => f && extractAttachmentUrl(f))
                      : (selectedReturnItem?.invoiceUrl ? [{ name: selectedReturnItem?.invoiceNumber ? `Invoice-${selectedReturnItem.invoiceNumber}.pdf` : 'Tax_Invoice.pdf', url: selectedReturnItem.invoiceUrl }] : []))
                  : [];

                return (
                  <View style={{ gap: 6 }}>
                    <View style={styles.detailRow}>
                      <Text style={styles.detailLabel}>Barcode Number:</Text>
                      <Text style={[styles.detailValueBold, { color: '#059669' }]}>{selectedReturnItem.barcode}</Text>
                    </View>
                    <View style={styles.detailRow}>
                      <Text style={styles.detailLabel}>Document Type:</Text>
                      <Text style={styles.detailValueBold}>{selectedReturnItem.documentType || 'Conversion'}</Text>
                    </View>
                    {canSeeInvoiceBox && (selectedReturnItem.invoiceNumber || invFilesList.length > 0) && (
                      <View style={{ marginTop: 6, backgroundColor: '#ecfdf5', borderWidth: 1, borderColor: '#a7f3d0', borderRadius: 10, padding: 10, gap: 6 }}>
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#065f46' }}>
                          Accounts Invoice Documentation
                        </Text>
                        {Boolean(selectedReturnItem.invoiceNumber) && (
                          <View style={styles.detailRow}>
                            <Text style={styles.detailLabel}>Invoice No.:</Text>
                            <Text style={[styles.detailValueBold, { color: '#065f46' }]}>{selectedReturnItem.invoiceNumber}</Text>
                          </View>
                        )}
                        {invFilesList.length > 0 && (
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
                            {invFilesList.map((doc, idx) => {
                              const url = extractAttachmentUrl(doc);
                              const name = extractAttachmentName(doc, `Tax_Invoice_${idx + 1}.pdf`);
                              const isPdf = isPdfAttachment(doc);
                              return (
                                <TouchableOpacity
                                  key={`inv-doc-${idx}`}
                                  style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#6ee7b7', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}
                                  onPress={() => {
                                    if (isPdf) {
                                      setPreviewPdfFile({ url, name });
                                    } else {
                                      setPreviewPhotoTitle(name);
                                      setPreviewPhotoUrl(url);
                                    }
                                  }}
                                >
                                  <FileText size={13} color="#059669" />
                                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#047857' }} numberOfLines={1}>
                                    {name}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        )}
                      </View>
                    )}
                  </View>
                );
              })()}
            </View>

            {/* Section 5: Photo Evidence & PDF Documents Gallery */}
            {(() => {
              const photosList = [];
              const pdfsList = [];
              const seenPhotoUrls = new Set();
              const seenPdfUrls = new Set();

              const addAttachment = (entry, fallbackLabel = 'Attachment') => {
                const url = extractAttachmentUrl(entry);
                if (!url) return;
                const name = extractAttachmentName(entry, fallbackLabel);
                if (isPdfAttachment(entry)) {
                  if (!seenPdfUrls.has(url)) {
                    seenPdfUrls.add(url);
                    pdfsList.push({ url, name });
                  }
                } else {
                  if (!seenPhotoUrls.has(url)) {
                    seenPhotoUrls.add(url);
                    photosList.push({ url, name });
                  }
                }
              };

              if (Array.isArray(selectedReturnItem?.photos)) {
                selectedReturnItem.photos.forEach((p, idx) => addAttachment(p, `Photo #${idx + 1}`));
              }
              if (selectedReturnItem?.photo && typeof selectedReturnItem.photo === 'string') {
                addAttachment(selectedReturnItem.photo, 'Photo');
              }
              if (Array.isArray(selectedReturnItem?.materialsList)) {
                selectedReturnItem.materialsList.forEach((m) => {
                  (m.photos || []).forEach((p, idx) => addAttachment(p, `Material Photo #${idx + 1}`));
                });
              }
              if (Array.isArray(selectedReturnItem?.materials)) {
                selectedReturnItem.materials.forEach((m) => {
                  (m.barcodes || []).forEach((b) => {
                    if (b && Array.isArray(b.photos)) {
                      b.photos.forEach((p, idx) => addAttachment(p, `Barcode Photo #${idx + 1}`));
                    }
                  });
                });
              }
              if (Array.isArray(selectedReturnItem?.documents)) {
                selectedReturnItem.documents.forEach((d, idx) => addAttachment(d, `Document #${idx + 1}`));
              }

              const totalAttachments = photosList.length + pdfsList.length;

              return (
                <View style={styles.modalSectionCard}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                    <Camera size={16} color="#0284c7" />
                    <Text style={styles.modalSectionTitle}>
                      Photos & PDF Documents ({totalAttachments})
                    </Text>
                  </View>
                  {totalAttachments > 0 ? (
                    <View style={{ gap: 10, marginTop: 8 }}>
                      {photosList.length > 0 && (
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
                          {photosList.map((item, pIdx) => (
                            <ProofAttachmentTile
                              key={`ev-img-${pIdx}`}
                              url={item.url}
                              label={item.name || `Photo #${pIdx + 1}`}
                              labelColor="#0369a1"
                              isPdf={false}
                              onOpenImage={(u, t) => {
                                setPreviewPhotoTitle(t);
                                setPreviewPhotoUrl(u);
                              }}
                              onOpenPdf={(pdfObj) => setPreviewPdfFile(pdfObj)}
                            />
                          ))}
                        </ScrollView>
                      )}

                      {pdfsList.length > 0 && (
                        <View style={{ gap: 8 }}>
                          {pdfsList.map((pdf, dIdx) => (
                            <TouchableOpacity
                              key={`ev-pdf-${dIdx}`}
                              activeOpacity={0.8}
                              onPress={() => setPreviewPdfFile({ url: pdf.url, name: pdf.name })}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 10,
                                backgroundColor: '#fef2f2',
                                borderWidth: 1,
                                borderColor: '#fecaca',
                                borderRadius: 10,
                                paddingHorizontal: 12,
                                paddingVertical: 10,
                              }}
                            >
                              <View
                                style={{
                                  width: 36,
                                  height: 36,
                                  borderRadius: 8,
                                  backgroundColor: '#fee2e2',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                <FileText size={18} color="#dc2626" />
                              </View>
                              <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 12, fontWeight: '700', color: '#0f172a' }} numberOfLines={1}>
                                  {pdf.name}
                                </Text>
                                <Text style={{ fontSize: 10, fontWeight: '600', color: '#dc2626', marginTop: 2 }}>
                                  PDF Document · Tap to preview
                                </Text>
                              </View>
                              <Eye size={16} color="#dc2626" />
                            </TouchableOpacity>
                          ))}
                        </View>
                      )}
                    </View>
                  ) : (
                    <Text style={{ fontSize: 12, color: '#94a3b8', fontStyle: 'italic', marginTop: 4 }}>
                      No photos or PDF documents attached for this request.
                    </Text>
                  )}
                </View>
              );
            })()}

            {/* Section 6: Previous Users & Activity History (Remarks & Timestamps) */}
            {(() => {
              const historyEntries = buildActivityHistory(selectedReturnItem);
              if (historyEntries.length === 0) return null;
              const toneColors = {
                success: { bg: '#ecfdf5', border: '#a7f3d0', dot: '#16a34a', text: '#15803d' },
                danger: { bg: '#fef2f2', border: '#fecaca', dot: '#dc2626', text: '#b91c1c' },
                warning: { bg: '#fffbeb', border: '#fde68a', dot: '#d97706', text: '#b45309' },
                info: { bg: '#eff6ff', border: '#bfdbfe', dot: '#2563eb', text: '#1d4ed8' },
              };

              return (
                <View style={styles.modalSectionCard}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <Clock size={16} color="#4f46e5" />
                    <Text style={styles.modalSectionTitle}>
                      Previous Users & Activity History ({historyEntries.length})
                    </Text>
                  </View>

                  <View style={{ gap: 10 }}>
                    {historyEntries.map((entry, idx) => {
                      const palette = toneColors[entry.tone] || toneColors.info;
                      return (
                        <View
                          key={`hist-${idx}`}
                          style={{
                            backgroundColor: '#f8fafc',
                            borderRadius: 10,
                            padding: 10,
                            borderWidth: 1,
                            borderColor: '#e2e8f0',
                            borderLeftWidth: 3.5,
                            borderLeftColor: palette.dot,
                            gap: 4,
                          }}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <View style={{ backgroundColor: palette.bg, borderColor: palette.border, borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 }}>
                              <Text style={{ fontSize: 10.5, fontWeight: '800', color: palette.text }}>
                                {entry.action}
                              </Text>
                            </View>
                            {entry.timestamp ? (
                              <Text style={{ fontSize: 10.5, fontWeight: '600', color: '#64748b' }}>
                                {formatDateTime(entry.timestamp)}
                              </Text>
                            ) : null}
                          </View>

                          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                            <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0f172a' }}>
                              {entry.actorName}
                            </Text>
                            {entry.roleText ? (
                              <View style={{ backgroundColor: '#e2e8f0', borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1 }}>
                                <Text style={{ fontSize: 9.5, fontWeight: '700', color: '#334155' }}>
                                  {entry.roleText}
                                </Text>
                              </View>
                            ) : null}
                          </View>

                          {entry.remark ? (
                            <Text style={{ fontSize: 12, color: '#334155', fontStyle: 'italic', marginTop: 2 }}>
                              Remark: "{entry.remark}"
                            </Text>
                          ) : (
                            <Text style={{ fontSize: 11, color: '#94a3b8', fontStyle: 'italic' }}>
                              No remark recorded
                            </Text>
                          )}
                        </View>
                      );
                    })}
                  </View>
                </View>
              );
            })()}

            {/* Modal Navigation Actions */}
            <View style={{ gap: 10, marginTop: 10 }}>
              {selectedReturnItem?._cardType === 'material' &&
                (selectedReturnItem?.status === 'submitted' ||
                  (selectedReturnItem?.status === 'rejected' && !selectedReturnItem?.requesterRejected && !selectedReturnItem?.rejectedDeliveryStatus)) && (() => {
                const curId = String(currentUser?._id || currentUser?.id || '');
                const curEmpId = String(currentUser?.employeeId || '');
                const reqId = String(selectedReturnItem.requester?._id || selectedReturnItem.requester?.id || selectedReturnItem.requester || '');
                const reqEmpId = String(selectedReturnItem.requester?.employeeId || '');
                const isOwner = (curId && reqId && curId === reqId) || (curEmpId && reqId && curEmpId === reqId) || (curEmpId && reqEmpId && curEmpId === reqEmpId);
                const isSuper = isTrueSuperOrCompanyAdmin(currentUser);
                if (!isOwner && !isSuper) return null;
                const isRejectedEdit = selectedReturnItem?.status === 'rejected';

                return (
                  <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                    <TouchableOpacity
                      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#2563eb', paddingVertical: 12, borderRadius: 10 }}
                      onPress={() => {
                        setReturnDetailModalVisible(false);
                        navigation.navigate('MaterialRequestScreen', { editTransaction: selectedReturnItem });
                      }}
                    >
                      <Edit3 size={15} color="#ffffff" />
                      <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 13 }}>
                        {isRejectedEdit ? 'Edit & Resubmit' : 'Edit Request'}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#dc2626', paddingVertical: 12, borderRadius: 10 }}
                      onPress={() => handleDeleteRequest(selectedReturnItem)}
                    >
                      <Trash2 size={15} color="#ffffff" />
                      <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 13 }}>Delete Request</Text>
                    </TouchableOpacity>
                  </View>
                );
              })()}

              {/* Dispatch Handler & Requester Receiving Buttons inside Material Detail Modal */}
              {selectedReturnItem?._cardType === 'material' && statusTab === 'pending' && ['store_accepted', 'handler_assigned', 'collected', 'dispatched', 'in_transit'].includes(String(selectedReturnItem?.status || '').toLowerCase()) && (() => {
                const curId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
                const curEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
                const hId = String(selectedReturnItem.handler?._id || selectedReturnItem.handler?.id || selectedReturnItem.handler || '');
                const hEmpId = String(selectedReturnItem.handler?.employeeId || '');
                const toHId = String(selectedReturnItem.pendingHandlerTransfer?.toHandler?._id || selectedReturnItem.pendingHandlerTransfer?.toHandler?.id || selectedReturnItem.pendingHandlerTransfer?.toHandler || '');
                const toHEmpId = String(selectedReturnItem.pendingHandlerTransfer?.toHandler?.employeeId || '');
                const fromHId = String(selectedReturnItem.pendingHandlerTransfer?.fromHandler?._id || selectedReturnItem.pendingHandlerTransfer?.fromHandler?.id || selectedReturnItem.pendingHandlerTransfer?.fromHandler || '');
                const fromHEmpId = String(selectedReturnItem.pendingHandlerTransfer?.fromHandler?.employeeId || '');
                const reqId = String(selectedReturnItem.requester?._id || selectedReturnItem.requester?.id || selectedReturnItem.requester || '');
                const reqEmpId = String(selectedReturnItem.requester?.employeeId || '');
                const recId = String(selectedReturnItem.receiver?._id || selectedReturnItem.receiver?.id || selectedReturnItem.receiver || '');
                const recEmpId = String(selectedReturnItem.receiver?.employeeId || '');

                const isMyHandler = (curId && hId && curId === hId) || (curEmpId && hEmpId && curEmpId === hEmpId);
                const isTargetHandler = selectedReturnItem.pendingHandlerTransfer?.status === 'pending' && ((curId && toHId && curId === toHId) || (curEmpId && toHEmpId && curEmpId === toHEmpId));
                const isSenderHandler = selectedReturnItem.pendingHandlerTransfer?.status === 'pending' && ((curId && fromHId && curId === fromHId) || (curEmpId && fromHEmpId && curEmpId === fromHEmpId));
                const isMyRequester = (curId && reqId && curId === reqId) || (curEmpId && reqEmpId && curEmpId === reqEmpId) || (curId && recId && curId === recId) || (curEmpId && recEmpId && curEmpId === recEmpId);

                if (isTargetHandler) {
                  return (
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#16a34a', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'accept_handler_transfer', 'Accept Handler Assignment');
                        }}
                      >
                        <CheckCircle2 size={16} color="#ffffff" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Accept</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'reject_handler_transfer', 'Reject Handler Assignment');
                        }}
                      >
                        <XCircle size={16} color="#dc2626" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#dc2626' }}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                if (isSenderHandler) {
                  return (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fef3c7', padding: 14, borderRadius: 12, gap: 8 }}>
                      <Clock size={18} color="#d97706" />
                      <Text style={{ fontSize: 14, color: '#d97706', fontWeight: '700' }}>Awaiting Next Handler Acceptance</Text>
                    </View>
                  );
                }

                if (isMyHandler && ['store_accepted', 'handler_assigned', 'collected'].includes(selectedReturnItem.status)) {
                  const hasAcc = selectedReturnItem.handlerAccepted === true;
                  if (!hasAcc) {
                    return (
                      <View style={{ flexDirection: 'row', gap: 10 }}>
                        <TouchableOpacity
                          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#16a34a', borderRadius: 12, paddingVertical: 14 }}
                          onPress={() => {
                            const targetItem = selectedReturnItem;
                            setReturnDetailModalVisible(false);
                            handleOpenActionModal(targetItem, 'handler-accept', 'Accept Handler Assignment');
                          }}
                        >
                          <CheckCircle2 size={16} color="#ffffff" />
                          <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Accept</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 12, paddingVertical: 14 }}
                          onPress={() => {
                            const targetItem = selectedReturnItem;
                            setReturnDetailModalVisible(false);
                            handleOpenActionModal(targetItem, 'handler-decline', 'Reject Handler Assignment');
                          }}
                        >
                          <XCircle size={16} color="#dc2626" />
                          <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#dc2626' }}>Reject</Text>
                        </TouchableOpacity>
                      </View>
                    );
                  }
                  return (
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#2563eb', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'handler-deliver', 'Send Material to Requester');
                        }}
                      >
                        <Package size={16} color="#ffffff" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Send to Requester</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#d97706', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'handler-transfer', 'Change Handler');
                        }}
                      >
                        <ArrowRightLeft size={16} color="#ffffff" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Change Handler</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                if (['dispatched', 'in_transit'].includes(selectedReturnItem.status) && isMyRequester) {
                  return (
                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#16a34a', borderRadius: 12, paddingVertical: 14 }}
                      onPress={() => {
                        const targetItem = selectedReturnItem;
                        setReturnDetailModalVisible(false);
                        navigation.navigate('ReceivingFormScreen', { id: targetItem._id || targetItem.transactionId, mode: 'receive' });
                      }}
                    >
                      <CheckCircle2 size={18} color="#ffffff" />
                      <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Receive Material</Text>
                    </TouchableOpacity>
                  );
                }

                return null;
              })()}

              {/* Transfer Action Buttons inside Detail Modal */}
              {selectedReturnItem?._cardType === 'transfer' && statusTab === 'pending' && (() => {
                const trStatus = String(selectedReturnItem?.status || '').toLowerCase().trim();
                if (!['pending', 'approved'].includes(trStatus)) return null;
                const curUserId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
                const role = String(currentUser?.role || currentUser?.user?.role || '').toLowerCase();
                const isSuperAdmin = isTrueSuperOrCompanyAdmin(currentUser);
                const toUserId = selectedReturnItem?.toUser ? (selectedReturnItem.toUser._id || selectedReturnItem.toUser.id || selectedReturnItem.toUser) : null;
                const mgmtId = selectedReturnItem?.managementApprover ? (selectedReturnItem.managementApprover._id || selectedReturnItem.managementApprover.id || selectedReturnItem.managementApprover) : null;
                const isRecipient = Boolean(curUserId && toUserId && String(toUserId) === curUserId);
                const isMgmtApprover = Boolean(curUserId && mgmtId && String(mgmtId) === curUserId);

                if (trStatus === 'pending' && selectedReturnItem?.requiresApproval && (isMgmtApprover || isSuperAdmin)) {
                  return (
                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#16a34a', paddingVertical: 13, borderRadius: 10 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'approve', 'Management Approve Transfer');
                        }}
                      >
                        <CheckCircle2 size={16} color="#ffffff" />
                        <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 13 }}>Mgt Approve</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', paddingVertical: 13, borderRadius: 10 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'reject', 'Reject Transfer Request');
                        }}
                      >
                        <XCircle size={16} color="#dc2626" />
                        <Text style={{ color: '#dc2626', fontWeight: '700', fontSize: 13 }}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                if ((trStatus === 'approved' || (trStatus === 'pending' && !selectedReturnItem?.requiresApproval)) && (isRecipient || isSuperAdmin)) {
                  return (
                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#16a34a', paddingVertical: 13, borderRadius: 10 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          navigation.navigate('ReceivingFormScreen', {
                            id: targetItem.transactionId || targetItem._id,
                            transferId: targetItem._id || targetItem.id,
                            barcode: targetItem.barcode,
                            mode: 'transfer-accept',
                          });
                        }}
                      >
                        <CheckCircle2 size={16} color="#ffffff" />
                        <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 13 }}>Accept Transfer</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', paddingVertical: 13, borderRadius: 10 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'reject_transfer', 'Reject Transfer Request');
                        }}
                      >
                        <XCircle size={16} color="#dc2626" />
                        <Text style={{ color: '#dc2626', fontWeight: '700', fontSize: 13 }}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                return null;
              })()}

              {selectedReturnItem?._cardType === 'return' && statusTab === 'pending' && (() => {
                const rStatus = String(selectedReturnItem?.status || '').toLowerCase().trim();
                const currentUserId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
                const currentUserEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
                const retHId = String(typeof selectedReturnItem.returnHandler === 'object' ? (selectedReturnItem.returnHandler?._id || selectedReturnItem.returnHandler?.id || '') : (selectedReturnItem.returnHandler || ''));
                const retHEmpId = String(typeof selectedReturnItem.returnHandler === 'object' ? (selectedReturnItem.returnHandler?.employeeId || '') : '');
                const toRetHId = String(typeof selectedReturnItem.pendingHandlerTransfer?.toHandler === 'object' ? (selectedReturnItem.pendingHandlerTransfer?.toHandler?._id || selectedReturnItem.pendingHandlerTransfer?.toHandler?.id || '') : (selectedReturnItem.pendingHandlerTransfer?.toHandler || ''));
                const toRetHEmpId = String(typeof selectedReturnItem.pendingHandlerTransfer?.toHandler === 'object' ? (selectedReturnItem.pendingHandlerTransfer?.toHandler?.employeeId || '') : '');
                const fromRetHId = String(typeof selectedReturnItem.pendingHandlerTransfer?.fromHandler === 'object' ? (selectedReturnItem.pendingHandlerTransfer?.fromHandler?._id || selectedReturnItem.pendingHandlerTransfer?.fromHandler?.id || '') : (selectedReturnItem.pendingHandlerTransfer?.fromHandler || ''));
                const fromRetHEmpId = String(typeof selectedReturnItem.pendingHandlerTransfer?.fromHandler === 'object' ? (selectedReturnItem.pendingHandlerTransfer?.fromHandler?.employeeId || '') : '');

                const isMyRetHandler = (currentUserId && retHId && currentUserId === retHId) || (currentUserEmpId && retHEmpId && currentUserEmpId === retHEmpId);
                const isTargetRetHandler = selectedReturnItem.pendingHandlerTransfer?.status === 'pending' && ((currentUserId && toRetHId && currentUserId === toRetHId) || (currentUserEmpId && toRetHEmpId && currentUserEmpId === toRetHEmpId));
                const isSenderRetHandler = selectedReturnItem.pendingHandlerTransfer?.status === 'pending' && ((currentUserId && fromRetHId && currentUserId === fromRetHId) || (currentUserEmpId && fromRetHEmpId && currentUserEmpId === fromRetHEmpId));

                // Handler NEVER opens ReceivingFormScreen: only Accept/Reject, then Return to Store (remark only) / Change Handler
                if (isTargetRetHandler) {
                  return (
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#16a34a', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'accept_return_handler_transfer', 'Accept Handler Request');
                        }}
                      >
                        <CheckCircle2 size={16} color="#ffffff" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Accept</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'reject_return_handler_transfer', 'Reject Handler Request');
                        }}
                      >
                        <XCircle size={16} color="#dc2626" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#dc2626' }}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                if (isSenderRetHandler) {
                  return (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fef3c7', padding: 14, borderRadius: 12, gap: 8 }}>
                      <Clock size={18} color="#d97706" />
                      <Text style={{ fontSize: 14, color: '#d97706', fontWeight: '700' }}>Awaiting Next Handler Acceptance</Text>
                    </View>
                  );
                }

                if (isMyRetHandler && rStatus === 'handler_assigned') {
                  return (
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#16a34a', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'return-collect', 'Accept Return Handler Request');
                        }}
                      >
                        <CheckCircle2 size={16} color="#ffffff" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Accept</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'return-reject', 'Reject Return Handler Request');
                        }}
                      >
                        <XCircle size={16} color="#dc2626" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#dc2626' }}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                if (isMyRetHandler && rStatus === 'collected') {
                  return (
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#2563eb', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'return-deliver', 'Return to Store');
                        }}
                      >
                        <Package size={16} color="#ffffff" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Return to Store</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#d97706', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'assign-return-handler', 'Change Handler');
                        }}
                      >
                        <ArrowRightLeft size={16} color="#ffffff" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Change Handler</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                if (!isAssignedStoreUser(currentUser, selectedReturnItem) || ['handler_assigned', 'collected'].includes(rStatus)) {
                  return null;
                }

                const isReady = rStatus === 'ready_for_return_checklist';
                const isStoreTeamLeadUser = storeTeamLead && (String(storeTeamLead._id || storeTeamLead.id || '') === currentUserId);
                const isSuperOrCompanyAdmin = isTrueSuperOrCompanyAdmin(currentUser);

                if (isReady) {
                  if (isStoreTeamLeadUser || isSuperOrCompanyAdmin) {
                    const targetReturnId = selectedReturnItem?.returnIds ? selectedReturnItem.returnIds[0] : selectedReturnItem?._id;
                    const targetTxnId = selectedReturnItem?.transactionId || targetReturnId;
                    return (
                      <TouchableOpacity
                        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#2563eb', borderRadius: 12, paddingVertical: 14 }}
                        onPress={() => {
                          setReturnDetailModalVisible(false);
                          navigation.navigate('FinalChecklistScreen', {
                            id: targetTxnId,
                            transactionId: selectedReturnItem?.transactionId,
                            returnId: targetReturnId,
                            returnIds: selectedReturnItem?.returnIds,
                            taskType: 'RETURN',
                            storeTaskId: selectedReturnItem?.storeTaskId || (selectedReturnItem?.storeTask ? (selectedReturnItem?.storeTask._id || selectedReturnItem?.storeTask) : null),
                            taskId: selectedReturnItem?.storeTaskId || (selectedReturnItem?.storeTask ? (selectedReturnItem?.storeTask._id || selectedReturnItem?.storeTask) : null),
                          });
                        }}
                      >
                        <CheckCircle2 size={18} color="#ffffff" />
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Open Final Checklist</Text>
                      </TouchableOpacity>
                    );
                  } else {
                    return (
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fef3c7', padding: 14, borderRadius: 12, gap: 8 }}>
                        <ShieldCheck size={18} color="#d97706" />
                        <Text style={{ fontSize: 14, color: '#d97706', fontWeight: '700' }}>Pending Store TL Final Check</Text>
                      </View>
                    );
                  }
                }

                return (
                  <TouchableOpacity
                    style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#16a34a', borderRadius: 12, paddingVertical: 14 }}
                    onPress={() => {
                      const targetReturnId = selectedReturnItem?.returnIds ? selectedReturnItem.returnIds[0] : selectedReturnItem?._id;
                      const targetTxnId = selectedReturnItem?.transactionId || targetReturnId;
                      setReturnDetailModalVisible(false);
                      navigation.navigate('ReceivingFormScreen', {
                        id: targetTxnId,
                        transactionId: selectedReturnItem?.transactionId,
                        returnId: targetReturnId,
                        returnIds: selectedReturnItem?.returnIds,
                        barcode: selectedReturnItem?.barcode,
                        barcodes: selectedReturnItem?.barcodes || (selectedReturnItem?.barcode ? [selectedReturnItem.barcode] : []),
                        mode: 'store-return',
                        itemData: selectedReturnItem,
                      });
                    }}
                  >
                    <Camera size={18} color="#ffffff" />
                    <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#ffffff' }}>Accept & Return Material (Receiving Form)</Text>
                  </TouchableOpacity>
                );
              })()}

              {/* Split Action: Both Phase 1 and Phase 2 visible in Detail Modal */}
              {selectedReturnItem?._cardType === 'split' && ['pending', 'submitted', 'initiated', 'store_accepted'].includes(String(selectedReturnItem?.status || '').toLowerCase().trim()) && (() => {
                const isSuperOrCompanyAdmin = isTrueSuperOrCompanyAdmin(currentUser);
                const isStore = isAssignedStoreUser(currentUser, selectedReturnItem);
                const curUId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
                const splitReqId = String(selectedReturnItem?.requester?._id || selectedReturnItem?.requester?.id || selectedReturnItem?.requester || '');
                const isSplitRequester = Boolean(curUId && splitReqId && curUId === splitReqId);
                if (isSplitRequester || (!isStore && !isSuperOrCompanyAdmin)) return null;

                const isP2 = String(selectedReturnItem.status || '').toLowerCase().trim() === 'store_accepted';
                return renderDetailPhaseSection({
                  isP2,
                  isPendingTallySync: isPhase1PendingSync(selectedReturnItem),
                  completedHeadline: `Phase 1 Completed · Tally Voucher ${selectedReturnItem.tallyVoucherNumber || 'Generated'}`,
                  completedSubtext: 'Proceed to Phase 2 to scan the printed barcode sticker and finalize custody.',
                  phase1Title: 'Phase 1: Approve Split & Post Journal',
                  phase1Sub: 'Accept request and generate Tally Stock Journal',
                  phase2Title: 'Phase 2: Scan & Assign Barcode',
                  phase2Sub: 'Scan child barcode stickers to activate lot',
                  phase2LockedTitle: 'Phase 2: Assign Barcode (Locked)',
                  rejectTitle: 'Reject Split Request',
                  onPhase1: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'approve', 'Phase 1: Accept Split & Tally Stock Journal', 1);
                  },
                  onPhase2: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'approve', 'Phase 2: Barcode Assignment', 2);
                  },
                  onPhase2Locked: () => {
                    Alert.alert(
                      'Phase 1 Required First',
                      'Please complete Phase 1 Store Acceptance first. This will automatically post the Tally Stock Journal voucher before barcode assignment.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Start Phase 1 Now',
                          onPress: () => {
                            const targetItem = selectedReturnItem;
                            setReturnDetailModalVisible(false);
                            handleOpenActionModal(targetItem, 'approve', 'Phase 1: Accept Split & Tally Stock Journal', 1);
                          },
                        },
                      ]
                    );
                  },
                  onReject: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'reject', 'Reject Split Request');
                  },
                });
              })()}

              {/* Exchange Action: Both Phase 1 and Phase 2 visible in Detail Modal */}
              {selectedReturnItem?._cardType === 'exchange' && ['pending', 'store_accepted'].includes(String(selectedReturnItem?.status || '').toLowerCase().trim()) && (() => {
                const isSuperOrCompanyAdmin = isTrueSuperOrCompanyAdmin(currentUser);
                const isStore = isAssignedStoreUser(currentUser, selectedReturnItem);
                const curUserId = String(currentUser?._id || currentUser?.id || '');
                const curUserEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
                const reqId = String(selectedReturnItem.requester?._id || selectedReturnItem.requester?.id || selectedReturnItem.requester || '');
                const reqEmpId = String(selectedReturnItem.requester?.employeeId || '');
                const isRequester = (curUserId && reqId && curUserId === reqId) || (curUserEmpId && reqId && curUserEmpId === reqId) || (curUserEmpId && reqEmpId && curUserEmpId === reqEmpId);
                if ((!isStore && !isSuperOrCompanyAdmin) || isRequester) return null;

                const isP2 = String(selectedReturnItem.status || '').toLowerCase().trim() === 'store_accepted';
                return renderDetailPhaseSection({
                  isP2,
                  isPendingTallySync: isPhase1PendingSync(selectedReturnItem),
                  completedHeadline: `Phase 1 Completed · Tally Voucher ${selectedReturnItem.tallyVoucherNumber || 'Generated'}`,
                  completedSubtext: 'Proceed to Phase 2 to scan the replacement barcode and finalize exchange.',
                  phase1Title: 'Phase 1: Accept Exchange & Post Voucher',
                  phase1Sub: 'Approve exchange and generate Tally voucher',
                  phase2Title: 'Phase 2: Scan Replacement Barcode',
                  phase2Sub: 'Scan and assign replacement barcode serial',
                  phase2LockedTitle: 'Phase 2: Scan Barcode (Locked)',
                  rejectTitle: 'Reject Exchange Request',
                  onPhase1: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'approve', 'Phase 1: Accept Exchange & Tally Voucher', 1);
                  },
                  onPhase2: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'approve', 'Phase 2: Exchange Barcode Assignment', 2);
                  },
                  onPhase2Locked: () => {
                    Alert.alert(
                      'Phase 1 Required First',
                      'Please complete Phase 1 Store Acceptance first. This will automatically post the Tally voucher before barcode assignment.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Start Phase 1 Now',
                          onPress: () => {
                            const targetItem = selectedReturnItem;
                            setReturnDetailModalVisible(false);
                            handleOpenActionModal(targetItem, 'approve', 'Phase 1: Accept Exchange & Tally Voucher', 1);
                          },
                        },
                      ]
                    );
                  },
                  onReject: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'reject', 'Reject Exchange Request');
                  },
                });
              })()}

              {/* Merge Action: Both Phase 1 and Phase 2 visible in Detail Modal */}
              {selectedReturnItem?._cardType === 'merge' && ['pending', 'store_accepted'].includes(String(selectedReturnItem?.status || '').toLowerCase().trim()) && (() => {
                const isSuperOrCompanyAdmin = isTrueSuperOrCompanyAdmin(currentUser);
                const isStore = isAssignedStoreUser(currentUser, selectedReturnItem);
                const curUserId = String(currentUser?._id || currentUser?.id || '');
                const curUserEmpId = String(currentUser?.employeeId || currentUser?.user?.employeeId || '');
                const reqId = String(selectedReturnItem.requester?._id || selectedReturnItem.requester?.id || selectedReturnItem.requester || '');
                const reqEmpId = String(selectedReturnItem.requester?.employeeId || '');
                const isRequester = (curUserId && reqId && curUserId === reqId) || (curUserEmpId && reqId && curUserEmpId === reqId) || (curUserEmpId && reqEmpId && curUserEmpId === reqEmpId);
                if ((!isStore && !isSuperOrCompanyAdmin) || isRequester) return null;

                const is2Phase = selectedReturnItem.parentBarcodeMode === 'new';
                if (!is2Phase) {
                  return (
                    <View style={styles.detailPhaseCard}>
                      <TouchableOpacity
                        style={styles.detailPhaseBtnGreen}
                        activeOpacity={0.85}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'approve', 'Approve Merge Request');
                        }}
                      >
                        <View style={styles.detailPhaseBtnIconWrap}>
                          <GitMerge size={18} color="#ffffff" />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.detailPhaseBtnTitle}>Approve Merge Request</Text>
                          <Text style={styles.detailPhaseBtnSub}>Merge into existing parent barcode</Text>
                        </View>
                        <Text style={styles.detailPhaseBtnArrow}>➔</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.detailPhaseRejectBtn}
                        activeOpacity={0.8}
                        onPress={() => {
                          const targetItem = selectedReturnItem;
                          setReturnDetailModalVisible(false);
                          handleOpenActionModal(targetItem, 'reject', 'Reject Merge Request');
                        }}
                      >
                        <XCircle size={16} color="#dc2626" />
                        <Text style={styles.detailPhaseRejectText}>Reject Merge Request</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                const isP2 = String(selectedReturnItem.status || '').toLowerCase().trim() === 'store_accepted';
                return renderDetailPhaseSection({
                  isP2,
                  isPendingTallySync: isPhase1PendingSync(selectedReturnItem),
                  completedHeadline: 'Phase 1 Completed · Stock Journal Registered',
                  completedSubtext: 'Proceed to Phase 2 to assign the master barcode sticker.',
                  phase1Title: 'Phase 1: Accept Merge & Post Voucher',
                  phase1Sub: 'Approve merge and generate Tally Stock Journal',
                  phase2Title: 'Phase 2: Assign Master Barcode',
                  phase2Sub: 'Scan or enter the master barcode sticker',
                  phase2LockedTitle: 'Phase 2: Assign Barcode (Locked)',
                  rejectTitle: 'Reject Merge Request',
                  onPhase1: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'approve', 'Phase 1: Accept Merge & Tally Voucher', 1);
                  },
                  onPhase2: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'approve', 'Phase 2: Merge Barcode Assignment', 2);
                  },
                  onPhase2Locked: () => {
                    Alert.alert(
                      'Phase 1 Required First',
                      'Please complete Phase 1 Store Acceptance first. This will automatically post the Tally voucher before barcode assignment.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Start Phase 1 Now',
                          onPress: () => {
                            const targetItem = selectedReturnItem;
                            setReturnDetailModalVisible(false);
                            handleOpenActionModal(targetItem, 'approve', 'Phase 1: Accept Merge & Tally Voucher', 1);
                          },
                        },
                      ]
                    );
                  },
                  onReject: () => {
                    const targetItem = selectedReturnItem;
                    setReturnDetailModalVisible(false);
                    handleOpenActionModal(targetItem, 'reject', 'Reject Merge Request');
                  },
                });
              })()}

              <TouchableOpacity
                style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#2563eb', borderRadius: 12, paddingVertical: 12 }}
                onPress={() => {
                  setReturnDetailModalVisible(false);
                  if (selectedReturnItem) {
                    handleNavigateToDetails(selectedReturnItem);
                  }
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: 'bold', color: '#ffffff' }}>Open Full Material Detail Screen ➔</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Fullscreen Zoomable Photo Preview Modal */}
      <MaterialImageZoomModal
        visible={Boolean(previewPhotoUrl)}
        uri={previewPhotoUrl}
        title={previewPhotoTitle || 'Photo Preview'}
        onClose={() => setPreviewPhotoUrl(null)}
      />

      {/* Fullscreen In-App PDF Preview Modal */}
      <PdfPreviewModal
        visible={Boolean(previewPdfFile?.url)}
        url={previewPdfFile?.url || ''}
        name={previewPdfFile?.name || 'Document.pdf'}
        onClose={() => setPreviewPdfFile(null)}
      />

      {/* Barcode Scanner Modal for Store Approval Scan Only (Top Level) */}
      <BarcodeScannerModal
        visible={scannerVisible}
        onClose={() => {
          setScannerVisible(false);
          setActiveScanningChildIndex(null);
        }}
        onScanSuccess={(code) => {
          if (code) {
            const clean = String(code).trim().toUpperCase();
            if (activeScanningChildIndex !== null && activeScanningChildIndex !== undefined) {
              setChildScannedBarcodes((prev) => ({
                ...prev,
                [activeScanningChildIndex]: clean,
              }));
              if (activeScanningChildIndex === 0) {
                setActionNewBarcode(clean);
              }
              setActiveScanningChildIndex(null);
            } else {
              setActionNewBarcode(clean);
              setChildScannedBarcodes((prev) => ({
                ...prev,
                0: clean,
              }));
            }
          }
          setScannerVisible(false);
        }}
        title={
          modalItem?._cardType === 'split'
            ? activeScanningChildIndex !== null && modalItem
              ? `Scan Barcode: ${getSplitChildItems(modalItem)[activeScanningChildIndex]?.materialName || `Child #${activeScanningChildIndex + 1}`}`
              : 'Scan Split Barcode Sticker'
            : 'Scan Replacement Barcode'
        }
      />

      {/* Store Task Escalate Modal */}
      <Modal
        visible={escalateVisible}
        transparent
        animationType="slide"
        onRequestClose={() => {
          setEscalateVisible(false);
          setSelectedEscalateEmployee(null);
        }}
      >
        <View style={styles.escalateOverlay}>
          <View style={styles.escalateSheet}>
            <View style={styles.escalateHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.escalateTitle}>
                  Store {escalateTaskType === 'DISPATCH' ? 'Dispatch' : 'Return'} Task
                </Text>
                <Text style={styles.escalateSub}>
                  Process yourself or escalate to a Store Employee
                </Text>
              </View>
              <TouchableOpacity
                style={styles.modalCloseIconBtn}
                onPress={() => {
                  setEscalateVisible(false);
                  setSelectedEscalateEmployee(null);
                  setEscalateProcessingMyself(false);
                  setEscalateSubmittingAssign(false);
                }}
              >
                <X size={18} color="#64748b" />
              </TouchableOpacity>
            </View>

            {/* Quick Process Myself Card */}
            <TouchableOpacity
              style={[
                styles.escalateSelfBtn,
                (escalateProcessingMyself || escalateSubmittingAssign) && { opacity: 0.6 },
              ]}
              activeOpacity={0.82}
              disabled={escalateProcessingMyself || escalateSubmittingAssign}
              onPress={async () => {
                if (!selectedTxnForEscalate) return;
                try {
                  setEscalateProcessingMyself(true);
                  const currentUserIdStr = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
                  const isReturnEsc = escalateTaskType === 'RETURN';
                  const targetReturnId = isReturnEsc ? (selectedTxnForEscalate.returnIds ? selectedTxnForEscalate.returnIds[0] : (selectedTxnForEscalate._id || null)) : null;
                  const targetReturnIds = isReturnEsc ? (selectedTxnForEscalate.returnIds || (targetReturnId ? [targetReturnId] : [])) : [];
                  const escRes = await materialApi.escalateStoreTask({
                    transactionId: selectedTxnForEscalate.transactionId || selectedTxnForEscalate._id,
                    taskType: escalateTaskType,
                    ...(isReturnEsc ? { returnId: targetReturnId, returnIds: targetReturnIds } : {}),
                    assignedTo: currentUserIdStr
                  });
                  setEscalateVisible(false);

                  // Navigate based on type
                  if (escalateTaskType === 'DISPATCH') {
                    const targetId = selectedTxnForEscalate._id || selectedTxnForEscalate.transactionId;
                    navigation.navigate('StoreDispatchScreen', {
                      id: targetId,
                      fromProcessMyself: true,
                      isStoreTeamLead: true,
                      storeTaskId: escRes?.data?._id || null
                    });
                  } else {
                    const targetTxnId = selectedTxnForEscalate.transactionId || targetReturnId;
                    navigation.navigate('ReceivingFormScreen', {
                      id: targetTxnId,
                      transactionId: selectedTxnForEscalate.transactionId,
                      returnId: targetReturnId,
                      returnIds: selectedTxnForEscalate.returnIds,
                      barcode: selectedTxnForEscalate.barcode,
                      barcodes: selectedTxnForEscalate.barcodes || (selectedTxnForEscalate.barcode ? [selectedTxnForEscalate.barcode] : []),
                      mode: 'store-return',
                      itemData: selectedTxnForEscalate,
                      fromProcessMyself: true,
                      isStoreTeamLead: true,
                      storeTaskId: escRes?.data?._id || null
                    });
                  }
                } catch (err) {
                  Alert.alert('Error', err.message);
                } finally {
                  setEscalateProcessingMyself(false);
                }
              }}
            >
              {escalateProcessingMyself ? (
                <ActivityIndicator color="#15803d" />
              ) : (
                <View style={{ flex: 1 }}>
                  <Text style={styles.escalateSelfTitle}>Process Myself (Store TL)</Text>
                  <Text style={styles.escalateSelfSub}>
                    Opens {escalateTaskType === 'DISPATCH' ? 'Store Dispatch' : 'Store Return'} form directly
                  </Text>
                </View>
              )}
              {!escalateProcessingMyself ? (
                <Text style={styles.escalateSelfArrow}>➔</Text>
              ) : null}
            </TouchableOpacity>

            <View style={styles.escalateDividerRow}>
              <View style={styles.escalateDividerLine} />
              <Text style={styles.escalateDividerText}>OR ESCALATE TO STORE STAFF</Text>
              <View style={styles.escalateDividerLine} />
            </View>

            <ScrollView style={styles.escalateList} showsVerticalScrollIndicator>
              {usersList.filter(e => !String(e.fullName || e.name || '').toLowerCase().includes('gokul')).map(e => {
                const empId = e._id || e.id;
                const isSelected = selectedEscalateEmployee === empId;
                return (
                  <TouchableOpacity
                    key={empId}
                    style={[styles.escalateEmpRow, isSelected && styles.escalateEmpRowActive]}
                    activeOpacity={0.8}
                    onPress={() => setSelectedEscalateEmployee(empId)}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.escalateEmpName, isSelected && styles.escalateEmpNameActive]}>
                        {e.fullName || e.name}
                      </Text>
                      <Text style={styles.escalateEmpRole}>
                        {e.designation || e.role || 'Store Employee'}
                      </Text>
                    </View>
                    <View style={[styles.escalateRadio, isSelected && styles.escalateRadioActive]}>
                      {isSelected ? <View style={styles.escalateRadioDot} /> : null}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={styles.escalateFooterRow}>
              <TouchableOpacity
                style={styles.cancelModalBtn}
                onPress={() => {
                  setEscalateVisible(false);
                  setSelectedEscalateEmployee(null);
                  setEscalateProcessingMyself(false);
                  setEscalateSubmittingAssign(false);
                }}
              >
                <Text style={styles.cancelModalBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.escalateAssignBtn,
                  (!selectedEscalateEmployee || escalateProcessingMyself || escalateSubmittingAssign) && { opacity: 0.5 },
                ]}
                disabled={!selectedEscalateEmployee || escalateProcessingMyself || escalateSubmittingAssign}
                onPress={async () => {
                  if (!selectedTxnForEscalate || !selectedEscalateEmployee) return;
                  const emp = usersList.find(u => (u._id || u.id) === selectedEscalateEmployee);
                  try {
                    setEscalateSubmittingAssign(true);
                    const isReturnEsc = escalateTaskType === 'RETURN';
                    const targetReturnId = isReturnEsc ? (selectedTxnForEscalate.returnIds ? selectedTxnForEscalate.returnIds[0] : (selectedTxnForEscalate._id || null)) : null;
                    const targetReturnIds = isReturnEsc ? (selectedTxnForEscalate.returnIds || (targetReturnId ? [targetReturnId] : [])) : [];
                    await materialApi.escalateStoreTask({
                      transactionId: selectedTxnForEscalate.transactionId || selectedTxnForEscalate._id,
                      taskType: escalateTaskType,
                      ...(isReturnEsc ? { returnId: targetReturnId, returnIds: targetReturnIds } : {}),
                      assignedTo: selectedEscalateEmployee
                    });
                    setEscalateVisible(false);
                    Alert.alert('Success', `Task escalated to ${emp?.fullName || emp?.name || 'Selected Employee'}.`);
                    fetchApprovals();
                  } catch (err) {
                    Alert.alert('Error', err.message);
                  } finally {
                    setEscalateSubmittingAssign(false);
                  }
                }}
              >
                {escalateSubmittingAssign ? (
                  <ActivityIndicator color="#ffffff" size="small" />
                ) : (
                  <Text style={styles.confirmModalBtnText}>Assign Store Task</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Material Module Footer */}
      <MaterialModuleFooter navigation={navigation} currentScreen="pending" />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f1f5f9',
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  topFilterContainer: {
    backgroundColor: '#ffffff',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    gap: 8,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 10,
  },
  searchInput: {
    flex: 1,
    height: 40,
    fontSize: 13,
    color: '#0f172a',
    marginLeft: 6,
  },
  tabRow: {
    flexDirection: 'row',
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    padding: 3,
    gap: 4,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 8,
  },
  tabBtnActive: {
    backgroundColor: '#4f46e5',
  },
  tabBtnInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  tabBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#475569',
  },
  tabBtnTextActive: {
    color: '#ffffff',
    fontWeight: '800',
  },
  tabCountBadge: {
    backgroundColor: '#e2e8f0',
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
    minWidth: 22,
    alignItems: 'center',
  },
  tabCountBadgeActive: {
    backgroundColor: 'rgba(255,255,255,0.24)',
  },
  tabCountText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#334155',
  },
  tabCountTextActive: {
    color: '#ffffff',
  },
  chipsScroll: {
    flexDirection: 'row',
    marginVertical: 4,
  },
  typeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#f8fafc',
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 6,
    marginRight: 6,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  typeChipActive: {
    backgroundColor: '#eef2ff',
    borderColor: '#4f46e5',
  },
  typeChipText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#475569',
  },
  typeChipTextActive: {
    color: '#312e81',
    fontWeight: '700',
  },
  chipCountPill: {
    backgroundColor: '#e2e8f0',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
    minWidth: 19,
    alignItems: 'center',
  },
  chipCountPillActive: {
    backgroundColor: '#4f46e5',
  },
  chipCountText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#475569',
  },
  chipCountTextActive: {
    color: '#ffffff',
  },
  escalateOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'flex-end',
  },
  escalateSheet: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 22,
    maxHeight: '82%',
  },
  escalateHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 14,
  },
  escalateTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0f172a',
  },
  escalateSub: {
    fontSize: 12.5,
    color: '#64748b',
    marginTop: 2,
  },
  escalateSelfBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#f0fdf4',
    borderWidth: 1.5,
    borderColor: '#86efac',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  escalateSelfTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#166534',
  },
  escalateSelfSub: {
    fontSize: 11.5,
    color: '#15803d',
    marginTop: 2,
  },
  escalateSelfArrow: {
    fontSize: 16,
    fontWeight: '800',
    color: '#16a34a',
  },
  escalateDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginVertical: 14,
  },
  escalateDividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: '#e2e8f0',
  },
  escalateDividerText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#64748b',
    letterSpacing: 0.5,
  },
  escalateList: {
    maxHeight: 240,
    marginBottom: 14,
  },
  escalateEmpRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 11,
    paddingHorizontal: 13,
    paddingVertical: 11,
    marginBottom: 8,
    gap: 10,
  },
  escalateEmpRowActive: {
    backgroundColor: '#eef2ff',
    borderColor: '#4f46e5',
  },
  escalateEmpName: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#0f172a',
  },
  escalateEmpNameActive: {
    color: '#312e81',
  },
  escalateEmpRole: {
    fontSize: 11.5,
    color: '#64748b',
    marginTop: 1,
  },
  escalateRadio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: '#cbd5e1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  escalateRadioActive: {
    borderColor: '#4f46e5',
  },
  escalateRadioDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#4f46e5',
  },
  escalateFooterRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  escalateAssignBtn: {
    flex: 1.6,
    height: 46,
    borderRadius: 11,
    backgroundColor: '#4f46e5',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  listContent: {
    padding: 14,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 8,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  typeBadgeRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  cardTypeTitle: {
    flexShrink: 1,
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0f172a',
  },
  divider: {
    height: 1,
    backgroundColor: '#f1f5f9',
    marginVertical: 2,
  },
  cardBody: {
    gap: 4,
  },
  bodyTextMain: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#0f172a',
  },
  bodyTextSub: {
    fontSize: 12,
    color: '#64748b',
  },
  remarksText: {
    fontSize: 11.5,
    fontStyle: 'italic',
    color: '#475569',
    marginTop: 2,
  },
  statusLineText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#2563eb',
    marginTop: 3,
    marginBottom: 2,
  },
  actionBtnRow: {
    width: '100%',
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    paddingTop: 10,
    marginTop: 4,
  },
  actionPairRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    width: '100%',
  },
  miniBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 40,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    gap: 6,
  },
  miniBtnPrimary: {
    backgroundColor: '#16a34a',
    shadowColor: '#16a34a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 4,
    elevation: 2,
  },
  miniBtnBlue: {
    backgroundColor: '#4f46e5',
    shadowColor: '#4f46e5',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 4,
    elevation: 2,
  },
  miniBtnAmber: {
    backgroundColor: '#d97706',
  },
  miniBtnDangerOutline: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  miniBtnSlateOutline: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 38,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    gap: 6,
    paddingHorizontal: 12,
  },
  miniBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#ffffff',
  },
  miniBtnDangerText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#dc2626',
  },
  miniBtnSlateText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#475569',
  },
  statusNoticeAmber: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    gap: 6,
  },
  statusNoticeAmberText: {
    fontSize: 12,
    color: '#b45309',
    fontWeight: '700',
  },
  // Structured 2-Phase Stepper & Action Panel Styles
  phaseTrackerBox: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#dcfce7',
    borderRadius: 11,
    padding: 10,
    marginTop: 6,
    marginBottom: 4,
    gap: 7,
  },
  phaseTrackerBoxPhase2: {
    backgroundColor: '#faf5ff',
    borderColor: '#ddd6fe',
  },
  phaseStepperTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  phaseStepItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  phaseStepCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  phaseStepCircleActiveGreen: {
    backgroundColor: '#16a34a',
  },
  phaseStepCircleDone: {
    backgroundColor: '#059669',
  },
  phaseStepCircleActiveViolet: {
    backgroundColor: '#7c3aed',
  },
  phaseStepCircleLocked: {
    backgroundColor: '#e2e8f0',
  },
  phaseStepNum: {
    fontSize: 11,
    fontWeight: '800',
    color: '#ffffff',
  },
  phaseStepNumLocked: {
    color: '#64748b',
  },
  phaseStepLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  phaseStepLabelActiveGreen: {
    color: '#15803d',
  },
  phaseStepLabelDone: {
    color: '#047857',
  },
  phaseStepLabelActiveViolet: {
    color: '#6d28d9',
  },
  phaseStepLabelLocked: {
    color: '#94a3b8',
  },
  phaseStepConnector: {
    flex: 1,
    height: 2,
    borderRadius: 1,
    backgroundColor: '#e2e8f0',
  },
  phaseStepConnectorDone: {
    backgroundColor: '#10b981',
  },
  phaseStatusPill: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  phaseStatusPillGreen: {
    backgroundColor: '#dcfce7',
  },
  phaseStatusPillViolet: {
    backgroundColor: '#ede9fe',
  },
  phaseStatusPillText: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  phaseStatusPillTextGreen: {
    color: '#15803d',
  },
  phaseStatusPillTextViolet: {
    color: '#6d28d9',
  },
  phaseVoucherRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e9d5ff',
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  phaseVoucherText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#5b21b6',
  },
  phaseVoucherCode: {
    fontFamily: 'monospace',
    fontWeight: '800',
    color: '#4c1d95',
  },
  phaseHintText: {
    fontSize: 11,
    color: '#475569',
    lineHeight: 15,
  },
  phaseHintTextPhase2: {
    color: '#6d28d9',
  },
  phaseActionWrap: {
    width: '100%',
    gap: 8,
  },
  phaseBtnGrid: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    width: '100%',
  },
  phaseBtnPrimary: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
    borderRadius: 10,
    backgroundColor: '#16a34a',
    paddingHorizontal: 10,
    gap: 6,
    shadowColor: '#16a34a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 4,
    elevation: 2,
  },
  phaseBtnViolet: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
    borderRadius: 10,
    backgroundColor: '#7c3aed',
    paddingHorizontal: 10,
    gap: 6,
    shadowColor: '#7c3aed',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  phaseBtnDone: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
    borderRadius: 10,
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    paddingHorizontal: 10,
    gap: 6,
  },
  phaseBtnDoneText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#047857',
  },
  phaseBtnLocked: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 10,
    gap: 6,
  },
  phaseBtnStepBadge: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.24)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  phaseBtnStepBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#ffffff',
  },
  phaseBtnStepBadgeLocked: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  phaseBtnStepBadgeTextLocked: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748b',
  },
  phaseBtnPrimaryText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#ffffff',
  },
  phaseBtnLockedText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  phaseBtnReject: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 38,
    borderRadius: 10,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    gap: 6,
    paddingHorizontal: 12,
  },
  phaseBtnRejectText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#dc2626',
  },
  // Detail Modal Structured 2-Phase Workflow Card
  detailPhaseCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
  },
  detailPhaseCardPhase2: {
    borderColor: '#ddd6fe',
    backgroundColor: '#fdfcff',
  },
  detailPhaseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  detailPhaseHeaderTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
    letterSpacing: 0.6,
  },
  detailStepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  detailPhaseDoneBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    borderRadius: 10,
    padding: 10,
  },
  detailPhaseDoneTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#065f46',
  },
  detailPhaseDoneSub: {
    fontSize: 11.5,
    color: '#047857',
    marginTop: 2,
    lineHeight: 16,
  },
  detailPhaseBtnGreen: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#16a34a',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    shadowColor: '#16a34a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 5,
    elevation: 2,
  },
  detailPhaseBtnViolet: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#7c3aed',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    shadowColor: '#7c3aed',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 5,
    elevation: 2,
  },
  detailPhaseBtnIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailPhaseBtnTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#ffffff',
  },
  detailPhaseBtnSub: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.88)',
    marginTop: 1,
  },
  detailPhaseBtnArrow: {
    fontSize: 16,
    fontWeight: '800',
    color: '#ffffff',
  },
  detailPhaseBtnLocked: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  detailPhaseBtnIconLocked: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailPhaseBtnTitleLocked: {
    fontSize: 13,
    fontWeight: '700',
    color: '#64748b',
  },
  detailPhaseBtnSubLocked: {
    fontSize: 11,
    color: '#94a3b8',
    marginTop: 1,
  },
  detailPhaseRejectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 11,
    paddingVertical: 11,
  },
  detailPhaseRejectText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#dc2626',
  },
  modalCloseIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalPhaseStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  emptyBox: {
    padding: 40,
    alignItems: 'center',
    gap: 12,
  },
  emptyText: {
    color: '#94a3b8',
    fontSize: 14,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 18,
    gap: 10,
    maxHeight: '90%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  modalSubtitle: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748b',
    letterSpacing: 0.5,
  },
  modalInput: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    height: 42,
    fontSize: 13,
    color: '#0f172a',
  },
  modalPickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    height: 42,
  },
  dropdownListContainer: {
    maxHeight: 230,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
  },
  dropdownItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  dropdownItemActive: {
    backgroundColor: '#eff6ff',
  },
  dropdownItemText: {
    fontSize: 13,
    color: '#334155',
  },
  dropdownItemTextActive: {
    color: '#2563eb',
    fontWeight: '700',
  },
  modalTextArea: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 10,
    fontSize: 13,
    color: '#0f172a',
    minHeight: 60,
    textAlignVertical: 'top',
  },
  modalBtnRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 10,
    marginTop: 8,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  cancelModalBtn: {
    flex: 0.42,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelModalBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  confirmModalBtn: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#16a34a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmModalBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#ffffff',
    textAlign: 'center',
  },
  modalHeaderStyle: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  modalSectionCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 8,
  },
  modalSectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 4,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: '#f8fafc',
    paddingVertical: 4,
  },
  detailLabel: {
    fontSize: 12,
    color: '#64748b',
    fontWeight: '600',
  },
  detailValue: {
    fontSize: 12,
    color: '#1e293b',
    fontWeight: '600',
  },
  detailValueBold: {
    fontSize: 12,
    color: '#0f172a',
    fontWeight: '800',
  },
  rejectionBanner: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 10,
    padding: 12,
    gap: 4,
  },
  rejectionBannerTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#b91c1c',
  },
  rejectionBannerText: {
    fontSize: 12,
    color: '#991b1b',
    fontWeight: '600',
    lineHeight: 17,
  },
  barcodeTag: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  barcodeTagText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1d4ed8',
  },
  photoThumb: {
    width: 100,
    height: 100,
    borderRadius: 10,
    marginRight: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f1f5f9',
  },
  historyPaginationBar: {
    marginTop: 10,
    marginBottom: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  historyPaginationInfo: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#475569',
    flex: 1,
  },
  historyPaginationBtns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  historyPageBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  historyPageBtnDisabled: {
    opacity: 0.45,
  },
  historyPageBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#1e293b',
  },
  historyPageBtnTextDisabled: {
    color: '#94a3b8',
  },
  historyPageNumPill: {
    minWidth: 32,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#2563eb',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  historyPageNumText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#ffffff',
  },
});

export default PendingTransactionsScreen;
