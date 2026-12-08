import { useFocusEffect } from '@react-navigation/native';
import { ExternalLink, History } from 'lucide-react-native';
import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { theme } from '../../../../theme';
import ExpenseHeader from '../../expense/components/ExpenseHeader';
import loanApi from '../api/loanApi';
import LoanJourneyCard from '../components/LoanJourneyCard';
import LoanRepayModal from '../components/LoanRepayModal';
import LoanScheduleTable from '../components/LoanScheduleTable';
import { formatIndianNumber, formatShortDate, getExistingLoanSummary } from '../utils/loanCalculator';

const STATUS_BADGE = {
  VP_PENDING: { label: 'VP Pending', bg: '#eef2ff', text: '#4f46e5' },
  CEO_PENDING: { label: 'CEO Pending', bg: '#fef3c7', text: '#b45309' },
  ACCOUNTS_PENDING: { label: 'Accounts Pending', bg: '#e0f2fe', text: '#0369a1' },
  PAID: { label: 'Paid', bg: '#d1fae5', text: '#047857' },
  CLOSED: { label: 'Closed', bg: '#d1fae5', text: '#047857' },
  REJECTED: { label: 'Rejected', bg: '#fee2e2', text: '#b91c1c' },
};

const MyLoansScreen = ({ navigation }) => {
  const [loans, setLoans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [repayTarget, setRepayTarget] = useState(null);

  const loadLoans = useCallback(async (spinner = true) => {
    if (spinner) setLoading(true);
    const res = await loanApi.getMyLoans();
    if (res?.success && Array.isArray(res.data)) {
      setLoans(res.data);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadLoans(true);
    }, [loadLoans])
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <StatusBar barStyle="dark-content" backgroundColor="#ffffff" />

      <ExpenseHeader
        title="My Loans & History"
        navigation={navigation}
        showBack
      />

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={styles.loadingText}>Loading your loan applications...</Text>
        </View>
      ) : (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                loadLoans(false);
              }}
              colors={[theme.colors.primary]}
            />
          }
          showsVerticalScrollIndicator={false}
        >
          {loans.length === 0 ? (
            <View style={styles.emptyCard}>
              <View style={styles.emptyIcon}>
                <History size={28} color={theme.colors.primary} />
              </View>
              <Text style={styles.emptyTitle}>No Loan Applications Yet</Text>
              <Text style={styles.emptySub}>
                Submitted loan applications and their live approval journey will appear here.
              </Text>
            </View>
          ) : (
            loans.map((loan) => {
              const st = String(loan.status || '').toUpperCase();
              const badge = STATUS_BADGE[st] || STATUS_BADGE.VP_PENDING;
              const progress = getExistingLoanSummary(loan);
              return (
                <View key={loan._id} style={styles.card}>
                  <View style={styles.headerRow}>
                    <View>
                      <Text style={styles.appNo}>{loan.applicationNo}</Text>
                      <Text style={styles.dateText}>
                        Applied on {formatShortDate(loan.applicationDate || loan.createdAt)}
                      </Text>
                    </View>
                    <View style={[styles.badge, { backgroundColor: badge.bg }]}>
                      <Text style={[styles.badgeText, { color: badge.text }]}>{badge.label}</Text>
                    </View>
                  </View>

                  <View style={styles.metricsRow}>
                    <View style={styles.metricBox}>
                      <Text style={styles.metricLabel}>Loan Taken</Text>
                      <Text style={styles.metricValue}>Rs. {formatIndianNumber(progress?.principal || loan.requestedAmount)}</Text>
                    </View>
                    <View style={styles.metricBox}>
                      <Text style={styles.metricLabel}>EMI / Mo</Text>
                      <Text style={[styles.metricValue, { color: theme.colors.primary }]}>
                        Rs. {formatIndianNumber(progress?.monthlyEmi || loan.monthlyEmi)}
                      </Text>
                    </View>
                    <View style={[styles.metricBox, styles.metricBoxLast]}>
                      <Text style={styles.metricLabel}>Tenure</Text>
                      <Text style={styles.metricValue}>{loan.tenureMonths} Mo</Text>
                    </View>
                  </View>

                  <View style={[styles.metricsRow, { marginTop: 8 }]}>
                    <View style={styles.metricBox}>
                      <Text style={styles.metricLabel}>EMIs Paid</Text>
                      <Text style={[styles.metricValue, { color: '#047857' }]}>
                        {progress?.paidMonthsCount ?? 0} / {loan.tenureMonths}
                      </Text>
                    </View>
                    <View style={styles.metricBox}>
                      <Text style={styles.metricLabel}>Remaining</Text>
                      <Text style={[styles.metricValue, { color: '#b45309' }]}>
                        {progress?.remainingEmis ?? loan.tenureMonths} Mo
                      </Text>
                    </View>
                    <View style={[styles.metricBox, styles.metricBoxLast]}>
                      <Text style={styles.metricLabel}>Outstanding ({progress?.prevMonthLabel})</Text>
                      <Text style={styles.metricValue}>
                        Rs. {formatIndianNumber(progress?.currentOutstanding ?? loan.requestedAmount)}
                      </Text>
                    </View>
                  </View>

                  <LoanJourneyCard loan={loan} />

                  {st !== 'REJECTED' && progress?.schedule?.length ? (
                    <View style={{ marginTop: 12 }}>
                      <LoanScheduleTable
                        schedule={progress.schedule}
                        showStatus
                        title={`Repayment Schedule (${progress.paidMonthsCount}/${loan.tenureMonths} Paid)`}
                      />
                    </View>
                  ) : null}

                  {st === 'PAID' ? (
                    String(loan.fullRepaymentRequest?.status || '').toUpperCase() === 'PENDING_VERIFICATION' ||
                    (loan.partialRepayments || []).some((p) => String(p.status || '').toUpperCase() === 'PENDING_VERIFICATION') ? (
                      <View style={styles.pendingVerifyBanner}>
                        <Text style={styles.pendingVerifyText}>
                          Repayment Submitted • Awaiting Accounts Verification
                        </Text>
                      </View>
                    ) : (
                      <TouchableOpacity
                        style={styles.repayBtn}
                        onPress={() => setRepayTarget({ loan, outstanding: progress?.currentOutstanding ?? 0 })}
                      >
                        <Text style={styles.repayBtnText}>Repay</Text>
                      </TouchableOpacity>
                    )
                  ) : null}

                  {loan.accountsApproval?.paymentProofUrl ? (
                    <TouchableOpacity
                      style={styles.proofBtn}
                      onPress={() => Linking.openURL(loan.accountsApproval.paymentProofUrl).catch(() => {})}
                    >
                      <ExternalLink size={14} color={theme.colors.primary} />
                      <Text style={styles.proofBtnText}>View Payment Screenshot</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollView>
      )}
      <LoanRepayModal
        visible={Boolean(repayTarget)}
        loan={repayTarget?.loan}
        outstandingAmount={repayTarget?.outstanding || 0}
        onClose={() => setRepayTarget(null)}
        onSubmitted={() => loadLoans(false)}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f1f5f9' },
  flex: { flex: 1 },
  scrollContent: { padding: 16, paddingBottom: 32 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  loadingText: { marginTop: 10, fontSize: 13, fontWeight: '600', color: theme.colors.textMuted },
  emptyCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 28,
    alignItems: 'center',
    marginTop: 24,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#eff6ff',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  emptyTitle: { fontSize: 16, fontWeight: '800', color: theme.colors.text, marginBottom: 6 },
  emptySub: { fontSize: 13, color: theme.colors.textMuted, textAlign: 'center', lineHeight: 19 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 16,
    marginBottom: 14,
    ...theme.shadows.light,
  },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  appNo: { fontSize: 15, fontWeight: '800', color: theme.colors.text },
  dateText: { fontSize: 12, color: theme.colors.textMuted, marginTop: 2 },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  metricsRow: {
    flexDirection: 'row',
    marginTop: 12,
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  metricBox: {
    flex: 1,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
  },
  metricBoxLast: { borderRightWidth: 0 },
  metricLabel: { fontSize: 10, fontWeight: '700', color: theme.colors.textMuted, textTransform: 'uppercase' },
  metricValue: { fontSize: 13, fontWeight: '800', color: theme.colors.text, marginTop: 2 },
  proofBtn: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  proofBtnText: { fontSize: 12, fontWeight: '700', color: theme.colors.primary },
  repayBtn: {
    marginTop: 12,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#047857',
    alignItems: 'center',
  },
  repayBtnText: { fontSize: 13, fontWeight: '700', color: '#ffffff' },
  pendingVerifyBanner: {
    marginTop: 12,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#e0f2fe',
    borderWidth: 1,
    borderColor: '#7dd3fc',
    alignItems: 'center',
  },
  pendingVerifyText: { fontSize: 12, fontWeight: '700', color: '#0369a1' },
});

export default MyLoansScreen;
