import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ArrowRightLeft,
  Building,
  Calendar,
  Camera,
  CheckSquare,
  ChevronRight,
  CircleCheck,
  CircleX,
  Clock,
  Edit,
  Eye,
  FileText,
  GitMerge,
  Image as ImageIcon,
  Package,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
  Truck,
  User,
  X
} from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import PdfPreviewModal from '../../hr/expense/components/PdfPreviewModal';
import { getFullProfileImageUrl, resolveProofImageUrl } from '../../../utils/imageUrl';
import materialApi from '../api/materialApi';
import GeoCameraModal from '../components/GeoCameraModal';
import MaterialHeader from '../components/MaterialHeader';
import MaterialImageZoomModal, { isImageAttachment } from '../components/MaterialImageZoomModal';
import MaterialModuleFooter from '../components/MaterialModuleFooter';
import StatusBadge from '../components/StatusBadge';
import { formatIndianDate, formatIndianDateTime } from '../utils/dateFormat';

const resolveMaterialDocUrl = (entry) => {
  if (!entry) return '';
  const raw = typeof entry === 'string'
    ? entry
    : (entry.url || entry.uri || entry.secure_url || entry.fileUrl || entry.path || '');
  const trimmed = String(raw || '').trim();
  if (
    !trimmed ||
    trimmed === 'null' ||
    trimmed === 'undefined' ||
    trimmed.toUpperCase() === 'N/A' ||
    trimmed === '[object Object]'
  ) {
    return '';
  }
  const hasValidScheme = /^(https?:\/\/|file:\/\/|content:\/\/|data:|\/|uploads\/)/i.test(trimmed);
  if (!hasValidScheme) return '';
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('uploads/')) {
    return getFullProfileImageUrl(trimmed) || trimmed;
  }
  return resolveProofImageUrl(trimmed) || getFullProfileImageUrl(trimmed) || trimmed;
};

const getBarcodeStatusChipStyle = (rawStatus) => {
  const s = String(rawStatus || '').trim().toLowerCase();
  switch (s) {
    case 'active':
    case 'issued':
      return { label: 'Active', bg: '#dcfce7', text: '#15803d', border: '#bbf7d0' };
    case 'returned':
      return { label: 'Returned', bg: '#f1f5f9', text: '#475569', border: '#cbd5e1' };
    case 'closed':
      return { label: 'Closed', bg: '#e2e8f0', text: '#334155', border: '#cbd5e1' };
    case 'invoice':
      return { label: 'Invoiced', bg: '#ede9fe', text: '#6d28d9', border: '#ddd6fe' };
    case 'exchanged':
      return { label: 'Exchanged', bg: '#f3e8ff', text: '#7c3aed', border: '#d8b4fe' };
    case 'merged':
      return { label: 'Merged', bg: '#faf5ff', text: '#7e22ce', border: '#e9d5ff' };
    case 'split':
      return { label: 'Split', bg: '#e0f2fe', text: '#0284c7', border: '#bae6fd' };
    case 'cancelled':
    case 'rejected':
      return { label: s === 'cancelled' ? 'Cancelled' : 'Rejected', bg: '#fee2e2', text: '#dc2626', border: '#fecaca' };
    case 'transfer pending':
      return { label: 'Transfer Pending', bg: '#ffedd5', text: '#c2410c', border: '#fed7aa' };
    case 'return pending':
      return { label: 'Return Pending', bg: '#fef3c7', text: '#b45309', border: '#fde68a' };
    case 'split pending':
      return { label: 'Split Pending', bg: '#e0f2fe', text: '#0369a1', border: '#bae6fd' };
    case 'exchange pending':
      return { label: 'Exchange Pending', bg: '#f5f3ff', text: '#7c3aed', border: '#ddd6fe' };
    case 'close pending':
      return { label: 'Conv Pending', bg: '#fef3c7', text: '#b45309', border: '#fde68a' };
    case 'merge pending':
      return { label: 'Merge Pending', bg: '#f3e8ff', text: '#7e22ce', border: '#d8b4fe' };
    case 'pending_acceptance':
      return { label: 'Pending Hand-off', bg: '#ffedd5', text: '#ea580c', border: '#fed7aa' };
    case 'pending':
      return { label: 'Pending', bg: '#fff7ed', text: '#ea580c', border: '#fed7aa' };
    default:
      return {
        label: rawStatus ? String(rawStatus).replace(/_/g, ' ') : 'Active',
        bg: '#f1f5f9',
        text: '#475569',
        border: '#cbd5e1',
      };
  }
};

const resolveMaterialDocName = (entry, fallback = 'Document') => {
  if (entry && typeof entry === 'object' && entry.name) return String(entry.name).trim();
  const url = resolveMaterialDocUrl(entry);
  if (!url) return fallback;
  try {
    const clean = decodeURIComponent(url.split('/').pop().split('?')[0] || '');
    return clean || fallback;
  } catch (_) {
    return fallback;
  }
};

const isNonPdfRawDoc = (entry) => {
  if (!entry) return false;
  const url = resolveMaterialDocUrl(entry).toLowerCase();
  const name = resolveMaterialDocName(entry, '').toLowerCase();
  const mime = typeof entry === 'object' ? String(entry.mime || entry.mimeType || entry.type || '').toLowerCase() : '';
  return (
    /\.(doc|docx|xls|xlsx|csv|txt|ppt|pptx|zip)($|\?)/i.test(name) ||
    /\.(doc|docx|xls|xlsx|csv|txt|ppt|pptx|zip)($|\?)/i.test(url) ||
    /msword|wordprocessingml|spreadsheetml|excel|csv|plain/i.test(mime)
  );
};

