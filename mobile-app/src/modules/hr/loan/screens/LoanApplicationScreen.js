import AsyncStorage from '@react-native-async-storage/async-storage';
import { ArrowRight } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import api from '../../../../api/axios';
import { theme } from '../../../../theme';
import ExpenseHeader from '../../expense/components/ExpenseHeader';
import loanApi from '../api/loanApi';
import {
  formatIndianNumber,
  formatSlashDate,
  generateLoanApplicationNumber,
} from '../utils/loanCalculator';

const DEFAULT_COMPANY_NAME = 'TRUCODE CODING SYSTEMS LIMITED';

const FormField = ({ label, value, isLast = false }) => (
  <View style={[styles.fieldRow, isLast && styles.fieldRowLast]}>
    <Text style={styles.fieldLabel}>{label}</Text>
    <View style={styles.fieldValueBox}>
      <Text style={styles.fieldValue}>{value || '-'}</Text>
    </View>
  </View>
);

/**
 * Page 1 of the Employee Loan Application Form.
 * All employee and loan request fields are auto-filled from database + calculator params.
 */
const LoanApplicationScreen = ({ navigation, route }) => {
  const {
    requestedAmount = 0,
    tenureMonths = 0,
    interestRate = 14,
    monthlyEmi = 0,
    totalInterest = 0,
    totalPayable = 0,
    basicPay: routeBasicPay = 0,
  } = route?.params || {};

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [userData, setUserData] = useState(null);
  const [applicationNo] = useState(() => generateLoanApplicationNumber());
  const applicationDate = useMemo(() => formatSlashDate(new Date()), []);

  useEffect(() => {
    let isMounted = true;

    const loadEmployeeProfile = async () => {
      let profile = null;
      try {
        const res = await api.get('/auth/me');
        if (res?.data?.data) {
          profile = res.data.data;
          await AsyncStorage.setItem('user', JSON.stringify(profile)).catch(() => {});
        }
      } catch (err) {
        console.log('[LoanApplication] /auth/me failed, falling back to cache:', err?.message);
        try {
          const cached = await AsyncStorage.getItem('user');
          if (cached) {
            profile = JSON.parse(cached);
          }
        } catch (_err) {}
      }

      if (isMounted) {
        setUserData(profile || {});
        setLoading(false);
      }
    };

    loadEmployeeProfile();
    return () => {
      isMounted = false;
    };
  }, []);

  const employeeName = userData?.name || userData?.fullName || '-';
  const employeeCode = userData?.employeeIdCode || userData?.employeeId || '-';
  const designation = userData?.designation || '-';
  const department = userData?.department || '-';
  const joiningDate = formatSlashDate(userData?.joiningDate) || '-';
  const resolvedBasicPay = Number(userData?.basicPay) || Number(routeBasicPay) || 0;
  const monthlyGrossSalary = `Rs. ${formatIndianNumber(resolvedBasicPay)}`;
  const requestedLoanAmount = `Rs. ${formatIndianNumber(requestedAmount)}`;
  const companyName = (userData?.companyName || DEFAULT_COMPANY_NAME).toUpperCase();

  const handleSubmit = async () => {
    if (submitting) return;
    const payload = {
      applicationNo,
      applicationDate: new Date().toISOString(),
      employeeName,
      employeeCode,
      designation,
      department,
      joiningDate: userData?.joiningDate || null,
      monthlyGrossSalary: resolvedBasicPay,
      requestedAmount: Number(requestedAmount) || 0,
      tenureMonths: Number(tenureMonths) || 0,
      interestRate: Number(interestRate) || 14,
      monthlyEmi: Number(monthlyEmi) || 0,
      totalInterest: Number(totalInterest) || 0,
      totalPayable: Number(totalPayable) || 0,
    };

    setSubmitting(true);
    try {
      const res = await loanApi.submitLoanApplication(payload);
      if (!res?.success) {
        Alert.alert('Submission Failed', res?.message || 'Unable to submit loan application.');
        return;
      }
      Alert.alert(
        'Loan Application Submitted',
        res.message || `Application No. ${applicationNo} has been sent to your Department VP for approval.`,
        [
          {
            text: 'OK',
            onPress: () => navigation.popToTop(),
          },
        ]
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <StatusBar barStyle="dark-content" backgroundColor="#ffffff" />

      <ExpenseHeader
        title="Loan Application"
        navigation={navigation}
        showBack
      />

      {loading ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={styles.loadingText}>Loading application form...</Text>
        </View>
      ) : (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {/* Form Header Card */}
          <View style={styles.card}>
            <Text style={styles.companyTitle}>{companyName}</Text>
            <View style={styles.companyDivider} />
            <Text style={styles.formHeading}>EMPLOYEE LOAN APPLICATION FORM</Text>

            <View style={styles.metaBox}>
              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Application No.:</Text>
                <Text style={styles.metaValue}>{applicationNo}</Text>
              </View>
              <View style={[styles.metaRow, styles.metaRowLast]}>
                <Text style={styles.metaLabel}>Date of Application:</Text>
                <Text style={styles.metaValue}>{applicationDate}</Text>
              </View>
            </View>
          </View>

          {/* Employee Details */}
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>EMPLOYEE DETAILS</Text>
            <FormField label="1. Employee Name" value={employeeName} />
            <FormField label="2. Employee Code" value={employeeCode} />
            <FormField label="3. Designation" value={designation} />
            <FormField label="4. Department" value={department} />
            <FormField label="5. Date of Joining" value={joiningDate} />
            <FormField
              label="6. Monthly Gross Salary (Rs.)"
              value={monthlyGrossSalary}
              isLast
            />
          </View>

          {/* Loan Request Details */}
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>LOAN REQUEST DETAILS</Text>
            <FormField
              label="7. Requested Loan Amount (Rs.)"
              value={requestedLoanAmount}
              isLast
            />
          </View>

          {/* Employee Declaration */}
          <View style={styles.card}>
            <Text style={styles.declarationHeading}>EMPLOYEE DECLARATION</Text>
            <Text style={styles.declarationParagraph}>
              I hereby certify that the information provided above is true and correct to the best of my knowledge. I understand that submission of this application does not guarantee sanction of the loan and that any loan sanctioned shall be governed by the Employee Loan Policy of {companyName}.
            </Text>
            <Text style={styles.declarationParagraph}>
              I further agree that, if sanctioned, the loan amount together with applicable interest, charges and penalties shall be recoverable from my salary and any other dues payable by the Company to me, in accordance with the Employee Loan Policy.
            </Text>

            <View style={styles.signOffBox}>
              <View style={styles.signOffRow}>
                <Text style={styles.signOffLabel}>Name:</Text>
                <Text style={styles.signOffValue}>{employeeName}</Text>
              </View>
              <View style={[styles.signOffRow, styles.signOffRowLast]}>
                <Text style={styles.signOffLabel}>Date:</Text>
                <Text style={styles.signOffValue}>{applicationDate}</Text>
              </View>
            </View>
          </View>

          {/* Submit Button */}
          <TouchableOpacity
            activeOpacity={0.85}
            disabled={submitting}
            onPress={handleSubmit}
            style={[styles.submitButton, submitting && { opacity: 0.65 }]}
          >
            {submitting ? (
              <ActivityIndicator size="small" color="#ffffff" />
            ) : (
              <>
                <Text style={styles.submitButtonText}>Submit</Text>
                <ArrowRight size={18} color="#ffffff" />
              </>
            )}
          </TouchableOpacity>
        </ScrollView>
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    width: '100%',
    backgroundColor: '#f1f5f9',
  },
  flex: {
    flex: 1,
    width: '100%',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
    width: '100%',
  },
  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.textMuted,
  },
  card: {
    backgroundColor: theme.colors.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 16,
    marginBottom: 14,
    ...theme.shadows.light,
  },
  companyTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: theme.colors.text,
    textAlign: 'center',
    letterSpacing: 0.4,
  },
  companyDivider: {
    height: 2,
    backgroundColor: theme.colors.text,
    marginVertical: 10,
  },
  formHeading: {
    fontSize: 14,
    fontWeight: '800',
    color: theme.colors.text,
    textAlign: 'center',
    letterSpacing: 0.3,
    marginBottom: 14,
  },
  metaBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  metaRowLast: {
    borderBottomWidth: 0,
  },
  metaLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.textMuted,
  },
  metaValue: {
    fontSize: 13,
    fontWeight: '700',
    color: theme.colors.text,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: theme.colors.primary,
    letterSpacing: 0.4,
    marginBottom: 12,
  },
  fieldRow: {
    marginBottom: 12,
  },
  fieldRowLast: {
    marginBottom: 0,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.text,
    marginBottom: 6,
  },
  fieldValueBox: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  fieldValue: {
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.text,
  },
  declarationHeading: {
    fontSize: 13,
    fontWeight: '800',
    color: theme.colors.text,
    textAlign: 'center',
    letterSpacing: 0.4,
    marginBottom: 10,
  },
  declarationParagraph: {
    fontSize: 13,
    lineHeight: 20,
    color: theme.colors.textMuted,
    marginBottom: 10,
  },
  signOffBox: {
    marginTop: 6,
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  signOffRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  signOffRowLast: {
    borderBottomWidth: 0,
  },
  signOffLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: theme.colors.text,
  },
  signOffValue: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.text,
  },
  submitButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.primary,
    borderRadius: 14,
    paddingVertical: 15,
    gap: 8,
    marginTop: 4,
    ...theme.shadows.light,
  },
  submitButtonText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '700',
  },
});

export default LoanApplicationScreen;
