import { ChevronDown, ChevronUp } from 'lucide-react-native';
import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { formatIndianNumber } from '../utils/loanCalculator';

function fmtDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timePart = d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).toLowerCase();
  return `${datePart}, ${timePart}`;
}

function actorLabel(userObj, fallbackName = '', fallbackCode = '') {
  const name = userObj?.name || userObj?.fullName || fallbackName || '';
  const code = userObj?.employeeIdCode || fallbackCode || '';
  if (!name) return '';
  return code ? `${name} (${code})` : name;
}

const BADGE_MAP = {
  Submitted: { bg: '#ecfdf5', text: '#047857', border: '#a7f3d0' },
  Approved: { bg: '#ecfdf5', text: '#047857', border: '#a7f3d0' },
  Paid: { bg: '#ecfdf5', text: '#047857', border: '#a7f3d0' },
  Closed: { bg: '#ecfdf5', text: '#047857', border: '#a7f3d0' },
  'In Review': { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
  Pending: { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
  Rejected: { bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' },
  Cancelled: { bg: '#f1f5f9', text: '#64748b', border: '#cbd5e1' },
};

const CIRCLE_BG = {
  done: '#059669',
  rejected: '#dc2626',
  active: '#f59e0b',
  pending: '#fbbf24',
  cancelled: '#cbd5e1',
};

export function buildLoanJourneySteps(loan) {
  if (!loan) return [];
  const status = String(loan.status || '').toUpperCase();
  const vp = loan.vpApproval || {};
  const ceo = loan.ceoApproval || {};
  const acc = loan.accountsApproval || {};

  const empName = actorLabel(loan.user, loan.employeeName, loan.employeeCode) || 'Employee';
  const submittedAt = fmtDateTime(loan.applicationDate || loan.createdAt);
  const reqAmt = formatIndianNumber(loan.requestedAmount || 0);

  const step1 = {
    step: 1,
    title: 'Loan Submitted',
    badge: 'Submitted',
    state: 'done',
    description: `Submitted by ${empName}${submittedAt ? ` on ${submittedAt}` : ''} for ₹${reqAmt} (${loan.tenureMonths || 0} months).`,
  };

  const vpStatus = String(vp.status || '').toUpperCase();
  const vpActor = actorLabel(vp.decidedBy || vp.approver) || 'Department VP';
  const vpTime = fmtDateTime(vp.decidedAt);
  const step2 = vpStatus === 'APPROVED'
    ? {
        step: 2,
        title: '1st Approval: Department VP',
        badge: 'Approved',
        state: 'done',
        description: `Approved by ${vpActor}${vpTime ? ` on ${vpTime}` : ''}.${vp.remark ? ` Remark: "${vp.remark}"` : ''}`,
      }
    : vpStatus === 'REJECTED'
      ? {
          step: 2,
          title: '1st Approval: Department VP',
          badge: 'Rejected',
          state: 'rejected',
          description: `Rejected by ${vpActor}${vpTime ? ` on ${vpTime}` : ''}.${vp.remark ? ` Reason: "${vp.remark}"` : ''}`,
        }
      : {
          step: 2,
          title: '1st Approval: Department VP',
          badge: 'In Review',
          state: 'active',
          description: `Forwarded to ${vpActor} for Department VP approval.`,
        };

  const ceoStatus = String(ceo.status || '').toUpperCase();
  const ceoActor = actorLabel(ceo.decidedBy || ceo.approver) || 'CEO';
  const ceoTime = fmtDateTime(ceo.decidedAt);
  const step3 = vpStatus === 'REJECTED'
    ? {
        step: 3,
        title: '2nd Approval: CEO',
        badge: 'Cancelled',
        state: 'cancelled',
        description: 'Skipped because application was rejected at Department VP stage.',
      }
    : ceoStatus === 'APPROVED'
      ? {
          step: 3,
          title: '2nd Approval: CEO',
          badge: 'Approved',
          state: 'done',
          description: `Approved by ${ceoActor}${ceoTime ? ` on ${ceoTime}` : ''}.${ceo.remark ? ` Remark: "${ceo.remark}"` : ''}`,
        }
      : ceoStatus === 'REJECTED'
        ? {
            step: 3,
            title: '2nd Approval: CEO',
            badge: 'Rejected',
            state: 'rejected',
            description: `Rejected by ${ceoActor}${ceoTime ? ` on ${ceoTime}` : ''}.${ceo.remark ? ` Reason: "${ceo.remark}"` : ''}`,
          }
        : status === 'CEO_PENDING'
          ? {
              step: 3,
              title: '2nd Approval: CEO',
              badge: 'In Review',
              state: 'active',
              description: `Forwarded to ${ceoActor} for CEO approval.`,
            }
          : {
              step: 3,
              title: '2nd Approval: CEO',
              badge: 'Pending',
              state: 'pending',
              description: 'Will be forwarded to CEO after Department VP approval.',
            };

  const accStatus = String(acc.status || '').toUpperCase();
  const accActor = actorLabel(acc.paidBy) || 'Accounts';
  const accTime = fmtDateTime(acc.paidAt);
  const step4 = (vpStatus === 'REJECTED' || ceoStatus === 'REJECTED')
    ? {
        step: 4,
        title: 'Payment & Settlement (Accounts)',
        badge: 'Cancelled',
        state: 'cancelled',
        description: 'Payment cancelled due to earlier rejection.',
      }
    : (accStatus === 'PAID' || status === 'PAID' || status === 'CLOSED')
      ? {
          step: 4,
          title: 'Payment & Settlement (Accounts)',
          badge: 'Paid',
          state: 'done',
          description: `Paid by ${accActor}${accTime ? ` on ${accTime}` : ''}.${acc.paymentReference ? ` Ref/UTR: ${acc.paymentReference}.` : ''}${acc.remark ? ` Remark: "${acc.remark}"` : ''}`,
        }
      : accStatus === 'REJECTED'
        ? {
            step: 4,
            title: 'Payment & Settlement (Accounts)',
            badge: 'Rejected',
            state: 'rejected',
            description: `Rejected by ${accActor}${accTime ? ` on ${accTime}` : ''}.${acc.remark ? ` Reason: "${acc.remark}"` : ''}`,
          }
        : status === 'ACCOUNTS_PENDING'
          ? {
              step: 4,
              title: 'Payment & Settlement (Accounts)',
              badge: 'In Review',
              state: 'active',
              description: 'Awaiting Accounts payment & screenshot confirmation.',
            }
          : {
              step: 4,
              title: 'Payment & Settlement (Accounts)',
              badge: 'Pending',
              state: 'pending',
              description: 'Payment will be processed after CEO approval.',
            };

  const closedTime = fmtDateTime(loan.closedAt);
  const step5 = (vpStatus === 'REJECTED' || ceoStatus === 'REJECTED' || accStatus === 'REJECTED')
    ? {
        step: 5,
        title: 'Loan Closed',
        badge: 'Cancelled',
        state: 'cancelled',
        description: 'Loan was not disbursed.',
      }
    : status === 'CLOSED'
      ? {
          step: 5,
          title: 'Loan Closed',
          badge: 'Closed',
          state: 'done',
          description: loan.closedByFullRepayment
            ? `Closed via Full Repayment (₹${formatIndianNumber(loan.fullRepaymentRequest?.totalAmount || 0)}) verified by ${actorLabel(loan.fullRepaymentRequest?.verifiedBy) || 'Accounts'}${closedTime ? ` on ${closedTime}` : ''}.${loan.fullRepaymentRequest?.verifyRemark ? ` Remark: "${loan.fullRepaymentRequest.verifyRemark}"` : ''}`
            : `All ${loan.tenureMonths || 0} EMIs recovered and loan closed${closedTime ? ` on ${closedTime}` : ''}.`,
        }
      : {
          step: 5,
          title: 'Loan Closed',
          badge: 'Pending',
          state: 'pending',
          description: `Loan will close automatically once all ${loan.tenureMonths || 0} EMIs are verified in payroll.`,
        };

  return [step1, step2, step3, step4, step5];
}

const LoanJourneyCard = ({ loan, defaultExpanded = false }) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const steps = buildLoanJourneySteps(loan);
  if (!steps.length) return null;

  const doneCount = steps.filter((s) => s.state === 'done').length;

  return (
    <View style={styles.container}>
      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => setExpanded((p) => !p)}
        style={styles.headerRow}
      >
        <View style={styles.headerLeft}>
          <Text style={styles.heading}>Loan Journey</Text>
          <View style={styles.countPill}>
            <Text style={styles.countText}>{doneCount}/{steps.length} Steps</Text>
          </View>
        </View>
        {expanded ? (
          <ChevronUp size={18} color="#64748b" />
        ) : (
          <ChevronDown size={18} color="#64748b" />
        )}
      </TouchableOpacity>
      {expanded && (
        <View style={styles.stepsWrap}>
          {steps.map((s, idx) => {
            const isLast = idx === steps.length - 1;
            const badgeStyle = BADGE_MAP[s.badge] || BADGE_MAP.Pending;
            const circleBg = CIRCLE_BG[s.state] || CIRCLE_BG.pending;
            return (
              <View key={s.step} style={styles.stepRow}>
                <View style={styles.leftCol}>
                  <View style={[styles.circle, { backgroundColor: circleBg }]}>
                    <Text style={[styles.circleText, s.state === 'cancelled' && { color: '#475569' }]}>
                      {s.step}
                    </Text>
                  </View>
                  {!isLast && <View style={styles.connector} />}
                </View>
                <View style={[styles.rightCol, !isLast && styles.rightColSpaced]}>
                  <View style={styles.titleRow}>
                    <Text style={styles.stepTitle}>{s.title}</Text>
                    <View style={[styles.badge, { backgroundColor: badgeStyle.bg, borderColor: badgeStyle.border }]}>
                      <Text style={[styles.badgeText, { color: badgeStyle.text }]}>{s.badge}</Text>
                    </View>
                  </View>
                  <Text style={styles.stepDesc}>{s.description}</Text>
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginTop: 12,
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    overflow: 'hidden',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 11,
    backgroundColor: '#ffffff',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  heading: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0f172a',
  },
  countPill: {
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  countText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#047857',
  },
  stepsWrap: {
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  leftCol: {
    alignItems: 'center',
    width: 26,
    marginRight: 10,
  },
  circle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#ffffff',
  },
  connector: {
    width: 2,
    flex: 1,
    minHeight: 16,
    backgroundColor: '#e2e8f0',
    marginVertical: 3,
  },
  rightCol: {
    flex: 1,
  },
  rightColSpaced: {
    paddingBottom: 12,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    flexWrap: 'wrap',
  },
  stepTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
    flexShrink: 1,
  },
  badge: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  stepDesc: {
    fontSize: 11,
    lineHeight: 16,
    color: '#64748b',
    marginTop: 3,
  },
});

export default LoanJourneyCard;
