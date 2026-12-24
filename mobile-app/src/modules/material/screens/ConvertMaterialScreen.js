import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  FlatList,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Camera,
  FileText,
  Paperclip,
  AlertTriangle,
  Trash2,
  Building2,
  Check,
  Search,
  X,
  ChevronDown,
  RefreshCw,
  ShieldCheck,
  MapPin,
  Info,
  UserCheck,
  User,
} from 'lucide-react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import MaterialHeader from '../components/MaterialHeader';
import MaterialModuleFooter from '../components/MaterialModuleFooter';
import GeoCameraModal from '../components/GeoCameraModal';
import MaterialImageZoomModal, { isImageAttachment } from '../components/MaterialImageZoomModal';
import {
  FormScreenShell,
  FormContextCard,
  FormSectionCard,
  FormField,
  FormStickyFooter,
  FormHeaderBadge,
  formStyles,
  FORM_UI,
} from '../components/MaterialFormUI';
import materialApi from '../api/materialApi';
import api from '../../../api/axios';
import { appendGeoTagIfImage, captureGeoTaggedCameraPhoto } from '../utils/materialGeoPhoto';

const ConvertMaterialScreen = ({ route, navigation }) => {
  const initialBarcode = route.params?.barcode || '';
  const defaultType = route.params?.defaultType || 'DC FOC';

  const [barcode, setBarcode] = useState(initialBarcode);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  // Lists from backend
  const [tallyCustomers, setTallyCustomers] = useState([]);
  const [isRefreshingTally, setIsRefreshingTally] = useState(false);

  // Form states for conversion (DC Internal, DC FOC, Invoice)
  const [docType, setDocType] = useState(
    ['DC Internal', 'DC FOC', 'Invoice'].includes(defaultType) ? defaultType : 'DC FOC'
  );
  const [remarks, setRemarks] = useState('');
  const [selectedCustomerName, setSelectedCustomerName] = useState('');
  const [closePhotos, setClosePhotos] = useState([]); // array of { url, capturedAt, gps, coordinates }
  const [closeAttachments, setCloseAttachments] = useState([]); // array of { name, url, type, size, uploadedAt }
  const [zoomPhoto, setZoomPhoto] = useState(null);

  // Modal Picker States
  const [customerPickerVisible, setCustomerPickerVisible] = useState(false);
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');

  // Team Lead / Reports-To for DC Internal
  const [teamLeadName, setTeamLeadName] = useState('');
  const [teamLeadId, setTeamLeadId] = useState('');

  // Management Approver for DC FOC and Invoice (auto-resolved from hierarchy + DC FOC/Invoice Store Config pool)
  const [managementApproverId, setManagementApproverId] = useState('');
  const [managementUsers, setManagementUsers] = useState([]);
  const [optionalMgmtApproverName, setOptionalMgmtApproverName] = useState('');
  const [managementPickerVisible, setManagementPickerVisible] = useState(false);
  const [managementSearchQuery, setManagementSearchQuery] = useState('');

  // Camera & Submission States
  const [cameraModalVisible, setCameraModalVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  useEffect(() => {
    loadInitialData();
  }, [barcode]);

  const loadInitialData = async () => {
    try {
      if (barcode) {
        loadBarcodeDetail();
      } else {
        setLoading(false);
      }
      loadTallyCustomers();

      // Load logged-in user profile, hierarchy-resolved DC FOC/Invoice Management Approver, & employees list
      const [empRes, storeConfRes, myApproversRes] = await Promise.all([
        materialApi.getUsers().catch(() => ({ data: [] })),
        api.get('/store-config').catch(() => null),
        materialApi.getMyApprovers().catch(() => null),
      ]);
      const allUsers = (empRes && (empRes.data || empRes)) || [];
      const usersList = Array.isArray(allUsers) ? allUsers : [];

      const resolvedDcMgmt = myApproversRes?.data?.dcFocInvoiceMgmt || null;
      let resolvedMgmtUsers = [];
      if (resolvedDcMgmt?.primary?._id) {
        const p = resolvedDcMgmt.primary;
        resolvedMgmtUsers = [{ ...p, _id: String(p._id || p.id), fullName: p.fullName || p.name || 'Management Approver' }];
        setManagementApproverId(String(p._id || p.id));
        setOptionalMgmtApproverName(resolvedDcMgmt.optional ? (resolvedDcMgmt.optional.fullName || resolvedDcMgmt.optional.name || '') : '');
      } else {
        const storeMgtRaw =
          (Array.isArray(storeConfRes?.data?.data?.dcFocInvoiceManagementApprovers) && storeConfRes.data.data.dcFocInvoiceManagementApprovers.length > 0
            ? storeConfRes.data.data.dcFocInvoiceManagementApprovers
            : storeConfRes?.data?.data?.managementApprovers) || [];
        if (Array.isArray(storeMgtRaw) && storeMgtRaw.length > 0) {
          resolvedMgmtUsers = storeMgtRaw
            .map((emp) => {
              const empId = emp?._id || emp?.id || (typeof emp === 'string' ? emp : null);
              if (!empId) return null;
              const matched = usersList.find((u) => String(u?._id || u?.id) === String(empId));
              if (matched) return matched;
              return typeof emp === 'object'
                ? { ...emp, _id: String(empId), fullName: emp.fullName || emp.name || 'Management Approver' }
                : { _id: String(empId), fullName: 'Management Approver', role: 'management' };
            })
            .filter(Boolean);
        }
      }

      if (resolvedMgmtUsers.length === 0) {
        // Fallback only if Store Config has no managementApprovers configured
        const mgmtList = usersList.filter((emp) => {
          if (!emp) return false;
          const roleLower = String(emp.role || '').toLowerCase();
          const adminTypeLower = String(emp.departmentAdminType || emp.adminType || '').toLowerCase();
          const catLower = String(emp.category || emp.levelCategory || emp.effectiveCategory || '').toLowerCase();
          const dName = String(emp.department?.name || emp.department || '').toLowerCase();
          return (
            adminTypeLower === 'management' ||
            roleLower === 'management' ||
            dName.includes('management') ||
            catLower === 'management'
          );
        });
        resolvedMgmtUsers = mgmtList;
      }

      setManagementUsers(resolvedMgmtUsers);
      if (resolvedMgmtUsers.length > 0) {
        setManagementApproverId((prev) => prev || String(resolvedMgmtUsers[0]._id || resolvedMgmtUsers[0].id));
      }

      // Resolve current user profile for reportsTo / Team Lead
      const userStr = await AsyncStorage.getItem('user');
      let me = userStr ? JSON.parse(userStr) : null;
      if (!me?.reportsTo && !me?.reportingTo && !me?.teamLead) {
        try {
          const profileRes = await materialApi.getCurrentUser().catch(() => null);
          if (profileRes) me = profileRes.user || profileRes.data || profileRes;
        } catch (_) {}
      }

      if (me) {
        let tlName = '';
        let tlId = '';
        if (me.reportsTo) {
          if (typeof me.reportsTo === 'object') {
            tlName = me.reportsTo.fullName || me.reportsTo.name || '';
            tlId = me.reportsTo._id || me.reportsTo.id || '';
          } else if (typeof me.reportsTo === 'string') {
            tlId = me.reportsTo;
            const found = usersList.find((u) => String(u._id || u.id) === String(me.reportsTo));
            if (found) tlName = found.fullName || found.name || '';
          }
        }
        if (!tlName && me.reportingTo) {
          if (typeof me.reportingTo === 'object') {
            tlName = me.reportingTo.fullName || me.reportingTo.name || '';
            tlId = me.reportingTo._id || me.reportingTo.id || '';
          } else if (typeof me.reportingTo === 'string') {
            tlId = me.reportingTo;
            const found = usersList.find((u) => String(u._id || u.id) === String(me.reportingTo));
            if (found) tlName = found.fullName || found.name || '';
          }
        }
        if (!tlName && me.teamLead) {
          if (typeof me.teamLead === 'object') {
            tlName = me.teamLead.fullName || me.teamLead.name || '';
            tlId = me.teamLead._id || me.teamLead.id || '';
          } else if (typeof me.teamLead === 'string') {
            tlId = me.teamLead;
            const found = usersList.find((u) => String(u._id || u.id) === String(me.teamLead));
            if (found) tlName = found.fullName || found.name || '';
          }
        }
        if (!tlName && (me.department || me.departmentId)) {
          const myDeptId = String(
            typeof me.department === 'object' ? me.department._id || me.department.id : me.department
          );
          const deptTL = usersList.find((u) => {
            const uDeptId = String(
              typeof u.department === 'object' ? u.department._id || u.department.id : u.department
            );
            const uRole = String(u.role || '').toLowerCase();
            return uDeptId === myDeptId && (uRole.includes('lead') || uRole.includes('tl') || u.isTeamLead);
          });
          if (deptTL) {
            tlName = deptTL.fullName || deptTL.name || '';
            tlId = deptTL._id || deptTL.id || '';
          }
        }

        setTeamLeadName(tlName || 'Department Team Leader');
        setTeamLeadId(tlId);
      }
    } catch (e) {
      console.warn('Error loading initial data in ConvertMaterialScreen:', e);
    }
  };

  const loadBarcodeDetail = async () => {
    try {
      setLoading(true);
      const res = await materialApi.getBarcodeDetails(barcode);
      if (res) {
        setData(res.data || res);
      }
    } catch (err) {
      console.warn('Failed to fetch barcode convert detail', err);
    } finally {
      setLoading(false);
    }
  };

  const loadTallyCustomers = async () => {
    try {
      setIsRefreshingTally(true);
      const res = await materialApi.getMasterCustomers();
      if (res && (res.customers || res.data?.customers || Array.isArray(res.data) || Array.isArray(res))) {
        setTallyCustomers(res.customers || res.data?.customers || res.data || (Array.isArray(res) ? res : []));
      }
    } catch (err) {
      console.warn('Could not load Customer Master list', err);
    } finally {
      setIsRefreshingTally(false);
    }
  };


  // Pending Actions Check (includes Phase 1→2 store_accepted, return checklists, and merges)
  const bc = data?.barcode || data?.data?.barcode || data;
  const splits = data?.splits || [];
  const exchanges = data?.exchanges || [];
  const transfers = data?.transfers || [];
  const returns = data?.returns || [];
  const closeRequests = data?.closeRequests || [];
  const merges = data?.merges || [];

  const isSplitPending = Array.isArray(splits) && splits.some((s) => ['pending', 'store_accepted'].includes(s.status));
  const isExchangePending = Array.isArray(exchanges) && exchanges.some((e) => ['pending', 'store_accepted'].includes(e.status));
  const isTransferPending = Array.isArray(transfers) && transfers.some((t) => ['pending', 'approved'].includes(t.status));
  const isReturnPending = Array.isArray(returns) && returns.some((r) =>
    ['pending', 'initiated', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist', 'escalated'].includes(r.status)
  );
  const isClosePending = Array.isArray(closeRequests) && closeRequests.some((c) =>
    ['pending', 'pending_accounts_approval', 'pending_store_acceptance'].includes(c.status)
  );
  const isMergePending = Array.isArray(merges) && merges.some((m) => ['pending', 'store_accepted'].includes(m.status));

  const hasPendingAction =
    isSplitPending || isExchangePending || isTransferPending || isReturnPending || isClosePending || isMergePending;

  // Extract Material Details
  const material = bc?.transaction?.materials?.find((m) =>
    m.barcodes?.some((b) => (typeof b === 'string' ? b : b.barcode) === barcode)
  );
  const matName = material?.name || bc?.materialName || 'N/A';
  const matDesc = material?.description || bc?.description || '';
  const matQty = material?.quantity || bc?.quantity || 1;
  const matUnit = material?.unit || bc?.unit || 'pcs';
  const matPrice = material?.price || bc?.price || 0;
  const totalValuation = matQty * matPrice;

  // Photo capture callback with GPS metadata
  const handlePhotoCaptured = (geoData) => {
    if (!geoData || !geoData.photoUrl) return;
    const newPhoto = {
      url: geoData.photoUrl,
      capturedAt: geoData.capturedAt || new Date().toISOString(),
      coordinates: geoData.coordinates || [],
      gps: geoData.gps || (geoData.coordinates ? { lat: geoData.coordinates[1], lng: geoData.coordinates[0], address: 'MIDC Kolhapur, India' } : { lat: 18.5204, lng: 73.8567, address: 'MIDC Kolhapur, India' }),
    };
    setClosePhotos((prev) => [...prev, newPhoto]);
    setCameraModalVisible(false);
  };

  const handleRemovePhoto = (index) => {
    setClosePhotos((prev) => prev.filter((_, i) => i !== index));
  };

  // Document & Photo Attachment Picker
  const [uploadingDoc, setUploadingDoc] = useState(false);

  const pickDocumentFromDevice = useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || (!result.assets && !result.uri)) return;

      const picked = result.assets ? result.assets[0] : result;
      const fileUri = picked.uri;
      const fileName = picked.name || `Document_${Date.now()}`;
      const fileType = picked.mimeType || picked.type || 'application/octet-stream';
      const fileSize = picked.size || 0;

      if (!fileUri) {
        Alert.alert('Error', 'Could not read the selected file.');
        return;
      }

      setUploadingDoc(true);

      const formData = new FormData();
      formData.append('file', {
        uri: fileUri,
        name: fileName,
        type: fileType,
      });
      await appendGeoTagIfImage(formData, fileType || fileName);

      let uploadedUrl = '';
      try {
        const upRes = await materialApi.uploadFile(formData);
        if (upRes && upRes.url) {
          uploadedUrl = upRes.url;
        }
      } catch (upErr) {
        console.warn('Document upload error:', upErr.message);
      }

      const finalUrl = uploadedUrl || fileUri;

      setCloseAttachments((prev) => [
        ...prev,
        {
          name: fileName,
          url: finalUrl,
          type: fileType,
          size: fileSize,
          uploadedAt: new Date().toISOString(),
        },
      ]);

      if (!uploadedUrl) {
        Alert.alert('Upload Notice', 'Document saved locally. It will be uploaded when you submit the form.');
      }
    } catch (err) {
      console.warn('Document picker error:', err);
      Alert.alert('Error', 'Failed to pick document. Please try again.');
    } finally {
      setUploadingDoc(false);
    }
  }, []);

  const handleCaptureAttachmentPhoto = useCallback(async () => {
    try {
      setUploadingDoc(true);
      const res = await captureGeoTaggedCameraPhoto({ prefix: 'AttachmentPhoto', quality: 0.5 });
      if (res.canceled) return;

      setCloseAttachments((prev) => [
        ...prev,
        {
          name: res.name,
          url: res.url,
          type: 'image',
          size: res.size || 0,
          geoTag: res.geoTag || null,
          uploadedAt: res.uploadedAt || new Date().toISOString(),
        },
      ]);

      if (!res.uploaded) {
        Alert.alert('Upload Notice', 'Photo saved locally. It will be uploaded when you submit the form.');
      }
    } catch (err) {
      console.warn('Camera capture error:', err);
      Alert.alert('Error', 'Failed to capture photo. Please try again.');
    } finally {
      setUploadingDoc(false);
    }
  }, []);

  const handlePickAttachment = useCallback(() => {
    Alert.alert(
      'Attach Document / Photo',
      'Select how you would like to attach your file:',
      [
        {
          text: '📄 Upload Document (Any Format)',
          onPress: pickDocumentFromDevice,
        },
        {
          text: '📷 Capture Live Photo',
          onPress: handleCaptureAttachmentPhoto,
        },
        {
          text: 'Cancel',
          style: 'cancel',
        },
      ]
    );
  }, [pickDocumentFromDevice, handleCaptureAttachmentPhoto]);

  const handleRemoveAttachment = (index) => {
    setCloseAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  // Resolve selectedMgmtObj before handleSubmit so it's accessible inside success alert
  const selectedMgmtObj = managementUsers.find(
    (u) => String(u._id || u.id) === String(managementApproverId)
  );

  // Submit Handler
  const handleSubmit = async () => {
    if (submitting || isSubmitted) return;
    if (hasPendingAction) {
      const activeType = isSplitPending ? 'Split' : isExchangePending ? 'Exchange' : isTransferPending ? 'Transfer' : isReturnPending ? 'Return' : 'Conversion';
      Alert.alert(
        'Action Pending',
        `This barcode has an active ${activeType} request in progress. Please wait until it is resolved before creating a new conversion.`
      );
      return;
    }
    if (!barcode.trim()) {
      Alert.alert('Validation Error', 'Please enter or scan a barcode.');
      return;
    }

    if (['DC FOC', 'Invoice'].includes(docType) && !selectedCustomerName) {
      Alert.alert('Validation Error', `Please select a customer from Tally Prime for ${docType}.`);
      return;
    }
    if (['DC FOC', 'Invoice'].includes(docType) && !managementApproverId) {
      Alert.alert('Validation Error', `Please choose a Management Approver for ${docType}.`);
      return;
    }
    if (!remarks.trim()) {
      Alert.alert('Validation Error', 'Please enter remarks / business justification.');
      return;
    }
    if (closePhotos.length === 0) {
      Alert.alert('Validation Error', 'Please capture at least one live verification photo with GPS coordinates.');
      return;
    }

    try {
      setSubmitting(true);
      const firstGps = closePhotos[0]?.gps || {};
      const latestGps = {
        lat: firstGps.latitude || firstGps.lat || closePhotos[0]?.coordinates?.[1] || 18.5204,
        lng: firstGps.longitude || firstGps.lng || closePhotos[0]?.coordinates?.[0] || 73.8567,
        address: firstGps.address || 'MIDC Kolhapur, Maharashtra, India',
      };

      // Upload any locally-stored attachments that failed earlier
      const uploadedDocs = [];
      for (const att of closeAttachments) {
        if (att.url && !att.url.startsWith('http')) {
          // Local file URI – try uploading now
          try {
            const fd = new FormData();
            fd.append('file', { uri: att.url, name: att.name, type: att.type });
            const upRes = await materialApi.uploadFile(fd);
            if (upRes && upRes.url) {
              uploadedDocs.push({ ...att, url: upRes.url });
              continue;
            }
          } catch (_) {}
        }
        uploadedDocs.push(att);
      }

      const payload = {
        barcode: barcode.trim().toUpperCase(),
        documentType: docType,
        remarks: remarks.trim(),
        customerName: ['DC FOC', 'Invoice'].includes(docType) ? selectedCustomerName : undefined,
        managementApprover: ['DC FOC', 'Invoice'].includes(docType) ? managementApproverId : undefined,
        teamLead: docType === 'DC Internal' ? (teamLeadId || undefined) : undefined,
        photos: closePhotos.map((p) => ({
          url: p.url,
          capturedAt: p.capturedAt,
          coordinates: p.coordinates,
          gps: p.gps || latestGps,
        })),
        gps: latestGps,
        documents: uploadedDocs.map((d) => ({
          name: d.name,
          url: d.url,
          type: d.type,
          size: d.size,
          uploadedAt: d.uploadedAt,
        })),
      };

      const res = await materialApi.convertBarcode(payload);
      if (res && res.success !== false && !res.error && (res._id || res.data || res.message)) {
        setIsSubmitted(true);
        // Reset form state
        setRemarks('');
        setSelectedCustomerName('');
        setManagementApproverId('');
        setClosePhotos([]);
        setCloseAttachments([]);

        const mgmtName = selectedMgmtObj ? (selectedMgmtObj.fullName || selectedMgmtObj.name) : 'Selected Approver';
        Alert.alert(
          'Conversion Request Submitted',
          docType === 'DC Internal'
            ? `Barcode conversion request to DC Internal submitted! It will route to your Team Leader (${teamLeadName || 'Immediate Manager'}) ➔ Store Admin.`
            : `Barcode conversion request to ${docType} submitted! It will route to Management Approver (${mgmtName}) ➔ Accounts Admin ➔ Store Admin.`,
          [
            {
              text: 'OK',
              onPress: () => {
                navigation.replace('BarcodeDetailScreen', { barcode: barcode.trim().toUpperCase() });
              },
            },
          ]
        );
      } else {
        Alert.alert('Error', res?.message || 'Conversion request failed.');
      }
    } catch (err) {
      Alert.alert('Error', err.response?.data?.message || err.message || 'Something went wrong.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <MaterialHeader title="Convert Barcode" navigation={navigation} />
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color="#2563eb" />
          <Text style={styles.loadingText}>Loading Barcode Details...</Text>
        </View>
      </SafeAreaView>
    );
  }
  // selectedMgmtObj is now defined above handleSubmit to avoid reference errors

  const filteredCustomers = tallyCustomers.filter((cust) => {
    if (!customerSearchQuery.trim()) return true;
    const q = customerSearchQuery.toLowerCase().trim();
    if (typeof cust === 'string') return cust.toLowerCase().includes(q);
    const cName = String(cust.customerName || cust.name || '').toLowerCase();
    const cCode = String(cust.customerCode || '').toLowerCase();
    const cCity = String(cust.registeredOffice?.city || '').toLowerCase();
    const cGst = String(cust.financialInfo?.gstNumber || '').toLowerCase();
    return cName.includes(q) || cCode.includes(q) || cCity.includes(q) || cGst.includes(q);
  });

  const filteredManagementUsers = managementUsers.filter((u) => {
    if (!managementSearchQuery.trim()) return true;
    const q = managementSearchQuery.toLowerCase().trim();
    const name = (u.fullName || u.name || '').toLowerCase();
    const empId = (u.employeeId || u.employeeIdCode || '').toLowerCase();
    const dept = (typeof u.department === 'object' ? u.department?.name : u.department || '').toLowerCase();
    return name.includes(q) || empId.includes(q) || dept.includes(q);
  });

  return (
    <FormScreenShell>
      <MaterialHeader
        title={docType === 'Invoice' ? 'Convert to Invoice' : 'Convert to Delivery Challan'}
        subtitle={`Serial: ${barcode || 'Selected'}`}
        navigation={navigation}
        rightElement={
          <FormHeaderBadge label={(bc?.status || 'ACTIVE').toUpperCase()} tone="green" />
        }
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {hasPendingAction && (
          <View style={[formStyles.noticeAmber, { marginBottom: 14 }]}>
            <AlertTriangle size={17} color="#b45309" style={{ marginTop: 1 }} />
            <Text style={formStyles.noticeAmberText}>
              Note: This barcode currently has an active {isSplitPending ? 'Split' : isExchangePending ? 'Exchange' : isTransferPending ? 'Transfer' : isReturnPending ? 'Return' : 'Conversion'} request in progress.
            </Text>
          </View>
        )}

        {/* Compact Material & Asset Context Card */}
        <FormContextCard
          title={matName}
          badge={`Total: ₹${totalValuation.toLocaleString('en-IN')}`}
          badgeTone="blue"
          accentColor={FORM_UI.primary}
        >
          <Text style={formStyles.contextMetaText}>
            Qty: <Text style={formStyles.contextMetaBold}>{matQty} {matUnit}</Text>
            {'  •  '}
            Unit: <Text style={formStyles.contextMetaBold}>₹{matPrice}</Text>
            {'  •  '}
            Owner: <Text style={formStyles.contextMetaBold}>{bc?.owner?.fullName || 'Store Warehouse'}</Text>
          </Text>
          {matDesc ? (
            <Text style={[formStyles.contextMetaText, { marginTop: 4 }]} numberOfLines={2}>
              {matDesc}
            </Text>
          ) : null}
        </FormContextCard>

        {/* Section 01: Select Document Type & Routing */}
        <FormSectionCard step="01" title="Select Document Type" required>
          <View style={[formStyles.segmentedTrack, { marginBottom: 12 }]}>
            {[
              { key: 'DC Internal', label: 'DC Internal' },
              { key: 'DC FOC', label: 'DC FOC' },
              { key: 'Invoice', label: 'Tax Invoice' },
            ].map((item) => {
              const isSelected = docType === item.key;
              return (
                <TouchableOpacity
                  key={item.key}
                  style={[formStyles.segmentedBtn, isSelected && formStyles.segmentedBtnActive]}
                  onPress={() => {
                    setDocType(item.key);
                    setSelectedCustomerName('');
                  }}
                >
                  <Text
                    style={[
                      formStyles.segmentedText,
                      isSelected && formStyles.segmentedTextActive,
                    ]}
                    numberOfLines={1}
                  >
                    {item.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Workflow Route Preview Badge */}
          <View style={[formStyles.noticeBlue, { marginBottom: 12 }]}>
            <ShieldCheck size={16} color={FORM_UI.primary} style={{ marginTop: 1 }} />
            <Text style={[formStyles.noticeBlueText, { color: '#312e81' }]}>
              {docType === 'DC Internal'
                ? `Route: Requester → Team Leader (${teamLeadName || 'Immediate Manager'}) → Store → Closed (Godown Transfer)`
                : docType === 'DC FOC'
                ? `Route: Requester → Management (${selectedMgmtObj ? (selectedMgmtObj.fullName || selectedMgmtObj.name) : 'Selected Approver'}) → Accounts → Store → Closed (Delivery Note)`
                : `Route: Requester → Management (${selectedMgmtObj ? (selectedMgmtObj.fullName || selectedMgmtObj.name) : 'Selected Approver'}) → Accounts → Store → Closed (Tax Invoice)`}
            </Text>
          </View>

          {/* DC Internal: Assigned Team Lead Display */}
          {docType === 'DC Internal' && (
            <View style={styles.tlCard}>
              <View style={styles.tlIconCircle}>
                <UserCheck size={18} color="#0284c7" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.tlCardLabel}>ASSIGNED TEAM LEADER</Text>
                <Text style={styles.tlCardName}>{teamLeadName || 'Department Team Leader'}</Text>
                <Text style={styles.tlCardSub}>
                  Direct supervisor & initial approval reviewer for internal delivery
                </Text>
              </View>
            </View>
          )}

          {/* Customer & Management Fields (for DC FOC and Invoice) */}
          {['DC FOC', 'Invoice'].includes(docType) && (
            <>
              <FormField
                label="Customer (Customer Master)"
                required
                hint={
                  <TouchableOpacity
                    onPress={loadTallyCustomers}
                    disabled={isRefreshingTally}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                  >
                    {isRefreshingTally ? (
                      <ActivityIndicator size="small" color={FORM_UI.primary} />
                    ) : (
                      <>
                        <RefreshCw size={12} color={FORM_UI.primary} />
                        <Text style={{ fontSize: 11.5, color: FORM_UI.primary, fontWeight: '700' }}>Refresh</Text>
                      </>
                    )}
                  </TouchableOpacity>
                }
              >
                <TouchableOpacity
                  style={formStyles.selectBtn}
                  onPress={() => {
                    setCustomerSearchQuery('');
                    setCustomerPickerVisible(true);
                  }}
                >
                  <Building2 size={16} color={FORM_UI.primary} />
                  <Text
                    style={selectedCustomerName ? formStyles.selectText : formStyles.selectPlaceholder}
                    numberOfLines={1}
                  >
                    {selectedCustomerName || 'Select Customer from Customer Master...'}
                  </Text>
                  <ChevronDown size={17} color="#64748b" />
                </TouchableOpacity>
              </FormField>

              <FormField label="Management Approver" required hint="Auto-assigned from hierarchy" last>
                <View style={[formStyles.selectBtn, { backgroundColor: '#f8fafc' }]}>
                  <UserCheck size={16} color={selectedMgmtObj ? FORM_UI.primary : '#64748b'} />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={selectedMgmtObj ? formStyles.selectText : formStyles.selectPlaceholder}
                      numberOfLines={1}
                    >
                      {selectedMgmtObj
                        ? `${selectedMgmtObj.fullName || selectedMgmtObj.name}${selectedMgmtObj.department ? ` (${typeof selectedMgmtObj.department === 'object' ? selectedMgmtObj.department.name : selectedMgmtObj.department})` : ''}`
                        : 'No Management Approver configured'}
                    </Text>
                    {optionalMgmtApproverName ? (
                      <Text style={{ fontSize: 11, color: '#6366f1', fontWeight: '600', marginTop: 2 }} numberOfLines={1}>
                        Optional Approver: {optionalMgmtApproverName}
                      </Text>
                    ) : null}
                  </View>
                </View>
              </FormField>
            </>
          )}
        </FormSectionCard>

        {/* Section 02: Justification, Geo-Photos & Docs */}
        <FormSectionCard step="02" title="Justification, Geo-Photos & Docs">
          <FormField label="Business Justification / Remarks" required>
            <TextInput
              style={formStyles.textArea}
              multiline
              numberOfLines={3}
              placeholder={
                docType === 'DC Internal'
                  ? 'Provide reason for internal delivery or site consumption...'
                  : docType === 'DC FOC'
                  ? 'Provide business justification for Free-of-Cost customer handover...'
                  : 'Provide tax billing, order reference, or commercial project context...'
              }
              placeholderTextColor="#94a3b8"
              value={remarks}
              onChangeText={setRemarks}
            />
          </FormField>

          <FormField
            label="Live Geo-Tagged Verification Photos"
            required
            hint={`${closePhotos.length} photo(s)`}
          >
            <View style={formStyles.photoStrip}>
              {closePhotos.map((p, idx) => (
                <View key={idx} style={formStyles.photoThumbWrap}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    style={{ width: '100%', height: '100%' }}
                    onPress={() => setZoomPhoto({ uri: p.url, title: `Verification Photo #${idx + 1}` })}
                  >
                    <Image source={{ uri: p.url }} style={formStyles.photoThumb} />
                  </TouchableOpacity>
                  <View style={formStyles.gpsBadge} pointerEvents="none">
                    <Text style={formStyles.gpsBadgeText} numberOfLines={1}>
                      {p.gps?.lat ? `${Number(p.gps.lat).toFixed(2)}, ${Number(p.gps.lng).toFixed(2)}` : 'GPS OK'}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={formStyles.photoRemoveBtn}
                    onPress={() => handleRemovePhoto(idx)}
                  >
                    <X size={12} color="#ffffff" />
                  </TouchableOpacity>
                </View>
              ))}

              <TouchableOpacity
                style={formStyles.addPhotoTile}
                onPress={() => setCameraModalVisible(true)}
                activeOpacity={0.8}
              >
                <Camera size={20} color={FORM_UI.primary} />
                <Text style={formStyles.addPhotoText}>+ Photo</Text>
              </TouchableOpacity>
            </View>
          </FormField>

          <FormField
            label="Supporting Documents"
            hint={`Optional · ${closeAttachments.length} file(s)`}
            last
          >
            <View style={formStyles.docBtnRow}>
              <TouchableOpacity
                style={[formStyles.docBtn, uploadingDoc && { opacity: 0.6 }]}
                onPress={pickDocumentFromDevice}
                disabled={uploadingDoc}
              >
                {uploadingDoc ? (
                  <ActivityIndicator size="small" color={FORM_UI.primary} />
                ) : (
                  <Paperclip size={15} color={FORM_UI.primary} />
                )}
                <Text style={formStyles.docBtnText}>{uploadingDoc ? 'Uploading...' : 'Pick Doc'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[formStyles.docBtn, uploadingDoc && { opacity: 0.6 }]}
                onPress={handleCaptureAttachmentPhoto}
                disabled={uploadingDoc}
              >
                <Camera size={15} color={FORM_UI.primary} />
                <Text style={formStyles.docBtnText}>Photo</Text>
              </TouchableOpacity>
            </View>

            {closeAttachments.map((f, idx) => {
              const canZoom = Boolean(f.url && isImageAttachment(f));
              return (
                <View key={idx} style={formStyles.docItemRow}>
                  <TouchableOpacity
                    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
                    activeOpacity={canZoom ? 0.75 : 1}
                    onPress={() => {
                      if (canZoom) setZoomPhoto({ uri: f.url, title: f.name || `Attachment #${idx + 1}` });
                    }}
                  >
                    {canZoom ? (
                      <Image source={{ uri: f.url }} style={{ width: 32, height: 32, borderRadius: 6 }} />
                    ) : (
                      <Paperclip size={15} color={FORM_UI.primary} />
                    )}
                    <Text style={formStyles.docItemName} numberOfLines={1}>
                      {f.name}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleRemoveAttachment(idx)} style={{ padding: 4 }}>
                    <Trash2 size={15} color="#dc2626" />
                  </TouchableOpacity>
                </View>
              );
            })}
          </FormField>
        </FormSectionCard>
      </ScrollView>

      {/* Sticky Footer */}
      <FormStickyFooter
        onCancel={() => navigation.goBack()}
        cancelLabel="Cancel"
        onSubmit={handleSubmit}
        submitLabel={`Submit ${docType} Request`}
        submitTone="primary"
        submitting={submitting}
        submitDisabled={submitting || isSubmitted}
      />


      {/* Customer Picker Modal */}
      <Modal
        visible={customerPickerVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setCustomerPickerVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Customer (Customer Master)</Text>
              <TouchableOpacity onPress={() => setCustomerPickerVisible(false)}>
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>

            <View style={styles.searchBox}>
              <Search size={16} color="#94a3b8" />
              <TextInput
                style={styles.searchInput}
                placeholder="Search customer name, code, city, or GST..."
                placeholderTextColor="#94a3b8"
                value={customerSearchQuery}
                onChangeText={setCustomerSearchQuery}
              />
            </View>

            <FlatList
              data={filteredCustomers}
              keyExtractor={(item, index) =>
                typeof item === 'string'
                  ? item
                  : String(item._id || item.id || item.customerName || item.name || `cust-${index}`)
              }
              renderItem={({ item }) => {
                const cName =
                  typeof item === 'string'
                    ? item
                    : String(item.customerName || item.name || '').trim();
                const metaParts =
                  typeof item === 'object' && item
                    ? [
                        item.customerCode ? `Code: ${item.customerCode}` : '',
                        item.registeredOffice?.city || '',
                        item.financialInfo?.gstNumber ? `GST: ${item.financialInfo.gstNumber}` : '',
                      ].filter(Boolean)
                    : [];
                const isSelected = selectedCustomerName === cName;
                return (
                  <TouchableOpacity
                    style={[styles.listItem, isSelected && styles.listItemActive]}
                    onPress={() => {
                      setSelectedCustomerName(cName);
                      setCustomerPickerVisible(false);
                    }}
                  >
                    <Building2 size={18} color={isSelected ? '#2563eb' : '#64748b'} />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={[styles.listItemName, isSelected && styles.listItemNameActive]}>
                        {cName}
                      </Text>
                      <Text style={styles.listItemSub} numberOfLines={1}>
                        {metaParts.length > 0 ? metaParts.join(' • ') : 'Customer Master'}
                      </Text>
                    </View>
                    {isSelected && <Check size={16} color="#2563eb" />}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <View style={{ padding: 20, alignItems: 'center' }}>
                  <Text style={{ fontSize: 13, color: '#94a3b8' }}>
                    No customers found in Customer Master.
                  </Text>
                </View>
              }
            />
          </View>
        </View>
      </Modal>

      <MaterialImageZoomModal
        visible={Boolean(zoomPhoto?.uri)}
        uri={zoomPhoto?.uri}
        title={zoomPhoto?.title || 'Photo Preview'}
        onClose={() => setZoomPhoto(null)}
      />

      {/* Management Approver Picker Modal */}
      <Modal
        visible={managementPickerVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setManagementPickerVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Choose Management Approver</Text>
              <TouchableOpacity onPress={() => setManagementPickerVisible(false)}>
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>

            <View style={styles.searchBox}>
              <Search size={16} color="#94a3b8" />
              <TextInput
                style={styles.searchInput}
                placeholder="Search management approver..."
                placeholderTextColor="#94a3b8"
                value={managementSearchQuery}
                onChangeText={setManagementSearchQuery}
              />
            </View>

            <FlatList
              data={filteredManagementUsers}
              keyExtractor={(item, index) => String(item._id || item.id || `mgmt-${index}`)}
              renderItem={({ item }) => {
                const isSelected = String(managementApproverId) === String(item._id || item.id);
                const rawDept = typeof item.department === 'object' ? item.department?.name : item.department || '';
                const deptName = rawDept && !/^[0-9a-fA-F]{24}$/.test(String(rawDept).trim()) ? String(rawDept).trim() : '';
                return (
                  <TouchableOpacity
                    style={[styles.listItem, isSelected && styles.listItemActive]}
                    onPress={() => {
                      setManagementApproverId(item._id || item.id);
                      setManagementPickerVisible(false);
                    }}
                  >
                    <UserCheck size={18} color={isSelected ? '#4f46e5' : '#64748b'} />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={[styles.listItemName, isSelected && styles.listItemNameActive]}>
                        {item.fullName || item.name}
                      </Text>
                      <Text style={styles.listItemSub}>
                        {item.designation || item.role || 'Management'}{deptName ? ` • ${deptName}` : ''}
                      </Text>
                    </View>
                    {isSelected && <Check size={16} color="#4f46e5" />}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <View style={{ padding: 20, alignItems: 'center' }}>
                  <Text style={{ fontSize: 13, color: '#94a3b8' }}>No management approvers found.</Text>
                </View>
              }
            />
          </View>
        </View>
      </Modal>

      {/* Live GeoCamera Modal */}
      <GeoCameraModal
        visible={cameraModalVisible}
        onClose={() => setCameraModalVisible(false)}
        onCaptureSuccess={handlePhotoCaptured}
        title="Live Physical Verification Camera"
      />

      <MaterialModuleFooter navigation={navigation} currentScreen="barcodes" />
    </FormScreenShell>
  );
};

const styles = StyleSheet.create({
  tlCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#f0f9ff',
    borderColor: '#bae6fd',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  tlIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#e0f2fe',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tlCardLabel: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#0369a1',
    letterSpacing: 0.4,
  },
  tlCardName: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0c4a6e',
    marginTop: 1,
  },
  tlCardSub: {
    fontSize: 11,
    color: '#0284c7',
    marginTop: 1,
  },
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  centerBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 13,
    color: '#64748b',
    fontWeight: '600',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
    gap: 14,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
    gap: 12,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    paddingBottom: 10,
  },
  cardHeaderTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0f172a',
    marginBottom: 4,
  },
  fieldLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#64748b',
    letterSpacing: 0.5,
  },
  docTypeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  docChip: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 6,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  docChipText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#1e293b',
  },
  docChipSub: {
    fontSize: 9,
    fontWeight: '600',
    textAlign: 'center',
  },
  workflowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#eef2ff',
    borderWidth: 1,
    borderColor: '#c7d2fe',
    borderRadius: 12,
    padding: 10,
  },
  workflowText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#3730a3',
    flex: 1,
  },
  detailBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  detailLabel: {
    fontSize: 9,
    fontWeight: '800',
    color: '#94a3b8',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  detailValBold: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0f172a',
  },
  detailValSub: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  grid2Row: {
    flexDirection: 'row',
    gap: 10,
  },
  pickerButton: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pickerButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0f172a',
    flex: 1,
  },
  textArea: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 13,
    color: '#0f172a',
    textAlignVertical: 'top',
    minHeight: 75,
  },
  subSection: {
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    paddingTop: 12,
    gap: 6,
  },
  actionOutlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  actionOutlineBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563eb',
  },
  counterText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#94a3b8',
  },
  photoThumbCard: {
    position: 'relative',
    width: 85,
    height: 85,
    borderRadius: 12,
    overflow: 'hidden',
    marginRight: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  photoThumbImg: {
    width: '100%',
    height: '100%',
  },
  photoGpsOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    paddingVertical: 2,
    paddingHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  photoGpsText: {
    fontSize: 8,
    color: '#ffffff',
    fontWeight: '700',
    flex: 1,
  },
  photoDeleteBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(220, 38, 38, 0.85)',
    borderRadius: 8,
    padding: 3,
  },
  attachmentItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  attachmentName: {
    fontSize: 11,
    fontWeight: '600',
    color: '#334155',
    flex: 1,
    marginHorizontal: 8,
  },
  removeText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#dc2626',
  },
  superAdminNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 6,
  },
  superAdminNoticeText: {
    fontSize: 10,
    color: '#64748b',
    fontWeight: '600',
    flex: 1,
  },
  buttonRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    paddingTop: 14,
    marginTop: 4,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#f1f5f9',
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#64748b',
  },
  submitBtn: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#ffffff',
  },
  pendingBannerBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 12,
  },
  pendingBannerText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#b45309',
    flex: 1,
    lineHeight: 16,
  },
  blockedCard: {
    margin: 20,
    backgroundColor: '#ffffff',
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
    gap: 12,
  },
  blockedIconBox: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#fef3c7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  blockedTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0f172a',
  },
  blockedText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748b',
    textAlign: 'center',
    lineHeight: 18,
  },
  backBtn: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 6,
  },
  backBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#ffffff',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '75%',
    padding: 16,
    gap: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 6,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 42,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0f172a',
    marginLeft: 8,
  },
  listItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  listItemActive: {
    backgroundColor: '#eff6ff',
    borderRadius: 10,
  },
  listItemName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1e293b',
  },
  listItemNameActive: {
    color: '#2563eb',
  },
  listItemSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 1,
  },
});

export default ConvertMaterialScreen;
