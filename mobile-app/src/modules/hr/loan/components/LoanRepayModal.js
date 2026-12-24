import * as ImagePicker from 'expo-image-picker';
import { ArrowLeft, CheckCircle2, Image as ImageIcon, Trash2, UploadCloud, X } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { theme } from '../../../../theme';
import expenseApi from '../../expense/api/expenseApi';
import loanApi from '../api/loanApi';
import { formatIndianNumber, getFullRepaymentQuote } from '../utils/loanCalculator';

/**
 * Modal for Partial Pay or Full Pay on an active ongoing loan.
 * Full Pay enforces the 10th-of-month interest rule and proceeds to screenshot upload
 * for Accounts verification & loan closure.
 */
const LoanRepayModal = ({ visible, loan, outstandingAmount = 0, onClose, onSubmitted }) => {
  const [repayMode, setRepayMode] = useState('PARTIAL'); // 'PARTIAL' | 'FULL'
  const [step, setStep] = useState('CHOOSE'); // 'CHOOSE' | 'UPLOAD'
  const [partialAmount, setPartialAmount] = useState('');
  const [proof, setProof] = useState(null); // { url, name, type, size }
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const fullQuote = useMemo(() => getFullRepaymentQuote(loan), [loan]);
  const isVerificationPending =
    String(loan?.fullRepaymentRequest?.status || '').toUpperCase() === 'PENDING_VERIFICATION' ||
    (loan?.partialRepayments || []).some((p) => String(p.status || '').toUpperCase() === 'PENDING_VERIFICATION');

  useEffect(() => {
    if (visible) {
      setRepayMode('PARTIAL');
      setStep('CHOOSE');
      setPartialAmount('');
      setProof(null);
      setUploading(false);
      setSubmitting(false);
    }
  }, [visible]);

  const maxPayable = Math.max(0, Math.round(Number(outstandingAmount) || 0));

  const handleProceed = () => {
    if (isVerificationPending) {
      Alert.alert(
        'Verification Pending',
        'A repayment screenshot is already submitted and awaiting Accounts verification.'
      );
      return;
    }

    if (repayMode === 'FULL') {
      setStep('UPLOAD');
      return;
    }

    const amount = Math.round(Number(String(partialAmount).replace(/[^0-9]/g, '')));
    if (!Number.isFinite(amount) || amount <= 0) {
      Alert.alert('Invalid Amount', 'Please enter a valid partial repayment amount.');
      return;
    }
    if (maxPayable > 0 && amount >= maxPayable) {
      Alert.alert(
        'Use Full Pay',
        `Entered amount equals or exceeds the outstanding balance (Rs. ${formatIndianNumber(maxPayable)}). Please select Full Pay instead.`
      );
      return;
    }

    setStep('UPLOAD');
  };

  const handlePickScreenshot = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Permission Required', 'Please allow photo library access to upload the payment screenshot.');
        return;
      }
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.85,
        base64: true,
      });
      if (picked.canceled || !picked.assets?.length) return;
      const asset = picked.assets[0];
      setUploading(true);
      const res = await expenseApi.uploadFile({
        uri: asset.uri,
        name: asset.fileName || `loan_repay_${Date.now()}.jpg`,
        type: asset.mimeType || 'image/jpeg',
        base64: asset.base64,
      });
      if (!res?.success || !res?.data?.url) {
        Alert.alert('Upload Failed', res?.message || 'Unable to upload payment screenshot.');
        return;
      }
      setProof({
        url: res.data.url,
        name: res.data.name || asset.fileName || 'Payment Screenshot',
        type: res.data.type || asset.mimeType || 'image/jpeg',
        size: res.data.size || asset.fileSize || 0,
      });
    } catch (err) {
      Alert.alert('Upload Failed', err?.message || 'Unable to upload payment screenshot.');
    } finally {
      setUploading(false);
    }
  };

  const parsedPartialAmount = Math.round(Number(String(partialAmount).replace(/[^0-9]/g, '')) || 0);

  const handleSubmitRepay = async () => {
    if (!loan?._id || !proof?.url || submitting) return;
    setSubmitting(true);
    try {
      const res = repayMode === 'FULL'
        ? await loanApi.submitFullRepayment(loan._id, {
            proofUrl: proof.url,
            proof,
          })
        : await loanApi.submitPartialRepayment(loan._id, {
            amount: parsedPartialAmount,
            proofUrl: proof.url,
            proof,
          });
      if (!res?.success) {
        Alert.alert('Submission Failed', res?.message || 'Unable to submit repayment.');
        return;
      }
      Alert.alert(
        'Submitted to Accounts',
        res.message || 'Your payment screenshot has been sent to Accounts for verification.'
      );
      onSubmitted?.(res.data);
      onClose?.();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.card}>
          <View style={styles.headerRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              {step === 'UPLOAD' && (
                <TouchableOpacity onPress={() => setStep('CHOOSE')} style={styles.closeBtn}>
                  <ArrowLeft size={16} color="#334155" />
                </TouchableOpacity>
              )}
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>
                  {step === 'UPLOAD' ? 'Upload Payment Screenshot' : 'Repay Loan'}
                </Text>
                <Text style={styles.subtitle}>
                  {loan?.applicationNo} • Outstanding: Rs. {formatIndianNumber(maxPayable)}
                </Text>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <X size={18} color="#64748b" />
            </TouchableOpacity>
          </View>

          {step === 'CHOOSE' ? (
            <>
              <View style={styles.optionRow}>
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => setRepayMode('PARTIAL')}
                  style={[styles.optionBtn, repayMode === 'PARTIAL' && styles.optionBtnActive]}
                >
                  <Text style={[styles.optionText, repayMode === 'PARTIAL' && styles.optionTextActive]}>
                    Partial Pay
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => setRepayMode('FULL')}
                  style={[styles.optionBtn, repayMode === 'FULL' && styles.optionBtnActive]}
                >
                  <Text style={[styles.optionText, repayMode === 'FULL' && styles.optionTextActive]}>
                    Full Pay
                  </Text>
                </TouchableOpacity>
              </View>

              {repayMode === 'PARTIAL' ? (
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Enter Partial Amount (Rs.)</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="numeric"
                    placeholder={`Less than Rs. ${formatIndianNumber(maxPayable)}`}
                    placeholderTextColor="#94a3b8"
                    value={partialAmount}
                    onChangeText={(t) => setPartialAmount(t.replace(/[^0-9]/g, ''))}
                  />
                </View>
              ) : (
                <View style={styles.fullPayBox}>
                  <View style={styles.breakdownRow}>
                    <Text style={styles.breakdownLabel}>Outstanding Principal</Text>
                    <Text style={styles.breakdownVal}>
                      Rs. {formatIndianNumber(fullQuote?.outstandingAmount ?? maxPayable)}
                    </Text>
                  </View>
                  <View style={styles.breakdownRow}>
                    <Text style={styles.breakdownLabel}>Current Month Interest</Text>
                    <Text style={styles.breakdownVal}>
                      Rs. {formatIndianNumber(fullQuote?.interestApplied ?? 0)}
                    </Text>
                  </View>
                  {(fullQuote?.foreclosureCharge ?? 0) > 0 && (
                    <View style={styles.breakdownRow}>
                      <Text style={styles.breakdownLabel}>
                        Foreclosure Charge (&lt; {fullQuote.lockInMonths} mo lock-in)
                      </Text>
                      <Text style={styles.breakdownVal}>
                        Rs. {formatIndianNumber(fullQuote.foreclosureCharge)}
                      </Text>
                    </View>
                  )}
                  {(fullQuote?.pendingCarryCharges ?? 0) > 0 && (
                    <View style={styles.breakdownRow}>
                      <Text style={styles.breakdownLabel}>Pending Insufficient Salary Charges</Text>
                      <Text style={styles.breakdownVal}>
                        Rs. {formatIndianNumber(fullQuote.pendingCarryCharges)}
                      </Text>
                    </View>
                  )}
                  {(fullQuote?.extendedNoticeCharge ?? 0) > 0 && (
                    <View style={styles.breakdownRow}>
                      <Text style={styles.breakdownLabel}>Extended Notice Period Charge</Text>
                      <Text style={styles.breakdownVal}>
                        Rs. {formatIndianNumber(fullQuote.extendedNoticeCharge)}
                      </Text>
                    </View>
                  )}
                  <View style={styles.breakdownDivider} />
                  <View style={styles.breakdownRow}>
                    <Text style={styles.totalLabel}>Total Full Pay</Text>
                    <Text style={styles.totalVal}>
                      Rs. {formatIndianNumber(fullQuote?.totalAmount ?? maxPayable)}
                    </Text>
                  </View>
                  <Text style={styles.interestNote}>{fullQuote?.interestNote}</Text>
                  {fullQuote?.foreclosureNote ? (
                    <Text style={styles.interestNote}>{fullQuote.foreclosureNote}</Text>
                  ) : null}
                </View>
              )}

              <View style={styles.actionRow}>
                <TouchableOpacity style={styles.cancelBtn} onPress={onClose}>
                  <Text style={styles.cancelText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.confirmBtn} onPress={handleProceed}>
                  <Text style={styles.confirmText}>Proceed</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <>
              <View style={styles.summaryBanner}>
                <Text style={styles.summaryBannerLabel}>
                  {repayMode === 'FULL' ? 'Full Repayment Amount' : 'Partial Repayment Amount'}
                </Text>
                <Text style={styles.summaryBannerVal}>
                  Rs. {formatIndianNumber(repayMode === 'FULL' ? (fullQuote?.totalAmount ?? maxPayable) : parsedPartialAmount)}
                </Text>
              </View>

              {proof?.url ? (
                <View style={styles.proofPreviewBox}>
                  <Image source={{ uri: proof.url }} style={styles.proofThumb} />
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <CheckCircle2 size={14} color="#047857" />
                      <Text style={styles.proofOkText}>Screenshot Uploaded</Text>
                    </View>
                    <Text style={styles.proofName} numberOfLines={1}>{proof.name}</Text>
                  </View>
                  <TouchableOpacity onPress={() => setProof(null)} style={styles.removeBtn}>
                    <Trash2 size={16} color="#dc2626" />
                  </TouchableOpacity>
                </View>
              ) : (
                <TouchableOpacity
                  activeOpacity={0.8}
                  disabled={uploading}
                  onPress={handlePickScreenshot}
                  style={styles.uploadBox}
                >
                  {uploading ? (
                    <>
                      <ActivityIndicator size="small" color={theme.colors.primary} />
                      <Text style={styles.uploadText}>Uploading screenshot...</Text>
                    </>
                  ) : (
                    <>
                      <UploadCloud size={24} color={theme.colors.primary} />
                      <Text style={styles.uploadText}>Tap to Upload Payment Screenshot</Text>
                      <Text style={styles.uploadSub}>Required to submit for Accounts verification</Text>
                    </>
                  )}
                </TouchableOpacity>
              )}

              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={styles.cancelBtn}
                  disabled={submitting}
                  onPress={() => setStep('CHOOSE')}
                >
                  <Text style={styles.cancelText}>Back</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.confirmBtn,
                    (!proof?.url || uploading || submitting) && styles.confirmBtnDisabled,
                  ]}
                  disabled={!proof?.url || uploading || submitting}
                  onPress={handleSubmitRepay}
                >
                  {submitting ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Text style={styles.confirmText}>Submit to Accounts</Text>
                  )}
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 18,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 14,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0f172a',
  },
  subtitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
    marginTop: 2,
  },
  closeBtn: {
    padding: 6,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
  },
  optionRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 14,
  },
  optionBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
    alignItems: 'center',
  },
  optionBtnActive: {
    borderColor: theme.colors.primary,
    backgroundColor: '#eff6ff',
  },
  optionText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  optionTextActive: {
    color: theme.colors.primary,
  },
  inputGroup: {
    marginBottom: 16,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
    backgroundColor: '#f8fafc',
  },
  fullPayBox: {
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
    gap: 6,
  },
  breakdownRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  breakdownLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#047857',
  },
  breakdownVal: {
    fontSize: 13,
    fontWeight: '700',
    color: '#065f46',
  },
  breakdownDivider: {
    height: 1,
    backgroundColor: '#a7f3d0',
    marginVertical: 2,
  },
  totalLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: '#065f46',
  },
  totalVal: {
    fontSize: 17,
    fontWeight: '800',
    color: '#065f46',
  },
  interestNote: {
    fontSize: 11,
    fontWeight: '600',
    color: '#047857',
    marginTop: 2,
  },
  summaryBanner: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 12,
    padding: 12,
    alignItems: 'center',
    marginBottom: 14,
  },
  summaryBannerLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: theme.colors.primary,
    textTransform: 'uppercase',
  },
  summaryBannerVal: {
    fontSize: 19,
    fontWeight: '800',
    color: '#1e3a8a',
    marginTop: 2,
  },
  uploadBox: {
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: '#93c5fd',
    backgroundColor: '#f8fafc',
    borderRadius: 14,
    paddingVertical: 22,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
    gap: 6,
  },
  uploadText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1e293b',
  },
  uploadSub: {
    fontSize: 11,
    color: '#64748b',
  },
  proofPreviewBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    borderRadius: 12,
    padding: 10,
    marginBottom: 16,
  },
  proofThumb: {
    width: 48,
    height: 48,
    borderRadius: 8,
    backgroundColor: '#e2e8f0',
  },
  proofOkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#047857',
  },
  proofName: {
    fontSize: 11,
    color: '#475569',
    marginTop: 2,
  },
  removeBtn: {
    padding: 6,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f8fafc',
    alignItems: 'center',
  },
  cancelText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  confirmBtn: {
    flex: 1.4,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: theme.colors.primary,
    alignItems: 'center',
  },
  confirmBtnDisabled: {
    backgroundColor: '#94a3b8',
    opacity: 0.75,
  },
  confirmText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#ffffff',
  },
});

export default LoanRepayModal;
