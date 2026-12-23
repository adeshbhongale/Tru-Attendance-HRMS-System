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
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Layers, Camera, CheckSquare, Square, QrCode, Database, Check, Trash2, RotateCcw, ChevronDown } from 'lucide-react-native';
import MaterialHeader from '../components/MaterialHeader';
import GeoCameraModal from '../components/GeoCameraModal';
import ProductMasterSelectModal from '../components/ProductMasterSelectModal';
import MaterialImageZoomModal from '../components/MaterialImageZoomModal';
import {
  FormScreenShell,
  FormSectionCard,
  FormField,
  FormStickyFooter,
  FormHeaderBadge,
  formStyles,
  FORM_UI,
} from '../components/MaterialFormUI';
import materialApi from '../api/materialApi';

const MergeMaterialScreen = ({ route, navigation }) => {
  const initialBarcode = route.params?.barcode || '';
  const filterTxnId = route.params?.transactionId || '';

  const [activeBarcodes, setActiveBarcodes] = useState([]);
  const [loadingBarcodes, setLoadingBarcodes] = useState(true);
  const [selectedBarcodes, setSelectedBarcodes] = useState(initialBarcode ? [initialBarcode] : []);
  const [parentBarcodeMode, setParentBarcodeMode] = useState('existing'); // 'existing' | 'new'
  const [selectedParentBarcode, setSelectedParentBarcode] = useState(initialBarcode || '');
  const [requestedMaterialName, setRequestedMaterialName] = useState('');
  const [useOtherMaterial, setUseOtherMaterial] = useState(false);
  const [otherMaterialName, setOtherMaterialName] = useState('');
  const [reason, setReason] = useState('');
  const [tallyModalVisible, setTallyModalVisible] = useState(false);
  const [geoCameraVisible, setGeoCameraVisible] = useState(false);
  const [geoPayload, setGeoPayload] = useState(null);
  const [zoomPhoto, setZoomPhoto] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  useEffect(() => {
    fetchActiveBarcodes();
  }, []);

  const fetchActiveBarcodes = async () => {
    try {
      setLoadingBarcodes(true);

      // Resolve logged-in user ID to enforce strict custodian ownership (Store TL cannot merge another user's barcodes)
      let currentUserId = '';
      try {
        const uStr = await AsyncStorage.getItem('user');
        if (uStr) {
          const uObj = JSON.parse(uStr);
          currentUserId = String(uObj._id || uObj.id || uObj.user?._id || uObj.user?.id || '').trim();
        }
      } catch (_) {}
      if (!currentUserId) {
        try {
          const meRes = await materialApi.getCurrentUser();
          const meObj = meRes?.user || meRes?.data || meRes;
          currentUserId = String(meObj?._id || meObj?.id || '').trim();
        } catch (_) {}
      }

      const sameTxnMatch = (b) =>
        Boolean(
          filterTxnId &&
          b &&
          (String(b.transactionId || '').trim() === String(filterTxnId).trim() ||
            String(b.transaction || '').trim() === String(filterTxnId).trim())
        );

      // Load BOTH current RDC barcodes AND all other Active barcodes owned by the logged-in user (enables cross-RDC merge)
      let currentTxnList = [];
      if (Array.isArray(route.params?.availableBarcodes) && route.params.availableBarcodes.length > 0) {
        currentTxnList = route.params.availableBarcodes;
      } else if (filterTxnId) {
        const bcRes = await materialApi.getBarcodesByTransaction(filterTxnId).catch(() => null);
        currentTxnList = bcRes?.barcodes || bcRes?.data || bcRes || [];
      }
      if (!Array.isArray(currentTxnList)) currentTxnList = [];

      const myActiveRes = await materialApi.getMyActiveBarcodes().catch(() => null);
      let myActiveList = myActiveRes?.data || myActiveRes?.barcodes || myActiveRes || [];
      if (!Array.isArray(myActiveList)) myActiveList = [];

      // Merge & deduplicate by barcode string (current RDC items first, then other RDC items)
      const dedupMap = new Map();
      const pushUnique = (item) => {
        if (!item) return;
        const code = String(typeof item === 'object' ? (item.barcode || '') : item).trim().toUpperCase();
        if (!code) return;
        if (!dedupMap.has(code)) {
          dedupMap.set(code, typeof item === 'object' ? item : { barcode: code, status: 'Active' });
        } else if (typeof item === 'object') {
          const prev = dedupMap.get(code);
          dedupMap.set(code, { ...item, ...prev, transactionId: prev.transactionId || item.transactionId });
        }
      };
      currentTxnList.forEach(pushUnique);
      myActiveList.forEach(pushUnique);
      const list = Array.from(dedupMap.values());

      // Strictly filter to Active-only barcodes owned by the current logged-in user
      const filtered = list.filter((b) => {
        if (!b) return false;
        const bStatus = String(typeof b === 'object' ? (b.status || 'Active') : 'Active').toLowerCase().trim();
        if (['closed', 'returned', 'merged', 'exchanged', 'split', 'in_transit', 'dispatched', 'pending_acceptance'].includes(bStatus)) {
          return false;
        }
        if (bStatus.includes('pending') || bStatus.includes('close') || bStatus.includes('return') || bStatus.includes('merge')) {
          return false;
        }
        if (!(bStatus === 'active' || bStatus === 'issued')) return false;

        if (typeof b === 'object' && b.owner && currentUserId) {
          const ownerId = String(typeof b.owner === 'object' ? (b.owner._id || b.owner.id || '') : b.owner).trim();
          if (ownerId && ownerId !== currentUserId) return false;
        }
        return true;
      });

      // Keep current RDC barcodes at the top, followed by other RDC barcodes
      filtered.sort((a, b) => {
        const aCur = sameTxnMatch(a) ? 0 : 1;
        const bCur = sameTxnMatch(b) ? 0 : 1;
        return aCur - bCur;
      });

      if (filtered.length < 2) {
        setActiveBarcodes([]);
        setSelectedBarcodes([]);
        Alert.alert(
          'Access Restricted',
          'You need at least 2 active barcodes in your custody (from this or other RDCs) to create a Merge request.',
          [{ text: 'OK', onPress: () => navigation.goBack() }]
        );
        return;
      }

      setActiveBarcodes(filtered);

      if (filterTxnId && filtered.length > 0 && selectedBarcodes.length === 0) {
        const matching = filtered
          .filter((b) => sameTxnMatch(b))
          .map((b) => (typeof b === 'string' ? b : b.barcode));
        if (matching.length > 0) {
          setSelectedBarcodes(matching);
          setSelectedParentBarcode(matching[0]);
        }
      }
    } catch (err) {
      console.warn('Error fetching active barcodes for merge:', err);
    } finally {
      setLoadingBarcodes(false);
    }
  };

  const toggleBarcodeSelection = (bCode) => {
    if (selectedBarcodes.includes(bCode)) {
      const updated = selectedBarcodes.filter((b) => b !== bCode);
      setSelectedBarcodes(updated);
      if (selectedParentBarcode === bCode) {
        setSelectedParentBarcode(updated[0] || '');
      }
    } else {
      const updated = [...selectedBarcodes, bCode];
      setSelectedBarcodes(updated);
      if (!selectedParentBarcode) {
        setSelectedParentBarcode(bCode);
      }
    }
  };

  const resolvedMaterialName = useOtherMaterial ? otherMaterialName.trim() : requestedMaterialName.trim();

  const handleMergeSubmit = async () => {
    if (submitting || isSubmitted) return;
    if (selectedBarcodes.length < 2) {
      Alert.alert('Validation Error', 'Please select at least 2 active barcodes to merge into a master lot.');
      return;
    }
    if (parentBarcodeMode === 'existing') {
      if (!selectedParentBarcode || !selectedBarcodes.includes(selectedParentBarcode)) {
        Alert.alert('Validation Error', 'Please choose which of the selected barcodes to keep as parent.');
        return;
      }
    } else if (parentBarcodeMode === 'new') {
      if (!resolvedMaterialName) {
        Alert.alert('Validation Error', 'Please specify or select the new merged material name.');
        return;
      }
    }
    if (!reason.trim()) {
      Alert.alert('Validation Error', 'Reason / remarks for merging barcodes is required.');
      return;
    }
    if (!geoPayload) {
      Alert.alert('Validation Error', 'Live photo proof & GPS location checkpoint is mandatory for barcode merge.');
      return;
    }

    try {
      setSubmitting(true);
      const gps = geoPayload.gps || {};
      const payload = {
        mergeBarcodes: selectedBarcodes,
        parentBarcodeMode,
        selectedParentBarcode: parentBarcodeMode === 'existing' ? selectedParentBarcode : undefined,
        requestedMaterialName: parentBarcodeMode === 'new' ? resolvedMaterialName : undefined,
        targetTransactionId: filterTxnId || undefined,
        reason: reason.trim(),
        gps: {
          lat: gps.latitude || gps.lat || 18.5204,
          lng: gps.longitude || gps.lng || 73.8567,
          address: gps.address || 'Address unavailable',
        },
        photos: [{ url: geoPayload.photoUrl, capturedAt: new Date().toISOString() }],
      };

      const res = await materialApi.mergeBarcode(payload);
      if (res && (res.success !== false && (res.data || res.message || res._id))) {
        setIsSubmitted(true);
        const targetBc = selectedParentBarcode || (selectedBarcodes && selectedBarcodes[0]);
        // Reset form state so back button never reveals submitted form
        setSelectedBarcodes([]);
        setSelectedParentBarcode('');
        setReason('');
        setGeoPayload(null);
        setRequestedMaterialName('');
        setOtherMaterialName('');

        Alert.alert(
          'Merge Request Submitted',
          'Barcode merge request submitted to Store Admin for approval. The original barcodes stay locked until Store approval.',
          [
            {
              text: 'OK',
              onPress: () => {
                if (targetBc) {
                  navigation.replace('BarcodeDetailScreen', { barcode: targetBc });
                } else {
                  navigation.replace('BarcodeViewAllScreen');
                }
              },
            },
          ]
        );
      } else {
        Alert.alert('Error', res?.message || 'Merge request failed.');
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
        title="Merge Material Serials"
        subtitle="Unify 2+ active barcodes into 1 master lot"
        navigation={navigation}
        rightElement={
          <FormHeaderBadge
            label={`${selectedBarcodes.length} SELECTED`}
            tone={selectedBarcodes.length >= 2 ? 'indigo' : 'slate'}
          />
        }
      />

      <ScrollView
        contentContainerStyle={formStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Section 01: Select Active Barcodes */}
        <FormSectionCard
          step="01"
          title="Select Active Barcodes (Min 2)"
          required
          rightAction={
            activeBarcodes.length > 0 ? (
              <TouchableOpacity
                style={formStyles.pillActionBtn}
                onPress={() => {
                  if (selectedBarcodes.length === activeBarcodes.length) {
                    setSelectedBarcodes([]);
                    setSelectedParentBarcode('');
                  } else {
                    const allCodes = activeBarcodes.map((b) => b.barcode);
                    setSelectedBarcodes(allCodes);
                    if (!selectedParentBarcode && allCodes.length > 0) {
                      setSelectedParentBarcode(allCodes[0]);
                    }
                  }
                }}
              >
                <Text style={formStyles.pillActionText}>
                  {selectedBarcodes.length === activeBarcodes.length ? 'Clear All' : 'Select All'}
                </Text>
              </TouchableOpacity>
            ) : null
          }
        >
          {loadingBarcodes ? (
            <ActivityIndicator size="small" color={FORM_UI.primary} style={{ marginVertical: 14 }} />
          ) : activeBarcodes.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>No active barcodes found in your custody.</Text>
            </View>
          ) : (
            <ScrollView style={{ maxHeight: 300 }} nestedScrollEnabled showsVerticalScrollIndicator>
              <View style={styles.barcodeListContainer}>
                {(() => {
                  const isCurrentTxnBc = (b) =>
                    Boolean(
                      filterTxnId &&
                      b &&
                      (String(b.transactionId || '').trim() === String(filterTxnId).trim() ||
                        String(b.transaction || '').trim() === String(filterTxnId).trim())
                    );
                  const currentGroup = filterTxnId ? activeBarcodes.filter(isCurrentTxnBc) : activeBarcodes;
                  const otherGroup = filterTxnId ? activeBarcodes.filter((b) => !isCurrentTxnBc(b)) : [];

                  const renderRow = (item, showRdcTag) => {
                    const isSelected = selectedBarcodes.includes(item.barcode);
                    return (
                      <TouchableOpacity
                        key={item._id || item.barcode}
                        style={[styles.barcodeChip, isSelected && styles.barcodeChipSelected]}
                        onPress={() => toggleBarcodeSelection(item.barcode)}
                        activeOpacity={0.8}
                      >
                        {isSelected ? (
                          <CheckSquare size={18} color={FORM_UI.primary} />
                        ) : (
                          <Square size={18} color="#94a3b8" />
                        )}
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <Text style={styles.chipTitle}>{item.barcode}</Text>
                            {showRdcTag && item.transactionId ? (
                              <View style={styles.rdcSourcePill}>
                                <Text style={styles.rdcSourcePillText}>{item.transactionId}</Text>
                              </View>
                            ) : null}
                          </View>
                          <Text style={styles.chipSub} numberOfLines={1}>{item.materialName}</Text>
                        </View>
                        {isSelected && (
                          <View style={styles.selectedBadge}>
                            <Text style={styles.selectedBadgeText}>Selected</Text>
                          </View>
                        )}
                      </TouchableOpacity>
                    );
                  };

                  return (
                    <>
                      {filterTxnId && currentGroup.length > 0 && otherGroup.length > 0 ? (
                        <Text style={styles.groupSectionLabel}>CURRENT RDC ({filterTxnId})</Text>
                      ) : null}
                      {currentGroup.map((item) => renderRow(item, !filterTxnId))}
                      {otherGroup.length > 0 ? (
                        <>
                          <Text style={[styles.groupSectionLabel, { marginTop: currentGroup.length > 0 ? 8 : 0 }]}>
                            OTHER ACTIVE BARCODES IN YOUR CUSTODY ({otherGroup.length})
                          </Text>
                          {otherGroup.map((item) => renderRow(item, true))}
                        </>
                      ) : null}
                    </>
                  );
                })()}
              </View>
            </ScrollView>
          )}
        </FormSectionCard>

        {/* Section 02: Parent Barcode Settings */}
        <FormSectionCard step="02" title="Parent Barcode Settings" required>
          <View style={[formStyles.segmentedTrack, { marginBottom: 12 }]}>
            <TouchableOpacity
              style={[formStyles.segmentedBtn, parentBarcodeMode === 'existing' && formStyles.segmentedBtnActive]}
              onPress={() => setParentBarcodeMode('existing')}
            >
              <Text
                style={[
                  formStyles.segmentedText,
                  parentBarcodeMode === 'existing' && formStyles.segmentedTextActive,
                ]}
              >
                Keep Existing
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[formStyles.segmentedBtn, parentBarcodeMode === 'new' && formStyles.segmentedBtnActive]}
              onPress={() => setParentBarcodeMode('new')}
            >
              <Text
                style={[
                  formStyles.segmentedText,
                  parentBarcodeMode === 'new' && formStyles.segmentedTextActive,
                ]}
              >
                Create New
              </Text>
            </TouchableOpacity>
          </View>

          {parentBarcodeMode === 'existing' ? (
            <FormField label="Select Parent Barcode (Existing Mode)" last>
              {selectedBarcodes.length === 0 ? (
                <View style={styles.inputBox}>
                  <Text style={{ color: '#94a3b8', fontSize: 13 }}>Select barcodes above first...</Text>
                </View>
              ) : (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {selectedBarcodes.map((code) => {
                    const isParent = selectedParentBarcode === code;
                    return (
                      <TouchableOpacity
                        key={code}
                        style={[styles.parentChip, isParent && styles.parentChipActive]}
                        onPress={() => setSelectedParentBarcode(code)}
                      >
                        <QrCode size={14} color={isParent ? '#ffffff' : FORM_UI.primary} />
                        <Text style={[styles.parentChipText, isParent && { color: '#ffffff' }]}>{code}</Text>
                        {isParent && <Check size={14} color="#ffffff" />}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </FormField>
          ) : (
            <FormField
              label={useOtherMaterial ? 'Custom Material Name' : 'Select Product Name'}
              required
              hint="Store issues serial"
              last
            >
              {!useOtherMaterial ? (
                <>
                  <TouchableOpacity
                    style={formStyles.selectBtn}
                    onPress={() => setTallyModalVisible(true)}
                  >
                    <Database size={16} color={FORM_UI.primary} />
                    <Text
                      style={requestedMaterialName ? formStyles.selectText : formStyles.selectPlaceholder}
                      numberOfLines={1}
                    >
                      {requestedMaterialName || 'Select Product Master Item...'}
                    </Text>
                    <ChevronDown size={16} color="#64748b" />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => { setUseOtherMaterial(true); setRequestedMaterialName(''); }}>
                    <Text style={styles.otherLinkText}>Not in Product Master? Enter Custom Material ➔</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <TextInput
                    style={formStyles.input}
                    placeholder="Enter custom material name..."
                    placeholderTextColor="#94a3b8"
                    value={otherMaterialName}
                    onChangeText={setOtherMaterialName}
                  />
                  <TouchableOpacity onPress={() => { setUseOtherMaterial(false); setOtherMaterialName(''); }}>
                    <Text style={styles.otherLinkText}>⬅ Back to Product Master Search</Text>
                  </TouchableOpacity>
                </>
              )}
            </FormField>
          )}
        </FormSectionCard>

        {/* Section 03: Reason & Live Proof Photo */}
        <FormSectionCard
          step="03"
          title="Reason & Live Proof Photo"
          required
          rightAction={
            geoPayload ? (
              <TouchableOpacity onPress={() => setGeoCameraVisible(true)} style={formStyles.pillActionBtn}>
                <RotateCcw size={12} color={FORM_UI.primary} />
                <Text style={formStyles.pillActionText}>Retake</Text>
              </TouchableOpacity>
            ) : null
          }
        >
          <FormField label="Reason / Remarks for Merge" required>
            <TextInput
              style={formStyles.textArea}
              placeholder="State technical or operational justification for merging lots..."
              placeholderTextColor="#94a3b8"
              multiline
              numberOfLines={3}
              value={reason}
              onChangeText={setReason}
            />
          </FormField>

          <FormField label="Geo-Tagged Photo Together" required last>
            {geoPayload ? (
              <View style={styles.photoPreviewCard}>
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => setZoomPhoto({ uri: geoPayload.photoUrl, title: 'Merge Proof Photo' })}
                >
                  <Image source={{ uri: geoPayload.photoUrl }} style={styles.previewImage} />
                </TouchableOpacity>
                <View style={styles.photoInfoOverlay} pointerEvents="none">
                  <Text style={styles.photoGpsText}>
                    GPS: {geoPayload.gps?.latitude || geoPayload.coordinates?.[1] || 18.5204},{' '}
                    {geoPayload.gps?.longitude || geoPayload.coordinates?.[0] || 73.8567}
                  </Text>
                  <Text style={styles.photoAddressText} numberOfLines={1}>
                    {geoPayload.gps?.address || 'Verification location recorded'}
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
                <Text style={styles.geoBtnText}>Capture Geo-Tagged Photo Together *</Text>
              </TouchableOpacity>
            )}
          </FormField>
        </FormSectionCard>

        <Text style={styles.footerNote}>
          Upon Store approval child barcodes are marked Merged and the parent barcode holds the combined lot.
        </Text>
      </ScrollView>

      {/* Sticky Footer */}
      {activeBarcodes.length > 0 && (
        <FormStickyFooter
          onCancel={() => navigation.goBack()}
          cancelLabel="Cancel"
          onSubmit={handleMergeSubmit}
          submitLabel="Submit Merge Request"
          submitIcon={<Layers size={16} color="#ffffff" />}
          submitTone="primary"
          submitting={submitting}
          submitDisabled={submitting || isSubmitted}
        />
      )}

      {/* Modals */}
      <ProductMasterSelectModal
        visible={tallyModalVisible}
        onClose={() => setTallyModalVisible(false)}
        onSelect={(selected) => setRequestedMaterialName(selected.name || selected.materialName || '')}
      />

      <GeoCameraModal
        visible={geoCameraVisible}
        onClose={() => setGeoCameraVisible(false)}
        onCaptureSuccess={(data) => {
          setGeoPayload(data);
          Alert.alert('Verified', 'Photo proof & GPS location captured!');
        }}
        title="Merge Photo Evidence Checkpoint"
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
  selectAllText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#4f46e5',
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
    backgroundColor: '#ffffff',
    padding: 12,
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
  selectedBadge: {
    backgroundColor: '#dbeafe',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  selectedBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#1e40af',
  },
  tabToggleRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: '#e2e8f0',
    borderRadius: 8,
  },
  toggleBtnActive: {
    backgroundColor: '#4f46e5',
  },
  toggleBtnText: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#475569',
  },
  toggleBtnTextActive: {
    color: '#ffffff',
  },
  hintText: {
    fontSize: 11,
    color: '#64748b',
    marginBottom: 6,
  },
  parentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  parentChipActive: {
    backgroundColor: '#4f46e5',
    borderColor: '#4f46e5',
  },
  parentChipText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
  },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 44,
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
  tallyPickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 14,
    height: 46,
  },
  tallyPickerText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#4f46e5',
  },
  otherLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4f46e5',
    marginTop: 6,
  },
  textArea: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 12,
    fontSize: 13.5,
    color: '#0f172a',
    minHeight: 76,
    textAlignVertical: 'top',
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
    color: '#4f46e5',
    fontWeight: '700',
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
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#4f46e5',
    borderRadius: 12,
    paddingVertical: 15,
    marginTop: 20,
  },
  submitBtnText: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#ffffff',
  },
  footerNote: {
    fontSize: 11,
    color: '#94a3b8',
    textAlign: 'center',
    marginTop: 10,
    marginBottom: 30,
    fontStyle: 'italic',
  },
  groupSectionLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#6366f1',
    letterSpacing: 0.6,
    marginBottom: 4,
    marginTop: 2,
  },
  rdcSourcePill: {
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  rdcSourcePillText: {
    fontSize: 9.5,
    fontWeight: '800',
    color: '#92400e',
  },
});

export default MergeMaterialScreen;
