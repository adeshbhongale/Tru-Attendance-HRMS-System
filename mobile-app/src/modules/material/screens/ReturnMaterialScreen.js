import { Camera, Check, ChevronDown, FileText, Package, Paperclip, Tag, Trash2, User, X } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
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
import materialApi from '../api/materialApi';
import { loadEligibleHandlers } from '../utils/handlerFilter';
import GeoCameraModal from '../components/GeoCameraModal';
import MaterialHeader from '../components/MaterialHeader';
import MaterialImageZoomModal, { isImageAttachment } from '../components/MaterialImageZoomModal';
import { appendGeoTagIfImage, captureGeoTaggedCameraPhoto } from '../utils/materialGeoPhoto';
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
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';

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

const ReturnMaterialScreen = ({ route, navigation }) => {
  const initialBarcode = route.params?.barcode || '';
  const [barcode, setBarcode] = useState(initialBarcode);
  const [barcodeDetail, setBarcodeDetail] = useState(null);
  const [qty, setQty] = useState('1');
  const [returnReasonCategory, setReturnReasonCategory] = useState('Project Completed');
  const [materialCondition, setMaterialCondition] = useState('good');
  const [remarks, setRemarks] = useState('');
  const [documents, setDocuments] = useState([]);

  // Return logistics method state matching ReturnMaterial.jsx web form
  const [returnMethod, setReturnMethod] = useState('direct'); // 'direct' | 'handler'
  const [handlers, setHandlers] = useState([]);
  const [selectedHandlerId, setSelectedHandlerId] = useState('');
  const [otherHandlerName, setOtherHandlerName] = useState('');
  const [handlerSearchQuery, setHandlerSearchQuery] = useState('');

  // Modal Picker States
  const [reasonPickerVisible, setReasonPickerVisible] = useState(false);
  const [conditionPickerVisible, setConditionPickerVisible] = useState(false);
  const [handlerPickerVisible, setHandlerPickerVisible] = useState(false);

  const [cameraModalVisible, setCameraModalVisible] = useState(false);
  const [photosList, setPhotosList] = useState([]);
  const [zoomPhoto, setZoomPhoto] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  useEffect(() => {
    if (barcode) {
      materialApi.getBarcodeDetails(barcode).then(res => {
        const bcData = res && (res.barcode || res.data || res);
        if (bcData) {
          setBarcodeDetail(bcData);
          if (bcData.quantity) setQty(String(bcData.quantity));
        }
      }).catch(() => { });
    }
    loadHandlers();
  }, [barcode]);

  const loadHandlers = async () => {
    try {
      let curUserObj = null;
      try {
        const uStr = await AsyncStorage.getItem('user');
        if (uStr) curUserObj = JSON.parse(uStr);
      } catch (e) {}
      const filtered = await loadEligibleHandlers({ currentUser: curUserObj });
      setHandlers(filtered);
      if (filtered.length > 0 && !selectedHandlerId) {
        setSelectedHandlerId(filtered[0]._id || filtered[0].id);
      }
    } catch (err) {
      console.warn('Failed loading return handlers:', err.message);
    }
  };

  const handleCapturePhotoSuccess = (geoData) => {
    if (!geoData || !geoData.photoUrl) return;
    setPhotosList((prev) => [
      ...prev,
      {
        url: geoData.photoUrl,
        capturedAt: new Date().toISOString(),
        coordinates: geoData.coordinates,
        gps: geoData.gps || null,
      },
    ]);
    setCameraModalVisible(false);
  };

  const handleRemovePhoto = (index) => {
    setPhotosList((prev) => prev.filter((_, i) => i !== index));
  };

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

      if (!fileUri) {
        Alert.alert('Error', 'Could not read the selected file.');
        return;
      }

      setUploadingDoc(true);

      const formData = new FormData();
      formData.append('file', { uri: fileUri, name: fileName, type: fileType });
      await appendGeoTagIfImage(formData, fileType || fileName);

      let uploadedUrl = '';
      try {
        const upRes = await materialApi.uploadFile(formData);
        if (upRes && upRes.url) uploadedUrl = upRes.url;
      } catch (upErr) {
        console.warn('Document upload error:', upErr.message);
      }

      const finalUrl = uploadedUrl || fileUri;
      setDocuments((prev) => [
        ...prev,
        {
          url: finalUrl,
          name: fileName,
          type: fileType.split('/').pop() || 'file',
          mime: fileType,
          uploadedAt: new Date().toISOString(),
        },
      ]);

      if (!uploadedUrl) {
        Alert.alert('Upload Notice', 'Document saved locally. It will be included when you submit.');
      }
    } catch (err) {
      console.warn('Document picker error:', err);
      Alert.alert('Error', 'Failed to pick document. Please try again.');
    } finally {
      setUploadingDoc(false);
    }
  }, []);

  const capturePhotoWithCamera = useCallback(async () => {
    try {
      setUploadingDoc(true);
      const res = await captureGeoTaggedCameraPhoto({ prefix: 'ReturnDocPhoto', quality: 0.5 });
      if (res.canceled) return;

      setDocuments((prev) => [
        ...prev,
        {
          url: res.url,
          name: res.name,
          type: 'image',
          mime: res.mime || 'image/jpeg',
          geoTag: res.geoTag || null,
          uploadedAt: res.uploadedAt || new Date().toISOString(),
        },
      ]);

      if (!res.uploaded) {
        Alert.alert('Upload Notice', 'Photo saved locally. It will be included when you submit.');
      }
    } catch (err) {
      console.warn('Camera capture error:', err);
      Alert.alert('Error', 'Failed to capture photo. Please try again.');
    } finally {
      setUploadingDoc(false);
    }
  }, []);

  const handlePickDocument = useCallback(() => {
    Alert.alert(
      'Attach Document / Photo',
      'Select how you would like to attach your document:',
      [
        {
          text: '📄 Upload Document (Any Format)',
          onPress: pickDocumentFromDevice,
        },
        {
          text: '📷 Capture Live Photo',
          onPress: capturePhotoWithCamera,
        },
        {
          text: 'Cancel',
          style: 'cancel',
        },
      ]
    );
  }, [pickDocumentFromDevice, capturePhotoWithCamera]);

  const handleRemoveDocument = (index) => {
    setDocuments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleReturnSubmit = async () => {
    if (submitting || isSubmitted) return;
    if (!barcode.trim()) {
      Alert.alert('Validation Error', 'Please enter or scan a valid barcode.');
      return;
    }
    if (returnMethod === 'handler' && !selectedHandlerId) {
      Alert.alert('Validation Error', 'Please select a sourcing handler to collect this item from the field.');
      return;
    }
    if (returnMethod === 'handler' && selectedHandlerId === 'OTHER' && !otherHandlerName.trim()) {
      Alert.alert('Validation Error', 'Please enter the external handler name.');
      return;
    }
    if (photosList.length === 0) {
      Alert.alert('Validation Error', 'Please capture at least one live geo-tagged physical photo of the material.');
      return;
    }

    try {
      setSubmitting(true);
      const firstGps = photosList[0]?.gps || {};
      const fullReason = `${returnReasonCategory}${remarks.trim() ? ` — ${remarks.trim()}` : ''}`;
      const isDirect = returnMethod === 'direct';
      const payload = {
        // Backend contract: POST /api/barcodes/return
        barcode: barcode.trim().toUpperCase(),
        reason: fullReason,
        condition: materialCondition,
        remarks: remarks.trim() || returnReasonCategory,
        gps: {
          lat: firstGps.latitude || firstGps.lat || photosList[0]?.coordinates?.[1] || 18.5204,
          lng: firstGps.longitude || firstGps.lng || photosList[0]?.coordinates?.[0] || 73.8567,
          address: firstGps.address || 'Address unavailable',
        },
        photos: photosList.map((p) => ({ url: p.url, capturedAt: p.capturedAt })),
        documents,
        returnMethod: isDirect ? 'direct' : 'handler',
        returnHandler: isDirect ? null : (selectedHandlerId || null),
        handlerId: isDirect ? null : (selectedHandlerId || null),
        otherHandlerName: (!isDirect && selectedHandlerId === 'OTHER') ? otherHandlerName.trim() : undefined,
      };

      const res = await materialApi.returnBarcode(payload);
      if (res && (res.success !== false && (res.return || res.message || res._id))) {
        setIsSubmitted(true);
        // Reset form state so back button never reveals submitted form
        setRemarks('');
        setPhotosList([]);
        setDocuments([]);

        const returnBc = barcode.trim().toUpperCase();
        Alert.alert(
          'Success',
          res.message || (returnMethod === 'handler'
            ? 'Return request logged. The assigned handler will collect the item and deliver it to Store for physical inspection.'
            : 'Return request submitted directly to Store. Please hand over the material at Store for physical inspection.'),
          [
            {
              text: 'OK',
              onPress: () => navigation.replace('BarcodeDetailScreen', { barcode: returnBc }),
            },
          ]
        );
      } else {
        Alert.alert('Error', res?.message || 'Return request failed.');
      }
    } catch (err) {
      Alert.alert('Error', err.response?.data?.message || err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const rawPrice = barcodeDetail
    ? (barcodeDetail.unitPrice || barcodeDetail.price || barcodeDetail.rate || (barcodeDetail.transaction && barcodeDetail.transaction.totalCost) || 1250)
    : 1250;
  const formattedPrice = typeof rawPrice === 'number' ? `₹${rawPrice.toLocaleString('en-IN')}` : `₹${rawPrice}`;
  const displayQty = qty || (barcodeDetail ? (barcodeDetail.quantity || 1) : 1);

  return (
    <FormScreenShell>
      <MaterialHeader
        title="Return to Store"
        subtitle={`Barcode: ${barcode || 'N/A'}`}
        navigation={navigation}
        rightElement={<FormHeaderBadge label="SINGLE" tone="indigo" />}
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Compact Item Info & Price / Quantity Context Card */}
        <FormContextCard
          title={(barcodeDetail && (barcodeDetail.materialName || barcodeDetail.name)) || 'Serialized Inventory Unit'}
          badge={`${formattedPrice} · ${displayQty} Unit`}
          badgeTone="green"
          accentColor={FORM_UI.primary}
        >
          <Text style={formStyles.contextMetaText}>
            Barcode: <Text style={formStyles.contextMetaBold}>{barcode || 'UNSPECIFIED'}</Text>
            {barcodeDetail?.transactionId ? (
              <>
                {'  •  '}Txn: <Text style={formStyles.contextMetaBold}>{barcodeDetail.transactionId}</Text>
              </>
            ) : null}
          </Text>
        </FormContextCard>

        {/* Section 01: Return Reason & Condition */}
        <FormSectionCard step="01" title="Return Reason & Condition">
          <View style={styles.twoColRow}>
            <View style={{ flex: 1 }}>
              <FormField label="Why Return" required last>
                <TouchableOpacity
                  style={formStyles.selectBtn}
                  onPress={() => setReasonPickerVisible(true)}
                  activeOpacity={0.8}
                >
                  <Text style={formStyles.selectText} numberOfLines={1}>
                    {returnReasonCategory}
                  </Text>
                  <ChevronDown size={16} color="#64748b" />
                </TouchableOpacity>
              </FormField>
            </View>
            <View style={{ flex: 0.85 }}>
              <FormField label="Condition" required last>
                <TouchableOpacity
                  style={formStyles.selectBtn}
                  onPress={() => setConditionPickerVisible(true)}
                  activeOpacity={0.8}
                >
                  <Text style={formStyles.selectText} numberOfLines={1}>
                    {(CONDITION_OPTIONS.find((o) => o.value === materialCondition) || CONDITION_OPTIONS[0]).label}
                  </Text>
                  <ChevronDown size={16} color="#64748b" />
                </TouchableOpacity>
              </FormField>
            </View>
          </View>
        </FormSectionCard>

        {/* Section 02: Return Logistics & Remarks */}
        <FormSectionCard step="02" title="Return Logistics & Remarks">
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

          <FormField label="Remarks / Details" hint="Optional" last>
            <TextInput
              style={formStyles.textArea}
              placeholder="Type specific remarks or details for this return..."
              placeholderTextColor="#94a3b8"
              multiline
              numberOfLines={2}
              value={remarks}
              onChangeText={setRemarks}
            />
          </FormField>
        </FormSectionCard>

        {/* Section 03: Live Material Photos & Docs */}
        <FormSectionCard
          step="03"
          title="Live Material Photos & Docs"
          rightAction={
            photosList.length > 0 ? (
              <FormHeaderBadge label={`${photosList.length} Photo${photosList.length > 1 ? 's' : ''}`} tone="blue" />
            ) : null
          }
        >
          <FormField label="Live Geo-Tagged Material Photos" required>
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
                onPress={() => setCameraModalVisible(true)}
                style={formStyles.addPhotoTile}
                activeOpacity={0.8}
              >
                <Camera size={20} color={FORM_UI.primary} />
                <Text style={formStyles.addPhotoText}>+ Photo</Text>
              </TouchableOpacity>
            </View>
          </FormField>

          <FormField label="Supporting Documents" hint="Optional" last>
            <View style={formStyles.docBtnRow}>
              <TouchableOpacity
                onPress={pickDocumentFromDevice}
                style={[formStyles.docBtn, uploadingDoc && { opacity: 0.6 }]}
                disabled={uploadingDoc}
              >
                {uploadingDoc ? (
                  <ActivityIndicator size="small" color={FORM_UI.primary} />
                ) : (
                  <Paperclip size={15} color={FORM_UI.primary} />
                )}
                <Text style={formStyles.docBtnText}>{uploadingDoc ? 'Uploading...' : 'Attach Doc'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={capturePhotoWithCamera}
                style={[formStyles.docBtn, uploadingDoc && { opacity: 0.6 }]}
                disabled={uploadingDoc}
              >
                <Camera size={15} color={FORM_UI.primary} />
                <Text style={formStyles.docBtnText}>Doc Photo</Text>
              </TouchableOpacity>
            </View>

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
                  <TouchableOpacity onPress={() => handleRemoveDocument(idx)} style={{ padding: 4 }}>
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
        submitLabel="Submit Return Request"
        submitTone="primary"
        submitting={submitting}
        submitDisabled={submitting || isSubmitted}
      />

      {/* Geo Camera Checkpoint Modal */}
      <GeoCameraModal
        visible={cameraModalVisible}
        onClose={() => setCameraModalVisible(false)}
        onCaptureSuccess={(geoData) => handleCapturePhotoSuccess(geoData)}
        title="Return Inspection Checkpoint"
      />

      <MaterialImageZoomModal
        visible={Boolean(zoomPhoto?.uri)}
        uri={zoomPhoto?.uri}
        title={zoomPhoto?.title || 'Photo Preview'}
        onClose={() => setZoomPhoto(null)}
      />

      {/* 1st Choice Dropdown Modal (Why Return) */}
      <Modal
        visible={reasonPickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setReasonPickerVisible(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setReasonPickerVisible(false)}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Reason for Return</Text>
              <TouchableOpacity onPress={() => setReasonPickerVisible(false)}>
                <X size={18} color="#64748b" />
              </TouchableOpacity>
            </View>
            {REASON_OPTIONS.map((opt) => {
              const isSelected = returnReasonCategory === opt;
              return (
                <TouchableOpacity
                  key={opt}
                  style={[styles.modalOption, isSelected && styles.modalOptionActive]}
                  onPress={() => {
                    setReturnReasonCategory(opt);
                    setReasonPickerVisible(false);
                  }}
                >
                  <Text style={[styles.modalOptionText, isSelected && styles.modalOptionTextActive]}>
                    {opt}
                  </Text>
                  {isSelected && <Check size={16} color="#2563eb" />}
                </TouchableOpacity>
              );
            })}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* 2nd Choice Dropdown Modal (Material Condition) */}
      <Modal
        visible={conditionPickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setConditionPickerVisible(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setConditionPickerVisible(false)}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Condition of Material</Text>
              <TouchableOpacity onPress={() => setConditionPickerVisible(false)}>
                <X size={18} color="#64748b" />
              </TouchableOpacity>
            </View>
            {CONDITION_OPTIONS.map((opt) => {
              const isSelected = materialCondition === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  style={[styles.modalOption, isSelected && styles.modalOptionActive]}
                  onPress={() => {
                    setMaterialCondition(opt.value);
                    setConditionPickerVisible(false);
                  }}
                >
                  <Text style={[styles.modalOptionText, isSelected && styles.modalOptionTextActive]}>
                    {opt.label}
                  </Text>
                  {isSelected && <Check size={16} color="#2563eb" />}
                </TouchableOpacity>
              );
            })}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* 3rd Choice Dropdown Modal (Return Handler) */}
      <Modal
        visible={handlerPickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setHandlerPickerVisible(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setHandlerPickerVisible(false)}
        >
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
                  onPress={() => {
                    setSelectedHandlerId('OTHER');
                    setHandlerPickerVisible(false);
                  }}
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
                      onPress={() => {
                        setSelectedHandlerId(hid);
                        setOtherHandlerName('');
                        setHandlerPickerVisible(false);
                      }}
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
  infoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    gap: 12,
  },
  infoTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  infoSubtitle: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748b',
    marginTop: 2,
    letterSpacing: 0.5,
  },
  badgesCol: {
    gap: 6,
    alignItems: 'flex-end',
  },
  priceBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    gap: 4,
  },
  priceLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#1e40af',
  },
  priceValue: {
    fontSize: 11,
    fontWeight: '800',
    color: '#1d4ed8',
  },
  qtyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    gap: 4,
  },
  qtyLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#065f46',
  },
  qtyValue: {
    fontSize: 11,
    fontWeight: '800',
    color: '#047857',
  },
  label: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748b',
    letterSpacing: 0.8,
    marginTop: 6,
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
  input: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 14,
    fontSize: 14,
    fontWeight: '600',
    color: '#0f172a',
  },
  textArea: {
    height: 64,
    paddingTop: 10,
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
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: '#eff6ff',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  attachBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  docList: {
    gap: 6,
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
    height: 100,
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
    gap: 10,
  },
  photoPreviewCard: {
    height: 140,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    position: 'relative',
    backgroundColor: '#0f172a',
  },
  previewImage: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  photoInfoOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    padding: 8,
  },
  photoGpsText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#ffffff',
  },
  photoAddressText: {
    fontSize: 10,
    color: '#cbd5e1',
    marginTop: 2,
  },
  deletePhotoBadgeBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    backgroundColor: '#dc2626',
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  retakeBadgeBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.8)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  retakeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#ffffff',
  },
  actionBtnRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderColor: '#e2e8f0',
  },
  cancelBtn: {
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  submitBtn: {
    height: 44,
    paddingHorizontal: 20,
    backgroundColor: '#2563eb',
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  submitBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#ffffff',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 16,
    gap: 6,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderColor: '#f1f5f9',
    marginBottom: 4,
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  modalOption: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  modalOptionActive: {
    backgroundColor: '#eff6ff',
  },
  modalOptionText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
  },
  modalOptionTextActive: {
    color: '#2563eb',
    fontWeight: '800',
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
    backgroundColor: '#2563eb',
    borderColor: '#2563eb',
  },
  chipTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  chipTitleActive: {
    color: '#ffffff',
  },
  chipSub: {
    fontSize: 10,
    color: '#64748b',
  },
  chipSubActive: {
    color: '#bfdbfe',
  },
});

export default ReturnMaterialScreen;