const isMaterialPdfDoc = (entry) => {
  if (!entry || isNonPdfRawDoc(entry)) return false;
  const url = resolveMaterialDocUrl(entry).toLowerCase();
  const name = resolveMaterialDocName(entry, '').toLowerCase();
  const mime = typeof entry === 'object' ? String(entry.mime || entry.mimeType || entry.type || '').toLowerCase() : '';
  return mime.includes('pdf') || /\.pdf($|\?)/i.test(name) || /\.pdf($|\?)/i.test(url) || (/\/raw\/upload\//i.test(url) && !isImageAttachment(entry));
};

const MaterialDocTile = ({ url, label, labelColor = '#2563eb', isPdf, isOtherDoc = false, onOpenImage, onOpenPdf }) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [url]);

  if (!url) return null;

  const showAsPdf = isPdf || (imgFailed && /\/raw\/upload\/|\.pdf($|\?)/i.test(url));

  return (
    <TouchableOpacity
      style={{ alignItems: 'center', width: 94, gap: 6 }}
      onPress={() => {
        if (showAsPdf) {
          onOpenPdf({ url, name: label || 'Document.pdf' });
        } else if (isOtherDoc || imgFailed) {
          Linking.openURL(url).catch(() => onOpenPdf({ url, name: label || 'Document' }));
        } else {
          onOpenImage(url, label || 'Document View');
        }
      }}
      activeOpacity={0.85}
    >
      <View
        style={{
          width: 88,
          height: 88,
          borderRadius: 10,
          overflow: 'hidden',
          borderWidth: 1,
          borderColor: showAsPdf ? '#fecaca' : isOtherDoc ? '#bfdbfe' : '#cbd5e1',
          backgroundColor: showAsPdf ? '#fef2f2' : isOtherDoc ? '#eff6ff' : '#f1f5f9',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {showAsPdf ? (
          <View style={{ alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <FileText size={28} color="#dc2626" />
            <View style={{ backgroundColor: '#dc2626', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 }}>
              <Text style={{ color: '#ffffff', fontSize: 9, fontWeight: '800' }}>PDF</Text>
            </View>
          </View>
        ) : isOtherDoc ? (
          <View style={{ alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            <FileText size={28} color="#2563eb" />
            <View style={{ backgroundColor: '#2563eb', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 }}>
              <Text style={{ color: '#ffffff', fontSize: 9, fontWeight: '800' }}>DOC</Text>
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
            <FileText size={24} color="#475569" />
            <Text style={{ fontSize: 9, color: '#475569', fontWeight: '700' }}>Open File</Text>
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

const MaterialDetailScreen = ({ route, navigation }) => {
  const { id, initialTxn } = route.params || {};
  const [currentUser, setCurrentUser] = useState(null);
  const [txn, setTxn] = useState(initialTxn || null);
  const [barcodes, setBarcodes] = useState([]);
  const [loading, setLoading] = useState(!initialTxn);
  const [actionLoading, setActionLoading] = useState(false);
  const [geoModalVisible, setGeoModalVisible] = useState(false);
  const [activeTab, setActiveTab] = useState('materials');
  const [previewModalUrl, setPreviewModalUrl] = useState(null);
  const [previewModalTitle, setPreviewModalTitle] = useState('Document View');
  const [previewPdfFile, setPreviewPdfFile] = useState(null);

  // Return Multiple Material Modal States matching ReturnMultiple.jsx
  const [returnMultipleModalVisible, setReturnMultipleModalVisible] = useState(false);
  const [selectedBarcodesToReturn, setSelectedBarcodesToReturn] = useState([]);
  const [returnReason, setReturnReason] = useState('Job Completed');
  const [returnCondition, setReturnCondition] = useState('good');
  const [returnRemarks, setReturnRemarks] = useState('');
  const [returnMethod, setReturnMethod] = useState('direct');
  const [handlersList, setHandlersList] = useState([]);
  const [selectedHandlerId, setSelectedHandlerId] = useState('');
  const [otherHandlerName, setOtherHandlerName] = useState('');
  const [returnGeoPayload, setReturnGeoPayload] = useState(null);
  const [returnGeoCameraVisible, setReturnGeoCameraVisible] = useState(false);
  const [returnSubmitting, setReturnSubmitting] = useState(false);

  // Pending Actions Tracking for Barcodes
  const [hasPendingReturn, setHasPendingReturn] = useState(false);
  const [hasPendingMerge, setHasPendingMerge] = useState(false);
  const [hasPendingClose, setHasPendingClose] = useState(false);
  const [pendingReturnsList, setPendingReturnsList] = useState([]);
  const [pendingMergesList, setPendingMergesList] = useState([]);
  const [pendingClosesList, setPendingClosesList] = useState([]);
  const [pendingTallyVouchers, setPendingTallyVouchers] = useState([]);
  const [syncingVoucherId, setSyncingVoucherId] = useState(null);

  useEffect(() => {
    loadUser();
    fetchDetails();
    const unsubscribe = navigation?.addListener ? navigation.addListener('focus', () => {
      fetchDetails();
    }) : null;
    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [id, navigation]);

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

  const fetchDetails = async () => {
    try {
      if (!txn) setLoading(true);
      if (id) {
        const res = await materialApi.getTransactionById(id);
        if (res && res.success !== false) {
          const txnData = res.data || res.transaction || res;
          if (txnData && (txnData.transactionId || txnData._id || txnData.materials)) {
            setTxn(txnData);
          }
          setPendingTallyVouchers(
            Array.isArray(res.pendingTallyVouchers)
              ? res.pendingTallyVouchers
              : (Array.isArray(txnData?.pendingTallyVouchers) ? txnData.pendingTallyVouchers : [])
          );
          let allBc = res.barcodes || [];
          if (txnData?.transactionId) {
            try {
              const bRes = await materialApi.getBarcodesByTransaction(txnData.transactionId);
              if (bRes && Array.isArray(bRes.barcodes) && bRes.barcodes.length > 0) {
                allBc = bRes.barcodes;
              }
              if (bRes) {
                setHasPendingReturn(Boolean(bRes.hasPendingReturn));
                setHasPendingMerge(Boolean(bRes.hasPendingMerge));
                setHasPendingClose(Boolean(bRes.hasPendingClose));
                setPendingReturnsList(bRes.pendingReturns || []);
                setPendingMergesList(bRes.pendingMerges || []);
                setPendingClosesList(bRes.pendingCloses || []);
              }
            } catch (err) {
              // fallback
            }
          }
          setBarcodes(allBc);
          if (allBc.length > 0) {
            // Auto-sync status: If all barcodes are merged, returned, or closed, transaction is Closed
            if (txnData && ['active', 'partially_returned', 'completed'].includes((txnData.status || '').toLowerCase())) {
              const inFlightStatuses = [
                'active', 'issued', 'exchanged', 'pending_acceptance',
                'transfer pending', 'return pending', 'exchange pending',
                'split pending', 'close pending', 'merge pending',
              ];
              const hasActiveBc = allBc.some(b => inFlightStatuses.includes((b.status || '').toLowerCase()));
              if (!hasActiveBc) {
                setTxn({ ...txnData, status: 'closed' });
              }
            }
          }
        }
      }
    } catch (e) {
      console.warn('Failed loading updated transaction details:', e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSyncPendingVoucher = async (voucherItem) => {
    if (!voucherItem?._id || syncingVoucherId) return;
    try {
      setSyncingVoucherId(voucherItem._id);
      const res = await materialApi.retryPendingTallyVoucher(voucherItem._id);
      if (res && res.success !== false) {
        const syncedDoc = res.data;
        if (syncedDoc && syncedDoc.status === 'Synced') {
          Alert.alert('Synced to Tally', `${voucherItem.voucherTypeLabel || 'Tally Voucher'} created successfully (Voucher #${syncedDoc.tallyVoucherNumber || 'Synced'}).`);
        } else {
          Alert.alert('Sync Attempted', res.message || syncedDoc?.lastError || 'Tally is still offline or unreachable. Voucher remains in Pending Sync.');
        }
        await fetchDetails();
      } else {
        Alert.alert('Sync Failed', (res && res.message) || 'Could not sync voucher to Tally. Ensure Tally Prime is online.');
      }
    } catch (err) {
      Alert.alert('Sync Failed', err?.message || 'Could not sync voucher to Tally.');
    } finally {
      setSyncingVoucherId(null);
    }
  };

  const handleApprove = async () => {
    try {
      setActionLoading(true);
      const res = await materialApi.approveTransaction(id);
      if (res && res.success !== false && (res.message || res.transaction)) {
        Alert.alert('Success', res.message || 'Transaction approved successfully!');
        fetchDetails();
      } else {
        Alert.alert('Error', (res && res.message) || 'Approval failed.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleReject = async () => {
    try {
      setActionLoading(true);
      const res = await materialApi.rejectTransaction(id, 'Rejected from mobile app');
      if (res && res.success !== false && (res.message || res.transaction)) {
        Alert.alert('Rejected', res.message || 'Transaction marked as rejected.');
        fetchDetails();
      } else {
        Alert.alert('Error', (res && res.message) || 'Rejection failed.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleRejectReceipt = () => {
    Alert.alert(
      'Reject Material Receipt',
      'Are you sure you want to reject this dispatched material?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reject',
          style: 'destructive',
          onPress: async () => {
            try {
              setActionLoading(true);
              const targetId = txn?._id || txn?.id || id;
              const res = await materialApi.rejectReceipt(targetId, 'Rejected by requester upon direct delivery');
              if (res && res.success !== false) {
                Alert.alert('Rejected', res.message || 'Material receipt rejected and cancelled.');
                fetchDetails();
              } else {
                Alert.alert('Error', (res && res.message) || 'Failed to reject receipt.');
              }
            } catch (err) {
              Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
            } finally {
              setActionLoading(false);
            }
          }
        }
      ]
    );
  };

  const handleDeleteRequest = () => {
    Alert.alert(
      'Delete Request',
      'Are you sure you want to delete this pending material request? This action cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              setActionLoading(true);
              const targetId = txn?._id || txn?.id || id;
              const res = await materialApi.deleteTransaction(targetId);
              if (res && res.success !== false) {
                Alert.alert('Deleted', 'Material request has been deleted successfully.', [
                  { text: 'OK', onPress: () => navigation.replace('MaterialListScreen', { tab: 'all' }) },
                ]);
              } else {
                Alert.alert('Error', res?.message || 'Failed to delete request.');
              }
            } catch (err) {
              Alert.alert('Error', err.response?.data?.message || err.message || 'Failed to delete request.');
            } finally {
              setActionLoading(false);
            }
          },
        },
      ]
    );
  };

  // GeoCamera receipt confirmation → PATCH /transactions/:id/receive
  // Backend contract: receiverGeo{lat,lng,address} + materialCondition + remarks + photo (URL)
  const handleGeoReceiptConfirm = async (geoData) => {
    try {
      setActionLoading(true);
      const gps = geoData.gps || {};
      const res = await materialApi.receiveTransaction(id, {
        receiverGeo: {
          lat: gps.latitude || gps.lat || (geoData.coordinates ? geoData.coordinates[1] : 18.5204),
          lng: gps.longitude || gps.lng || (geoData.coordinates ? geoData.coordinates[0] : 73.8567),
          address: gps.address || 'Address unavailable',
        },
        materialCondition: 'good',
        remarks: 'Received via mobile geo verification',
        photo: geoData.photoUrl,
      });

      if (res && res.success !== false && (res.message || res.transaction)) {
        Alert.alert('Receipt Confirmed', res.message || 'Materials received into active inventory!');
        fetchDetails();
      } else {
        Alert.alert('Receipt Error', (res && res.message) || 'Material receipt failed.');
      }
    } catch (err) {
      Alert.alert('Receipt Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const extractIdStr = (obj) => {
    if (!obj) return '';
    if (typeof obj === 'string') return obj;
    if (typeof obj === 'object') return (obj._id || obj.id || '').toString();
    return '';
  };

  // Helper to filter barcodes belonging to current logged-in employee
  // includeExchanged = true ONLY for Return All (exchanged defective items can only be returned, never merged)
  const getActiveUserBarcodes = (includeExchanged = false) => {
    if (!barcodes || barcodes.length === 0) return [];
    const txnStatus = (txn?.status || '').toString().toLowerCase();
    const isTxnReceived = ['active', 'partially_returned', 'completed'].includes(txnStatus);
    if (!isTxnReceived) return []; // In-transit / under delivery -> Barcode actions locked

    const currentUserIdStr = extractIdStr(currentUser) || extractIdStr(currentUser?.user) || extractIdStr(currentUser?.data);
    if (!currentUserIdStr) return [];

    const allowedStatuses = includeExchanged
      ? ['active', 'issued', 'available', 'assigned', 'exchanged']
      : ['active', 'issued', 'available', 'assigned'];
    const blockedStatuses = includeExchanged
      ? ['merged', 'merge pending', 'closed', 'returned', 'split', 'in_transit', 'dispatched', 'pending_acceptance']
      : ['merged', 'merge pending', 'closed', 'returned', 'exchanged', 'split', 'in_transit', 'dispatched', 'pending_acceptance'];

    return barcodes.filter((bcItem) => {
      if (!bcItem) return false;
      const bCode = (typeof bcItem === 'string' ? bcItem : bcItem.barcode || '').trim().toUpperCase();
      const bStatus = (bcItem.status || 'Active').toString().toLowerCase();
      const isBcActive = allowedStatuses.includes(bStatus) && !blockedStatuses.includes(bStatus);
      if (!isBcActive) return false;

      // Exclude barcodes that are currently in pending conversion (DC/Invoice), return, or merge
      const hasClosePending = pendingClosesList.some(c => (c.barcode || '').trim().toUpperCase() === bCode && ['pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(c.status));
      if (hasClosePending) return false;

      const hasReturnPending = pendingReturnsList.some(r => (r.barcode || '').trim().toUpperCase() === bCode || (r.barcodes || []).map(rb => (typeof rb === 'string' ? rb : rb.barcode || '').trim().toUpperCase()).includes(bCode));
      if (hasReturnPending) return false;

      const hasMergePending = pendingMergesList.some(m => (m.mergeBarcodes || []).map(mb => (typeof mb === 'string' ? mb : mb.barcode || '').trim().toUpperCase()).includes(bCode));
      if (hasMergePending) return false;

      // Strictly require current user to be the actual owner/custodian of the active barcode
      // (Store TL / Store users must NOT see Merge or Return All buttons on another employee's active barcodes)
      const ownerIdStr = extractIdStr(bcItem.owner);
      if (ownerIdStr) {
        return ownerIdStr === currentUserIdStr;
      }
      const reqIdStr = extractIdStr(txn?.requester);
      if (reqIdStr) {
        return reqIdStr === currentUserIdStr;
      }
      return false;
    });
  };

  const activeUserBarcodes = getActiveUserBarcodes(false);
  const returnableUserBarcodes = getActiveUserBarcodes(true);

  const handleOpenReturnMultipleModal = async () => {
    const availList = returnableUserBarcodes.map(b => typeof b === 'string' ? b : b.barcode).filter(Boolean);

    if (availList.length === 0) {
      Alert.alert('No Barcodes', 'There are no active barcodes available for your account to return for this transaction.');
      return;
    }

    setSelectedBarcodesToReturn([...availList]);
    setReturnReason('Job Completed');
    setReturnCondition('good');
    setReturnRemarks('');
    setReturnMethod('direct');
    setReturnGeoPayload(null);
    setReturnMultipleModalVisible(true);

    try {
      const uRes = await materialApi.getUsers();
      let uList = (uRes && uRes.data) || uRes || [];
      if (!Array.isArray(uList)) uList = [];
      setHandlersList(uList);
      if (uList.length > 0) setSelectedHandlerId(uList[0]._id || uList[0].id);
    } catch (e) {
      console.warn('Failed loading handlers list:', e);
    }
  };

  const handleToggleBarcodeReturnSelect = (bCode) => {
    if (selectedBarcodesToReturn.includes(bCode)) {
      setSelectedBarcodesToReturn(selectedBarcodesToReturn.filter(b => b !== bCode));
    } else {
      setSelectedBarcodesToReturn([...selectedBarcodesToReturn, bCode]);
    }
  };

  const handleSelectAllReturnBarcodes = () => {
    const availList = activeUserBarcodes.map(b => typeof b === 'string' ? b : b.barcode).filter(Boolean);
    if (selectedBarcodesToReturn.length === availList.length) {
      setSelectedBarcodesToReturn([]);
    } else {
      setSelectedBarcodesToReturn([...availList]);
    }
  };

  const handleSubmitReturnMultiple = async () => {
    if (selectedBarcodesToReturn.length === 0) {
      Alert.alert('Validation Error', 'Please select at least 1 barcode to return.');
      return;
    }
    if (!returnRemarks.trim()) {
      Alert.alert('Validation Error', 'Please provide return remarks / details.');
      return;
    }
    if (returnMethod === 'handler' && !selectedHandlerId) {
      Alert.alert('Validation Error', 'Please select a sourcing handler.');
      return;
    }
    if (returnMethod === 'handler' && selectedHandlerId === 'OTHER' && !otherHandlerName.trim()) {
      Alert.alert('Validation Error', 'Please enter the external handler name.');
      return;
    }
    if (!returnGeoPayload) {
      Alert.alert('Validation Error', 'GeoCamera photo verification is mandatory before returning materials.');
      return;
    }

    try {
      setReturnSubmitting(true);
      const payload = {
        transactionId: txn.transactionId,
        barcodesToReturn: selectedBarcodesToReturn,
        reason: returnReason,
        condition: returnCondition,
        remarks: returnRemarks.trim(),
        returnMethod,
        handlerId: returnMethod === 'handler' ? selectedHandlerId : undefined,
        returnHandler: returnMethod === 'handler' ? selectedHandlerId : undefined,
        otherHandlerName: (returnMethod === 'handler' && selectedHandlerId === 'OTHER') ? otherHandlerName.trim() : undefined,
        photoUrl: returnGeoPayload.photoUrl,
        coordinates: returnGeoPayload.coordinates,
        gps: returnGeoPayload.gps || returnGeoPayload.coordinates,
        photos: [{ url: returnGeoPayload.photoUrl, capturedAt: new Date().toISOString() }],
      };

      const res = await materialApi.returnMultipleBarcodes(payload);
      if (res && (res.success || res._id || Array.isArray(res.returns) || (res.message && res.message.toLowerCase().includes('success')))) {
        Alert.alert('Success', `Return request submitted for ${selectedBarcodesToReturn.length} barcode(s)!`);
        setReturnMultipleModalVisible(false);
        fetchDetails();
      } else {
        Alert.alert('Error', (res && res.message) || 'Failed to submit return request.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setReturnSubmitting(false);
    }
  };

  const isAssignedStoreUser = (user, txnItem) => {
    if (!user || !txnItem) return false;
    const userId = String(user._id || user.id || '');
    if (!userId) return false;

    if (txnItem.store) {
      const storeId = String(typeof txnItem.store === 'object' ? (txnItem.store._id || txnItem.store.id || txnItem.store) : txnItem.store);
      if (storeId) return storeId === userId;
    }

    const r = (user.role || '').toLowerCase();
    const at = (user.adminType || user.departmentAdminType || '').toLowerCase();
    if (r === 'store' || at === 'store' || (r === 'department_admin' && at === 'store')) return true;
    if (user.department && typeof user.department === 'string' && user.department.toLowerCase().includes('store')) return true;
    if (user.department && typeof user.department === 'object' && user.department.name && user.department.name.toLowerCase().includes('store')) return true;
    return false;
  };

  const isManagementUser = (user, txnItem) => {
    if (!user) return false;
    const r = (user.role || '').toLowerCase();
    const at = (user.adminType || user.departmentAdminType || '').toLowerCase();
    const userId = String(user._id || user.id || '');

    if (txnItem && txnItem.managementApprover) {
      const mgtId = String(typeof txnItem.managementApprover === 'object' ? (txnItem.managementApprover._id || txnItem.managementApprover.id || txnItem.managementApprover) : txnItem.managementApprover);
      if (mgtId && mgtId === userId) return true;
    }

    if (['super_admin', 'admin', 'company_admin'].includes(r)) return true;
    if (r === 'department_admin' && at === 'management') return true;
    return false;
  };

  const handleHandlerDeliver = async () => {
    try {
      setActionLoading(true);
      const res = await materialApi.handlerAction(id, { actionType: 'dispatch', remarks: 'Dispatched and sent to requester' });
      if (res && res.success !== false) {
        Alert.alert('Dispatched', 'Material package sent to requester for physical receipt.');
        fetchDetails();
      } else {
        Alert.alert('Error', (res && res.message) || 'Action failed.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleAcceptHandlerTransfer = async () => {
    try {
      setActionLoading(true);
      const res = await materialApi.handlerAction(id, { actionType: 'accept_transfer', remarks: 'Accepted handler assignment' });
      if (res && res.success !== false) {
        Alert.alert('Accepted', 'You have accepted the handler assignment!');
        fetchDetails();
      } else {
        Alert.alert('Error', (res && res.message) || 'Action failed.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleRejectHandlerTransfer = async () => {
    try {
      setActionLoading(true);
      const res = await materialApi.handlerAction(id, { actionType: 'reject_transfer', remarks: 'Rejected handler assignment' });
      if (res && res.success !== false) {
        Alert.alert('Rejected', 'Handler assignment request rejected.');
        fetchDetails();
      } else {
        Alert.alert('Error', (res && res.message) || 'Action failed.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleAcceptHandlerAssignment = async () => {
    try {
      setActionLoading(true);
      const res = await materialApi.handlerAction(id, { actionType: 'collect', remarks: 'Accepted handler assignment to collect materials' });
      if (res && res.success !== false) {
        Alert.alert('Accepted', 'You have accepted the handler assignment!');
        fetchDetails();
      } else {
        Alert.alert('Error', (res && res.message) || 'Action failed.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleDeclineHandlerAssignment = async () => {
    try {
      setActionLoading(true);
      const res = await materialApi.handlerAction(id, { actionType: 'decline', remarks: 'Declined handler assignment' });
      if (res && res.success !== false) {
        Alert.alert('Declined', 'Handler assignment declined.');
        fetchDetails();
      } else {
        Alert.alert('Error', (res && res.message) || 'Action failed.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response && err.response.data && err.response.data.message) || err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Render RBAC-gated detail action buttons matching web TransactionDetailPage.jsx
  const renderDetailActionControls = () => {
    if (!txn || !currentUser) return null;

    const role = String(currentUser?.role || currentUser?.user?.role || 'employee').toLowerCase();
    const userId = String(currentUser?._id || currentUser?.id || currentUser?.user?._id || currentUser?.user?.id || '');
    const reqId = String(typeof txn.requester === 'object' ? (txn.requester?._id || txn.requester?.id || '') : (txn.requester || ''));
    const handlerId = String(typeof txn.handler === 'object' ? (txn.handler?._id || txn.handler?.id || '') : (txn.handler || ''));
    const receiverId = String(typeof txn.receiver === 'object' ? (txn.receiver?._id || txn.receiver?.id || '') : (txn.receiver || ''));
    const tlId = String(
      (typeof txn.teamLead === 'object' ? (txn.teamLead?._id || txn.teamLead?.id) : txn.teamLead) ||
      (typeof txn.requester === 'object' ? (txn.requester?.reportsTo?._id || txn.requester?.reportsTo || txn.requester?.reportingTo?._id || txn.requester?.reportingTo) : '') ||
      ''
    );
    const isSender = userId && reqId && (userId === reqId);
    const isReceiver = userId && receiverId && (userId === receiverId);
    const isHandler = userId && handlerId && (userId === handlerId);
    const isAssignedTL = userId && tlId && (userId === tlId);

    const toHandlerId = txn.pendingHandlerTransfer?.toHandler ? String(txn.pendingHandlerTransfer.toHandler._id || txn.pendingHandlerTransfer.toHandler.id || txn.pendingHandlerTransfer.toHandler) : '';
    const isPendingToHandler = txn.pendingHandlerTransfer?.status === 'pending' && toHandlerId && String(toHandlerId) === String(userId);

    // Target of pending handler transfer -> Show Accept / Reject
    if (isPendingToHandler) {
      return (
        <View style={styles.btnRow}>
          <TouchableOpacity onPress={handleAcceptHandlerTransfer} style={styles.approveBtn}>
            <CircleCheck size={18} color="#ffffff" />
            <Text style={styles.btnText}>Accept Assignment</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={handleRejectHandlerTransfer} style={styles.rejectBtn}>
            <CircleX size={18} color="#ffffff" />
            <Text style={styles.btnText}>Reject</Text>
          </TouchableOpacity>
        </View>
      );
    }

    // Handler actions
    if (isHandler) {
      if (txn.pendingHandlerTransfer?.status === 'pending') {
        const toHName = txn.pendingHandlerTransfer?.toHandler?.fullName || txn.pendingHandlerTransfer?.toHandler?.name || 'Selected Employee';
        return (
          <View style={styles.statusBannerBox}>
            <Clock size={18} color="#d97706" />
            <Text style={[styles.statusBannerText, { color: '#d97706' }]}>
              Transfer pending acceptance by {toHName}
            </Text>
          </View>
        );
      }

      const hasAccepted = txn.handlerAccepted === true;

      // If handler has NOT accepted yet: Show ONLY Accept / Reject buttons (WITHOUT Send to Requester or Change Handler)
      if (!hasAccepted && ['store_accepted', 'handler_assigned'].includes(txn.status)) {
        return (
          <View style={styles.btnRow}>
            <TouchableOpacity onPress={handleAcceptHandlerAssignment} style={styles.approveBtn}>
              <CircleCheck size={18} color="#ffffff" />
              <Text style={styles.btnText}>Accept</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={handleDeclineHandlerAssignment} style={styles.rejectBtn}>
              <CircleX size={18} color="#ffffff" />
              <Text style={styles.btnText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }

      // ONLY AFTER Handler accepts (handlerAccepted === true): Show "Send to Requester" and "Change Handler"
      if (hasAccepted && ['store_accepted', 'handler_assigned', 'collected'].includes(txn.status)) {
        return (
          <View style={styles.btnRow}>
            <TouchableOpacity onPress={handleHandlerDeliver} style={styles.approveBtn}>
              <Package size={18} color="#ffffff" />
              <Text style={styles.btnText}>Send to Requester</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => navigation.navigate('HandlerAssignmentScreen', { id: txn._id || txn.transactionId })}
              style={[styles.dispatchBtn, { backgroundColor: '#d97706' }]}
            >
              <ArrowRightLeft size={18} color="#ffffff" />
              <Text style={styles.btnText}>Change Handler</Text>
            </TouchableOpacity>
          </View>
        );
      }
    }

    const isTLBypassed = !txn.teamLead || (typeof txn.teamLead === 'object' && !txn.teamLead?._id && !txn.teamLead?.id);
    const isMgtViewer = isManagementUser(currentUser, txn);
    const isStoreViewer = isAssignedStoreUser(currentUser, txn);

    // 1. Requester Employee / Sender -> CAN EDIT OR DELETE REQUEST BEFORE APPROVAL, OR EDIT & RESUBMIT IF REJECTED BY TL/MG
    if (isSender || (role === 'employee' && !isAssignedTL && !isMgtViewer && !isStoreViewer)) {
      const isRejectedEditable = txn.status === 'rejected' && !txn.requesterRejected && !txn.rejectedDeliveryStatus;
      if (isSender && isRejectedEditable) {
        return (
          <View style={{ gap: 8 }}>
            <View style={styles.btnRow}>
              <TouchableOpacity
                onPress={() => navigation.navigate('MaterialRequestScreen', { editTransaction: txn })}
                style={[styles.approveBtn, { backgroundColor: '#2563eb' }]}
              >
                <Edit size={16} color="#ffffff" />
                <Text style={styles.btnText}>Edit & Resubmit</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleDeleteRequest}
                style={[styles.rejectBtn, { backgroundColor: '#dc2626' }]}
              >
                <Trash2 size={16} color="#ffffff" />
                <Text style={styles.btnText}>Delete Request</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      }

      if (['submitted', 'draft', 'tl_approved', 'mgt_approved'].includes(txn.status)) {
        return (
          <View style={{ gap: 8 }}>
            <View style={styles.statusBannerBox}>
              <ShieldAlert size={18} color="#2563eb" />
              <Text style={styles.statusBannerText}>
                {['submitted', 'draft'].includes(txn.status) && (isTLBypassed ? 'Tracking: Awaiting Management Approval' : 'Tracking: Awaiting Team Lead Approval')}
                {txn.status === 'tl_approved' && 'Tracking: Awaiting Management Approval'}
                {txn.status === 'mgt_approved' && 'Tracking: Awaiting Store Sourcing'}
              </Text>
            </View>
            {isSender && ['submitted', 'draft'].includes(txn.status) && (
              <View style={styles.btnRow}>
                <TouchableOpacity
                  onPress={() => navigation.navigate('MaterialRequestScreen', { editTransaction: txn })}
                  style={[styles.approveBtn, { backgroundColor: '#2563eb' }]}
                >
                  <Edit size={16} color="#ffffff" />
                  <Text style={styles.btnText}>Edit Request</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleDeleteRequest}
                  style={[styles.rejectBtn, { backgroundColor: '#dc2626' }]}
                >
                  <Trash2 size={16} color="#ffffff" />
                  <Text style={styles.btnText}>Delete Request</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        );
      }
    }

    // 2. Team Lead -> Can approve/reject submitted requests (only when TL step is not bypassed)
    if ((role === 'team_lead' || isAssignedTL) && !isSender && !isTLBypassed) {
      if (txn.status === 'submitted') {
        return (
          <View style={styles.btnRow}>
            <TouchableOpacity onPress={handleApprove} style={styles.approveBtn}>
              <CircleCheck size={18} color="#ffffff" />
              <Text style={styles.btnText}>Approve & Forward</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={handleReject} style={styles.rejectBtn}>
              <CircleX size={18} color="#ffffff" />
              <Text style={styles.btnText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }
    }

    // 3. Management -> Can approve/reject tl_approved requests, OR submitted requests when TL step is bypassed (e.g. TL requester)
    if (isMgtViewer && !isSender) {
      if (txn.status === 'tl_approved' || (txn.status === 'submitted' && isTLBypassed)) {
        return (
          <View style={styles.btnRow}>
            <TouchableOpacity onPress={handleApprove} style={styles.approveBtn}>
              <CircleCheck size={18} color="#ffffff" />
              <Text style={styles.btnText}>Mgt Approve</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={handleReject} style={styles.rejectBtn}>
              <CircleX size={18} color="#ffffff" />
              <Text style={styles.btnText}>Reject</Text>
            </TouchableOpacity>
          </View>
        );
      }
    }

    // If still in 'submitted' status and current user is not the active approver, show tracking banner only
    if (txn.status === 'submitted') {
      return (
        <View style={styles.statusBannerBox}>
          <ShieldAlert size={18} color="#2563eb" />
          <Text style={styles.statusBannerText}>
            {isTLBypassed ? 'Tracking: Awaiting Management Approval' : 'Tracking: Awaiting Team Lead Approval'}
          </Text>
        </View>
      );
    }

    // 4. Store Incharge -> Can store accept & dispatch mgt_approved requests (ONLY assigned store user, NOT management)
    if (isAssignedStoreUser(currentUser, txn) && !isSender) {
      if (['mgt_approved', 'store_accepted'].includes(txn.status)) {
        return (
          <TouchableOpacity
            onPress={() => navigation.navigate('StoreDispatchScreen', { id: txn._id || txn.transactionId })}
            style={styles.dispatchBtn}
          >
            <Truck size={18} color="#ffffff" />
            <Text style={styles.btnText}>Assign Handler & Dispatch</Text>
          </TouchableOpacity>
        );
      }
    }

    // 5. Accept Material Request for recipient when dispatched (Receive Material only)
    if (txn.status === 'dispatched' && (isSender || isReceiver || role === 'super_admin')) {
      return (
        <View style={styles.btnRow}>
          <TouchableOpacity
            onPress={() => navigation.navigate('ReceivingFormScreen', { id: txn._id || txn.id || txn.transactionId, mode: 'receive' })}
            style={[styles.receiveBtn, { flex: 1 }]}
          >
            <CircleCheck size={18} color="#ffffff" />
            <Text style={styles.btnText}>Receive Material</Text>
          </TouchableOpacity>
        </View>
      );
    }

    return null;
  };

  if (!txn) {
    return (
      <SafeAreaView style={styles.container}>
        <MaterialHeader title="Request Details" navigation={navigation} />
        <View style={styles.centerContainer}>
          {loading ? (
            <ActivityIndicator size="large" color="#2563eb" />
          ) : (
            <Text style={{ color: '#64748b', fontSize: 14 }}>Transaction record not found.</Text>
          )}
        </View>
      </SafeAreaView>
    );
  }

  // Helper to strip out ObjectId hex strings or raw IDs
  const getCleanName = (userVal, fallback) => {
    if (!userVal) return fallback;
    const name = typeof userVal === 'object' ? (userVal.name || userVal.fullName) : (typeof userVal === 'string' ? userVal : null);
    if (!name) return fallback;
    if (/^[0-9a-fA-F]{24}$/.test(name.trim())) return fallback;
    return name.trim();
  };

  // Extract participant names with robust fallbacks
  const requesterObj = typeof txn.requester === 'object' ? txn.requester : null;
  const teamLeadObj = typeof txn.teamLead === 'object' ? txn.teamLead : null;
  const managementObj = typeof txn.managementApprover === 'object' ? txn.managementApprover : null;
  const storeObj = typeof txn.store === 'object' ? txn.store : null;
  const handlerObj = typeof txn.handler === 'object' ? txn.handler : null;
  const deptObj = typeof txn.department === 'object' ? txn.department : null;

  // Extract from approvalChain if not populated directly on txn
  const tlApproval = Array.isArray(txn.approvalChain) ? txn.approvalChain.find((a) => a.role === 'team_lead') : null;
  const mgtApproval = Array.isArray(txn.approvalChain) ? txn.approvalChain.find((a) => a.role === 'management') : null;
  const storeApproval = Array.isArray(txn.approvalChain) ? txn.approvalChain.find((a) => a.role === 'store') : null;

  const resolveRequesterName = () => {
    const candidates = [
      txn?.requester,
      txn?.sender,
      txn?.createdBy,
      txn?.user,
      txn?.requestedBy,
    ];
    for (const c of candidates) {
      if (c && typeof c === 'object') {
        const name = c.fullName || c.name || c.employeeName || c.username;
        if (name && typeof name === 'string' && !/^[0-9a-fA-F]{24}$/.test(name.trim())) {
          return name.trim();
        }
      }
    }
    if (Array.isArray(txn?.timeline)) {
      const createEntry = txn.timeline.find(
        (t) => t.action === 'Request Created' || t.action === 'Submitted' || t.action === 'Created'
      );
      if (createEntry?.user && typeof createEntry.user === 'object') {
        const name = createEntry.user.fullName || createEntry.user.name;
        if (name && !/^[0-9a-fA-F]{24}$/.test(name.trim())) return name.trim();
      }
    }
    for (const c of candidates) {
      if (c && typeof c === 'string' && !/^[0-9a-fA-F]{24}$/.test(c.trim())) {
        return c.trim();
      }
    }
    return getCleanName(requesterObj, 'Requester');
  };

  const requesterName = resolveRequesterName();
  const teamLeadName = getCleanName(teamLeadObj, (tlApproval && tlApproval.user && getCleanName(tlApproval.user, null)) || 'Assigned Team Lead');
  const managementName = getCleanName(managementObj, (mgtApproval && mgtApproval.user && getCleanName(mgtApproval.user, null)) || 'Management Authority');
  const storeName = getCleanName(storeObj, (storeApproval && storeApproval.user && getCleanName(storeApproval.user, null)) || 'Store Warehouse Admin');
  const externalHandlerName = String(txn.otherHandlerName || '').trim();
  const handlerName = getCleanName(
    handlerObj,
    externalHandlerName ? `${externalHandlerName} (External)` : 'Sourcing Transporter'
  );
  const getDeptValue = (deptObj) => {
    if (!deptObj) return '';
    if (typeof deptObj === 'string') {
      if (!deptObj.match(/^[0-9a-fA-F]{24}$/)) return deptObj;
      return '';
    }
    if (typeof deptObj === 'object') {
      if (deptObj.name) return deptObj.name;
      if (deptObj.department) return getDeptValue(deptObj.department);
    }
    return '';
  };

  const deptName =
    (requesterObj && getDeptValue(requesterObj.department)) ||
    (deptObj && deptObj.name) ||
    (typeof txn.department === 'string' && !txn.department.match(/^[0-9a-fA-F]{24}$/) ? txn.department : '') ||
    'General';

  // Compute unified lifecycle timeline with pending requests
  const buildUnifiedTimeline = () => {
    if (!txn) return [];
    const list = [];
    let stepNum = 1;

    // Check if real timeline events exist
    const rawEvents = Array.isArray(txn.timeline) ? [...txn.timeline] : [];
    rawEvents.sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));

    // 1. Initial Request Event
    const hasCreateEvent = rawEvents.some((e) =>
      ['request created', 'submitted', 'created'].includes((e.action || '').toLowerCase())
    );

    if (!hasCreateEvent) {
      list.push({
        action: `Step ${stepNum++}: Request Created`,
        by: requesterName,
        status: 'COMPLETED',
        date: txn.createdAt ? formatIndianDateTime(txn.createdAt, 'Done') : 'Done',
        remarks: txn.description || txn.remarks || 'Material request submitted.',
      });
    }

    // Process raw events in order
    rawEvents.forEach((tItem) => {
      const actLower = (tItem.action || '').toLowerCase();
      const isReject = actLower.includes('reject');
      let actTitle = tItem.action || 'Workflow Action';
      let rem = tItem.remarks || tItem.description || '';

      if (actLower.includes('team lead') || actLower.includes('tl approved')) {
        if (!rem && txn.tlRemarks) rem = txn.tlRemarks;
      } else if (actLower.includes('management') || actLower.includes('mgt approved')) {
        if (!rem && txn.managementRemarks) rem = txn.managementRemarks;
      } else if (actLower.includes('dispatch') || actLower.includes('store accepted')) {
        if (!rem && txn.dispatchRemarks) rem = txn.dispatchRemarks;
      } else if (actLower.includes('received') || actLower.includes('custody')) {
        if (!rem && txn.receivingRemarks) rem = txn.receivingRemarks;
      }

      list.push({
        action: `Step ${stepNum++}: ${actTitle}`,
        by: (tItem.user && getCleanName(tItem.user, 'Authorized Staff')) || 'System',
        status: isReject ? 'REJECTED' : 'COMPLETED',
        date: tItem.timestamp ? formatIndianDateTime(tItem.timestamp, '') : '',
        remarks: rem || 'Action completed successfully.',
      });
    });

    // If no raw events existed, fallback to status progression
    if (rawEvents.length === 0) {
      // TL Approval
      if (['tl_approved', 'mgt_approved', 'store_accepted', 'handler_assigned', 'dispatched', 'completed', 'active'].includes(txn.status)) {
        list.push({
          action: `Step ${stepNum++}: Team Lead Approved`,
          by: teamLeadName,
          status: 'COMPLETED',
          date: tlApproval && tlApproval.timestamp ? formatIndianDateTime(tlApproval.timestamp, 'Approved') : 'Approved',
          remarks: txn.tlRemarks || 'Reviewed and forwarded by Team Lead.',
        });
      }

      // Management Approval (only if required or approved)
      const hasMgt = txn.managementApprover || txn.managementRemarks || mgtApproval || txn.requiresManagementApproval;
      if (hasMgt && ['mgt_approved', 'store_accepted', 'handler_assigned', 'dispatched', 'completed', 'active'].includes(txn.status)) {
        list.push({
          action: `Step ${stepNum++}: Management Authorized`,
          by: managementName,
          status: 'COMPLETED',
          date: mgtApproval && mgtApproval.timestamp ? formatIndianDateTime(mgtApproval.timestamp, 'Authorized') : 'Authorized',
          remarks: txn.managementRemarks || 'Approved by Management Authority.',
        });
      }

      // Store Dispatch
      if (['store_accepted', 'handler_assigned', 'dispatched', 'completed', 'active'].includes(txn.status)) {
        list.push({
          action: `Step ${stepNum++}: Store Accepted & Dispatched`,
          by: storeName,
          status: 'COMPLETED',
          date: storeApproval && storeApproval.timestamp ? formatIndianDateTime(storeApproval.timestamp, 'Dispatched') : 'Dispatched',
          remarks: txn.dispatchRemarks || 'Barcodes assigned and issued from warehouse.',
        });
      }

      // Transporter Pickup
      if (['dispatched', 'completed', 'active'].includes(txn.status) && handlerName && handlerName !== 'Sourcing Transporter') {
        list.push({
          action: `Step ${stepNum++}: Transporter Pickup`,
          by: handlerName,
          status: 'COMPLETED',
          date: 'In Transit',
          remarks: `Material picked up by transporter ${handlerName}.`,
        });
      }

      // Requester Received
      if (['completed', 'active'].includes(txn.status)) {
        list.push({
          action: `Step ${stepNum++}: Received into Active Inventory`,
          by: requesterName,
          status: 'COMPLETED',
          date: 'Received',
          remarks: txn.receivingRemarks || 'GeoPhoto receipt confirmed by requester.',
        });
      }
    }

    // Now append the next active PENDING step if workflow is ongoing
    if (txn.status === 'submitted') {
      list.push({
        action: `Step ${stepNum}: Pending Team Lead Approval`,
        by: teamLeadName,
        status: 'PENDING',
        date: 'Awaiting Action',
        remarks: `Waiting for ${teamLeadName} to review and approve request.`,
      });
    } else if (txn.status === 'tl_approved') {
      const needsMgt = txn.requiresManagementApproval || (txn.totalEstimatedCost && txn.totalEstimatedCost > 50000);
      if (needsMgt) {
        list.push({
          action: `Step ${stepNum}: Pending Management Authorization`,
          by: managementName,
          status: 'PENDING',
          date: 'Awaiting Action',
          remarks: `High value / special policy: Waiting for ${managementName} to authorize.`,
        });
      } else {
        list.push({
          action: `Step ${stepNum}: Pending Store Acceptance & Dispatch`,
          by: storeName,
          status: 'PENDING',
          date: 'Awaiting Action',
          remarks: `Waiting for ${storeName} to verify stock and assign barcodes.`,
        });
      }
    } else if (txn.status === 'mgt_approved') {
      list.push({
        action: `Step ${stepNum}: Pending Store Acceptance & Dispatch`,
        by: storeName,
        status: 'PENDING',
        date: 'Awaiting Action',
        remarks: `Waiting for ${storeName} to verify stock and assign barcodes.`,
      });
    } else if (['store_accepted', 'handler_assigned'].includes(txn.status)) {
      list.push({
        action: `Step ${stepNum}: Pending Transporter Pickup`,
        by: handlerName,
        status: 'PENDING',
        date: 'Awaiting Action',
        remarks: `Waiting for ${handlerName} to pick up materials from Central Store.`,
      });
    } else if (txn.status === 'dispatched') {
      list.push({
        action: `Step ${stepNum}: Pending Requester Custody Acceptance`,
        by: requesterName,
        status: 'PENDING',
        date: 'Awaiting Action',
        remarks: `Waiting for ${requesterName} to verify and confirm receipt with GeoPhoto.`,
      });
    } else if (txn.status === 'rejected') {
      const alreadyHasReject = list.some((l) => l.status === 'REJECTED');
      if (!alreadyHasReject) {
        list.push({
          action: `Step ${stepNum}: Request Rejected`,
          by: 'Approval Authority',
          status: 'REJECTED',
          date: 'Rejected',
          remarks: txn.rejectionReason || 'Transaction request was rejected.',
        });
      }
    }

    return list;
  };

  // Helper to normalize material names for robust matching (e.g. "Tool Kit (Nos)" <-> "Tool Kit")
  const normalizeMatName = (name) => {
    if (!name || typeof name !== 'string') return '';
    return name
      .toLowerCase()
      .replace(/\s*\([^)]*\)/g, '') // remove parenthetical units like (Nos), (pcs)
      .replace(/^tc\s+/i, '')       // remove TC prefix
      .replace(/[^a-z0-9]/g, '')    // remove whitespace & punctuation
      .trim();
  };

  const isMatNameMatch = (nameA, nameB) => {
    const nA = normalizeMatName(nameA);
    const nB = normalizeMatName(nameB);
    if (!nA || !nB) return false;
    if (nA === nB) return true;
    if (nA.length >= 4 && nB.length >= 4) {
      if (nA.includes(nB) || nB.includes(nA)) return true;
    }
    return false;
  };

  // Dynamically compute all unique materials combining original txn materials and any new split/exchanged/converted barcodes
  const getCombinedMaterials = () => {
    const list = [];
    const seenNormalized = new Set();

    // 1. Original materials defined in txn.materials
    (txn.materials || []).forEach((mat, idx) => {
      const rawName = String(mat.name || mat.materialName || `Item #${idx + 1}`).trim();
      
      // If rawName contains "+", expand into separate child items so they don't show as a combined "+" string!
      if (rawName.includes('+')) {
        const parts = rawName.split('+').map((s) => s.trim()).filter(Boolean);
        parts.forEach((partName) => {
          const normKey = normalizeMatName(partName);
          if (normKey) seenNormalized.add(normKey);
          list.push({
            ...mat,
            name: partName,
            materialName: partName,
            quantity: 1,
            unit: mat.unit || 'Nos',
            price: (mat.price || 0) / parts.length,
            description: mat.description || 'Split child item',
            isOriginal: false,
            isSplitChild: true,
          });
        });
      } else {
        const normKey = normalizeMatName(rawName);
        if (normKey) seenNormalized.add(normKey);
        list.push({
          ...mat,
          name: rawName,
          materialName: rawName,
          quantity: mat.quantity || mat.qty || 1,
          unit: mat.unit || 'pcs',
          price: mat.price,
          description: mat.description,
          isOriginal: true,
        });
      }
    });

    // 2. Discover any new materials from child / split / exchanged / converted barcodes
    if (Array.isArray(barcodes)) {
      barcodes.forEach((b) => {
        const bMatName = String(b.materialName || b.name || '').trim();
        if (!bMatName) return;

        // If barcode materialName has "+", split it into separate clean names
        const bParts = bMatName.includes('+') ? bMatName.split('+').map((s) => s.trim()).filter(Boolean) : [bMatName];
        bParts.forEach((partName) => {
          const bNormKey = normalizeMatName(partName);
          if (bNormKey && !Array.from(seenNormalized).some((sn) => isMatNameMatch(sn, bNormKey))) {
            seenNormalized.add(bNormKey);
            const matchingBarcodes = barcodes.filter((bc) => {
              const bcName = String(bc.materialName || bc.name || '').trim();
              return isMatNameMatch(bcName, partName) || bcName.split('+').some((p) => isMatNameMatch(p.trim(), partName));
            });
            list.push({
              name: partName,
              materialName: partName,
              quantity: matchingBarcodes.length || 1,
              unit: b.unit || 'Nos',
              price: b.price || 0,
              description: b.parentBarcode
                ? (String(b.parentBarcode).includes(',') || b.isMerged ? `Merged from ${b.parentBarcode}` : `Split child of ${b.parentBarcode}`)
                : 'New Material Item',
              isNew: true,
            });
          }
        });
      });
    }

    return list;
  };

  const combinedMaterials = getCombinedMaterials();

  // Helper to map barcodes strictly and mutually exclusively to their matching material card
  const getMaterialBarcodesMap = (materialsList, allBarcodes) => {
    const map = new Map();
    materialsList.forEach((_, idx) => map.set(idx, []));

    // Consolidate all available barcode sources
    const rawList = [];
    if (Array.isArray(allBarcodes)) {
      allBarcodes.forEach((b) => {
        if (b) rawList.push(typeof b === 'string' ? { barcode: b } : b);
      });
    }
    // Also include any explicit barcodes from materialsList
    materialsList.forEach((m, mIdx) => {
      (m.barcodes || []).forEach((b) => {
        const bStr = typeof b === 'string' ? b : b?.barcode;
        if (bStr && !rawList.some((r) => (typeof r === 'string' ? r : r.barcode) === bStr)) {
          rawList.push({
            barcode: bStr,
            materialName: m.name || m.materialName || '',
            explicitMatIdx: mIdx,
            status: typeof b === 'object' ? b.status : undefined,
            owner: typeof b === 'object' ? b.owner : undefined,
          });
        }
      });
    });

    if (rawList.length === 0) return map;

    const assignedBarcodeSet = new Set();

    // Partition barcodes into root/parent barcodes vs child/split barcodes
    const rootBarcodes = [];
    const childSplitBarcodes = [];

    rawList.forEach((b) => {
      const pCode = typeof b === 'object' ? b.parentBarcode : null;
      if (pCode) {
        childSplitBarcodes.push(b);
      } else {
        rootBarcodes.push(b);
      }
    });

    // Pass 1: Assign root/parent barcodes to their matching material card
    rootBarcodes.forEach((b) => {
      const bCode = typeof b === 'string' ? b : b.barcode;
      if (!bCode || assignedBarcodeSet.has(bCode)) return;

      const bMatName = typeof b === 'object' ? (b.materialName || b.name || '') : '';

      // Try exact or normalized name match
      let targetIdx = materialsList.findIndex((m, mIdx) => {
        const maxQty = Number(m.quantity || m.qty) || 1;
        const currentCount = map.get(mIdx).length;
        const mName = m.name || m.materialName || '';
        const isMatch = isMatNameMatch(bMatName, mName) ||
          (bMatName.includes('+') && bMatName.split('+').some((p) => isMatNameMatch(p.trim(), mName)));
        return currentCount < maxQty && isMatch;
      });

      // Try explicit mat.barcodes
      if (targetIdx === -1) {
        targetIdx = materialsList.findIndex((m, mIdx) => {
          const maxQty = Number(m.quantity || m.qty) || 1;
          const currentCount = map.get(mIdx).length;
          const exp = (m.barcodes || []).map((mb) => (typeof mb === 'string' ? mb : mb.barcode));
          return currentCount < maxQty && exp.includes(bCode);
        });
      }

      if (targetIdx !== -1) {
        map.get(targetIdx).push(b);
        assignedBarcodeSet.add(bCode);
      }
    });

    // Pass 2: Assign child/split barcodes strictly to the other / unassigned material boxes (e.g. Tool Kit)
    childSplitBarcodes.forEach((b) => {
      const bCode = typeof b === 'string' ? b : b.barcode;
      if (!bCode || assignedBarcodeSet.has(bCode)) return;

      const bMatName = typeof b === 'object' ? (b.materialName || b.name || '') : '';
      const pCode = typeof b === 'object' ? b.parentBarcode : null;

      // Identify the parent material index owning the parentBarcode
      const parentMatIdx = materialsList.findIndex((_, mIdx) =>
        (map.get(mIdx) || []).some((item) => (typeof item === 'string' ? item : item.barcode) === pCode)
      );

      // 1. Try matching non-parent materials by normalized name
      let targetIdx = materialsList.findIndex((m, mIdx) => {
        if (mIdx === parentMatIdx) return false; // Child split barcode CANNOT go to the parent material box!
        const mName = m.name || m.materialName || '';
        if (isMatNameMatch(bMatName, mName)) return true;
        if (bMatName.includes('+') && bMatName.split('+').some((p) => isMatNameMatch(p.trim(), mName))) {
          const maxQty = Number(m.quantity || m.qty) || 1;
          return (map.get(mIdx) || []).length < maxQty;
        }
        return false;
      });

      // 2. If no name match, assign to first unfilled non-parent material card
      if (targetIdx === -1) {
        targetIdx = materialsList.findIndex((m, mIdx) => {
          if (mIdx === parentMatIdx) return false; // Child split barcode CANNOT go to the parent material box!
          const maxQty = Number(m.quantity || m.qty) || 1;
          return (map.get(mIdx) || []).length < maxQty;
        });
      }

      // 3. Fallback: Any other material card that is not the parent material
      if (targetIdx === -1 && materialsList.length > 1) {
        targetIdx = materialsList.findIndex((_, mIdx) => mIdx !== parentMatIdx);
      }

      if (targetIdx !== -1) {
        map.get(targetIdx).push(b);
        assignedBarcodeSet.add(bCode);
      }
    });

    // Pass 3: Distribute any remaining unassigned barcodes to unfilled material boxes
    rawList.forEach((b) => {
      const bCode = typeof b === 'string' ? b : b.barcode;
      if (!bCode || assignedBarcodeSet.has(bCode)) return;

      const targetIdx = materialsList.findIndex((m, mIdx) => {
        const maxQty = Number(m.quantity || m.qty) || 1;
        return (map.get(mIdx) || []).length < maxQty;
      });

      if (targetIdx !== -1) {
        map.get(targetIdx).push(b);
        assignedBarcodeSet.add(bCode);
      }
    });

    return map;
  };

  const materialBarcodesMap = getMaterialBarcodesMap(combinedMaterials, barcodes);

  return (
    <SafeAreaView style={styles.container}>
      <MaterialHeader
        title={txn.transactionId || 'Voucher Details'}
        subtitle={txn.documentType ? `${txn.documentType} Voucher Log` : 'Material Movement Log'}
        navigation={navigation}
      />

      {/* Detail Navigation Tabs */}
      <View style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tabItem, activeTab === 'materials' && styles.tabItemActive]}
          onPress={() => setActiveTab('materials')}
        >
          <Text style={[styles.tabText, activeTab === 'materials' && styles.tabTextActive]}>
            Materials ({combinedMaterials.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabItem, activeTab === 'timeline' && styles.tabItemActive]}
          onPress={() => setActiveTab('timeline')}
        >
          <Text style={[styles.tabText, activeTab === 'timeline' && styles.tabTextActive]}>
            Timeline ({buildUnifiedTimeline().length})
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {activeTab === 'materials' ? (
          <View>
            {txn.status === 'rejected' && !txn.requesterRejected && !txn.rejectedDeliveryStatus && (() => {
              const lastRejChain = Array.isArray(txn.approvalChain)
                ? [...txn.approvalChain].reverse().find((a) => a.action === 'rejected')
                : null;
              const lastRejTimeline = Array.isArray(txn.timeline)
                ? [...txn.timeline].reverse().find((t) => String(t.action || '').toLowerCase().includes('reject'))
                : null;
              const rejectedByName = getCleanName(lastRejChain?.user || lastRejTimeline?.user, '');
              const rejReason = txn.rejectionReason || lastRejChain?.remarks || lastRejTimeline?.description || 'No rejection reason provided.';
              return (
                <View style={{ backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 12, padding: 12, marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                    <ShieldAlert size={16} color="#dc2626" />
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#dc2626' }}>
                      REQUEST REJECTED{rejectedByName ? ` BY ${rejectedByName.toUpperCase()}` : ''}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 12.5, color: '#991b1b', lineHeight: 18 }}>
                    Reason: {rejReason}
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#b91c1c', marginTop: 4, fontWeight: '600' }}>
                    Requester can edit and resubmit this material request for re-approval.
                  </Text>
                </View>
              );
            })()}
            {/* Offline Tally Voucher Pending Sync Banner (ONLY shown when offline voucher not yet created) */}
            {Array.isArray(pendingTallyVouchers) && pendingTallyVouchers.length > 0 && (() => {
              const uRole = String(currentUser?.role || '').toLowerCase();
              const uCode = String(currentUser?.roleCode || '').toUpperCase();
              const uDesig = String(currentUser?.designation || '').toLowerCase();
              const isExecUser = !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(uCode) && uDesig === 'management';
              const canTriggerSync =
                isAssignedStoreUser(currentUser, txn) ||
                ['super_admin', 'superadmin', 'company_admin', 'store', 'store_admin', 'store_manager', 'store_team_lead'].includes(uRole) ||
                (uRole === 'admin' && !isExecUser) ||
                ['TCSA1', 'TCCA1', 'TCSTR1', 'TCST7A', 'STORE_ADMIN'].includes(uCode) ||
                currentUser?.scope === 'GLOBAL';
              return (
                <View style={{ backgroundColor: '#fffbeb', borderWidth: 1, borderColor: '#fcd34d', borderRadius: 8, paddingHorizontal: 9, paddingVertical: 6, marginBottom: 8, gap: 4 }}>
                  {pendingTallyVouchers.map((pv) => {
                    const isSyncingThis = syncingVoucherId === pv._id;
                    return (
                      <View
                        key={String(pv._id)}
                        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
                      >
                        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                          <ShieldAlert size={13} color="#d97706" />
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#92400e' }} numberOfLines={1}>
                              Tally Pending Sync • {pv.voucherTypeLabel || pv.voucherType}
                            </Text>
                            {!canTriggerSync ? (
                              <Text style={{ fontSize: 9.5, color: '#78350f' }} numberOfLines={1}>
                                Voucher not created — ask Store to sync.
                              </Text>
                            ) : null}
                          </View>
                        </View>
                        {canTriggerSync ? (
                          <TouchableOpacity
                            style={{
                              backgroundColor: '#d97706',
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: 6,
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 4,
                              opacity: isSyncingThis ? 0.65 : 1,
                            }}
                            disabled={Boolean(syncingVoucherId)}
                            onPress={() => handleSyncPendingVoucher(pv)}
                          >
                            {isSyncingThis ? (
                              <ActivityIndicator size="small" color="#ffffff" />
                            ) : (
                              <RefreshCw size={10} color="#ffffff" />
                            )}
                            <Text style={{ color: '#ffffff', fontSize: 10, fontWeight: '800' }}>
                              {isSyncingThis ? 'Syncing' : 'Sync Now'}
                            </Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              );
            })()}

            {/* Voucher Metadata Header Card */}
            <View style={styles.card}>
          <View style={styles.cardHeader}>
            <View style={styles.txnIdRow}>
              <Text style={styles.docTypeBadge}>{txn.documentType || 'RDC'}</Text>
              <Text style={styles.txnIdText}>{txn.transactionId}</Text>
            </View>
            <StatusBadge status={txn.status} />
          </View>

          <View style={styles.divider} />

          <View style={styles.infoGrid}>
            <View style={styles.infoRow}>
              <User size={16} color="#64748b" />
              <Text style={styles.infoLabel}>Requester:</Text>
              <Text style={styles.infoVal}>
                {requesterName}
              </Text>
            </View>

            {txn.customerName ? (
              <View style={styles.infoRow}>
                <User size={16} color="#64748b" />
                <Text style={styles.infoLabel}>Customer Name:</Text>
                <Text style={[styles.infoVal, { color: '#0f172a', fontWeight: '700' }]}>
                  {txn.customerName}
                </Text>
              </View>
            ) : null}

            {txn.purpose ? (
              <View style={styles.infoRow}>
                <FileText size={16} color="#64748b" />
                <Text style={styles.infoLabel}>Purpose:</Text>
                <Text style={[styles.infoVal, { color: '#2563eb', fontWeight: '800' }]}>
                  {txn.purpose}
                </Text>
              </View>
            ) : null}

            <View style={styles.infoRow}>
              <Building size={16} color="#64748b" />
              <Text style={styles.infoLabel}>Department:</Text>
              <Text style={styles.infoVal}>{deptName}</Text>
            </View>

            <View style={styles.infoRow}>
              <User size={16} color="#64748b" />
              <Text style={styles.infoLabel}>Team Lead:</Text>
              <Text style={styles.infoVal}>{teamLeadName}</Text>
            </View>

            <View style={styles.infoRow}>
              <ShieldAlert size={16} color="#64748b" />
              <Text style={styles.infoLabel}>Management:</Text>
              <Text style={styles.infoVal}>{managementName}</Text>
            </View>

            <View style={styles.infoRow}>
              <Building size={16} color="#64748b" />
              <Text style={styles.infoLabel}>Store Incharge:</Text>
              <Text style={styles.infoVal}>{storeName}</Text>
            </View>

            {handlerName !== 'Sourcing Transporter' || ['store_accepted', 'handler_assigned', 'dispatched'].includes(txn.status) ? (
              <View style={styles.infoRow}>
                <Truck size={16} color="#64748b" />
                <Text style={styles.infoLabel}>Transporter/Handler:</Text>
                <Text style={styles.infoVal}>{handlerName}</Text>
              </View>
            ) : null}

            <View style={styles.infoRow}>
              <Calendar size={16} color="#64748b" />
              <Text style={styles.infoLabel}>Created Date:</Text>
              <Text style={styles.infoVal}>
                {formatIndianDate(txn.createdAt, 'N/A')}
              </Text>
            </View>

            {txn.dueDate ? (
              <View style={styles.infoRow}>
                <Calendar size={16} color="#64748b" />
                <Text style={styles.infoLabel}>Exp. Return Date:</Text>
                <Text style={[styles.infoVal, { color: '#2563eb', fontWeight: '700' }]}>
                  {formatIndianDate(txn.dueDate, 'N/A')}
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* Request Attached Documents & Job Cards Card */}
        {(() => {
          const seenDocUrls = new Set();
          const collectUniqueDocs = (sources, baseLabel, labelColor) => {
            const items = [];
            sources.forEach((entry) => {
              const url = resolveMaterialDocUrl(entry);
              if (!url || seenDocUrls.has(url)) return;
              seenDocUrls.add(url);
              items.push({
                entry,
                url,
                isPdf: isMaterialPdfDoc(entry),
                isOtherDoc: isNonPdfRawDoc(entry),
                baseLabel,
                labelColor,
              });
            });
            return items;
          };

          const bcList = Array.isArray(barcodes) ? barcodes : [];
          const jobCardItems = collectUniqueDocs(
            [
              ...(Array.isArray(txn.jobCardPhotos) ? txn.jobCardPhotos : []),
              txn.jobCardPhoto,
              ...bcList.flatMap((b) => [
                ...(Array.isArray(b?.jobCardPhotos) ? b.jobCardPhotos : []),
                b?.jobCardPhoto,
              ]),
            ],
            'Job Card',
            '#2563eb'
          );
          const prevJobCardItems = collectUniqueDocs(
            [
              ...(Array.isArray(txn.previousJobCardPhotos) ? txn.previousJobCardPhotos : []),
              txn.previousJobCardPhoto,
              ...bcList.flatMap((b) => [
                ...(Array.isArray(b?.previousJobCardPhotos) ? b.previousJobCardPhotos : []),
                b?.previousJobCardPhoto,
              ]),
            ],
            'Prev. Job Card',
            '#d97706'
          );
          const warrantyItems = collectUniqueDocs(
            [
              ...(Array.isArray(txn.warrantyFormPhotos) ? txn.warrantyFormPhotos : []),
              txn.warrantyFormPhoto,
              ...bcList.flatMap((b) => [
                ...(Array.isArray(b?.warrantyFormPhotos) ? b.warrantyFormPhotos : []),
                b?.warrantyFormPhoto,
              ]),
            ],
            'Warranty Form',
            '#059669'
          );
          const otherDocItems = collectUniqueDocs(
            [
              ...(Array.isArray(txn.documents) ? txn.documents : []),
              ...(Array.isArray(txn.photos) ? txn.photos : []),
              ...(Array.isArray(txn.materials)
                ? txn.materials.flatMap((m) => (Array.isArray(m?.photos) ? m.photos : []))
                : []),
              ...bcList.flatMap((b) => [
                ...(Array.isArray(b?.documents) ? b.documents : []),
                ...(Array.isArray(b?.closeRequest?.documents) ? b.closeRequest.documents : []),
                ...(Array.isArray(b?.closeRequest?.invoiceFiles) ? b.closeRequest.invoiceFiles : []),
                b?.closeRequest?.invoiceUrl,
              ]),
            ],
            'Document',
            '#475569'
          );

          const hasAnyDocs =
            jobCardItems.length > 0 ||
            prevJobCardItems.length > 0 ||
            warrantyItems.length > 0 ||
            otherDocItems.length > 0;

          if (!hasAnyDocs) return null;

          const renderGroup = (items, keyPrefix, useDocName = false) =>
            items.map((doc, pIdx, arr) => {
              const fallbackLabel = `${doc.baseLabel}${arr.length > 1 ? ` #${pIdx + 1}` : ''}`;
              const label = useDocName ? resolveMaterialDocName(doc.entry, fallbackLabel) : fallbackLabel;
              return (
                <MaterialDocTile
                  key={`${keyPrefix}-${pIdx}`}
                  url={doc.url}
                  label={label}
                  labelColor={doc.labelColor}
                  isPdf={doc.isPdf}
                  isOtherDoc={doc.isOtherDoc}
                  onOpenImage={(u, t) => {
                    setPreviewModalTitle(t);
                    setPreviewModalUrl(u);
                  }}
                  onOpenPdf={(pdfObj) =>
                    setPreviewPdfFile({
                      url: pdfObj.url,
                      name: resolveMaterialDocName(doc.entry, `${fallbackLabel}.pdf`),
                    })
                  }
                />
              );
            });

          return (
            <View style={styles.card}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                <FileText size={18} color="#2563eb" />
                <Text style={{ fontSize: 13, fontWeight: '800', color: '#0f172a' }}>
                  ATTACHED DOCUMENTS & JOB CARDS
                </Text>
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                {renderGroup(jobCardItems, 'jc')}
                {renderGroup(prevJobCardItems, 'pjc')}
                {renderGroup(warrantyItems, 'wf')}
                {renderGroup(otherDocItems, 'doc', true)}
              </View>
            </View>
          );
        })()}

            {/* Material Items Box with Serialized Barcodes matching TransactionDetailPage */}
            <Text style={styles.sectionTitle}>
              MATERIAL ITEMS ({combinedMaterials.length})
            </Text>

            <View style={styles.materialsList}>
              {combinedMaterials.map((mat, idx) => {
                const matBarcodes = materialBarcodesMap.get(idx) || [];

                return (
                  <View key={idx} style={styles.matCard}>
                    {/* Material Name & Qty */}
                    <View style={styles.matCardHeader}>
                      <View style={styles.matNameRow}>
                        <Package size={18} color="#2563eb" />
                        <Text style={styles.matTitle}>{mat.name || mat.materialName || `Item #${idx + 1}`}</Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <View style={styles.qtyBadge}>
                          <Text style={styles.qtyText}>
                            {mat.quantity || mat.qty || 1} {mat.unit || 'pcs'}
                          </Text>
                        </View>
                        {mat.price ? (
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#16a34a', marginTop: 2 }}>
                            ₹{Number(mat.price).toLocaleString('en-IN')} / {mat.unit || 'unit'}
                          </Text>
                        ) : null}
                      </View>
                    </View>

                    {mat.description ? (
                      <Text style={styles.matDesc}>{mat.description}</Text>
                    ) : null}

                    {/* Serialized Barcodes Chips matching TransactionDetailPage.jsx */}
                    <View style={styles.barcodesContainer}>
                      <Text style={styles.barcodesLabel}>
                        Serialized Barcode Units ({matBarcodes.length}):
                      </Text>
                      {matBarcodes.length > 0 ? (
                        <View style={styles.barcodeChipsGrid}>
                          {matBarcodes.map((bItem, bIdx) => {
                            const bStr = typeof bItem === 'string' ? bItem : bItem.barcode;
                            const bCode = (bStr || '').trim().toUpperCase();
                            const liveBcObj = Array.isArray(barcodes)
                              ? barcodes.find((bc) => String(bc?.barcode || '').trim().toUpperCase() === bCode)
                              : null;
                            const isBcClosePending = pendingClosesList.some(c => (c.barcode || '').trim().toUpperCase() === bCode && ['pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(c.status));
                            const isBcReturnPending = pendingReturnsList.some(r => (r.barcode || '').trim().toUpperCase() === bCode || (r.barcodes || []).map(rb => (typeof rb === 'string' ? rb : rb.barcode || '').trim().toUpperCase()).includes(bCode));
                            const isBcMergePending = pendingMergesList.some(m => (m.mergeBarcodes || []).map(mb => (typeof mb === 'string' ? mb : mb.barcode || '').trim().toUpperCase()).includes(bCode));
                            const isAnyPending = isBcClosePending || isBcReturnPending || isBcMergePending;

                            const rawBcStatus = isBcClosePending
                              ? 'Close Pending'
                              : isBcReturnPending
                                ? 'Return Pending'
                                : isBcMergePending
                                  ? 'Merge Pending'
                                  : (liveBcObj?.status || (typeof bItem === 'object' ? bItem.status : '') || 'Active');
                            const bcBadge = getBarcodeStatusChipStyle(rawBcStatus);

                            return (
                              <TouchableOpacity
                                key={bIdx}
                                style={[
                                  styles.barcodeChip,
                                  isAnyPending && { backgroundColor: '#fffbeb', borderColor: '#fde68a' }
                                ]}
                                onPress={() =>
                                  navigation.navigate('BarcodeDetailScreen', { barcode: bStr })
                                }
                              >
                                <QrCode size={13} color={isAnyPending ? '#d97706' : '#2563eb'} />
                                <Text style={[styles.barcodeChipText, isAnyPending && { color: '#b45309' }]}>{bStr}</Text>
                                <View
                                  style={{
                                    backgroundColor: bcBadge.bg,
                                    borderColor: bcBadge.border,
                                    borderWidth: 1,
                                    paddingHorizontal: 5,
                                    paddingVertical: 1,
                                    borderRadius: 4,
                                    marginLeft: 2,
                                  }}
                                >
                                  <Text style={{ fontSize: 9, fontWeight: '800', color: bcBadge.text }}>
                                    {bcBadge.label}
                                  </Text>
                                </View>
                                <ChevronRight size={12} color="#94a3b8" />
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      ) : (
                        <Text style={styles.noBarcodesText}>
                          Barcodes will be generated upon Store Dispatch.
                        </Text>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
            {/* Pending Action Informative Alerts */}
            {hasPendingClose && pendingClosesList.length > 0 && (
              <View style={{ backgroundColor: '#fffbeb', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#fde68a', marginVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Clock size={16} color="#d97706" />
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#b45309', flex: 1 }}>
                  Pending Conversion ({pendingClosesList.map(c => c.barcode).filter(Boolean).join(', ')}): Conversion request is active. Only the requested barcode is locked; other barcodes remain active.
                </Text>
              </View>
            )}

            {hasPendingReturn && (
              <View style={{ backgroundColor: '#fef3c7', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#fde68a', marginVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <RotateCcw size={16} color="#d97706" />
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#b45309', flex: 1 }}>
                  A return request is currently pending for this transaction's barcodes. Return actions are locked.
                </Text>
              </View>
            )}

            {hasPendingMerge && (
              <View style={{ backgroundColor: '#f3e8ff', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#e9d5ff', marginVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <GitMerge size={16} color="#7e22ce" />
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#6b21a8', flex: 1 }}>
                  A merge lot request is currently pending for this transaction's barcodes. Merge actions are locked.
                </Text>
              </View>
            )}

            {/* Merge Material Lot Button - Only shown when transaction is open, at least 2 active barcodes exist, and NO return or merge is pending */}
            {['active', 'completed', 'partially_returned'].includes(txn.status) && activeUserBarcodes.length >= 2 && !hasPendingMerge && !hasPendingReturn && (
              <TouchableOpacity
                style={styles.mergeBtn}
                onPress={() =>
                  navigation.navigate('MergeMaterialScreen', {
                    transactionId: txn.transactionId,
                    availableBarcodes: activeUserBarcodes,
                  })
                }
              >
                <GitMerge size={18} color="#ffffff" />
                <Text style={styles.mergeBtnText}>Merge Material Lots</Text>
              </TouchableOpacity>
            )}

            {/* Return Multiple Material Button - Includes Active + Exchanged barcodes owned by current user */}
            {['active', 'completed', 'partially_returned'].includes(txn.status) && returnableUserBarcodes.length >= 2 && !hasPendingReturn && !hasPendingMerge && (
              <TouchableOpacity
                style={styles.returnMultipleBtn}
                onPress={() => navigation.navigate('ReturnMultipleScreen', { id: txn._id || txn.transactionId, availableBarcodes: returnableUserBarcodes })}
              >
                <RotateCcw size={18} color="#ffffff" />
                <Text style={styles.returnMultipleBtnText}>Return Multiple Materials</Text>
              </TouchableOpacity>
            )}

            {/* Workflow Action Triggers */}
            {actionLoading ? (
              <ActivityIndicator size="large" color="#2563eb" style={{ marginVertical: 20 }} />
            ) : (
              <View style={styles.actionsContainer}>
                {renderDetailActionControls()}
              </View>
            )}
          </View>
        ) : (
          /* Timeline Tab matching TransactionDetailPage.jsx */
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Transaction Timeline & Lifecycle</Text>
            <View style={styles.timelineList}>
              {buildUnifiedTimeline().map((item, idx) => {
                const isPending = item.status === 'PENDING';
                const isRejected = item.status === 'REJECTED';
                const isDone = item.status === 'COMPLETED';

                return (
                  <View key={idx} style={styles.timelineItem}>
                    <View
                      style={[
                        styles.timelineDot,
                        isPending && { backgroundColor: '#f59e0b' },
                        isRejected && { backgroundColor: '#dc2626' },
                        isDone && { backgroundColor: '#16a34a' },
                      ]}
                    />
                    <View style={styles.timelineContent}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                        <Text style={styles.timelineAction}>{item.action}</Text>
                        <View
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 2,
                            borderRadius: 4,
                            backgroundColor: isPending ? '#fef3c7' : isRejected ? '#fee2e2' : '#dcfce7',
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 9,
                              fontWeight: '800',
                              color: isPending ? '#d97706' : isRejected ? '#dc2626' : '#16a34a',
                            }}
                          >
                            {item.status}
                          </Text>
                        </View>
                      </View>
                      <Text style={styles.timelineUser}>
                        Participant: <Text style={{ fontWeight: '700', color: '#0f172a' }}>{item.by}</Text>
                      </Text>
                      {item.remarks ? (
                        <Text style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{item.remarks}</Text>
                      ) : null}
                      <Text style={styles.timelineDate}>{item.date}</Text>
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        )}
      </ScrollView>

      {/* Geo Camera Modal for Receipt Verification */}
      <GeoCameraModal
        visible={geoModalVisible}
        onClose={() => setGeoModalVisible(false)}
        onConfirm={handleGeoReceiptConfirm}
      />

      {/* Return Multiple Materials Modal matching ReturnMultiple.jsx */}
      <Modal
        visible={returnMultipleModalVisible}
        animationType="slide"
        transparent={false}
        onRequestClose={() => setReturnMultipleModalVisible(false)}
      >
        <SafeAreaView style={{ flex: 1, backgroundColor: '#f8fafc' }}>
          <View style={styles.modalHeader}>
            <TouchableOpacity onPress={() => setReturnMultipleModalVisible(false)}>
              <X size={22} color="#0f172a" />
            </TouchableOpacity>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={styles.modalTitle}>Return Multiple Materials</Text>
              <Text style={styles.modalSubtitle}>Txn: {txn.transactionId}</Text>
            </View>
          </View>

          <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
            {/* Barcode multi-select checklist */}
            <View style={styles.modalSectionCard}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={styles.modalSectionTitle}>
                  Select Barcodes ({selectedBarcodesToReturn.length}/{activeUserBarcodes.length})
                </Text>
                <TouchableOpacity onPress={handleSelectAllReturnBarcodes}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#2563eb' }}>
                    {selectedBarcodesToReturn.length === activeUserBarcodes.length ? 'Deselect All' : 'Select All'}
                  </Text>
                </TouchableOpacity>
              </View>

              <View style={{ gap: 8, marginTop: 10 }}>
                {activeUserBarcodes.map((item, bIdx) => {
                  const bStr = typeof item === 'string' ? item : item.barcode;
                  const isSel = selectedBarcodesToReturn.includes(bStr);
                  return (
                    <TouchableOpacity
                      key={bIdx}
                      style={[styles.barcodeReturnItem, isSel && styles.barcodeReturnItemSelected]}
                      onPress={() => handleToggleBarcodeReturnSelect(bStr)}
                    >
                      {isSel ? <CheckSquare size={18} color="#dc2626" /> : <Square size={18} color="#94a3b8" />}
                      <View style={{ flex: 1 }}>
                        <Text style={styles.barcodeReturnText}>{bStr}</Text>
                        {item.materialName && <Text style={styles.barcodeReturnSub}>{item.materialName}</Text>}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Return details */}
            <View style={styles.modalSectionCard}>
              <Text style={styles.modalSectionTitle}>Return Details</Text>

              {/* Reason */}
              <Text style={styles.fieldLabel}>Return Reason *</Text>
              <View style={styles.pickerRow}>
                {['Job Completed', 'Defective/Damaged', 'Incorrect Material', 'Excess Stock'].map((rOption) => (
                  <TouchableOpacity
                    key={rOption}
                    style={[styles.pickerChip, returnReason === rOption && styles.pickerChipActive]}
                    onPress={() => setReturnReason(rOption)}
                  >
                    <Text style={[styles.pickerChipText, returnReason === rOption && styles.pickerChipTextActive]}>
                      {rOption}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* Physical condition */}
              <Text style={styles.fieldLabel}>Physical Condition</Text>
              <View style={styles.pickerRow}>
                {[
                  { label: 'Good (Usable)', val: 'good' },
                  { label: 'Damaged', val: 'damaged' },
                  { label: 'Defective', val: 'defective' },
                ].map((cOpt) => (
                  <TouchableOpacity
                    key={cOpt.val}
                    style={[styles.pickerChip, returnCondition === cOpt.val && styles.pickerChipActive]}
                    onPress={() => setReturnCondition(cOpt.val)}
                  >
                    <Text style={[styles.pickerChipText, returnCondition === cOpt.val && styles.pickerChipTextActive]}>
                      {cOpt.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* Remarks */}
              <Text style={styles.fieldLabel}>Remarks / Return Reason Details *</Text>
              <TextInput
                style={styles.textArea}
                multiline
                numberOfLines={3}
                placeholder="Enter detailed reason for returning these materials..."
                placeholderTextColor="#94a3b8"
                value={returnRemarks}
                onChangeText={setReturnRemarks}
              />
            </View>

            {/* Handover Method */}
            <View style={styles.modalSectionCard}>
              <Text style={styles.modalSectionTitle}>Return Handover Method</Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity
                  style={[styles.methodCard, returnMethod === 'direct' && styles.methodCardActive]}
                  onPress={() => setReturnMethod('direct')}
                >
                  <Text style={[styles.methodTitle, returnMethod === 'direct' && styles.methodTitleActive]}>
                    Direct Store Handover
                  </Text>
                  <Text style={styles.methodSub}>Deliver directly to store</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.methodCard, returnMethod === 'handler' && styles.methodCardActive]}
                  onPress={() => setReturnMethod('handler')}
                >
                  <Text style={[styles.methodTitle, returnMethod === 'handler' && styles.methodTitleActive]}>
                    Assign Transporter
                  </Text>
                  <Text style={styles.methodSub}>Assign employee handler</Text>
                </TouchableOpacity>
              </View>

              {returnMethod === 'handler' && (
                <View style={{ marginTop: 10 }}>
                  <Text style={styles.fieldLabel}>Select Sourcing Handler *</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexDirection: 'row', marginTop: 4 }}>
                    <TouchableOpacity
                      key="OTHER"
                      style={[styles.handlerChip, selectedHandlerId === 'OTHER' && styles.handlerChipActive]}
                      onPress={() => setSelectedHandlerId('OTHER')}
                    >
                      <User size={14} color={selectedHandlerId === 'OTHER' ? '#ffffff' : '#d97706'} />
                      <Text style={[styles.handlerChipText, selectedHandlerId === 'OTHER' && styles.handlerChipTextActive]}>
                        Other (External)
                      </Text>
                    </TouchableOpacity>
                    {handlersList.map((h) => {
                      const hId = h._id || h.id;
                      const isSel = selectedHandlerId === hId;
                      return (
                        <TouchableOpacity
                          key={hId}
                          style={[styles.handlerChip, isSel && styles.handlerChipActive]}
                          onPress={() => {
                            setSelectedHandlerId(hId);
                            setOtherHandlerName('');
                          }}
                        >
                          <User size={14} color={isSel ? '#ffffff' : '#64748b'} />
                          <Text style={[styles.handlerChipText, isSel && styles.handlerChipTextActive]}>
                            {h.fullName || h.name || 'Employee'}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                  {selectedHandlerId === 'OTHER' && (
                    <View style={{ marginTop: 10 }}>
                      <Text style={styles.fieldLabel}>External Handler Name *</Text>
                      <TextInput
                        style={[styles.textArea, { minHeight: 44, textAlignVertical: 'center' }]}
                        placeholder="Enter external handler name (goes directly to Store)..."
                        placeholderTextColor="#94a3b8"
                        value={otherHandlerName}
                        onChangeText={setOtherHandlerName}
                      />
                    </View>
                  )}
                </View>
              )}
            </View>

            {/* Photo verification button */}
            <View style={styles.modalSectionCard}>
              <Text style={styles.modalSectionTitle}>Mandatory GeoCamera Proof *</Text>
              <TouchableOpacity
                style={[styles.photoProofBtn, returnGeoPayload && styles.photoProofBtnSuccess]}
                onPress={() => setReturnGeoCameraVisible(true)}
              >
                <Camera size={18} color={returnGeoPayload ? '#ffffff' : '#dc2626'} />
                <Text style={[styles.photoProofBtnText, returnGeoPayload && { color: '#ffffff' }]}>
                  {returnGeoPayload ? 'GeoPhoto Verified ✓' : 'Capture Live GeoPhoto Evidence'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Submit */}
            {returnSubmitting ? (
              <ActivityIndicator size="large" color="#dc2626" style={{ marginVertical: 10 }} />
            ) : (
              <TouchableOpacity style={styles.submitReturnBtn} onPress={handleSubmitReturnMultiple}>
                <RotateCcw size={18} color="#ffffff" />
                <Text style={styles.submitReturnBtnText}>
                  Submit Return Request ({selectedBarcodesToReturn.length} items)
                </Text>
              </TouchableOpacity>
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Return Multiple GeoCamera Modal */}
      <GeoCameraModal
        visible={returnGeoCameraVisible}
        onClose={() => setReturnGeoCameraVisible(false)}
        onConfirm={(gData) => {
          setReturnGeoPayload(gData);
          setReturnGeoCameraVisible(false);
          Alert.alert('Verified', 'Return photo evidence & GPS coordinates captured!');
        }}
      />

      {/* Fullscreen Zoomable Image Preview Modal */}
      <MaterialImageZoomModal
        visible={Boolean(previewModalUrl)}
        uri={previewModalUrl}
        title={previewModalTitle || 'Document View'}
        onClose={() => setPreviewModalUrl(null)}
      />

      {/* Fullscreen In-App PDF Preview Modal */}
      <PdfPreviewModal
        visible={Boolean(previewPdfFile?.url)}
        url={previewPdfFile?.url || ''}
        name={previewPdfFile?.name || 'Document.pdf'}
        onClose={() => setPreviewPdfFile(null)}
      />

      <MaterialModuleFooter navigation={navigation} currentScreen="details" />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  tabItem: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabItemActive: {
    borderBottomColor: '#2563eb',
  },
  tabText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748b',
  },
  tabTextActive: {
    color: '#2563eb',
    fontWeight: '700',
  },
  scrollContent: {
    padding: 16,
    gap: 14,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  txnIdRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  docTypeBadge: {
    fontSize: 10,
    fontWeight: '800',
    color: '#2563eb',
    backgroundColor: '#eff6ff',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  txnIdText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1e40af',
  },
  divider: {
    height: 1,
    backgroundColor: '#f1f5f9',
  },
  infoGrid: {
    gap: 8,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  infoLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748b',
  },
  infoVal: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1e293b',
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
    marginTop: 4,
  },
  materialsList: {
    gap: 12,
  },
  matCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
  },
  matCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  matNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  matTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
  },
  qtyBadge: {
    backgroundColor: '#eff6ff',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  qtyText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563eb',
  },
  matDesc: {
    fontSize: 12,
    color: '#64748b',
  },
  barcodesContainer: {
    backgroundColor: '#f8fafc',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#f1f5f9',
    gap: 8,
  },
  barcodesLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  barcodeChipsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  barcodeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    gap: 4,
  },
  barcodeChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1e40af',
  },
  noBarcodesText: {
    fontSize: 11,
    color: '#94a3b8',
    fontStyle: 'italic',
  },
  viewAllLink: {
    marginTop: 4,
  },
  viewAllLinkText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  mergeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#7c3aed',
    paddingVertical: 12,
    borderRadius: 10,
    gap: 8,
    marginTop: 6,
  },
  mergeBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#ffffff',
  },
  returnMultipleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dc2626',
    paddingVertical: 12,
    borderRadius: 10,
    gap: 8,
    marginTop: 6,
  },
  returnMultipleBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#ffffff',
  },
  actionsContainer: {
    marginTop: 6,
  },
  btnRow: {
    flexDirection: 'row',
    gap: 12,
  },
  approveBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#16a34a',
    paddingVertical: 12,
    borderRadius: 10,
    gap: 8,
  },
  rejectBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dc2626',
    paddingVertical: 12,
    borderRadius: 10,
    gap: 8,
  },
  dispatchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    paddingVertical: 12,
    borderRadius: 10,
    gap: 8,
  },
  receiveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#409d24ff',
    paddingVertical: 12,
    borderRadius: 10,
    gap: 8,
  },
  btnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#ffffff',
  },
  timelineList: {
    gap: 12,
    marginTop: 4,
  },
  timelineItem: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'flex-start',
  },
  timelineDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#2563eb',
    marginTop: 4,
  },
  timelineContent: {
    flex: 1,
    gap: 2,
  },
  timelineAction: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  timelineUser: {
    fontSize: 12,
    color: '#475569',
  },
  timelineDate: {
    fontSize: 10,
    color: '#94a3b8',
  },

  // Return Multiple Modal Styles
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  modalSubtitle: {
    fontSize: 11,
    color: '#64748b',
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
    fontSize: 13,
    fontWeight: '700',
    color: '#1e293b',
  },
  barcodeReturnItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
    backgroundColor: '#ffffff',
  },
  barcodeReturnItemSelected: {
    borderColor: '#dc2626',
    backgroundColor: '#fef2f2',
  },
  barcodeReturnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  barcodeReturnSub: {
    fontSize: 11,
    color: '#64748b',
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
    marginTop: 6,
  },
  pickerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  pickerChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
  },
  pickerChipActive: {
    backgroundColor: '#dc2626',
    borderColor: '#dc2626',
  },
  pickerChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  pickerChipTextActive: {
    color: '#ffffff',
    fontWeight: '700',
  },
  textArea: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 10,
    fontSize: 12,
    color: '#0f172a',
    textAlignVertical: 'top',
  },
  methodCard: {
    flex: 1,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
  },
  methodCardActive: {
    borderColor: '#dc2626',
    backgroundColor: '#fef2f2',
  },
  methodTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  methodTitleActive: {
    color: '#dc2626',
  },
  methodSub: {
    fontSize: 10,
    color: '#64748b',
    marginTop: 2,
  },
  handlerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: '#f1f5f9',
    marginRight: 6,
  },
  handlerChipActive: {
    backgroundColor: '#dc2626',
  },
  handlerChipText: {
    fontSize: 11,
    color: '#475569',
    fontWeight: '600',
  },
  handlerChipTextActive: {
    color: '#ffffff',
    fontWeight: '700',
  },
  statusBannerBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 10,
    padding: 12,
    marginVertical: 10,
    gap: 8,
  },
  statusBannerText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1e40af',
  },
  photoProofBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#bfdbfe',
    backgroundColor: '#eff6ff',
  },
  photoProofBtnSuccess: {
    backgroundColor: '#16a34a',
    borderColor: '#16a34a',
  },
  photoProofBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#2563eb',
  },
  submitReturnBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#dc2626',
    paddingVertical: 14,
    borderRadius: 10,
    marginTop: 4,
    marginBottom: 20,
  },
  submitReturnBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#ffffff',
  },
  assignHandlerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#2563eb',
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 8,
  },
  assignHandlerBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#ffffff',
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
});

export default MaterialDetailScreen;
