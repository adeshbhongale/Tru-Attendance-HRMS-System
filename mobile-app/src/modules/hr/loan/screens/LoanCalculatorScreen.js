import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from '@react-navigation/native';
import { AlertCircle, ArrowRight, CalendarClock, ChevronDown, ChevronUp, History } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import loanApi from '../api/loanApi';
import LoanDonutChart from '../components/LoanDonutChart';
import LoanRepayModal from '../components/LoanRepayModal';
import LoanScheduleTable from '../components/LoanScheduleTable';
import LoanSliderInput from '../components/LoanSliderInput';
import LoanSummaryCard from '../components/LoanSummaryCard';
import {
  calculateLoan,
  checkLoanServiceEligibility,
  formatIndianNumber,
  formatShortDate,
  getExistingLoanSummary,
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
  const [activeLoan, setActiveLoan] = useState(null);
  const [repayModalVisible, setRepayModalVisible] = useState(false);
  const [calculatorExpanded, setCalculatorExpanded] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      loanApi.getMyLoans().then((res) => {
        if (!active) return;
        if (res?.success) {
          setActiveLoan(res.activeLoan || null);
        }
      });
      return () => {
        active = false;
      };
    }, [])
  );

  const salaryEligibility = useMemo(
    () => getMaxLoanAmountBySalary(basicPay),
    [basicPay]
  );
  const maxLoanAmount = salaryEligibility.maxLoanAmount;

  const tenureBounds = useMemo(
    () => getLoanTenureBoundsByService(eligibility?.joiningDate),
    [eligibility?.joiningDate]
  );

  const existingLoanSummary = useMemo(
    () => getExistingLoanSummary(activeLoan),
    [activeLoan]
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
          {activeLoan && existingLoanSummary ? (
            <View style={styles.existingLoanCard}>
              <View style={styles.existingLoanHeader}>
                <Text style={styles.existingLoanTitle}>
                  Existing Loan ({activeLoan.applicationNo})
                </Text>
                <View style={styles.existingLoanBadge}>
                  <Text style={styles.existingLoanBadgeText}>
                    {String(activeLoan.status || '').replace('_', ' ')}
                  </Text>
                </View>
              </View>
              <View style={styles.existingLoanMetrics}>
                <View style={styles.existingLoanCol}>
                  <Text style={styles.existingLoanLabel}>
                    Outstanding ({existingLoanSummary.prevMonthLabel})
                  </Text>
                  <Text style={styles.existingLoanValue}>
                    Rs. {formatIndianNumber(existingLoanSummary.currentOutstanding)}
                  </Text>
                </View>
                <View style={styles.existingLoanCol}>
                  <Text style={styles.existingLoanLabel}>EMI Remaining</Text>
                  <Text style={styles.existingLoanValue}>
                    {existingLoanSummary.remainingEmis} Remaining
                  </Text>
                  <Text style={styles.existingLoanSubValue}>
                    {existingLoanSummary.paidMonthsCount}/{existingLoanSummary.tenureMonths} Paid • Rs. {formatIndianNumber(existingLoanSummary.monthlyEmi)}/mo
                  </Text>
                </View>
                <View style={[styles.existingLoanCol, styles.existingLoanColLast]}>
                  <Text style={styles.existingLoanLabel}>Interest Rate</Text>
                  <Text style={styles.existingLoanValue}>
                    {existingLoanSummary.annualRate}% p.a.
                  </Text>
                </View>
              </View>
              {String(activeLoan.status || '').toUpperCase() === 'PAID' ? (
                String(activeLoan.fullRepaymentRequest?.status || '').toUpperCase() === 'PENDING_VERIFICATION' ||
                (activeLoan.partialRepayments || []).some((p) => String(p.status || '').toUpperCase() === 'PENDING_VERIFICATION') ? (
                  <View style={styles.pendingVerifyBanner}>
                    <Text style={styles.pendingVerifyText}>
                      Repayment Submitted • Awaiting Accounts Verification
                    </Text>
                  </View>
                ) : (
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => setRepayModalVisible(true)}
                    style={styles.repayButton}
                  >
                    <Text style={styles.repayButtonText}>Repay</Text>
                  </TouchableOpacity>
                )
              ) : null}
            </View>
          ) : null}

          {activeLoan ? (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => setCalculatorExpanded((prev) => !prev)}
              style={styles.calcToggleCard}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.calcToggleTitle}>Loan Calculator &amp; Preview</Text>
                <Text style={styles.calcToggleSub}>
                  {calculatorExpanded ? 'Tap to hide calculator' : 'Tap to view EMI calculator & chart'}
                </Text>
              </View>
              {calculatorExpanded ? (
                <ChevronUp size={20} color={theme.colors.primary} />
              ) : (
                <ChevronDown size={20} color={theme.colors.primary} />
              )}
            </TouchableOpacity>
          ) : null}

          {(!activeLoan || calculatorExpanded) ? (
            <>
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

          {activeLoan ? (
            <View style={styles.blockedNotice}>
              <AlertCircle size={16} color="#b91c1c" />
              <Text style={styles.blockedNoticeText}>
                You cannot apply for another loan until your existing loan ({activeLoan.applicationNo}) is cleared or completed.
              </Text>
            </View>
          ) : null}

          {/* Proceed Button */}
          <TouchableOpacity
            activeOpacity={0.85}
            disabled={Boolean(activeLoan)}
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
            style={[styles.proceedButton, activeLoan && styles.proceedButtonDisabled]}
          >
            <Text style={styles.proceedButtonText}>Proceed</Text>
            <ArrowRight size={18} color="#ffffff" />
          </TouchableOpacity>

              {/* Indicative Disclaimer */}
              <Text style={styles.disclaimer}>
                This is an indicative calculation. The final amount, interest rate and tenure are decided at the time of loan sanction.
              </Text>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
      )}
      <LoanRepayModal
        visible={repayModalVisible}
        loan={activeLoan}
        outstandingAmount={existingLoanSummary?.currentOutstanding || 0}
        onClose={() => setRepayModalVisible(false)}
        onSubmitted={(updatedLoan) => {
          if (updatedLoan) setActiveLoan(updatedLoan);
        }}
      />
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
  existingLoanCard: {
    backgroundColor: '#fffbeb',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#fde68a',
    padding: 14,
    marginBottom: 14,
  },
  existingLoanHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 8,
  },
  existingLoanTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#92400e',
  },
  existingLoanBadge: {
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#fcd34d',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  existingLoanBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#92400e',
  },
  existingLoanMetrics: {
    flexDirection: 'row',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#fde68a',
  },
  existingLoanCol: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRightWidth: 1,
    borderRightColor: '#fde68a',
  },
  existingLoanColLast: {
    borderRightWidth: 0,
  },
  existingLoanLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#78716c',
    textTransform: 'uppercase',
  },
  existingLoanValue: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1e293b',
    marginTop: 2,
  },
  existingLoanSubValue: {
    fontSize: 10,
    fontWeight: '600',
    color: '#64748b',
    marginTop: 1,
  },
  blockedNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 12,
    padding: 12,
    marginTop: 4,
    marginBottom: 10,
  },
  blockedNoticeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#b91c1c',
    lineHeight: 17,
  },
  proceedButtonDisabled: {
    backgroundColor: '#94a3b8',
    opacity: 0.75,
  },
  repayButton: {
    marginTop: 10,
    backgroundColor: '#047857',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  repayButtonText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  pendingVerifyBanner: {
    marginTop: 10,
    backgroundColor: '#e0f2fe',
    borderWidth: 1,
    borderColor: '#7dd3fc',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  pendingVerifyText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0369a1',
  },
  calcToggleCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  calcToggleTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
  },
  calcToggleSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
});

export default LoanCalculatorScreen;
