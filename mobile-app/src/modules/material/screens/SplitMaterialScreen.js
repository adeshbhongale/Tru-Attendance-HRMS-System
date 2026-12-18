import React, { useState, useEffect } from 'react';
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
import { Camera, Scissors, Plus, Trash2, Database, User, Package, AlertCircle, CheckCircle2, MapPin, X, ChevronDown } from 'lucide-react-native';
import MaterialHeader from '../components/MaterialHeader';
import GeoCameraModal from '../components/GeoCameraModal';
import ProductMasterSelectModal from '../components/ProductMasterSelectModal';
import MaterialImageZoomModal from '../components/MaterialImageZoomModal';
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

const SplitMaterialScreen = ({ route, navigation }) => {
  const initialBarcode = route.params?.barcode || '';

  // Parent barcode detail (read-only card)
  const [barcodeDetail, setBarcodeDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(Boolean(initialBarcode));

  // Form state matching SplitMaterial.jsx / Screen 6 spec
  const [useOtherMaterial, setUseOtherMaterial] = useState(false);
  const [splitMaterialName, setSplitMaterialName] = useState('');
  const [otherMaterialName, setOtherMaterialName] = useState('');
  const [additionalItems, setAdditionalItems] = useState([]);
  const [activeAdditionalIndex, setActiveAdditionalIndex] = useState(null);
  const [reason, setReason] = useState('');
  const [capturedPhotos, setCapturedPhotos] = useState([]);
  const [zoomPhoto, setZoomPhoto] = useState(null);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [tallyModalVisible, setTallyModalVisible] = useState(false);
  const [geoCameraVisible, setGeoCameraVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);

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
      console.warn('Failed loading split parent detail:', err.message);
    } finally {
      setLoadingDetail(false);
    }
  };

  const bc = barcodeDetail || {};
  const ownerName =
    (bc.owner && typeof bc.owner === 'object' && (bc.owner.fullName || bc.owner.name)) ||
    (bc.currentCustodian && typeof bc.currentCustodian === 'object' && (bc.currentCustodian.fullName || bc.currentCustodian.name)) ||
    'Active Custodian';

  const handleAddAdditionalItem = () => {
    setAdditionalItems([...additionalItems, { name: '', otherName: '', isOther: false }]);
  };

  const handleRemoveAdditionalItem = (index) => {
    setAdditionalItems(additionalItems.filter((_, idx) => idx !== index));
  };

  const handleAdditionalItemChange = (index, patch) => {
    const updated = [...additionalItems];
    updated[index] = { ...updated[index], ...patch };
    setAdditionalItems(updated);
  };

  const resolvedSplitName = useOtherMaterial ? otherMaterialName.trim() : splitMaterialName.trim();

  const handleRemovePhoto = (index) => {
    setCapturedPhotos((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmitSplitRequest = async () => {
    if (submitting || isSubmitted) return;
    if (!initialBarcode.trim()) {
      Alert.alert('Validation Error', 'Parent barcode serial is required.');
      return;
    }
    if (!resolvedSplitName) {
      Alert.alert('Validation Error', 'Please select the split material name from Product Master or enter custom material name.');
      return;
    }
    for (let i = 0; i < additionalItems.length; i++) {
      const item = additionalItems[i];
      const itemName = item.isOther ? (item.otherName || '').trim() : (item.name || '').trim();
      if (!itemName) {
        Alert.alert('Validation Error', `Additional split item #${i + 1} needs a material name.`);
        return;
      }
    }
    if (!reason.trim()) {
      Alert.alert('Validation Error', 'Reason / remarks explaining the technical or operational need for splitting is required.');
      return;
    }
    if (capturedPhotos.length === 0) {
      Alert.alert('Validation Error', 'At least one live geo-tagged photo proof of the physical material being split is mandatory.');
      return;
    }

    try {
      setSubmitting(true);

      // Build requested material name proposal
      let requestedName = resolvedSplitName;
      const extraNames = additionalItems
        .map((it) => (it.isOther ? (it.otherName || '').trim() : (it.name || '').trim()))
        .filter(Boolean);
      if (extraNames.length > 0) {
        requestedName = `${requestedName} + ${extraNames.join(', ')}`;
      }

      const childItemsList = [
        { materialName: resolvedSplitName, quantity: 1, unit: bc.unit || 'Nos', price: bc.price || 0 },
        ...additionalItems.map((it) => ({
          materialName: (it.isOther ? (it.otherName || '').trim() : (it.name || '').trim()),
          quantity: 1,
          unit: bc.unit || 'Nos',
          price: bc.price || 0,
        })).filter((it) => Boolean(it.materialName)),
      ];

      const firstGps = capturedPhotos[0]?.gps || {};
      const payload = {
        barcode: initialBarcode.trim().toUpperCase(),
        requestedMaterialName: requestedName,
        childItems: childItemsList,
        reason: reason.trim(),
        gps: {
          lat: firstGps.latitude || firstGps.lat || 18.5204,
          lng: firstGps.longitude || firstGps.lng || 73.8567,
          address: firstGps.address || 'Address unavailable',
        },
        photos: capturedPhotos.map((p) => ({
          url: p.url,
          capturedAt: p.capturedAt || new Date().toISOString(),
        })),
      };

      const res = await materialApi.splitBarcode(payload);
      if (res && (res.success !== false && (res.data || res.message || res._id))) {
        setIsSubmitted(true);
        // Clear inputs so back button never reveals stale form
        setReason('');
        setSplitMaterialName('');
        setOtherMaterialName('');
        setAdditionalItems([]);
        setCapturedPhotos([]);

        Alert.alert(
          'Split Request Submitted',
          `Your split request for barcode ${initialBarcode} was sent to Store Admin for approval. The original barcode stays locked until a decision is made.`,
          [
            {
              text: 'OK',
              onPress: () => navigation.replace('BarcodeDetailScreen', { barcode: initialBarcode }),
            },
          ]
        );
      } else {
        Alert.alert('Error', res?.message || 'Failed to submit split request.');
      }
    } catch (err) {
      Alert.alert('Error', (err.response?.data?.message) || err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FormScreenShell>
      <MaterialHeader
        title="Split Material Serial"
        subtitle="Divide a serialized unit into child lots"
        navigation={navigation}
        rightElement={<FormHeaderBadge label="2-PHASE" tone="indigo" />}
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Compact Primary Barcode Context Card */}
        <FormContextCard
          title={bc.materialName || 'Loading material...'}
          badge={initialBarcode || 'NO BARCODE'}
          badgeTone="indigo"
          accentColor={FORM_UI.primary}
          style={loadingDetail ? { opacity: 0.65 } : null}
        >
          <Text style={formStyles.contextMetaText}>
            Owner: <Text style={formStyles.contextMetaBold}>{ownerName}</Text>
            {'  •  '}
            Status: <Text style={formStyles.contextMetaBold}>{bc.status || 'Active'}</Text>
          </Text>
        </FormContextCard>

        {/* Section 01: Primary Split Material */}
        <FormSectionCard
          step="01"
          title="Primary Split Material"
          required
          rightAction={
            <TouchableOpacity
              style={formStyles.pillActionBtn}
              onPress={() => {
                if (!useOtherMaterial) {
                  setUseOtherMaterial(true);
                  setSplitMaterialName('');
                } else {
                  setUseOtherMaterial(false);
                  setOtherMaterialName('');
                }
              }}
            >
              <Text style={formStyles.pillActionText}>
                {useOtherMaterial ? 'Use Master' : 'Other'}
              </Text>
            </TouchableOpacity>
          }
        >
          <FormField
            label={useOtherMaterial ? 'Custom Material Name' : 'Select Child Material Name'}
            required
            last
          >
            {!useOtherMaterial ? (
              <TouchableOpacity
                style={formStyles.selectBtn}
                onPress={() => setTallyModalVisible(true)}
                activeOpacity={0.8}
              >
                <Database size={16} color={FORM_UI.primary} />
                <Text
                  style={splitMaterialName ? formStyles.selectText : formStyles.selectPlaceholder}
                  numberOfLines={1}
                >
                  {splitMaterialName || 'Search Product Master item...'}
                </Text>
                <ChevronDown size={16} color="#64748b" />
              </TouchableOpacity>
            ) : (
              <TextInput
                style={formStyles.input}
                placeholder="Enter custom material name..."
                placeholderTextColor="#94a3b8"
                value={otherMaterialName}
                onChangeText={setOtherMaterialName}
              />
            )}
            <Text style={styles.switchHint}>
              {useOtherMaterial
                ? 'Tap "Use Master" above to pick from Product Master.'
                : 'Tap "Other" above to type a custom material name.'}
            </Text>
          </FormField>
        </FormSectionCard>

        {/* Section 02: Additional Split Items */}
        <FormSectionCard
          step="02"
          title="Additional Split Items"
          subtitle="Optional extra items produced by this split"
          rightAction={
            <TouchableOpacity onPress={handleAddAdditionalItem} style={formStyles.pillActionBtn}>
              <Plus size={14} color={FORM_UI.primary} />
              <Text style={formStyles.pillActionText}>Add Row</Text>
            </TouchableOpacity>
          }
        >
          {additionalItems.length === 0 ? (
            <Text style={styles.hintText}>
              No additional items added. Tap "+ Add Row" to include extra materials produced by this split.
            </Text>
          ) : (
            additionalItems.map((item, idx) => (
              <View
                key={idx}
                style={[styles.additionalCard, idx === additionalItems.length - 1 && { marginBottom: 0 }]}
              >
                <View style={styles.additionalHeader}>
                  <Text style={styles.additionalIndex}>Extra Child #{idx + 1}</Text>
                  <TouchableOpacity
                    onPress={() => handleAdditionalItemChange(idx, { isOther: !item.isOther })}
                    style={styles.miniToggle}
                  >
                    <Text style={styles.miniToggleText}>{item.isOther ? 'Use Master' : 'Other'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleRemoveAdditionalItem(idx)} style={{ padding: 4 }}>
                    <Trash2 size={15} color="#dc2626" />
                  </TouchableOpacity>
                </View>

                {item.isOther ? (
                  <TextInput
                    style={formStyles.input}
                    placeholder="Custom material name..."
                    placeholderTextColor="#94a3b8"
                    value={item.otherName}
                    onChangeText={(v) => handleAdditionalItemChange(idx, { otherName: v })}
                  />
                ) : (
                  <TouchableOpacity
                    style={formStyles.selectBtn}
                    onPress={() => {
                      setActiveAdditionalIndex(idx);
                      setTallyModalVisible(true);
                    }}
                  >
                    <Database size={15} color={FORM_UI.primary} />
                    <Text
                      style={item.name ? formStyles.selectText : formStyles.selectPlaceholder}
                      numberOfLines={1}
                    >
                      {item.name || 'Select Product Master item...'}
                    </Text>
                    <ChevronDown size={15} color="#64748b" />
                  </TouchableOpacity>
                )}
              </View>
            ))
          )}
        </FormSectionCard>

        {/* Section 03: Reason & Live Proof Photos */}
        <FormSectionCard
          step="03"
          title="Reason & Live Proof Photos"
          required
          rightAction={
            capturedPhotos.length > 0 ? (
              <FormHeaderBadge label={`${capturedPhotos.length} GPS Photo${capturedPhotos.length > 1 ? 's' : ''}`} tone="green" />
            ) : null
          }
        >
          <FormField label="Reason / Remarks for Split" required>
            <TextInput
              style={formStyles.textArea}
              multiline
              numberOfLines={3}
              placeholder="e.g., Spooling 100m cable into two 50m segments for separate site installs..."
              placeholderTextColor="#94a3b8"
              value={reason}
              onChangeText={setReason}
            />
          </FormField>

          <FormField label="Live Proof Photos" required hint="GPS Verified" last>
            <View style={formStyles.photoStrip}>
              {capturedPhotos.map((photo, pIdx) => (
                <View key={pIdx} style={formStyles.photoThumbWrap}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    style={{ width: '100%', height: '100%' }}
                    onPress={() => setZoomPhoto({ uri: photo.url, title: `Split Proof Photo #${pIdx + 1}` })}
                  >
                    <Image source={{ uri: photo.url }} style={formStyles.photoThumb} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={formStyles.photoRemoveBtn}
                    onPress={() => handleRemovePhoto(pIdx)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    activeOpacity={0.8}
                  >
                    <X size={12} color="#ffffff" />
                  </TouchableOpacity>
                  <View style={formStyles.gpsBadge} pointerEvents="none">
                    <Text style={formStyles.gpsBadgeText}>#{pIdx + 1} GPS</Text>
                  </View>
                </View>
              ))}

              <TouchableOpacity
                style={formStyles.addPhotoTile}
                onPress={() => setGeoCameraVisible(true)}
                activeOpacity={0.75}
              >
                <Camera size={20} color={FORM_UI.primary} />
                <Text style={formStyles.addPhotoText}>+ Photo</Text>
              </TouchableOpacity>
            </View>

            {capturedPhotos.length > 0 && (
              <View style={styles.gpsSummaryRow}>
                <MapPin size={13} color="#16a34a" />
                <Text style={styles.gpsSummaryText} numberOfLines={1}>
                  {capturedPhotos[capturedPhotos.length - 1]?.gps?.address ||
                    `GPS: ${capturedPhotos[capturedPhotos.length - 1]?.gps?.lat || 18.52}°N, ${capturedPhotos[capturedPhotos.length - 1]?.gps?.lng || 73.85}°E`}
                </Text>
              </View>
            )}
          </FormField>
        </FormSectionCard>

        <Text style={styles.footerNote}>
          Original barcode stays locked until Store Admin approves or rejects this request.
        </Text>
      </ScrollView>

      {/* Sticky Footer */}
      <FormStickyFooter
        onCancel={() => navigation.goBack()}
        cancelLabel="Cancel"
        onSubmit={handleSubmitSplitRequest}
        submitLabel="Submit Split Request"
        submitIcon={<Scissors size={16} color="#ffffff" />}
        submitTone="primary"
        submitting={submitting}
        submitDisabled={submitting || isSubmitted}
      />

      {/* Product Master Picker */}
      <ProductMasterSelectModal
        visible={tallyModalVisible}
        onClose={() => {
          setTallyModalVisible(false);
          setActiveAdditionalIndex(null);
        }}
        onSelect={(selected) => {
          const name = selected.materialName || selected.name || '';
          if (activeAdditionalIndex !== null) {
            handleAdditionalItemChange(activeAdditionalIndex, { name });
            setActiveAdditionalIndex(null);
          } else {
            setSplitMaterialName(name);
          }
        }}
      />

      {/* GeoCamera Modal */}
      <GeoCameraModal
        visible={geoCameraVisible}
        onClose={() => setGeoCameraVisible(false)}
        onCaptureSuccess={(data) => {
          const photoUrl = data.photoUrl || data.url || data.uri;
          if (!photoUrl) return;
          setCapturedPhotos((prev) => [
            ...prev,
            {
              url: photoUrl,
              gps: data.gps || data.coordinates || {},
              capturedAt: new Date().toISOString(),
            },
          ]);
          setGeoCameraVisible(false);
          Alert.alert('Verified', `Photo proof #${capturedPhotos.length + 1} & GPS location captured!`);
        }}
        title="Split Proof Checkpoint"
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
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: 'bold',
    color: '#64748b',
    letterSpacing: 0.8,
    marginTop: 16,
    marginBottom: 8,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  barcodeTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  infoGridRow: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    paddingTop: 8,
    gap: 8,
  },
  infoLabelText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#94a3b8',
    letterSpacing: 0.5,
  },
  infoValue: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
    marginTop: 2,
  },
  tallyPickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 46,
    gap: 8,
  },
  tallyPickerText: {
    flex: 1,
    fontSize: 14,
    fontWeight: 'bold',
    color: '#1e293b',
  },
  tallyPickerSmall: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    height: 42,
    gap: 6,
    flex: 1,
  },
  tallyPickerSmallText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: '#1e293b',
  },
  otherLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4f46e5',
    marginTop: 8,
  },
  input: {
    height: 46,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 14,
    fontSize: 14,
    color: '#0f172a',
  },
  addRowBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  addRowBtnText: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#2563eb',
  },
  switchHint: {
    fontSize: 11.5,
    color: '#64748b',
    marginTop: 6,
  },
  hintText: {
    fontSize: 12,
    color: '#64748b',
    lineHeight: 17,
  },
  additionalCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 11,
    padding: 11,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 10,
    gap: 8,
  },
  additionalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  additionalIndex: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#4f46e5',
    flex: 1,
  },
  miniToggle: {
    backgroundColor: '#eef2ff',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#c7d2fe',
  },
  miniToggleText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#4f46e5',
  },
  itemInput: {
    height: 42,
    backgroundColor: '#ffffff',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 10,
    fontSize: 13,
    color: '#0f172a',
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
  addPhotoTopBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#f3e8ff',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  addPhotoTopBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#7c3aed',
  },
  initialCaptureBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#f5f3ff',
    borderWidth: 1.5,
    borderColor: '#c4b5fd',
    borderStyle: 'dashed',
    borderRadius: 12,
    paddingVertical: 14,
  },
  initialCaptureBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#7c3aed',
  },
  photosTrayWrapper: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  photosTrayGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    alignItems: 'center',
  },
  photoThumbCard: {
    width: 72,
    height: 72,
    borderRadius: 10,
    position: 'relative',
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  photoThumbImage: {
    width: '100%',
    height: '100%',
    borderRadius: 9,
  },
  photoRemoveBadge: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#ef4444',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#ffffff',
    zIndex: 10,
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.25,
    shadowRadius: 2,
  },
  photoIndexBadge: {
    position: 'absolute',
    bottom: 3,
    left: 3,
    backgroundColor: 'rgba(15, 23, 42, 0.75)',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  photoIndexBadgeText: {
    color: '#ffffff',
    fontSize: 9,
    fontWeight: '800',
  },
  addPhotoTile: {
    width: 72,
    height: 72,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#c4b5fd',
    borderStyle: 'dashed',
    backgroundColor: '#faf5ff',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  addPhotoTileText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#7c3aed',
  },
  gpsSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  gpsSummaryText: {
    fontSize: 11.5,
    color: '#475569',
    flex: 1,
  },
  footerNote: {
    fontSize: 11.5,
    color: '#64748b',
    textAlign: 'center',
    marginBottom: 8,
  },
});

export default SplitMaterialScreen;
