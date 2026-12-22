import {
  Camera,
  CheckSquare,
  FileText,
  Package,
  Paperclip,
  RotateCcw,
  Square,
  Trash2,
  User,
  X,
  ChevronDown,
  Check,
} from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DocumentPicker from 'expo-document-picker';
import materialApi from '../api/materialApi';
import { filterEligibleHandlers } from '../utils/handlerFilter';
import { appendGeoTagIfImage } from '../utils/materialGeoPhoto';
import GeoCameraModal from '../components/GeoCameraModal';
import MaterialHeader from '../components/MaterialHeader';
import MaterialImageZoomModal, { isImageAttachment } from '../components/MaterialImageZoomModal';
import {
  FormScreenShell,
  FormSectionCard,
  FormField,
  FormStickyFooter,
  FormHeaderBadge,
  formStyles,
  FORM_UI,
} from '../components/MaterialFormUI';

const REASON_OPTIONS = [
  'Project Completed',
  'Damaged / Needs Repair',
  'Defective Unit Replacement',
  'Incorrect Specification Sourced',
];

const CONDITION_OPTIONS = [
  { value: 'good', label: 'Good' },
  { value: 'damaged', label: 'Damaged' },
  { value: 'needs_repair', label: 'Needs Repair' },
  { value: 'defective', label: 'Defective' },
];

