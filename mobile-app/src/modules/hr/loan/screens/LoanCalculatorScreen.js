import AsyncStorage from '@react-native-async-storage/async-storage';
import { ArrowRight, CalendarClock, History } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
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
import LoanDonutChart from '../components/LoanDonutChart';
import LoanScheduleTable from '../components/LoanScheduleTable';
import LoanSliderInput from '../components/LoanSliderInput';
import LoanSummaryCard from '../components/LoanSummaryCard';
import {
  calculateLoan,
  checkLoanServiceEligibility,
  formatIndianNumber,
  formatShortDate,
  getLoanTenureBoundsByService,
  getMaxLoanAmountBySalary,
  LOAN_CONSTRAINTS,
} from '../utils/loanCalculator';

/**
 * UI-only Loan Calculator screen for the HR module.
 */
const LoanCalculatorScreen = ({ navigation }) => {
  const [amount, setAmount] = useState(LOAN_CONSTRAINTS.amount.defaultValue);
  // Interest rate is fixed at 14% p.a. and cannot be changed
  // const [rate, setRate] = useState(LOAN_CONSTRAINTS.rate.defaultValue);
  const rate = 14;
  const [tenure, setTenure] = useState(LOAN_CONSTRAINTS.tenure.defaultValue);
  const [isSliding, setIsSliding] = useState(false);
  const [checkingEligibility, setCheckingEligibility] = useState(true);
  const [eligibility, setEligibility] = useState(null);
  const [basicPay, setBasicPay] = useState(0);

  const salaryEligibility = useMemo(
    () => getMaxLoanAmountBySalary(basicPay),
    [basicPay]
  );
  const maxLoanAmount = salaryEligibility.maxLoanAmount;

  const tenureBounds = useMemo(
    () => getLoanTenureBoundsByService(eligibility?.joiningDate),
    [eligibility?.joiningDate]
  );

  useEffect(() => {
    setAmount((prev) => Math.min(Math.max(prev, LOAN_CONSTRAINTS.amount.min), maxLoanAmount));
  }, [maxLoanAmount]);

  useEffect(() => {
    setTenure((prev) => Math.min(Math.max(prev, tenureBounds.minTenure), tenureBounds.maxTenure));
  }, [tenureBounds.minTenure, tenureBounds.maxTenure]);

  useEffect(() => {
    let isMounted = true;

    const verifyServiceEligibility = async () => {
      let joiningDate = null;
      let userBasicPay = 0;
      let userName = '';
      try {
        const res = await api.get('/auth/me');
        const userData = res?.data?.data || {};
        joiningDate = userData.joiningDate || null;
        userBasicPay = Number(userData.basicPay) || 0;
        userName = userData.name || userData.fullName || '';
        if (res?.data?.data) {
          await AsyncStorage.setItem('user', JSON.stringify(userData)).catch(() => {});
        }
      } catch (err) {
        console.log('[LoanCalculator] /auth/me failed, falling back to cache:', err?.message);
        try {
          const cached = await AsyncStorage.getItem('user');
          if (cached) {
            const parsed = JSON.parse(cached);
            joiningDate = parsed?.joiningDate || null;
            userBasicPay = Number(parsed?.basicPay) || 0;
            userName = parsed?.name || parsed?.fullName || '';
          }
        } catch (_err) {}
      }

      const result = checkLoanServiceEligibility(joiningDate);
      const salaryLimit = getMaxLoanAmountBySalary(userBasicPay);
      console.log('[LoanCalculator] Eligibility check:', {
        userName,
        joiningDate,
        basicPay: userBasicPay,
        maxLoanAmount: salaryLimit.maxLoanAmount,
        today: new Date().toISOString(),
        eligible: result.eligible,
        reason: result.reason,
      });

      if (isMounted) {
        setBasicPay(userBasicPay);
        setEligibility(result);
        setCheckingEligibility(false);
      }
    };

    verifyServiceEligibility();
    return () => {
      isMounted = false;
    };
  }, []);

  const result = useMemo(
    () =>
      calculateLoan({
        principal: amount,
        annualRate: rate,
        tenureMonths: tenure,
      }),
    [amount, rate, tenure]
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <StatusBar barStyle="dark-content" backgroundColor="#ffffff" />

      <ExpenseHeader
        title="Loan Calculator"
        navigation={navigation}
        showBack
        rightElement={
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => navigation.navigate('MyLoans')}
            style={styles.historyHeaderBtn}
          >
            <History size={15} color={theme.colors.primary} />
            <Text style={styles.historyHeaderText}>My Loans</Text>
          </TouchableOpacity>
        }
      />

      {checkingEligibility ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={styles.loadingText}>Checking loan eligibility...</Text>
        </View>
      ) : !eligibility?.eligible ? (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.ineligibleContainer}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.ineligibleCard}>
            <View style={styles.ineligibleIconWrap}>
              <CalendarClock size={34} color={theme.colors.warning} />
            </View>
            <Text style={styles.ineligibleTitle}>Loan Not Available Yet</Text>
            <Text style={styles.ineligibleMessage}>{eligibility?.message}</Text>

            {eligibility?.joiningDate ? (
              <View style={styles.eligibilityMetaBox}>
                <View style={styles.eligibilityMetaRow}>
                  <Text style={styles.eligibilityMetaLabel}>Date of Joining</Text>
                  <Text style={styles.eligibilityMetaValue}>
                    {formatShortDate(eligibility.joiningDate)}
                  </Text>
                </View>
                <View style={styles.eligibilityMetaRow}>
                  <Text style={styles.eligibilityMetaLabel}>Eligible From</Text>
                  <Text style={styles.eligibilityMetaValue}>
                    {formatShortDate(eligibility.eligibilityDate)}
                  </Text>
                </View>
                <View style={[styles.eligibilityMetaRow, styles.eligibilityMetaRowLast]}>
                  <Text style={styles.eligibilityMetaLabel}>Remaining</Text>
                  <Text style={[styles.eligibilityMetaValue, styles.remainingText]}>
                    {eligibility.daysRemaining} {eligibility.daysRemaining === 1 ? 'day' : 'days'}
                  </Text>
                </View>
              </View>
            ) : null}

            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => navigation.goBack()}
              style={styles.backButton}
            >
              <Text style={styles.backButtonText}>Go Back</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      ) : (
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          scrollEnabled={!isSliding}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Inputs Card */}
          <View style={styles.inputCard}>
            <LoanSliderInput
              label="Loan Amount"
              prefix="Rs."
              value={amount}
              min={LOAN_CONSTRAINTS.amount.min}
              max={maxLoanAmount}
              step={LOAN_CONSTRAINTS.amount.step}
              minLabel="Rs. 10,000"
              maxLabel={`Rs. ${formatIndianNumber(maxLoanAmount)}`}
              formatDisplay={formatIndianNumber}
              onChangeValue={setAmount}
              onSlidingChange={setIsSliding}
            />

            {/* Fixed Interest Rate (non-editable, 14% p.a.)
            <LoanSliderInput
              label="Interest Rate (p.a.)"
              suffix="%"
              value={rate}
              min={LOAN_CONSTRAINTS.rate.min}
              max={LOAN_CONSTRAINTS.rate.max}
              step={LOAN_CONSTRAINTS.rate.step}
              minLabel="1%"
              maxLabel="30%"
              allowDecimal
              onChangeValue={setRate}
              onSlidingChange={setIsSliding}
            />
            */}
            <View style={styles.fixedRateRow}>
              <View style={styles.fixedRateLabelCol}>
                <Text style={styles.fixedRateLabel}>Interest Rate (p.a.)</Text>
                <Text style={styles.fixedRateHint}>Fixed policy rate</Text>
              </View>
              <View style={styles.fixedRateBadge}>
                <Text style={styles.fixedRateValue}>14% Fixed</Text>
              </View>
            </View>

            <View style={styles.lastInputWrapper}>
              <LoanSliderInput
                label="Loan Tenure"
                suffix="Mo"
                value={tenure}
                min={tenureBounds.minTenure}
                max={tenureBounds.maxTenure}
                step={LOAN_CONSTRAINTS.tenure.step}
                minLabel={`${tenureBounds.minTenure} Mo`}
                maxLabel={`${tenureBounds.maxTenure} Mo`}
                onChangeValue={setTenure}
                onSlidingChange={setIsSliding}
              />
            </View>
          </View>

          {/* Donut Chart */}
          <LoanDonutChart
            principal={result.principal}
            totalInterest={result.totalInterest}
            totalPayable={result.totalPayable}
            principalPercent={result.principalPercent}
            interestPercent={result.interestPercent}
          />

          {/* Summary Card */}
          <LoanSummaryCard
            monthlyEmi={result.monthlyEmi}
            totalInterest={result.totalInterest}
            totalPayable={result.totalPayable}
          />

          {/* Collapsible Repayment Schedule */}
          <LoanScheduleTable schedule={result.schedule} />

          {/* Proceed Button */}
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() =>
              navigation.navigate('LoanApplication', {
                requestedAmount: amount,
                tenureMonths: tenure,
                interestRate: rate,
                monthlyEmi: result.monthlyEmi,
                totalInterest: result.totalInterest,
                totalPayable: result.totalPayable,
                basicPay,
              })
            }
            style={styles.proceedButton}
          >
            <Text style={styles.proceedButtonText}>Proceed</Text>
            <ArrowRight size={18} color="#ffffff" />
          </TouchableOpacity>

          {/* Indicative Disclaimer */}
          <Text style={styles.disclaimer}>
            This is an indicative calculation. The final amount, interest rate and tenure are decided at the time of loan sanction.
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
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
    paddingBottom: 28,
    width: '100%',
  },
  inputCard: {
    backgroundColor: theme.colors.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 16,
    marginBottom: 14,
    ...theme.shadows.light,
  },
  lastInputWrapper: {
    marginBottom: -18,
  },
  fixedRateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 18,
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  fixedRateLabelCol: {
    flex: 1,
    minWidth: 0,
    paddingRight: 10,
  },
  fixedRateLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.text,
  },
  fixedRateHint: {
    fontSize: 11,
    color: theme.colors.textMuted,
    marginTop: 2,
  },
  fixedRateBadge: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  fixedRateValue: {
    fontSize: 14,
    fontWeight: '700',
    color: theme.colors.primary,
  },
  disclaimer: {
    fontSize: 12,
    lineHeight: 18,
    color: theme.colors.textMuted,
    textAlign: 'center',
    paddingHorizontal: 12,
    marginTop: 4,
    marginBottom: 8,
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
  ineligibleContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 20,
    width: '100%',
  },
  ineligibleCard: {
    backgroundColor: theme.colors.card,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 24,
    alignItems: 'center',
    ...theme.shadows.light,
  },
  ineligibleIconWrap: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  ineligibleTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: theme.colors.text,
    textAlign: 'center',
    marginBottom: 8,
  },
  ineligibleMessage: {
    fontSize: 14,
    lineHeight: 21,
    color: theme.colors.textMuted,
    textAlign: 'center',
    marginBottom: 18,
  },
  eligibilityMetaBox: {
    width: '100%',
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: 14,
    paddingVertical: 6,
    marginBottom: 20,
  },
  eligibilityMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  eligibilityMetaRowLast: {
    borderBottomWidth: 0,
  },
  eligibilityMetaLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.textMuted,
  },
  eligibilityMetaValue: {
    fontSize: 13,
    fontWeight: '700',
    color: theme.colors.text,
  },
  remainingText: {
    color: theme.colors.warning,
  },
  backButton: {
    width: '100%',
    backgroundColor: theme.colors.primary,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  backButtonText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
  proceedButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.primary,
    borderRadius: 14,
    paddingVertical: 15,
    gap: 8,
    marginTop: 4,
    marginBottom: 12,
    ...theme.shadows.light,
  },
  proceedButtonText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '700',
  },
  historyHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  historyHeaderText: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.colors.primary,
  },
});

export default LoanCalculatorScreen;
