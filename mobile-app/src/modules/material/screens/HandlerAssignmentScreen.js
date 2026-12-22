import AsyncStorage from '@react-native-async-storage/async-storage';
import { Calendar, ChevronDown, Lock, Send, ShieldCheck, User, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import materialApi from '../api/materialApi';
import { loadEligibleHandlers } from '../utils/handlerFilter';
import MaterialHeader from '../components/MaterialHeader';
import { formatIndianDateTime } from '../utils/dateFormat';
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

const HandlerAssignmentScreen = ({ route, navigation }) => {
  const transactionId = route.params?.id || route.params?.transactionId || '';
  const [handlers, setHandlers] = useState([]);
  const [selectedHandlerId, setSelectedHandlerId] = useState('');
  const [otherHandlerName, setOtherHandlerName] = useState('');
  const [handlerModalVisible, setHandlerModalVisible] = useState(false);
  const [handlerSearchQuery, setHandlerSearchQuery] = useState('');
  const [remarks, setRemarks] = useState('');
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState(
    new Date(Date.now() + 86400000).toISOString().slice(0, 16)
  );
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    loadHandlers();
  }, []);

  const loadHandlers = async () => {
    try {
      setLoading(true);
      let curUserObj = null;
      try {
        const uStr = await AsyncStorage.getItem('user');
        if (uStr) curUserObj = JSON.parse(uStr);
      } catch (e) { }

      let txnObj = null;
      if (transactionId) {
        try {
          const txRes = await materialApi.getTransactionById(transactionId);
          txnObj = txRes?.data || txRes?.transaction || txRes || null;
        } catch (e) { }
      }

      const filtered = await loadEligibleHandlers({
        currentUser: curUserObj,
        requester: txnObj?.requester || null,
        currentHandler: txnObj?.handler || null,
      });

      setHandlers(filtered);
      if (filtered.length > 0) {
        setSelectedHandlerId(filtered[0]._id || filtered[0].id);
      }
    } catch (err) {
      console.warn('Failed to load handlers list', err);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async () => {
    if (!selectedHandlerId) {
      Alert.alert('Validation Error', 'Please select a delivery handler.');
      return;
    }
    if (selectedHandlerId === 'OTHER' && !otherHandlerName.trim()) {
      Alert.alert('Validation Error', 'Please enter the external handler name.');
      return;
    }
    if (!expectedDeliveryDate.trim()) {
      Alert.alert('Validation Error', 'Please enter expected delivery date and time.');
      return;
    }

    try {
      setSubmitting(true);
      const payload = {
        handlerId: selectedHandlerId,
        otherHandlerName: selectedHandlerId === 'OTHER' ? otherHandlerName.trim() : undefined,
        remarks: remarks.trim(),
        expectedDeliveryDate: expectedDeliveryDate.trim(),
      };

      const res = await materialApi.assignHandler(transactionId, payload);
      if (res && res.success !== false && (res.success || res.transaction || res._id || res.message)) {
        Alert.alert(
          'Success',
          selectedHandlerId === 'OTHER'
            ? `Dispatched via external handler (${otherHandlerName.trim()}) directly to requester!`
            : 'Delivery handler assigned successfully!'
        );
        if (navigation.canGoBack()) {
          navigation.goBack();
        } else {
          navigation.navigate('MaterialDetailScreen', { id: transactionId });
        }
      } else {
        Alert.alert('Error', res?.message || 'Failed to assign handler.');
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
        title="Assign Handler"
        subtitle={`Voucher #${transactionId || 'N/A'}`}
        navigation={navigation}
        rightElement={<FormHeaderBadge label="TRANSIT" tone="indigo" />}
      />

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={FORM_UI.primary} />
          <Text style={styles.loadingText}>Loading Handlers List...</Text>
        </View>
      ) : (
        <>
          <ScrollView
            contentContainerStyle={formStyles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Compact Voucher Context Card */}
            <FormContextCard
              title={`Voucher #${transactionId || 'N/A'}`}
              badge="READY"
              badgeTone="blue"
              accentColor={FORM_UI.primary}
            >
              <Text style={formStyles.contextMetaText}>
                Assign a store runner or logistics handler for physical transit.
              </Text>
            </FormContextCard>

            {/* Section 01: Handler & Schedule */}
            <FormSectionCard step="01" title="Handler & Schedule">
              <FormField label="Select Handler" required>
                <TouchableOpacity
                  style={formStyles.selectBtn}
                  onPress={() => setHandlerModalVisible(true)}
                  activeOpacity={0.8}
                >
                  <User size={17} color={FORM_UI.primary} />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={
                        selectedHandlerId === 'OTHER' || handlers.find((u) => (u._id || u.id) === selectedHandlerId)
                          ? formStyles.selectText
                          : formStyles.selectPlaceholder
                      }
                      numberOfLines={1}
                    >
                      {selectedHandlerId === 'OTHER'
                        ? (otherHandlerName.trim() ? `Other: ${otherHandlerName.trim()}` : 'Other (External Handler)')
                        : (() => {
                            const h = handlers.find((u) => (u._id || u.id) === selectedHandlerId);
                            return h ? (h.fullName || h.name) : 'Select Handler...';
                          })()}
                    </Text>
                    {selectedHandlerId === 'OTHER' ? (
                      <Text style={{ fontSize: 11, color: '#64748b' }} numberOfLines={1}>
                        External / Non-employee — goes directly to requester
                      </Text>
                    ) : (() => {
                      const h = handlers.find((u) => (u._id || u.id) === selectedHandlerId);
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

              <FormField label="Expected Delivery Date & Time" required hint="Auto +24h" last>
                <View style={[formStyles.selectBtn, styles.readOnlyInputRow]}>
                  <Calendar size={17} color="#64748b" />
                  <TextInput
                    style={styles.readOnlyText}
                    placeholder="19-Dec-2026, 10:00 AM"
                    placeholderTextColor="#94a3b8"
                    value={formatIndianDateTime(expectedDeliveryDate, expectedDeliveryDate)}
                    editable={false}
                  />
                  <Lock size={14} color="#94a3b8" />
                </View>
              </FormField>
            </FormSectionCard>

            {/* Section 02: Handling Instructions */}
            <FormSectionCard step="02" title="Handling Instructions" subtitle="Optional">
              <FormField label="Delivery Instructions / Remarks" hint="Optional" last>
                <TextInput
                  style={formStyles.textArea}
                  multiline
                  numberOfLines={3}
                  placeholder="Add specific handling or dispatch instructions..."
                  placeholderTextColor="#94a3b8"
                  value={remarks}
                  onChangeText={setRemarks}
                />
              </FormField>
            </FormSectionCard>
          </ScrollView>

          {/* Sticky Footer */}
          <FormStickyFooter
            onCancel={() => navigation.goBack()}
            cancelLabel="Cancel"
            onSubmit={handleSubmit}
            submitLabel={selectedHandlerId === 'OTHER' ? 'Send to Requester' : 'Assign & Notify Handler'}
            submitIcon={<Send size={16} color="#ffffff" />}
            submitTone="primary"
            submitting={submitting}
            submitDisabled={submitting}
          />
        </>
      )}

      {/* Handler Selection Modal */}
      <Modal visible={handlerModalVisible} animationType="slide" transparent={false}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#ffffff' }}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Select Handler</Text>
            <TouchableOpacity onPress={() => setHandlerModalVisible(false)}>
              <X size={20} color="#0f172a" />
            </TouchableOpacity>
          </View>
          <TextInput
            style={styles.searchBar}
            value={handlerSearchQuery}
            onChangeText={setHandlerSearchQuery}
            placeholder="Search handler by name, ID or department..."
            placeholderTextColor="#94a3b8"
          />
          <ScrollView contentContainerStyle={{ padding: 16 }}>
            {(!handlerSearchQuery.trim() || 'other external non-employee'.includes(handlerSearchQuery.trim().toLowerCase())) && (
              <TouchableOpacity
                style={styles.empRow}
                onPress={() => {
                  setSelectedHandlerId('OTHER');
                  setHandlerModalVisible(false);
                }}
              >
                <User size={18} color="#d97706" />
                <View style={{ flex: 1, marginLeft: 10 }}>
                  <Text style={styles.empName}>Other (External Handler)</Text>
                  <Text style={styles.empSub}>Type handler name — sent directly to requester</Text>
                </View>
                {selectedHandlerId === 'OTHER' && <ShieldCheck size={18} color="#16a34a" />}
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
                const isSelected = selectedHandlerId === hid;
                return (
                  <TouchableOpacity
                    key={hid}
                    style={styles.empRow}
                    onPress={() => {
                      setSelectedHandlerId(hid);
                      setOtherHandlerName('');
                      setHandlerModalVisible(false);
                    }}
                  >
                    <User size={18} color={FORM_UI.primary} />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={styles.empName}>{h.fullName || h.name}</Text>
                      <Text style={styles.empSub}>
                        {h.department?.name || h.designation || 'Logistics'}
                      </Text>
                    </View>
                    {isSelected && <ShieldCheck size={18} color="#16a34a" />}
                  </TouchableOpacity>
                );
              })}
            {handlers.length === 0 && (
              <Text style={{ padding: 14, color: '#94a3b8', fontSize: 13 }}>No eligible handlers available.</Text>
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </FormScreenShell>
  );
};

const styles = StyleSheet.create({
  readOnlyInputRow: {
    backgroundColor: '#f1f5f9',
    borderColor: '#e2e8f0',
  },
  readOnlyText: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '600',
    color: '#475569',
    paddingVertical: 0,
  },
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  centerBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
  },
  loadingText: {
    fontSize: 14,
    color: '#64748b',
    fontWeight: '600',
  },
  scrollContent: {
    padding: 16,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 12,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748b',
    letterSpacing: 0.5,
    marginTop: 4,
  },
  hScroll: {
    flexDirection: 'row',
    marginVertical: 4,
  },
  handlerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginRight: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    gap: 8,
  },
  handlerChipActive: {
    backgroundColor: '#2563eb',
    borderColor: '#2563eb',
  },
  chipTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  chipTitleActive: {
    color: '#ffffff',
  },
  chipSub: {
    fontSize: 11,
    color: '#64748b',
  },
  chipSubActive: {
    color: '#bfdbfe',
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 12,
    gap: 8,
  },
  textInput: {
    flex: 1,
    height: 46,
    fontSize: 14,
    color: '#0f172a',
  },
  textArea: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 12,
    fontSize: 14,
    color: '#0f172a',
    textAlignVertical: 'top',
  },
  btnRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 12,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#2563eb',
  },
  submitBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#ffffff',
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
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  searchBar: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 14,
    height: 42,
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 8,
    fontSize: 13,
    color: '#0f172a',
  },
  empRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  empName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  empSub: {
    fontSize: 11,
    color: '#64748b',
  },
});

export default HandlerAssignmentScreen;
