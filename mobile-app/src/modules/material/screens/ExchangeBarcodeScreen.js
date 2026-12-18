import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  QrCode,
  Send,
  Camera,
  Paperclip,
  FileText,
  Trash2,
  CheckCircle2,
  RotateCcw,
  Info,
  Package,
} from 'lucide-react-native';
import MaterialHeader from '../components/MaterialHeader';
import BarcodeScannerModal from '../components/BarcodeScannerModal';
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
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import materialApi from '../api/materialApi';

const ExchangeBarcodeScreen = ({ route, navigation }) => {
  const initialBarcode = route.params?.barcode || '';

  // Material summary card data
  const [barcodeDetail, setBarcodeDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(Boolean(initialBarcode));

  // Form state matching MMS Exchange specifications
  const [warrantyReason, setWarrantyReason] = useState('');
  const [hasNewBarcode, setHasNewBarcode] = useState(false);
  const [newBarcode, setNewBarcode] = useState('');
  const [geoPayload, setGeoPayload] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [zoomPhoto, setZoomPhoto] = useState(null);
  const [scannerVisible, setScannerVisible] = useState(false);
  const [geoCameraVisible, setGeoCameraVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  useEffect(() => {
    if (initialBarcode) {
      loadBarcodeDetail();
    }
  }, [initialBarcode]);

  const loadBarcodeDetail = async () => {
    try {
      setLoadingDetail(true);
      const res = await materialApi.getBarcodeDetails(initialBarcode);
      if (res) {
        setBarcodeDetail(res.barcode || res.data || res);
      }
    } catch (err) {
      console.warn('Failed loading exchange barcode detail:', err.message);
    } finally {
      setLoadingDetail(false);
    }
  };

  const bc = barcodeDetail || {};
  const ownerName =
    (bc.owner && typeof bc.owner === 'object' && (bc.owner.fullName || bc.owner.name)) ||
    (bc.currentCustodian && typeof bc.currentCustodian === 'object' && (bc.currentCustodian.fullName || bc.currentCustodian.name)) ||
    'Active Custodian';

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
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Permission Denied', 'Camera permission is required to capture photos.');
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        quality: 0.8,
        allowsEditing: false,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) return;

      const asset = result.assets[0];
      const fileUri = asset.uri;
      const fileName = `Photo_${Date.now()}.jpg`;
      const fileType = asset.mimeType || 'image/jpeg';

      setUploadingDoc(true);

      const formData = new FormData();
      formData.append('file', { uri: fileUri, name: fileName, type: fileType });

      let uploadedUrl = '';
      try {
        const upRes = await materialApi.uploadFile(formData);
        if (upRes && upRes.url) uploadedUrl = upRes.url;
      } catch (upErr) {
        console.warn('Photo upload error:', upErr.message);
      }

      const finalUrl = uploadedUrl || fileUri;
      setDocuments((prev) => [
        ...prev,
        {
          url: finalUrl,
          name: fileName,
          type: 'image',
          mime: fileType,
          uploadedAt: new Date().toISOString(),
        },
      ]);

      if (!uploadedUrl) {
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

  const handleExchangeSubmit = async () => {
    if (submitting || isSubmitted) return;
    if (!initialBarcode.trim()) {
      Alert.alert('Validation Error', 'Defective old barcode serial is required.');
      return;
    }
    if (!warrantyReason.trim()) {
      Alert.alert('Validation Error', 'Please describe the warranty defect, breakdown or replacement reason.');
      return;
    }
    // When employee chooses YES (they have the replacement barcode), they must scan it
    if (hasNewBarcode && !newBarcode.trim()) {
      Alert.alert('Validation Error', 'Please scan the replacement barcode.');
      return;
    }
    if (!geoPayload) {
      Alert.alert('Validation Error', 'A live geo-tagged photo of the defective unit is mandatory.');
      return;
    }

    try {
      setSubmitting(true);
      const gps = geoPayload.gps || {};
      const payload = {
        oldBarcode: initialBarcode.trim().toUpperCase(),
        warrantyReason: warrantyReason.trim(),
        ...(hasNewBarcode && newBarcode.trim() ? { newBarcode: newBarcode.trim().toUpperCase() } : {}),
        gps: {
          lat: gps.latitude || gps.lat || 18.5204,
          lng: gps.longitude || gps.lng || 73.8567,
          address: gps.address || 'Address unavailable',
        },
        photos: [{ url: geoPayload.photoUrl, capturedAt: new Date().toISOString() }],
        documents,
      };

      const res = await materialApi.exchangeBarcode(payload);
      if (res && (res.success !== false && (res.data || res.message || res._id))) {
        setIsSubmitted(true);
        // Reset form state so back button doesn't reveal filled data
        setWarrantyReason('');
        setNewBarcode('');
        setGeoPayload(null);
        setDocuments([]);

        Alert.alert(
          'Exchange Request Submitted',
          hasNewBarcode
            ? 'Exchange request sent to designated Store Approver with your scanned replacement serial. Store approver will use this for the transaction & Tally voucher.'
            : 'Exchange request sent to designated Store Approver. Store approver will scan the replacement serial during approval.',
          [
            {
              text: 'OK',
              onPress: () => {
                navigation.replace('BarcodeDetailScreen', { barcode: initialBarcode });
              },
            },
          ]
        );
      } else {
        Alert.alert('Error', res?.message || 'Barcode exchange request failed.');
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
        title="Exchange Defective Barcode"
        subtitle="Warranty replacement request to Store"
        navigation={navigation}
        rightElement={
          <FormHeaderBadge label={(bc.status || 'Active').toUpperCase()} tone="green" />
        }
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Compact Defective Material Context Card */}
        <FormContextCard
          title={bc.materialName || 'Serialized Inventory Unit'}
          badge={initialBarcode || 'N/A'}
          badgeTone="indigo"
          accentColor={FORM_UI.primary}
          style={loadingDetail ? { opacity: 0.65 } : null}
        >
          <Text style={formStyles.contextMetaText}>
            Txn: <Text style={formStyles.contextMetaBold}>{bc.transactionId || 'N/A'}</Text>
            {'  •  '}
            Custodian: <Text style={formStyles.contextMetaBold}>{ownerName}</Text>
          </Text>
        </FormContextCard>

        {/* Section 01: Defect Details & Replacement */}
        <FormSectionCard step="01" title="Defect Details & Replacement">
          <FormField label="Remarks / Defect Reason" required>
            <TextInput
              style={formStyles.textArea}
              multiline
              numberOfLines={3}
              placeholder="Describe warranty defect, physical breakdown, or replacement reason..."
              placeholderTextColor="#94a3b8"
              value={warrantyReason}
              onChangeText={setWarrantyReason}
            />
          </FormField>

          <FormField label="Do you have the new replacement barcode?" required last>
            <View style={[formStyles.segmentedTrack, { marginBottom: 10 }]}>
              <TouchableOpacity
                style={[formStyles.segmentedBtn, hasNewBarcode && formStyles.segmentedBtnActive]}
                onPress={() => setHasNewBarcode(true)}
              >
                <Text
                  style={[
                    formStyles.segmentedText,
                    hasNewBarcode && formStyles.segmentedTextActive,
                  ]}
                >
                  YES — Scan Now
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[formStyles.segmentedBtn, !hasNewBarcode && formStyles.segmentedBtnActive]}
                onPress={() => {
                  setHasNewBarcode(false);
                  setNewBarcode('');
                }}
              >
                <Text
                  style={[
                    formStyles.segmentedText,
                    !hasNewBarcode && formStyles.segmentedTextActive,
                  ]}
                >
                  NO — Store Scans
                </Text>
              </TouchableOpacity>
            </View>

            {hasNewBarcode ? (
              <View style={styles.barcodeSectionBox}>
                <Text style={styles.fieldLabel}>Scan Replacement Barcode (Scan Only) *</Text>
                {newBarcode ? (
                  <View style={styles.scannedBarcodeCard}>
                    <View style={styles.scannedLeft}>
                      <CheckCircle2 size={18} color="#16a34a" />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.scannedBarcodeLabel}>SCANNED BARCODE</Text>
                        <Text style={styles.scannedBarcodeValue}>{newBarcode}</Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      onPress={() => setScannerVisible(true)}
                      style={styles.rescanBtn}
                    >
                      <RotateCcw size={13} color={FORM_UI.primary} />
                      <Text style={styles.rescanBtnText}>Re-scan</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity
                    onPress={() => setScannerVisible(true)}
                    style={styles.scanBtnMain}
                    activeOpacity={0.8}
                  >
                    <QrCode size={18} color="#ffffff" />
                    <Text style={styles.scanBtnMainText}>Scan Replacement Barcode</Text>
                  </TouchableOpacity>
                )}
                <Text style={styles.hintText}>
                  Scan the physical replacement barcode using camera. Manual typing is disabled for accuracy.
                </Text>
              </View>
            ) : (
              <View style={formStyles.noticeBlue}>
                <Info size={16} color="#1e40af" style={{ marginTop: 1 }} />
                <Text style={formStyles.noticeBlueText}>
                  Store Approver will inspect the defective unit and scan a new replacement barcode during approval.
                </Text>
              </View>
            )}
          </FormField>
        </FormSectionCard>

        {/* Section 02: Live Evidence Photo & Warranty Docs */}
        <FormSectionCard
          step="02"
          title="Live Evidence Photo & Warranty Docs"
          rightAction={
            geoPayload ? (
              <TouchableOpacity onPress={() => setGeoCameraVisible(true)} style={formStyles.pillActionBtn}>
                <RotateCcw size={12} color={FORM_UI.primary} />
                <Text style={formStyles.pillActionText}>Retake</Text>
              </TouchableOpacity>
            ) : null
          }
        >
          <FormField label="Live Evidence Photo (GPS)" required>
            {geoPayload ? (
              <View style={styles.photoPreviewCard}>
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => setZoomPhoto({ uri: geoPayload.photoUrl, title: 'Exchange Evidence Photo' })}
                >
                  <Image source={{ uri: geoPayload.photoUrl }} style={styles.previewImage} />
                </TouchableOpacity>
                <View style={styles.photoInfoOverlay} pointerEvents="none">
                  <Text style={styles.photoGpsText}>
                    GPS: {geoPayload.gps?.latitude || geoPayload.coordinates?.[1] || 18.5204},{' '}
                    {geoPayload.gps?.longitude || geoPayload.coordinates?.[0] || 73.8567}
                  </Text>
                  <Text style={styles.photoAddressText} numberOfLines={1}>
                    {geoPayload.gps?.address || 'Defect location recorded'}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.deletePhotoBadgeBtn}
                  onPress={() => setGeoPayload(null)}
                >
                  <Trash2 size={14} color="#ffffff" />
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                style={styles.geoBtn}
                onPress={() => setGeoCameraVisible(true)}
                activeOpacity={0.8}
              >
                <Camera size={20} color={FORM_UI.primary} />
                <Text style={styles.geoBtnText}>Capture Geo-Tagged Photo of Defective Unit *</Text>
              </TouchableOpacity>
            )}
          </FormField>

          <FormField label="Warranty Slip / RMA Documents" hint="Optional" last>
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
                <Text style={formStyles.docBtnText}>{uploadingDoc ? 'Uploading...' : 'Upload Doc'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={capturePhotoWithCamera}
                style={[formStyles.docBtn, uploadingDoc && { opacity: 0.6 }]}
                disabled={uploadingDoc}
              >
                {uploadingDoc ? (
                  <ActivityIndicator size="small" color={FORM_UI.primary} />
                ) : (
                  <Camera size={15} color={FORM_UI.primary} />
                )}
                <Text style={formStyles.docBtnText}>Take Photo</Text>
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
                    <Text style={formStyles.docItemName} numberOfLines={1}>
                      {doc.name}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setDocuments(documents.filter((_, i) => i !== idx))} style={{ padding: 4 }}>
                    <Trash2 size={15} color="#dc2626" />
                  </TouchableOpacity>
                </View>
              );
            })}
          </FormField>
        </FormSectionCard>

        <Text style={styles.footerNote}>
          Upon Store approval, the defective barcode is exchanged and the replacement serial is activated.
        </Text>
      </ScrollView>

      {/* Sticky Footer */}
      <FormStickyFooter
        onCancel={() => navigation.goBack()}
        cancelLabel="Cancel"
        onSubmit={handleExchangeSubmit}
        submitLabel="Submit Exchange Request"
        submitIcon={<Send size={16} color="#ffffff" />}
        submitTone="primary"
        submitting={submitting}
        submitDisabled={submitting || isSubmitted}
      />

      {/* Barcode Scanner Modal */}
      <BarcodeScannerModal
        visible={scannerVisible}
        onClose={() => setScannerVisible(false)}
        onScanSuccess={(code) => {
          setNewBarcode(code);
          setScannerVisible(false);
        }}
      />

      {/* GeoCamera Modal */}
      <GeoCameraModal
        visible={geoCameraVisible}
        onClose={() => setGeoCameraVisible(false)}
        onCaptureSuccess={(data) => {
          setGeoPayload(data);
          Alert.alert('Verified', 'Photo proof & GPS location captured!');
        }}
        title="Exchange Evidence Checkpoint"
      />

      <MaterialImageZoomModal
        visible={Boolean(zoomPhoto?.uri)}
        uri={zoomPhoto?.uri}
        title={zoomPhoto?.title || 'Photo Preview'}
        onClose={() => setZoomPhoto(null)}
      />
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
    paddingBottom: 40,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
    letterSpacing: 0.6,
    marginTop: 18,
    marginBottom: 8,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
    marginBottom: 8,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  summaryHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  divider: {
    height: 1,
    backgroundColor: '#f1f5f9',
    marginVertical: 4,
  },
  summaryGrid: {
    flexDirection: 'row',
    gap: 12,
  },
  infoLabelText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#94a3b8',
    letterSpacing: 0.5,
  },
  infoValueMain: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
    marginTop: 2,
  },
  infoValue: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
    marginTop: 2,
  },
  statusBadge: {
    backgroundColor: '#ecfdf5',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#a7f3d0',
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#059669',
  },
  textArea: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 12,
    fontSize: 13,
    color: '#0f172a',
    minHeight: 80,
    textAlignVertical: 'top',
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
    marginBottom: 6,
  },
  toggleRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 8,
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  toggleBtnActiveYes: {
    backgroundColor: '#2563eb',
    borderColor: '#2563eb',
  },
  toggleBtnActiveNo: {
    backgroundColor: '#64748b',
    borderColor: '#64748b',
  },
  toggleBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#475569',
  },
  toggleBtnTextActive: {
    color: '#ffffff',
  },
  barcodeSectionBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 11,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  scanBtnMain: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#4f46e5',
    paddingVertical: 12,
    borderRadius: 10,
  },
  scanBtnMainText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  scannedBarcodeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#bbf7d0',
    borderRadius: 10,
    padding: 12,
  },
  scannedLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  scannedBarcodeLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#166534',
    letterSpacing: 0.5,
  },
  scannedBarcodeValue: {
    fontSize: 16,
    fontWeight: '800',
    color: '#15803d',
    marginTop: 2,
  },
  rescanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  rescanBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563eb',
  },
  infoNoticeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#f0f9ff',
    borderWidth: 1,
    borderColor: '#bae6fd',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  infoNoticeText: {
    fontSize: 12,
    color: '#0369a1',
    fontWeight: '600',
    flex: 1,
    lineHeight: 17,
  },
  hintText: {
    fontSize: 11,
    color: '#94a3b8',
    fontStyle: 'italic',
    marginTop: 6,
  },
  geoBtn: {
    flexDirection: 'row',
    borderWidth: 1.5,
    borderColor: '#818cf8',
    borderStyle: 'dashed',
    borderRadius: 10,
    backgroundColor: '#f5f3ff',
    paddingVertical: 14,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  geoBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#4f46e5',
  },
  photoPreviewCard: {
    height: 150,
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
  retakeTopBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  retakeTopBtnText: {
    fontSize: 11,
    color: '#2563eb',
    fontWeight: '700',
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
    marginBottom: 6,
  },
  docName: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  submitBtn: {
    height: 50,
    backgroundColor: '#2563eb',
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 24,
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  submitBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
  },
  footerNote: {
    fontSize: 11,
    color: '#94a3b8',
    textAlign: 'center',
    marginTop: 10,
    marginBottom: 30,
    fontStyle: 'italic',
  },
});

export default ExchangeBarcodeScreen;
