import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  Modal,
  TextInput,
  Image,
  Dimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  CheckCircle2,
  CheckSquare,
  Square,
  ShieldCheck,
  Check,
  X,
  FileText,
  AlertCircle,
  Package,
  User,
  Truck,
  Calendar,
  MapPin,
  Barcode as BarcodeIcon,
  Tag,
  Camera,
  Layers,
  Info,
  Clock,
  ExternalLink,
  ChevronDown,
  ChevronUp,
} from 'lucide-react-native';
import api from '../../../api/axios';
import { useNavigation, useRoute } from '@react-navigation/native';
import { getFullProfileImageUrl } from '../../../utils/imageUrl';
import MaterialImageZoomModal from '../components/MaterialImageZoomModal';
import MaterialHeader from '../components/MaterialHeader';
import { formatIndianDate, formatIndianDateTime } from '../utils/dateFormat';
import {
  FormScreenShell,
  FormSectionCard,
  FormStickyFooter,
  FormHeaderBadge,
  formStyles,
  FORM_UI,
} from '../components/MaterialFormUI';

const { width } = Dimensions.get('window');

const FinalChecklistScreen = () => {
  const navigation = useNavigation();
  const route = useRoute();
  const { storeTaskId, transactionId } = route.params || {};
  const taskId = route.params?.taskId;
  const effectiveTaskId = storeTaskId || taskId;

  const [loading, setLoading] = useState(false);
  const [task, setTask] = useState(null);
  const [txn, setTxn] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [config, setConfig] = useState(null);
  const [checklist, setChecklist] = useState([]);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [approving, setApproving] = useState(false);
  const [sendingBack, setSendingBack] = useState(false);

  // Modals state
  const [showVoucherModal, setShowVoucherModal] = useState(false);
  const [voucherNumber, setVoucherNumber] = useState('');
  const [isPendingSync, setIsPendingSync] = useState(false);
  const [showSendBackModal, setShowSendBackModal] = useState(false);
  const [sendBackReason, setSendBackReason] = useState('');

  // Image lightbox preview modal
  const [previewPhoto, setPreviewPhoto] = useState(null);
  const [previewTitle, setPreviewTitle] = useState('');

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    try {
      setLoading(true);

      // 1. Fetch store configuration for checklist items template
      let confData = null;
      try {
        const confRes = await api.get('/store-config');
        confData = confRes.data?.data || confRes.data;
        setConfig(confData);
      } catch (cErr) {
        console.warn('Store config fetch notice:', cErr.message);
      }

      // 2. Fetch all employees for resolving receiver and handler IDs into names
      try {
        const empRes = await api.get('/employees?limit=1000&allDepartments=true');
        const empList = empRes.data?.data || empRes.data?.employees || empRes.data || [];
        if (Array.isArray(empList) && empList.length > 0) {
          setEmployees(empList);
        }
      } catch (e) {
        console.warn('Employees fetch fallback notice:', e.message);
      }

      // 3. Fetch the Store Task
      let taskData = null;
      const requestedTaskType = (route.params?.taskType || '').toUpperCase().trim();
      const isReturnFlow = requestedTaskType === 'RETURN' || !!route.params?.returnId || !!route.params?.returnIds || route.params?.isReturn === true;

      if (effectiveTaskId) {
        try {
          const taskRes = await api.get(`/material/store-tasks/${effectiveTaskId}`);
          const fetchedTask = taskRes.data?.data || taskRes.data;
          if (fetchedTask) {
            const fType = (fetchedTask.taskType || '').toUpperCase().trim();
            if (isReturnFlow && fType && fType !== 'RETURN') {
              taskData = null;
            } else if (!isReturnFlow && requestedTaskType === 'DISPATCH' && fType && fType !== 'DISPATCH') {
              taskData = null;
            } else {
              taskData = fetchedTask;
            }
          }
        } catch (e) {}
      }

      if (!taskData) {
        const candidateIds = isReturnFlow
          ? [
              route.params?.returnId,
              route.params?.returnIds && route.params.returnIds[0],
              transactionId,
              route.params?.id,
            ].filter(Boolean)
          : [
              transactionId,
              route.params?.id,
              route.params?.returnId,
              route.params?.returnIds && route.params.returnIds[0],
            ].filter(Boolean);

        const qParams = [];
        if (isReturnFlow) {
          qParams.push('taskType=RETURN');
        } else if (requestedTaskType) {
          qParams.push(`taskType=${encodeURIComponent(requestedTaskType)}`);
        }
        if (route.params?.returnId) {
          qParams.push(`returnId=${encodeURIComponent(route.params.returnId)}`);
        }
        const qs = qParams.length > 0 ? `?${qParams.join('&')}` : '';

        for (const cid of candidateIds) {
          try {
            const taskRes = await api.get(`/material/store-tasks/transaction/${cid}${qs}`);
            const tData = taskRes.data?.data || taskRes.data;
            if (tData) {
              const tType = (tData.taskType || '').toUpperCase().trim();
              if (isReturnFlow && tType && tType !== 'RETURN') {
                continue;
              }
              taskData = tData;
              break;
            }
          } catch (e) {}
        }
      }

      if (taskData) {
        setTask(taskData);

        // 4. Resolve the associated Transaction if available
        const rawTxn = taskData.transactionId;
        const realTxnId =
          (typeof rawTxn === 'object' ? rawTxn?._id : rawTxn) ||
          transactionId ||
          route.params?.id;

        let resolvedTxn = typeof rawTxn === 'object' ? rawTxn : null;
        if (realTxnId && (!resolvedTxn || !resolvedTxn.materials || resolvedTxn.materials.length === 0)) {
          try {
            const txRes = await api.get(`/transactions/${realTxnId}`);
            resolvedTxn = txRes.data?.data || txRes.data?.transaction || txRes.data;
          } catch (e) {}
        }
        setTxn(resolvedTxn);

        // 5. Initialize Checklist items
        const type = taskData.taskType || route.params?.taskType || (route.params?.returnId ? 'RETURN' : 'DISPATCH');
        const defaultDispatchChecklist = [
          'Correct material & quantity verified',
          'Physical condition of material checked',
          'Requester & department details verified',
          'Store entry & serial barcodes confirmed',
          'Packaging & purpose checked',
        ];
        const defaultReturnChecklist = [
          'Documents & testing report checked',
          'Material condition verified',
          'Purpose & quantity verified',
          'Material and barcode verified',
        ];

        const template =
          type === 'DISPATCH'
            ? confData?.dispatchChecklist?.length > 0
              ? confData.dispatchChecklist
              : defaultDispatchChecklist
            : confData?.returnChecklist?.length > 0
            ? confData.returnChecklist
            : defaultReturnChecklist;

        setChecklist(template.map((item) => ({ label: item, checked: false })));
      } else {
        Alert.alert('Error', 'Store task not found for this transaction.');
      }
    } catch (error) {
      console.warn('Failed to load final checklist data:', error);
      Alert.alert('Error', 'Failed to load task or checklist data.');
    } finally {
      setLoading(false);
    }
  };

  const resolveMediaUri = (item) => {
    if (!item) return null;
    const raw = typeof item === 'string' ? item : item.url || item.uri || item.path || '';
    if (!raw || typeof raw !== 'string') return null;
    // For PDFs uploaded to Cloudinary, convert to .png thumbnail so image viewer / modal loads 200 OK
    if (raw.includes('cloudinary.com') && /\.pdf($|\?)/i.test(raw)) {
      return raw.replace(/\.pdf($|\?)/i, '.png$1');
    }
    return getFullProfileImageUrl(raw) || raw;
  };

  const handleOpenPreview = (photoItem, title = 'Attachment Photo') => {
    const uri = resolveMediaUri(photoItem);
    if (uri) {
      setPreviewPhoto(uri);
      setPreviewTitle(title);
    }
  };

  const getEmployeeName = (userOrId) => {
    const cleanDept = (d) => {
      if (!d) return '';
      const raw = typeof d === 'object' ? (d.name || d.departmentName || '') : String(d);
      const t = String(raw || '').trim();
      return t && !/^[0-9a-fA-F]{24}$/.test(t) ? ` - ${t}` : '';
    };
    if (!userOrId) return 'N/A';
    if (typeof userOrId === 'object') {
      const name = userOrId.fullName || userOrId.name;
      const dept = cleanDept(userOrId.department);
      return name ? `${name}${dept}` : 'N/A';
    }
    const idStr = String(userOrId).trim();
    const found = employees.find((e) => String(e._id || e.id) === idStr);
    if (found) {
      const name = found.fullName || found.name;
      const dept = cleanDept(found.department);
      return `${name}${dept}`;
    }
    return /^[0-9a-fA-F]{24}$/.test(idStr) ? 'Staff Member' : idStr;
  };

  const formatDate = (dateVal) => {
    if (!dateVal) return 'N/A';
    return formatIndianDateTime(dateVal, String(dateVal));
  };

  const getConditionBadge = (condition) => {
    const c = String(condition || 'good').toLowerCase();
    if (c === 'damaged') {
      return { label: 'Damaged', color: '#dc2626', bg: '#fee2e2', border: '#fca5a5' };
    }
    if (c === 'needs_repair' || c === 'repair') {
      return { label: 'Needs Repair', color: '#d97706', bg: '#fef3c7', border: '#fde68a' };
    }
    return { label: 'Good Condition', color: '#16a34a', bg: '#dcfce7', border: '#86efac' };
  };

  const toggleCheck = (index) => {
    const updated = [...checklist];
    updated[index].checked = !updated[index].checked;
    setChecklist(updated);
  };

  const handleToggleCheckAll = () => {
    const allChecked = checklist.every((item) => item.checked);
    setChecklist(checklist.map((item) => ({ ...item, checked: !allChecked })));
  };

  const handleApprove = async () => {
    if (approving) return;
    const allChecked = checklist.every((item) => item.checked);
    if (!allChecked && checklist.length > 0) {
      Alert.alert('Incomplete Verification', 'Please physically check and tick all verification items before approving.');
      return;
    }

    if (!task?._id) {
      Alert.alert('Error', 'Store task not found.');
      return;
    }

    try {
      setApproving(true);
      const res = await api.post(`/material/store-tasks/${task._id}/approve`, {
        checklistResponses: checklist
      });
      const returnedData = res.data?.data || {};
      const vNum =
        res.data?.voucherNumber ||
        res.data?.tallyVoucherNumber ||
        returnedData?.tallyVoucherNumber ||
        returnedData?.voucherNumber ||
        task?.tallyVoucherNumber ||
        (typeof task?.returnId === 'object' ? task?.returnId?.tallyVoucherNumber : null) ||
        (Array.isArray(task?.returnIds) && task?.returnIds[0]?.tallyVoucherNumber) ||
        txn?.tallyVoucherNumber ||
        displayVoucher ||
        '';

      const pendingFlag = Boolean(
        res.data?.pendingSync ||
        String(vNum || '').trim().toUpperCase() === 'PENDING-SYNC' ||
        String(res.data?.tallySyncStatus || '').toLowerCase() === 'pending sync'
      );
      setIsPendingSync(pendingFlag);
      setVoucherNumber(pendingFlag ? 'PENDING-SYNC' : vNum);
      setShowVoucherModal(true);
    } catch (err) {
      console.warn('Task approval error:', err);
      Alert.alert('Error', err.response?.data?.message || 'Failed to approve task.');
    } finally {
      setApproving(false);
    }
  };

  const handleSendBack = () => {
    if (!task?._id) {
      Alert.alert('Error', 'Store task not found.');
      return;
    }
    setSendBackReason('');
    setShowSendBackModal(true);
  };

  const confirmSendBack = async () => {
    if (!task?._id) {
      Alert.alert('Error', 'Store task not found.');
      return;
    }

    const trimmedReason = sendBackReason.trim();
    if (!trimmedReason) {
      Alert.alert('Reason Required', 'Please enter a reason for sending the task back to the store employee.');
      return;
    }

    try {
      setSendingBack(true);
      await api.post(`/material/store-tasks/${task._id}/send-back`, { reason: trimmedReason });
      setShowSendBackModal(false);
      Alert.alert('Task Sent Back', 'Task returned to store employee for corrections.', [
        { text: 'OK', onPress: () => navigation.goBack() },
      ]);
    } catch (err) {
      console.warn('Send back error:', err);
      Alert.alert('Error', err.response?.data?.message || 'Failed to send back task.');
    } finally {
      setSendingBack(false);
    }
  };

  if (loading && !task) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color="#2563eb" />
          <Text style={{ marginTop: 12, color: '#64748b', fontSize: 14 }}>
            Loading checklist and submitted form data...
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  // Determine Task Type & Extract previous form's submission data
  const isReturnFlow =
    (task?.taskType || route.params?.taskType || '').toUpperCase() === 'RETURN' ||
    Boolean(route.params?.returnId) ||
    Boolean(route.params?.returnIds) ||
    route.params?.isReturn === true;
  const isDispatch = !isReturnFlow && (task?.taskType || route.params?.taskType || 'DISPATCH').toUpperCase() === 'DISPATCH';
  const checklistData = task?.checklistData || {};

  // Formatted Voucher / Reference ID
  const displayVoucher =
    txn?.transactionId ||
    task?.transactionId?.transactionId ||
    task?.transactionId ||
    (typeof task?.returnId === 'object' ? task?.returnId?.bulkReturnId || task?.returnId?.transactionId : task?.returnId) ||
    route.params?.transactionId ||
    route.params?.id ||
    'RDC-RECORD';

  // Who filled the previous form
  const preparedByName =
    task?.assignedTo?.fullName ||
    task?.assignedTo?.name ||
    (typeof task?.assignedTo === 'string' ? getEmployeeName(task.assignedTo) : 'Store Staff');
  const preparedByEmpId = '';
  const preparedAt = formatDate(task?.updatedAt || task?.createdAt);

  // Dispatch details extraction
  const dispatchedMaterials =
    Array.isArray(checklistData.materials) && checklistData.materials.length > 0
      ? checklistData.materials
      : txn?.materials || [];

  const dispatchGatePassPhotos =
    Array.isArray(checklistData.photos) && checklistData.photos.length > 0
      ? checklistData.photos
      : txn?.photos || [];

  const dispatchReceiver = getEmployeeName(checklistData.receiver || txn?.receiver || txn?.requester);
  const dispatchMethod = checklistData.dispatchMethod || txn?.dispatchMethod || 'direct';
  const externalDispatchHandler = String(checklistData.otherHandlerName || txn?.otherHandlerName || '').trim();
  const dispatchHandler = externalDispatchHandler
    ? `${externalDispatchHandler} (External)`
    : getEmployeeName(checklistData.handlerId || txn?.handler);
  const expectedReturnDate = checklistData.expectedReturnDate || txn?.expectedReturnDate;
  const dispatchRemarks = checklistData.remarks || txn?.storeRemark || txn?.remarks;

  // Return details extraction
  const returnReceipts =
    Array.isArray(checklistData.receipts) && checklistData.receipts.length > 0
      ? checklistData.receipts
      : [];

  let returnItems = returnReceipts;
  if (returnItems.length === 0) {
    const rawRets =
      Array.isArray(task?.returnIds) && task.returnIds.length > 0
        ? task.returnIds
        : task?.returnId
        ? [task.returnId]
        : [];
    returnItems = rawRets.map((r) => ({
      barcode: typeof r === 'object' ? r.barcode : r || 'N/A',
      materialName: typeof r === 'object' ? r.materialName || 'Returned Material' : 'Returned Material',
      condition: (typeof r === 'object' ? r.condition : null) || 'good',
      remarks: (typeof r === 'object' ? r.remarks || r.reason : '') || '',
      photos: (typeof r === 'object' ? r.photos : []) || [],
      documents: (typeof r === 'object' ? r.documents : []) || [],
    }));
  }

  const returningUser = getEmployeeName(
    task?.returnId?.fromUser ||
      (Array.isArray(task?.returnIds) && task.returnIds[0]?.fromUser) ||
      txn?.requester
  );
  const returnOverallCondition = checklistData.materialCondition || task?.returnId?.condition || 'good';
  const returnGeo = checklistData.receiverGeo || task?.returnId?.gps;
  const returnRemarks = checklistData.remarks || task?.returnId?.remarks || task?.returnId?.reason;
  const mainReturnPhoto = checklistData.photo || (task?.returnId?.photos && task.returnId.photos[0]);

  const allChecklistCompleted = checklist.length > 0 && checklist.every((item) => item.checked);

  return (
    <FormScreenShell>
      {/* Shared MaterialHeader */}
      <MaterialHeader
        title="Final Checklist Review"
        subtitle="Store Team Lead Verification"
        navigation={navigation}
        rightElement={<FormHeaderBadge label="TL CHECK" tone="amber" />}
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Top Hero Banner */}
        <View style={[styles.heroCard, isDispatch ? styles.heroDispatch : styles.heroReturn]}>
          <View style={styles.heroTopRow}>
            <View style={styles.heroBadge}>
              {isDispatch ? <Truck size={14} color="#1e40af" /> : <Package size={14} color="#065f46" />}
              <Text style={[styles.heroBadgeText, isDispatch ? { color: '#1e40af' } : { color: '#065f46' }]}>
                {isDispatch ? 'STORE DISPATCH TASK' : 'STORE RETURN INSPECTION'}
              </Text>
            </View>
            <View style={styles.statusPill}>
              <Text style={styles.statusPillText}>READY FOR TL</Text>
            </View>
          </View>

          <Text style={styles.heroVoucherNumber}>Voucher #{displayVoucher}</Text>

          <View style={styles.heroInfoRow}>
            <User size={14} color="#64748b" />
            <Text style={styles.heroInfoText}>
              Prepared By: <Text style={{ fontWeight: '700', color: '#0f172a' }}>{preparedByName}{preparedByEmpId}</Text>
            </Text>
          </View>
          <View style={[styles.heroInfoRow, { marginTop: 4 }]}>
            <Clock size={14} color="#64748b" />
            <Text style={styles.heroInfoText}>Submitted: {preparedAt}</Text>
          </View>

          {/* Interactive Dropdown Button to Expand/Collapse Previous Form Details */}
          <TouchableOpacity
            style={styles.dropdownToggleBtn}
            onPress={() => setDetailsExpanded(!detailsExpanded)}
            activeOpacity={0.75}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <FileText size={16} color={FORM_UI.primary} />
              <Text style={styles.dropdownToggleText} numberOfLines={1}>
                {detailsExpanded
                  ? 'Hide Submitted Form Details'
                  : 'View Submitted Form Details (Items & Photos)'}
              </Text>
            </View>
            <View style={styles.dropdownChevronCircle}>
              {detailsExpanded ? (
                <ChevronUp size={16} color={FORM_UI.primary} />
              ) : (
                <ChevronDown size={16} color={FORM_UI.primary} />
              )}
            </View>
          </TouchableOpacity>
        </View>

        {/* ============================================================== */}
        {/* SECTION 1: PREVIOUS FORM DETAILS (Collapsed by default)        */}
        {/* ============================================================== */}
        {detailsExpanded && (
          <View style={{ marginTop: 4 }}>
            <View style={styles.sectionHeaderRow}>
              <FileText size={18} color="#2563eb" />
              <Text style={styles.sectionHeading}>
                {isDispatch ? 'Submitted Store Dispatch Form Details' : 'Submitted Receiving & Return Form Details'}
              </Text>
            </View>

        {isDispatch ? (
          /* ==================== DISPATCH DETAILS ==================== */
          <>
            {/* Card: Recipient & Dispatch Method */}
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Recipient & Delivery Details</Text>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Destination Receiver:</Text>
                <Text style={styles.detailValue}>{dispatchReceiver}</Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Dispatch Method:</Text>
                <View style={[styles.inlineBadge, dispatchMethod === 'handler' ? styles.handlerBadge : styles.directBadge]}>
                  {dispatchMethod === 'handler' ? <Truck size={12} color="#7c3aed" /> : <User size={12} color="#059669" />}
                  <Text style={[styles.inlineBadgeText, dispatchMethod === 'handler' ? { color: '#7c3aed' } : { color: '#059669' }]}>
                    {dispatchMethod === 'handler' ? 'Assigned Sourcing Handler' : 'Direct Handover to Requester'}
                  </Text>
                </View>
              </View>

              {dispatchMethod === 'handler' && (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Assigned Handler:</Text>
                  <Text style={[styles.detailValue, { color: '#7c3aed', fontWeight: '700' }]}>{dispatchHandler}</Text>
                </View>
              )}

              {expectedReturnDate ? (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Expected Return Date:</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Calendar size={13} color="#2563eb" />
                    <Text style={[styles.detailValue, { color: '#2563eb', fontWeight: '700' }]}>
                      {formatIndianDate(expectedReturnDate)}
                    </Text>
                  </View>
                </View>
              ) : null}

              <View style={[styles.detailRow, { borderBottomWidth: 0 }]}>
                <Text style={styles.detailLabel}>Document / Sourcing Type:</Text>
                <Text style={styles.detailValue}>{checklistData.documentType || txn?.documentType || 'RDC Sourcing'}</Text>
              </View>
            </View>

            {/* Card: Dispatched Materials & Barcodes */}
            <View style={styles.card}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <Text style={styles.cardTitle}>Dispatched Materials & Barcodes</Text>
                <View style={styles.countBadge}>
                  <Text style={styles.countBadgeText}>{dispatchedMaterials.length} Items</Text>
                </View>
              </View>

              {dispatchedMaterials.length === 0 ? (
                <Text style={styles.emptyText}>No materials recorded in dispatch submission.</Text>
              ) : (
                dispatchedMaterials.map((mat, mIdx) => {
                  const mBarcodes = Array.isArray(mat.barcodes) ? mat.barcodes : [];
                  const mPhotos = Array.isArray(mat.photos) ? mat.photos : [];
                  return (
                    <View key={mIdx} style={styles.itemBox}>
                      <View style={styles.itemBoxTop}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.itemTitle}>{mat.name || 'Material Item'}</Text>
                          {mat.description ? <Text style={styles.itemSub}>{mat.description}</Text> : null}
                        </View>
                        <View style={styles.qtyTag}>
                          <Text style={styles.qtyTagText}>
                            {mat.quantity || 1} {mat.unit || 'Units'}
                          </Text>
                        </View>
                      </View>

                      {mat.price ? (
                        <Text style={styles.priceLine}>Unit Value: ₹{Number(mat.price).toLocaleString('en-IN')}</Text>
                      ) : null}

                      {/* Barcodes Assigned */}
                      <View style={{ marginTop: 8 }}>
                        <Text style={styles.chipHeader}>Assigned Serial Barcodes ({mBarcodes.length}):</Text>
                        <View style={styles.chipsContainer}>
                          {mBarcodes.length > 0 ? (
                            mBarcodes.map((bc, bIdx) => {
                              const bcCode = typeof bc === 'string' ? bc : bc.barcode || bc.code || 'N/A';
                              return (
                                <View key={bIdx} style={styles.barcodeChip}>
                                  <BarcodeIcon size={12} color="#1d4ed8" />
                                  <Text style={styles.barcodeChipText}>{bcCode}</Text>
                                </View>
                              );
                            })
                          ) : (
                            <Text style={styles.noDataSmall}>No individual serial barcodes</Text>
                          )}
                        </View>
                      </View>

                      {/* Material Photos if uploaded */}
                      {mPhotos.length > 0 && (
                        <View style={{ marginTop: 8 }}>
                          <Text style={styles.chipHeader}>Item Photos ({mPhotos.length}):</Text>
                          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 4 }}>
                            {mPhotos.map((p, pIdx) => {
                              const uri = resolveMediaUri(p);
                              if (!uri) return null;
                              return (
                                <TouchableOpacity
                                  key={pIdx}
                                  style={styles.thumbContainer}
                                  onPress={() => handleOpenPreview(uri, `${mat.name} - Item Photo #${pIdx + 1}`)}
                                >
                                  <Image source={{ uri }} style={styles.thumbnailImg} />
                                </TouchableOpacity>
                              );
                            })}
                          </ScrollView>
                        </View>
                      )}
                    </View>
                  );
                })
              )}
            </View>

            {/* Card: Gate Pass & Verification Documents */}
            {dispatchGatePassPhotos.length > 0 && (
              <View style={styles.card}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <Text style={styles.cardTitle}>Gate Pass & Dispatch Attachments</Text>
                  <View style={styles.countBadge}>
                    <Text style={styles.countBadgeText}>{dispatchGatePassPhotos.length} Attached</Text>
                  </View>
                </View>
                <Text style={styles.cardSubTitle}>Tap any document photo below to preview full size:</Text>

                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
                  {dispatchGatePassPhotos.map((p, pIdx) => {
                    const uri = resolveMediaUri(p);
                    if (!uri) return null;
                    return (
                      <TouchableOpacity
                        key={pIdx}
                        style={styles.largeThumbContainer}
                        onPress={() => handleOpenPreview(uri, `Gate Pass / Dispatch Document #${pIdx + 1}`)}
                      >
                        <Image source={{ uri }} style={styles.largeThumbImg} />
                        <View style={styles.thumbOverlay}>
                          <Camera size={12} color="#ffffff" />
                          <Text style={styles.thumbOverlayText}>View</Text>
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            {/* Card: Store Employee Remarks */}
            {dispatchRemarks ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Store Employee Remarks & Instructions</Text>
                <View style={styles.remarksBox}>
                  <Text style={styles.remarksText}>"{dispatchRemarks}"</Text>
                  <Text style={styles.remarksAuthor}>— Entered by {preparedByName}</Text>
                </View>
              </View>
            ) : null}
          </>
        ) : (
          /* ==================== RETURN DETAILS ==================== */
          <>
            {/* Card: Return Source & Condition Summary */}
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Return Source & Inspection Summary</Text>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Returned By (Requester):</Text>
                <Text style={styles.detailValue}>{returningUser}</Text>
              </View>

              {(() => {
                const retObj = task?.returnId || (Array.isArray(task?.returnIds) && task.returnIds[0]) || null;
                const retHandlerDisplay = retObj?.returnHandler
                  ? getEmployeeName(retObj.returnHandler)
                  : (retObj?.otherHandlerName ? `${String(retObj.otherHandlerName).trim()} (External)` : '');
                if (!retHandlerDisplay) return null;
                return (
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Return Handler:</Text>
                    <Text style={[styles.detailValue, { color: '#7c3aed', fontWeight: '700' }]}>{retHandlerDisplay}</Text>
                  </View>
                );
              })()}

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Overall Inspected Condition:</Text>
                {(() => {
                  const b = getConditionBadge(returnOverallCondition);
                  return (
                    <View style={[styles.inlineBadge, { backgroundColor: b.bg, borderColor: b.border }]}>
                      <Text style={[styles.inlineBadgeText, { color: b.color, fontWeight: '700' }]}>{b.label}</Text>
                    </View>
                  );
                })()}
              </View>

              {returnGeo && (returnGeo.address || returnGeo.lat) && (
                <View style={[styles.detailRow, { borderBottomWidth: 0 }]}>
                  <Text style={styles.detailLabel}>Inward GPS Location:</Text>
                  <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4, justifyContent: 'flex-end' }}>
                    <MapPin size={14} color="#0284c7" />
                    <Text style={[styles.detailValue, { color: '#0284c7' }]}>
                      {returnGeo.address || `Lat: ${returnGeo.lat?.toFixed(4)}, Lng: ${returnGeo.lng?.toFixed(4)}`}
                    </Text>
                  </View>
                </View>
              )}
            </View>

            {/* Card: Inspected Returned Items & Barcodes */}
            <View style={styles.card}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <Text style={styles.cardTitle}>Inspected Materials & Barcodes</Text>
                <View style={styles.countBadge}>
                  <Text style={styles.countBadgeText}>{returnItems.length} Barcodes</Text>
                </View>
              </View>

              {returnItems.length === 0 ? (
                <Text style={styles.emptyText}>No items recorded in receiving submission.</Text>
              ) : (
                returnItems.map((item, rIdx) => {
                  const cBadge = getConditionBadge(item.condition || returnOverallCondition);
                  const itemPhotos = Array.isArray(item.photos) ? item.photos : [];
                  const itemDocs = Array.isArray(item.documents) ? item.documents : [];
                  return (
                    <View key={rIdx} style={styles.itemBox}>
                      <View style={styles.itemBoxTop}>
                        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <BarcodeIcon size={16} color="#0f172a" />
                          <Text style={styles.itemTitle}>{item.barcode || 'N/A'}</Text>
                        </View>
                        <View style={[styles.inlineBadge, { backgroundColor: cBadge.bg, borderColor: cBadge.border }]}>
                          <Text style={[styles.inlineBadgeText, { color: cBadge.color, fontWeight: '700' }]}>
                            {cBadge.label}
                          </Text>
                        </View>
                      </View>

                      {item.materialName ? (
                        <Text style={styles.itemSub}>{item.materialName}</Text>
                      ) : null}

                      {item.remarks ? (
                        <View style={styles.subRemarkBox}>
                          <Text style={styles.subRemarkLabel}>Inspection Note:</Text>
                          <Text style={styles.subRemarkText}>{item.remarks}</Text>
                        </View>
                      ) : null}

                      {/* Live physical inspection photos */}
                      {itemPhotos.length > 0 && (
                        <View style={{ marginTop: 8 }}>
                          <Text style={styles.chipHeader}>Physical Inspection Photos ({itemPhotos.length}):</Text>
                          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 4 }}>
                            {itemPhotos.map((p, pIdx) => {
                              const uri = resolveMediaUri(p);
                              if (!uri) return null;
                              return (
                                <TouchableOpacity
                                  key={pIdx}
                                  style={styles.thumbContainer}
                                  onPress={() => handleOpenPreview(uri, `${item.barcode} - Inspection Photo #${pIdx + 1}`)}
                                >
                                  <Image source={{ uri }} style={styles.thumbnailImg} />
                                </TouchableOpacity>
                              );
                            })}
                          </ScrollView>
                        </View>
                      )}

                      {/* Item Documents */}
                      {itemDocs.length > 0 && (
                        <View style={{ marginTop: 6 }}>
                          <Text style={styles.chipHeader}>Attached Inward Documents ({itemDocs.length}):</Text>
                          {itemDocs.map((doc, dIdx) => {
                            const dUrl = doc.url || doc.uri || doc;
                            const dName = doc.name || `Document #${dIdx + 1}`;
                            return (
                              <TouchableOpacity
                                key={dIdx}
                                style={styles.docItemRow}
                                activeOpacity={0.7}
                                onPress={() => handleOpenPreview(dUrl, dName)}
                              >
                                <FileText size={13} color="#2563eb" />
                                <Text style={[styles.docItemName, { flex: 1 }]} numberOfLines={1}>
                                  {dName}
                                </Text>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#eff6ff', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                  <Camera size={11} color="#2563eb" />
                                  <Text style={{ fontSize: 10, color: '#2563eb', fontWeight: '700' }}>Preview</Text>
                                </View>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  );
                })
              )}
            </View>

            {/* Card: Main Inward Slip & Photo Proof */}
            {mainReturnPhoto && (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Inward Gate Slip / Verification Photo</Text>
                <Text style={styles.cardSubTitle}>Tap photo to preview in high resolution:</Text>
                <TouchableOpacity
                  style={[styles.largeThumbContainer, { marginTop: 6 }]}
                  onPress={() => handleOpenPreview(mainReturnPhoto, 'Inward Slip Photo')}
                >
                  <Image source={{ uri: resolveMediaUri(mainReturnPhoto) }} style={styles.largeThumbImg} />
                  <View style={styles.thumbOverlay}>
                    <Camera size={12} color="#ffffff" />
                    <Text style={styles.thumbOverlayText}>View</Text>
                  </View>
                </TouchableOpacity>
              </View>
            )}

            {/* Card: Store Receiver Remarks */}
            {returnRemarks ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Store Receiver Notes & Remarks</Text>
                <View style={styles.remarksBox}>
                  <Text style={styles.remarksText}>"{returnRemarks}"</Text>
                  <Text style={styles.remarksAuthor}>— Inspected by {preparedByName}</Text>
                </View>
              </View>
            ) : null}
          </>
        )}
        </View>
        )}

        {/* ============================================================== */}
        {/* SECTION 2: TEAM LEAD VERIFICATION CHECKLIST                     */}
        {/* ============================================================== */}
        <FormSectionCard
          step="01"
          title="Physical Verification Checklist"
          required
          rightAction={
            <TouchableOpacity style={formStyles.pillActionBtn} onPress={handleToggleCheckAll}>
              <Text style={formStyles.pillActionText}>
                {allChecklistCompleted ? 'Uncheck All' : 'Check All'}
              </Text>
            </TouchableOpacity>
          }
        >
          <Text style={[styles.cardSubTitle, { marginBottom: 10 }]}>
            Review the submitted form details above, then verify each physical item:
          </Text>

          {checklist.length === 0 ? (
            <Text style={styles.emptyText}>No checklist template items defined in Store Config.</Text>
          ) : (
            <View style={{ gap: 8 }}>
              {checklist.map((item, idx) => (
                <TouchableOpacity
                  key={idx}
                  style={[styles.checkItem, item.checked && styles.checkItemChecked]}
                  onPress={() => toggleCheck(idx)}
                  activeOpacity={0.75}
                >
                  {item.checked ? (
                    <CheckSquare size={20} color="#16a34a" />
                  ) : (
                    <Square size={20} color="#94a3b8" />
                  )}
                  <Text style={[styles.checkLabel, item.checked && styles.checkedLabel]}>
                    {item.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          <View style={[formStyles.noticeBlue, { marginTop: 12 }]}>
            <Info size={15} color="#1e40af" style={{ marginTop: 1 }} />
            <Text style={formStyles.noticeBlueText}>
              Approving posts the TallyPrime voucher automatically (or queues offline if Tally is closed).
            </Text>
          </View>
        </FormSectionCard>
      </ScrollView>

      {/* Sticky Balanced Footer */}
      <FormStickyFooter
        onCancel={handleSendBack}
        cancelLabel="Send Back"
        cancelTone="danger"
        cancelDisabled={approving || sendingBack || loading}
        onSubmit={handleApprove}
        submitLabel={isDispatch ? 'Approve & Create Voucher' : 'Approve Return'}
        submitTone="success"
        submitting={approving}
        submitDisabled={approving || sendingBack || loading}
      />

      {/* ============================================================== */}
      {/* ZOOMABLE PHOTO PREVIEW LIGHTBOX MODAL                          */}
      {/* ============================================================== */}
      <MaterialImageZoomModal
        visible={Boolean(previewPhoto)}
        uri={previewPhoto}
        title={previewTitle || 'Attachment Photo'}
        onClose={() => setPreviewPhoto(null)}
      />

      {/* ============================================================== */}
      {/* VOUCHER SUCCESS / TALLY OFFLINE PENDING SYNC MODAL            */}
      {/* ============================================================== */}
      <Modal visible={showVoucherModal} transparent animationType="fade">
        <View style={styles.modalBg}>
          <View style={styles.modalCard}>
            <View style={[styles.iconCircle, isPendingSync && { backgroundColor: '#fef3c7' }]}>
              {isPendingSync ? (
                <AlertCircle size={44} color="#d97706" />
              ) : (
                <CheckCircle2 size={44} color="#16a34a" />
              )}
            </View>
            <Text style={styles.modalTitle}>
              {isPendingSync
                ? 'Tally Offline — Pending Sync'
                : (isDispatch ? 'Dispatch Voucher Created!' : 'Return Voucher Created!')}
            </Text>
            <Text style={styles.modalSub}>
              {isPendingSync
                ? (isDispatch
                  ? 'Tally is currently offline, so the voucher is not created yet and is saved in Pending Sync. The dispatch process has moved forward and the voucher will sync automatically once Tally is online.'
                  : 'Tally is currently offline, so the return voucher is not created yet and is saved in Pending Sync. The return process has moved forward and the voucher will sync automatically once Tally is online.')
                : (isDispatch
                  ? 'Tally Stock Godown Transfer voucher successfully registered.'
                  : 'Material return voucher successfully created and verified. Inventory has been returned to store warehouse.')}
            </Text>

            <View
              style={[
                styles.voucherBox,
                isPendingSync && { backgroundColor: '#fffbeb', borderColor: '#fcd34d' },
              ]}
            >
              <Text style={[styles.voucherLabel, isPendingSync && { color: '#b45309' }]}>
                {isPendingSync
                  ? 'Tally Sync Status'
                  : (isDispatch ? 'Tally Voucher / Reference #' : 'Return Voucher Number')}
              </Text>
              <Text style={[styles.voucherText, isPendingSync && { color: '#92400e' }]}>
                {isPendingSync ? 'PENDING SYNC' : voucherNumber}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.modalBtn, isPendingSync && { backgroundColor: '#d97706' }]}
              onPress={() => {
                setShowVoucherModal(false);
                navigation.goBack();
              }}
            >
              <Text style={styles.btnText}>{isPendingSync ? 'Continue' : 'Done'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ============================================================== */}
      {/* SEND BACK REASON MODAL                                        */}
      {/* ============================================================== */}
      <Modal visible={showSendBackModal} transparent animationType="fade">
        <View style={styles.modalBg}>
          <View style={[styles.modalCard, { alignItems: 'stretch' }]}>
            <View style={{ alignItems: 'center', marginBottom: 12 }}>
              <View style={[styles.iconCircle, { backgroundColor: '#fee2e2' }]}>
                <AlertCircle size={36} color="#dc2626" />
              </View>
              <Text style={styles.modalTitle}>Send Back for Corrections</Text>
              <Text style={[styles.modalSub, { marginBottom: 12 }]}>
                Specify what needs correction so the store employee can re-inspect or re-dispatch accurately.
              </Text>
            </View>

            {/* Quick chips */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {[
                'Damaged Packaging',
                'Wrong Item Count',
                'Barcode Mismatch',
                'Missing Documentation',
                'Incomplete Inspection',
              ].map((chip) => (
                <TouchableOpacity
                  key={chip}
                  style={{
                    backgroundColor: sendBackReason === chip ? '#fee2e2' : '#f1f5f9',
                    borderColor: sendBackReason === chip ? '#ef4444' : '#cbd5e1',
                    borderWidth: 1,
                    borderRadius: 16,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                  }}
                  onPress={() => setSendBackReason(chip)}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      color: sendBackReason === chip ? '#b91c1c' : '#475569',
                      fontWeight: '600',
                    }}
                  >
                    {chip}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <TextInput
              style={{
                borderWidth: 1,
                borderColor: '#cbd5e1',
                borderRadius: 10,
                padding: 12,
                fontSize: 14,
                color: '#0f172a',
                minHeight: 85,
                textAlignVertical: 'top',
                marginBottom: 16,
                backgroundColor: '#f8fafc',
              }}
              placeholder="Type specific reason for sending back..."
              placeholderTextColor="#94a3b8"
              multiline
              value={sendBackReason}
              onChangeText={setSendBackReason}
            />

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: '#e2e8f0', flex: 1 }]}
                onPress={() => setShowSendBackModal(false)}
                disabled={sendingBack}
              >
                <Text style={[styles.btnText, { color: '#475569' }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: '#dc2626', flex: 1.4 }]}
                onPress={confirmSendBack}
                disabled={sendingBack}
              >
                {sendingBack ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.btnText}>Confirm Send Back</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </FormScreenShell>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 17, fontWeight: '700', color: '#1e293b' },
  headerSub: { fontSize: 12, color: '#64748b' },
  scroll: { padding: 16, paddingBottom: 40 },

  // Hero Card
  heroCard: {
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
  },
  heroDispatch: {
    backgroundColor: '#eff6ff',
    borderColor: '#bfdbfe',
  },
  heroReturn: {
    backgroundColor: '#f0fdf4',
    borderColor: '#bbf7d0',
  },
  dropdownToggleBtn: {
    marginTop: 14,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  dropdownToggleText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1d4ed8',
    flex: 1,
  },
  dropdownChevronCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#eff6ff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  heroBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.7)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  heroBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  statusPill: {
    backgroundColor: '#fef3c7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#fde68a',
  },
  statusPillText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#b45309',
  },
  heroVoucherNumber: {
    fontSize: 20,
    fontWeight: '800',
    color: '#0f172a',
    marginBottom: 10,
  },
  heroInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  heroInfoText: {
    fontSize: 13,
    color: '#475569',
  },

  // Section Headers
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
    marginTop: 4,
  },
  sectionHeading: {
    fontSize: 15,
    fontWeight: '700',
    color: '#1e293b',
  },

  // Cards
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 2,
    borderWidth: 1,
    borderColor: '#f1f5f9',
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 2,
  },
  cardSubTitle: {
    fontSize: 12,
    color: '#64748b',
    marginBottom: 12,
  },
  countBadge: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  countBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },

  // Detail rows
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f8fafc',
  },
  detailLabel: {
    fontSize: 13,
    color: '#64748b',
    fontWeight: '500',
  },
  detailValue: {
    fontSize: 13,
    color: '#0f172a',
    fontWeight: '600',
    textAlign: 'right',
    maxWidth: '60%',
  },

  // Inline Badges
  inlineBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  handlerBadge: {
    backgroundColor: '#f5f3ff',
    borderColor: '#ddd6fe',
  },
  directBadge: {
    backgroundColor: '#ecfdf5',
    borderColor: '#a7f3d0',
  },
  inlineBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },

  // Material item boxes
  itemBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  itemBoxTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
  },
  itemSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  qtyTag: {
    backgroundColor: '#e0f2fe',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  qtyTagText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#0284c7',
  },
  priceLine: {
    fontSize: 12,
    color: '#16a34a',
    fontWeight: '600',
    marginTop: 4,
  },
  chipHeader: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  chipsContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  barcodeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  barcodeChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1d4ed8',
  },
  noDataSmall: {
    fontSize: 12,
    color: '#94a3b8',
    fontStyle: 'italic',
  },

  // Thumbnails
  thumbContainer: {
    width: 60,
    height: 60,
    borderRadius: 8,
    marginRight: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#000000',
  },
  thumbnailImg: {
    width: '100%',
    height: '100%',
  },
  largeThumbContainer: {
    width: 100,
    height: 100,
    borderRadius: 12,
    marginRight: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    position: 'relative',
    backgroundColor: '#000000',
  },
  largeThumbImg: {
    width: '100%',
    height: '100%',
  },
  thumbOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(15,23,42,0.65)',
    paddingVertical: 3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  thumbOverlayText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#ffffff',
  },

  // Remarks box
  remarksBox: {
    backgroundColor: '#f8fafc',
    borderLeftWidth: 4,
    borderLeftColor: '#2563eb',
    borderRadius: 8,
    padding: 12,
  },
  remarksText: {
    fontSize: 13,
    color: '#334155',
    fontStyle: 'italic',
    lineHeight: 19,
  },
  remarksAuthor: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
    marginTop: 6,
    textAlign: 'right',
  },
  subRemarkBox: {
    backgroundColor: '#fef3c7',
    borderRadius: 6,
    padding: 8,
    marginTop: 6,
  },
  subRemarkLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#b45309',
    textTransform: 'uppercase',
  },
  subRemarkText: {
    fontSize: 12,
    color: '#92400e',
    marginTop: 2,
  },

  // Documents
  docItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#ffffff',
    padding: 6,
    borderRadius: 6,
    marginTop: 4,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  docItemName: {
    fontSize: 12,
    color: '#1e293b',
    fontWeight: '600',
    flex: 1,
  },

  // Checklist
  checkAllBtn: {
    backgroundColor: '#eff6ff',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  checkAllBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  checkItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  checkItemChecked: {
    backgroundColor: '#f0fdf4',
    borderColor: '#bbf7d0',
  },
  checkLabel: {
    fontSize: 13.5,
    color: '#334155',
    marginLeft: 10,
    flex: 1,
    fontWeight: '600',
    lineHeight: 19,
  },
  checkedLabel: {
    color: '#166534',
    fontWeight: '700',
  },

  // Bottom Buttons
  btnRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 8,
  },
  btn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnSendBack: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
  },
  btnApprove: {
    backgroundColor: '#2563eb',
  },
  btnText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
  btnTextError: {
    color: '#dc2626',
    fontSize: 15,
    fontWeight: '700',
  },
  emptyText: {
    fontSize: 13,
    color: '#94a3b8',
    fontStyle: 'italic',
    paddingVertical: 8,
  },

  // Modal styles
  modalBg: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#ffffff',
    width: '100%',
    maxWidth: 400,
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 10,
  },
  iconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#dcfce7',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#1e293b',
    marginBottom: 6,
    textAlign: 'center',
  },
  modalSub: {
    fontSize: 13,
    color: '#64748b',
    textAlign: 'center',
    marginBottom: 20,
  },
  voucherBox: {
    backgroundColor: '#f8fafc',
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderRadius: 12,
    width: '100%',
    alignItems: 'center',
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderStyle: 'dashed',
  },
  voucherLabel: {
    fontSize: 11,
    color: '#64748b',
    textTransform: 'uppercase',
    fontWeight: '600',
    marginBottom: 4,
  },
  voucherText: {
    fontSize: 18,
    fontWeight: '800',
    color: '#1e293b',
    letterSpacing: 1,
  },
  modalBtn: {
    backgroundColor: '#2563eb',
    width: '100%',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },

  // Lightbox Preview Modal
  previewModalBg: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
  },
  previewSafeArea: {
    flex: 1,
  },
  previewHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  previewTitleText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#ffffff',
    flex: 1,
  },
  previewCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 12,
  },
  previewImageContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 10,
  },
  previewFullImg: {
    width: '100%',
    height: '100%',
  },
});

export default FinalChecklistScreen;