const ReturnMultipleScreen = ({ route, navigation }) => {
  const transactionId = route.params?.id || route.params?.transactionId || '';
  const [barcodes, setBarcodes] = useState([]);
  const [loadingBarcodes, setLoadingBarcodes] = useState(true);
  const [selectedBarcodes, setSelectedBarcodes] = useState([]);

  // Return Reason & Physical Condition & Remarks
  const [returnReason, setReturnReason] = useState('Project Completed');
  const [returnCondition, setReturnCondition] = useState('good');
  const [remarks, setRemarks] = useState('');

  // Handover Method & Transporter
  const [returnMethod, setReturnMethod] = useState('direct'); // 'direct' | 'handler'
  const [handlers, setHandlers] = useState([]);
  const [selectedHandlerId, setSelectedHandlerId] = useState('');
  const [otherHandlerName, setOtherHandlerName] = useState('');
  const [handlerSearchQuery, setHandlerSearchQuery] = useState('');

  // Modals
  const [reasonPickerVisible, setReasonPickerVisible] = useState(false);
  const [conditionPickerVisible, setConditionPickerVisible] = useState(false);
  const [handlerPickerVisible, setHandlerPickerVisible] = useState(false);

  // Photos & Documents State
  const [photosList, setPhotosList] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [zoomPhoto, setZoomPhoto] = useState(null);
  const [geoCameraVisible, setGeoCameraVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  useEffect(() => {
    fetchInitialData();
  }, [transactionId]);

  const fetchInitialData = async () => {
    try {
      setLoadingBarcodes(true);
      const [bcRes, uRes, storeRes] = await Promise.all([
        transactionId
          ? materialApi.getBarcodesByTransaction(transactionId)
          : materialApi.getMyActiveBarcodes(),
        materialApi.getUsers(),
        materialApi.getStoreEmployees().catch(() => null),
      ]);

      let bcList = bcRes?.barcodes || bcRes?.data || bcRes || [];
      if (!Array.isArray(bcList)) bcList = [];

      if (bcList.length === 0 && transactionId) {
        try {
          const txnRes = await materialApi.getTransactionById(transactionId);
          const txnObj = txnRes?.transaction || txnRes?.data || txnRes;
          if (txnObj && Array.isArray(txnObj.materials)) {
            const extracted = [];
            txnObj.materials.forEach((m) => {
              if (Array.isArray(m.barcodes)) {
                m.barcodes.forEach((b) => {
                  const bStr = typeof b === 'string' ? b : (b?.barcode || b?.code);
                  const bStatus = (typeof b === 'object' ? (b?.status || 'Active') : 'Active').toLowerCase();
                  if (bStr && (bStatus === 'active' || bStatus === 'issued')) {
                    extracted.push({
                      _id: bStr,
                      barcode: bStr,
                      status: 'Active',
                      materialName: m.materialName || m.name || 'Material',
                      owner: (typeof b === 'object' && b?.owner) ? b.owner : txnObj.requester,
                    });
                  }
                });
              }
            });
            bcList = extracted;
          }
        } catch (txnErr) {
          console.warn('Fallback transaction barcodes fetch warning:', txnErr.message);
        }
      }

      // Collect all pending barcode strings from active pending requests
      const pendingSet = new Set();
      (bcRes?.pendingReturns || []).forEach((r) => {
        if (r.barcode) pendingSet.add(String(r.barcode).trim().toUpperCase());
        (r.barcodes || []).forEach((b) => pendingSet.add(String(typeof b === 'string' ? b : b?.barcode || '').trim().toUpperCase()));
      });
      (bcRes?.pendingMerges || []).forEach((m) => {
        (m.mergeBarcodes || []).forEach((mb) => pendingSet.add(String(typeof mb === 'string' ? mb : mb?.barcode || '').trim().toUpperCase()));
      });
      (bcRes?.pendingCloses || []).forEach((c) => {
        if (c.barcode) pendingSet.add(String(c.barcode).trim().toUpperCase());
      });
      (bcRes?.pendingTransfers || []).forEach((t) => {
        if (t.barcode) pendingSet.add(String(t.barcode).trim().toUpperCase());
      });

      // Resolve current logged-in user ID BEFORE filtering so Store TL cannot open another user's Return All form
      let curUserId = '';
      try {
        const uStr = await AsyncStorage.getItem('user');
        if (uStr) {
          const uObj = JSON.parse(uStr);
          curUserId = String(uObj._id || uObj.id || uObj.user?._id || uObj.user?.id || '').trim();
        }
      } catch (e) {}
      if (!curUserId) {
        try {
          const meRes = await materialApi.getCurrentUser();
          const meObj = meRes?.user || meRes?.data || meRes;
          curUserId = String(meObj?._id || meObj?.id || '').trim();
        } catch (_) {}
      }

      // Strictly filter out non-active barcodes AND barcodes owned by another user
      const activeBarcodesOnly = bcList.filter((b) => {
        if (!b) return false;
        const bCode = String(typeof b === 'string' ? b : (b.barcode || b.code || b._id || '')).trim().toUpperCase();
        if (!bCode) return false;
        if (pendingSet.has(bCode)) return false;

        const bStatus = String(typeof b === 'object' ? (b.status || 'Active') : 'Active').toLowerCase().trim();
        // Strictly exclude closed, pending, or non-returnable statuses (Exchanged barcodes ARE allowed for Return All)
        if (['closed', 'returned', 'merged', 'split', 'in_transit', 'dispatched', 'pending_acceptance'].includes(bStatus)) {
          return false;
        }
        if (bStatus.includes('pending') || bStatus.includes('close') || bStatus.includes('return')) {
          return false;
        }
        if (!(bStatus === 'active' || bStatus === 'issued' || bStatus === 'exchanged')) return false;

        if (typeof b === 'object' && b.owner && curUserId) {
          const ownerId = String(typeof b.owner === 'object' ? (b.owner._id || b.owner.id || '') : b.owner).trim();
          if (ownerId && ownerId !== curUserId) return false;
        }
        return true;
      });

      if (transactionId && activeBarcodesOnly.length === 0) {
        setBarcodes([]);
        setSelectedBarcodes([]);
        Alert.alert(
          'Access Restricted',
          'You can only open the Return All form for active barcodes currently in your own custody.',
          [{ text: 'OK', onPress: () => navigation.goBack() }]
        );
        return;
      }

      setBarcodes(activeBarcodesOnly);
      setSelectedBarcodes(activeBarcodesOnly.map((b) => (typeof b === 'string' ? b : (b.barcode || b))).filter(Boolean));

      const eligibleHandlers = filterEligibleHandlers(uRes, {
        currentUserId: curUserId,
        storeTeamLead: storeRes?.data?.teamLead || storeRes?.teamLead || null,
      });

      setHandlers(eligibleHandlers);
      if (eligibleHandlers.length > 0) setSelectedHandlerId(eligibleHandlers[0]._id || eligibleHandlers[0].id);
    } catch (err) {
      console.warn('Error fetching return multiple data:', err);
    } finally {
      setLoadingBarcodes(false);
    }
  };

  const toggleBarcodeSelection = (bCode) => {
    if (selectedBarcodes.includes(bCode)) {
      setSelectedBarcodes(selectedBarcodes.filter((b) => b !== bCode));
    } else {
      setSelectedBarcodes([...selectedBarcodes, bCode]);
    }
  };

  const handleSelectAllBarcodes = () => {
    const allCodes = barcodes.map((b) => typeof b === 'string' ? b : b.barcode).filter(Boolean);
    if (selectedBarcodes.length === allCodes.length) {
      setSelectedBarcodes([]);
    } else {
      setSelectedBarcodes(allCodes);
    }
  };

  const handleCapturePhotoSuccess = (data) => {
    if (!data || !data.photoUrl) return;
    setPhotosList((prev) => [
      ...prev,
      {
        url: data.photoUrl,
        capturedAt: new Date().toISOString(),
        coordinates: data.coordinates,
        gps: data.gps,
      },
    ]);
    setGeoCameraVisible(false);
  };

  const handleRemovePhoto = (index) => {
    setPhotosList((prev) => prev.filter((_, i) => i !== index));
  };

  const [uploadingDoc, setUploadingDoc] = useState(false);

  const handlePickDocument = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled || !result.assets || result.assets.length === 0) return;
      const asset = result.assets[0];
      const fileName = asset.name || `ReturnDoc_${Date.now()}`;
      const mimeType = asset.mimeType || 'application/octet-stream';

      setUploadingDoc(true);
      const formData = new FormData();
      formData.append('file', {
        uri: asset.uri,
        name: fileName,
        type: mimeType,
      });
      await appendGeoTagIfImage(formData, mimeType || fileName);

      const uploadRes = await materialApi.uploadFile(formData);
      if (uploadRes && uploadRes.success === false) {
        Alert.alert('Upload Failed', uploadRes.message || 'Could not upload document.');
        return;
      }
      const hostedUrl = uploadRes?.url || uploadRes?.data?.url;
      if (!hostedUrl) {
        Alert.alert('Upload Failed', 'Server did not return an uploaded file URL.');
        return;
      }

      const lowerName = fileName.toLowerCase();
      const docType = lowerName.endsWith('.pdf')
        ? 'pdf'
        : /\.(doc|docx)$/.test(lowerName)
        ? 'word'
        : /\.(xls|xlsx|csv)$/.test(lowerName)
        ? 'excel'
        : 'file';

      setDocuments((prev) => [
        ...prev,
        {
          url: hostedUrl,
          name: fileName,
          type: docType,
          mime: mimeType,
          uploadedAt: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      Alert.alert('Upload Error', err?.message || 'Failed to pick or upload document.');
    } finally {
      setUploadingDoc(false);
    }
  };

  const handleReturnSubmit = async () => {
    if (submitting || isSubmitted) return;
    if (selectedBarcodes.length === 0) {
      Alert.alert('Validation Error', 'Please select at least 1 barcode to return.');
      return;
    }
    if (returnMethod === 'handler' && !selectedHandlerId) {
      Alert.alert('Validation Error', 'Please select a sourcing handler to collect items from the field.');
      return;
    }
    if (returnMethod === 'handler' && selectedHandlerId === 'OTHER' && !otherHandlerName.trim()) {
      Alert.alert('Validation Error', 'Please enter the external handler name.');
      return;
    }
    if (photosList.length === 0) {
      Alert.alert('Validation Error', 'Please capture at least one live geo-tagged photo proof.');
      return;
    }

    try {
      setSubmitting(true);
      const payload = {
        transactionId,
        barcodesToReturn: selectedBarcodes,
        reason: returnReason,
        condition: returnCondition,
        remarks: remarks.trim() || returnReason,
        returnMethod,
        handlerId: returnMethod === 'handler' ? selectedHandlerId : undefined,
        returnHandler: returnMethod === 'handler' ? selectedHandlerId : undefined,
        otherHandlerName: (returnMethod === 'handler' && selectedHandlerId === 'OTHER') ? otherHandlerName.trim() : undefined,
        photos: photosList,
        coordinates: photosList[0]?.coordinates || [73.8567, 18.5204],
        documents,
      };

      const res = await materialApi.returnMultipleBarcodes(payload);
      if (res && (res.success || res._id || Array.isArray(res.returns) || (res.message && res.message.toLowerCase().includes('success')))) {
        setIsSubmitted(true);
        // Reset form state so back button never reveals submitted form
        setRemarks('');
        setPhotosList([]);
        setDocuments([]);
        setSelectedBarcodes([]);

        Alert.alert(
          'Success',
          `${selectedBarcodes.length} barcode(s) submitted for Store warehouse return!`,
          [
            {
              text: 'OK',
              onPress: () => navigation.replace('BarcodeViewAllScreen'),
            },
          ]
        );
      } else {
        Alert.alert('Error', res?.message || 'Bulk return request failed.');
      }
    } catch (err) {
      Alert.alert('Error', err.response?.data?.message || err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FormScreenShell>
      <MaterialHeader
        title="Return Multiple Barcodes"
        subtitle={`TXN: ${barcodes[0]?.transactionId || route.params?.transactionCode || transactionId || 'Active Inventory'}`}
        navigation={navigation}
        rightElement={
          <FormHeaderBadge
            label={`${selectedBarcodes.length} / ${barcodes.length}`}
            tone={selectedBarcodes.length > 0 ? 'indigo' : 'slate'}
          />
        }
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Section 01: Barcodes Multi-Select Checklist */}
        <FormSectionCard
          step="01"
          title={`Select Barcodes (${selectedBarcodes.length}/${barcodes.length})`}
          required
          rightAction={
            barcodes.length > 0 ? (
              <TouchableOpacity onPress={handleSelectAllBarcodes} style={formStyles.pillActionBtn}>
                <Text style={formStyles.pillActionText}>
                  {selectedBarcodes.length === barcodes.length ? 'Deselect All' : 'Select All'}
                </Text>
              </TouchableOpacity>
            ) : null
          }
        >
          {loadingBarcodes ? (
            <ActivityIndicator size="small" color={FORM_UI.primary} style={{ marginVertical: 14 }} />
          ) : barcodes.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>No active barcodes available to return in this transaction.</Text>
            </View>
          ) : (
            <ScrollView style={{ maxHeight: 240 }} nestedScrollEnabled showsVerticalScrollIndicator>
              <View style={styles.barcodeListContainer}>
                {barcodes.map((item) => {
                  const bStr = typeof item === 'string' ? item : item.barcode;
                  const isSelected = selectedBarcodes.includes(bStr);
                  return (
                    <TouchableOpacity
                      key={item._id || bStr}
                      style={[styles.barcodeChip, isSelected && styles.barcodeChipSelected]}
                      onPress={() => toggleBarcodeSelection(bStr)}
                      activeOpacity={0.8}
                    >
                      {isSelected ? (
                        <CheckSquare size={18} color={FORM_UI.primary} />
                      ) : (
                        <Square size={18} color="#94a3b8" />
                      )}
                      <View style={{ flex: 1 }}>
                        <Text style={styles.chipTitle}>{bStr}</Text>
                        {item.materialName ? (
                          <Text style={styles.chipSub} numberOfLines={1}>{item.materialName}</Text>
                        ) : null}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>
          )}
        </FormSectionCard>

        {/* Section 02: Reason, Condition & Logistics */}
        <FormSectionCard step="02" title="Reason, Condition & Logistics">
          <View style={styles.twoColRow}>
            <View style={{ flex: 1 }}>
              <FormField label="Reason" required>
                <TouchableOpacity
                  style={formStyles.selectBtn}
                  onPress={() => setReasonPickerVisible(true)}
                  activeOpacity={0.8}
                >
                  <Text style={formStyles.selectText} numberOfLines={1}>{returnReason}</Text>
                  <ChevronDown size={16} color="#64748b" />
                </TouchableOpacity>
              </FormField>
            </View>
            <View style={{ flex: 0.85 }}>
              <FormField label="Condition" required>
                <TouchableOpacity
                  style={formStyles.selectBtn}
                  onPress={() => setConditionPickerVisible(true)}
                  activeOpacity={0.8}
                >
                  <Text style={formStyles.selectText} numberOfLines={1}>
                    {(CONDITION_OPTIONS.find((o) => o.value === returnCondition) || CONDITION_OPTIONS[0]).label}
                  </Text>
                  <ChevronDown size={16} color="#64748b" />
                </TouchableOpacity>
              </FormField>
            </View>
          </View>

          <FormField label="Logistics Method" required>
            <View style={formStyles.segmentedTrack}>
              <TouchableOpacity
                style={[formStyles.segmentedBtn, returnMethod === 'direct' && formStyles.segmentedBtnActive]}
                onPress={() => setReturnMethod('direct')}
              >
                <Text
                  style={[
                    formStyles.segmentedText,
                    returnMethod === 'direct' && formStyles.segmentedTextActive,
                  ]}
                >
                  Direct to Store
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[formStyles.segmentedBtn, returnMethod === 'handler' && formStyles.segmentedBtnActive]}
                onPress={() => setReturnMethod('handler')}
              >
                <Text
                  style={[
                    formStyles.segmentedText,
                    returnMethod === 'handler' && formStyles.segmentedTextActive,
                  ]}
                >
                  Via Handler
                </Text>
              </TouchableOpacity>
            </View>
          </FormField>

          {returnMethod === 'handler' && (
            <>
              <FormField label="Select Handler" required hint="Searchable list">
                <TouchableOpacity
                  style={formStyles.selectBtn}
                  onPress={() => setHandlerPickerVisible(true)}
                  activeOpacity={0.8}
                >
                  <User size={17} color={FORM_UI.primary} />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={
                        selectedHandlerId === 'OTHER' || handlers.find((x) => (x._id || x.id) === selectedHandlerId)
                          ? formStyles.selectText
                          : formStyles.selectPlaceholder
                      }
                      numberOfLines={1}
                    >
                      {selectedHandlerId === 'OTHER'
                        ? (otherHandlerName.trim() ? `Other: ${otherHandlerName.trim()}` : 'Other (External Handler)')
                        : (() => {
                            const h = handlers.find((x) => (x._id || x.id) === selectedHandlerId);
                            return h ? (h.fullName || h.name) : 'Select Handler...';
                          })()}
                    </Text>
                    {selectedHandlerId === 'OTHER' ? (
                      <Text style={{ fontSize: 11, color: '#64748b' }} numberOfLines={1}>
                        External / Non-employee — goes directly to Store
                      </Text>
                    ) : (() => {
                      const h = handlers.find((x) => (x._id || x.id) === selectedHandlerId);
                      return h ? (
                        <Text style={{ fontSize: 11, color: '#64748b' }} numberOfLines={1}>
                          {h.department?.name || h.designation || 'Staff Member'}
                        </Text>
                      ) : null;
                    })()}
                  </View>
                  <ChevronDown size={17} color="#64748b" />
                </TouchableOpacity>
              </FormField>

              {selectedHandlerId === 'OTHER' && (
                <FormField label="External Handler Name" required hint="Non-employee name">
                  <TextInput
                    style={formStyles.input}
                    value={otherHandlerName}
                    onChangeText={setOtherHandlerName}
                    placeholder="Enter external handler name..."
                    placeholderTextColor="#94a3b8"
                  />
                </FormField>
              )}
            </>
          )}

          <FormField label="Remarks / Return Details" hint="Optional" last>
            <TextInput
              style={formStyles.textArea}
              placeholder="Type specific remarks or details for this return..."
              placeholderTextColor="#94a3b8"
              multiline
              numberOfLines={3}
              value={remarks}
              onChangeText={setRemarks}
            />
          </FormField>
        </FormSectionCard>

        {/* Section 03: Live Geo-Photos & Docs */}
        <FormSectionCard
          step="03"
          title="Live Geo-Photos & Docs"
          rightAction={
            photosList.length > 0 ? (
              <FormHeaderBadge label={`${photosList.length} Photo${photosList.length > 1 ? 's' : ''}`} tone="blue" />
            ) : null
          }
        >
          <FormField label="Live Material Photos" required>
            <View style={formStyles.photoStrip}>
              {photosList.map((pObj, idx) => (
                <View key={idx} style={formStyles.photoThumbWrap}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    style={{ width: '100%', height: '100%' }}
                    onPress={() => setZoomPhoto({ uri: pObj.url, title: `Return Photo #${idx + 1}` })}
                  >
                    <Image source={{ uri: pObj.url }} style={formStyles.photoThumb} />
                  </TouchableOpacity>
                  <View style={formStyles.gpsBadge} pointerEvents="none">
                    <Text style={formStyles.gpsBadgeText}>GPS OK</Text>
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
                onPress={() => setGeoCameraVisible(true)}
                style={formStyles.addPhotoTile}
                activeOpacity={0.8}
              >
                <Camera size={20} color={FORM_UI.primary} />
                <Text style={formStyles.addPhotoText}>+ Photo</Text>
              </TouchableOpacity>
            </View>
          </FormField>

          <FormField label="Supporting Documents" hint="Optional" last>
            <TouchableOpacity
              onPress={handlePickDocument}
              style={[formStyles.docBtn, uploadingDoc && { opacity: 0.6 }]}
              disabled={uploadingDoc}
            >
              {uploadingDoc ? (
                <ActivityIndicator size="small" color={FORM_UI.primary} />
              ) : (
                <Paperclip size={15} color={FORM_UI.primary} />
              )}
              <Text style={formStyles.docBtnText}>
                {uploadingDoc ? 'Uploading...' : '+ Attach Supporting Document'}
              </Text>
            </TouchableOpacity>

            {documents.map((doc, idx) => {
              const canZoom = Boolean(doc.url && isImageAttachment(doc));
              return (
                <View key={idx} style={formStyles.docItemRow}>
                  <TouchableOpacity
                    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
                    activeOpacity={canZoom ? 0.75 : 1}
                    onPress={() => {
                      if (canZoom) setZoomPhoto({ uri: doc.url, title: doc.name || `Attachment #${idx + 1}` });
                    }}
                  >
                    {canZoom ? (
                      <Image source={{ uri: doc.url }} style={{ width: 32, height: 32, borderRadius: 6 }} />
                    ) : (
                      <FileText size={16} color={FORM_UI.primary} />
                    )}
                    <Text style={formStyles.docItemName} numberOfLines={1}>{doc.name}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setDocuments(documents.filter((_, i) => i !== idx))} style={{ padding: 4 }}>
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
        onSubmit={handleReturnSubmit}
        submitLabel={`Submit Bulk Return (${selectedBarcodes.length})`}
        submitIcon={<RotateCcw size={16} color="#ffffff" />}
        submitTone="primary"
        submitting={submitting}
        submitDisabled={submitting || isSubmitted}
      />

      {/* GeoCamera Modal */}
      <GeoCameraModal
        visible={geoCameraVisible}
        onClose={() => setGeoCameraVisible(false)}
        onCaptureSuccess={handleCapturePhotoSuccess}
        title="Return Inspection Checkpoint"
      />

      <MaterialImageZoomModal
        visible={Boolean(zoomPhoto?.uri)}
        uri={zoomPhoto?.uri}
        title={zoomPhoto?.title || 'Photo Preview'}
        onClose={() => setZoomPhoto(null)}
      />

      {/* Reason Modal */}
      <Modal visible={reasonPickerVisible} transparent animationType="fade" onRequestClose={() => setReasonPickerVisible(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setReasonPickerVisible(false)}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Reason for Return</Text>
              <TouchableOpacity onPress={() => setReasonPickerVisible(false)}>
                <X size={18} color="#64748b" />
              </TouchableOpacity>
            </View>
            {REASON_OPTIONS.map((opt) => (
              <TouchableOpacity
                key={opt}
                style={[styles.modalOption, returnReason === opt && styles.modalOptionActive]}
                onPress={() => { setReturnReason(opt); setReasonPickerVisible(false); }}
              >
                <Text style={[styles.modalOptionText, returnReason === opt && styles.modalOptionTextActive]}>{opt}</Text>
                {returnReason === opt && <Check size={16} color="#2563eb" />}
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Condition Modal */}
      <Modal visible={conditionPickerVisible} transparent animationType="fade" onRequestClose={() => setConditionPickerVisible(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setConditionPickerVisible(false)}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Condition of Material</Text>
              <TouchableOpacity onPress={() => setConditionPickerVisible(false)}>
                <X size={18} color="#64748b" />
              </TouchableOpacity>
            </View>
            {CONDITION_OPTIONS.map((opt) => (
              <TouchableOpacity
                key={opt.value}
                style={[styles.modalOption, returnCondition === opt.value && styles.modalOptionActive]}
                onPress={() => { setReturnCondition(opt.value); setConditionPickerVisible(false); }}
              >
                <Text style={[styles.modalOptionText, returnCondition === opt.value && styles.modalOptionTextActive]}>{opt.label}</Text>
                {returnCondition === opt.value && <Check size={16} color="#2563eb" />}
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Handler Modal */}
      <Modal visible={handlerPickerVisible} transparent animationType="fade" onRequestClose={() => setHandlerPickerVisible(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setHandlerPickerVisible(false)}>
          <View style={[styles.modalCard, { maxHeight: 520, maxWidth: 360 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Handler</Text>
              <TouchableOpacity onPress={() => setHandlerPickerVisible(false)}>
                <X size={18} color="#64748b" />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.searchBar}
              value={handlerSearchQuery}
              onChangeText={setHandlerSearchQuery}
              placeholder="Search handler by name, ID or department..."
              placeholderTextColor="#94a3b8"
            />
            <ScrollView style={{ maxHeight: 340 }} nestedScrollEnabled>
              {(!handlerSearchQuery.trim() || 'other external non-employee'.includes(handlerSearchQuery.trim().toLowerCase())) && (
                <TouchableOpacity
                  style={[styles.modalOption, selectedHandlerId === 'OTHER' && styles.modalOptionActive]}
                  onPress={() => { setSelectedHandlerId('OTHER'); setHandlerPickerVisible(false); }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.modalOptionText, selectedHandlerId === 'OTHER' && styles.modalOptionTextActive]} numberOfLines={1}>
                      Other (External Handler)
                    </Text>
                    <Text style={{ fontSize: 11, color: '#64748b' }}>
                      Type handler name — sent directly to Store
                    </Text>
                  </View>
                  {selectedHandlerId === 'OTHER' && <Check size={16} color="#2563eb" />}
                </TouchableOpacity>
              )}
              {handlers
                .filter((h) => {
                  if (!handlerSearchQuery.trim()) return true;
                  const q = handlerSearchQuery.toLowerCase();
                  return (
                    (h.fullName || h.name || '').toLowerCase().includes(q) ||
                    (h.employeeId || '').toLowerCase().includes(q) ||
                    (h.department?.name || h.designation || '').toLowerCase().includes(q)
                  );
                })
                .map((h) => {
                  const hid = h._id || h.id;
                  if (!hid) return null;
                  const isSelected = selectedHandlerId === hid;
                  return (
                    <TouchableOpacity
                      key={hid}
                      style={[styles.modalOption, isSelected && styles.modalOptionActive]}
                      onPress={() => { setSelectedHandlerId(hid); setOtherHandlerName(''); setHandlerPickerVisible(false); }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.modalOptionText, isSelected && styles.modalOptionTextActive]} numberOfLines={1}>
                          {h.fullName || h.name || 'Staff Member'}
                        </Text>
                        <Text style={{ fontSize: 11, color: '#64748b' }}>
                          {h.department?.name || h.designation || 'Logistics'}
                        </Text>
                      </View>
                      {isSelected && <Check size={16} color="#2563eb" />}
                    </TouchableOpacity>
                  );
                })}
              {handlers.length === 0 && (
                <Text style={{ padding: 14, color: '#94a3b8', fontSize: 13 }}>No eligible return handlers available.</Text>
              )}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>
    </FormScreenShell>
  );
};

const styles = StyleSheet.create({
  twoColRow: {
    flexDirection: 'row',
    gap: 10,
  },
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  scrollContent: {
    padding: 16,
    gap: 12,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: 'bold',
    color: '#64748b',
    letterSpacing: 0.8,
    marginTop: 6,
  },
  selectAllText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#2563eb',
  },
  emptyBox: {
    padding: 16,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  emptyText: {
    color: '#94a3b8',
    fontSize: 13,
  },
  barcodeListContainer: {
    gap: 8,
  },
  barcodeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#f8fafc',
    padding: 11,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  barcodeChipSelected: {
    borderColor: '#4f46e5',
    backgroundColor: '#eef2ff',
  },
  chipTitle: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#0f172a',
  },
  chipSub: {
    fontSize: 12,
    color: '#64748b',
  },
  dropdownBtn: {
    height: 46,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dropdownBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0f172a',
  },
  methodRow: {
    flexDirection: 'row',
    gap: 8,
  },
  methodBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  methodBtnActive: {
    backgroundColor: '#2563eb',
    borderColor: '#2563eb',
  },
  methodBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  textArea: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 12,
    fontSize: 13,
    color: '#0f172a',
    minHeight: 70,
    textAlignVertical: 'top',
  },
  docHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  attachBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#eff6ff',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#bfdbfe',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  attachBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  docItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 8,
  },
  docName: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  docEmptyText: {
    fontSize: 11,
    color: '#94a3b8',
    fontStyle: 'italic',
  },
  geoBtn: {
    height: 90,
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#cbd5e1',
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  geoBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  photoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  photoPreviewCard: {
    width: 100,
    height: 100,
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    position: 'relative',
  },
  previewImage: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  deletePhotoBadgeBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(220, 38, 38, 0.85)',
    borderRadius: 12,
    padding: 4,
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#dc2626',
    borderRadius: 12,
    paddingVertical: 15,
    marginTop: 10,
    marginBottom: 30,
  },
  submitBtnText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: 'bold',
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
    padding: 16,
    gap: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#0f172a',
  },
  modalOption: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: '#f8fafc',
  },
  modalOptionActive: {
    backgroundColor: '#eff6ff',
  },
  modalOptionText: {
    fontSize: 13,
    color: '#334155',
  },
  modalOptionTextActive: {
    fontWeight: 'bold',
    color: '#2563eb',
  },
  searchBar: {
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0f172a',
    marginVertical: 6,
  },
  handlerSelectBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    borderWidth: 1.5,
    borderColor: '#2563eb',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 6,
  },
  handlerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginRight: 8,
    gap: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  handlerChipActive: {
    backgroundColor: '#4f46e5',
    borderColor: '#4f46e5',
  },
});

export default ReturnMultipleScreen;
