import { X } from 'lucide-react-native';
import React, { useMemo } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { theme } from '../../../../theme';
import { formatIndianNumber, getExistingLoanSummary } from '../utils/loanCalculator';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function fmtDDMMYYYY(value) {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${ist.getUTCFullYear()}`;
}

function addMonthsDDMMYYYY(value, monthsToAdd) {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const targetIdx = ist.getUTCMonth() + monthsToAdd;
  const targetYear = ist.getUTCFullYear() + Math.floor(targetIdx / 12);
  const targetMonth = ((targetIdx % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(ist.getUTCDate(), lastDay);
  const dd = String(clampedDay).padStart(2, '0');
  const mm = String(targetMonth + 1).padStart(2, '0');
  return `${dd}/${mm}/${targetYear}`;
}

const SanctionLetterModal = ({ visible, loan, onClose }) => {
  const summary = useMemo(() => getExistingLoanSummary(loan), [loan]);

  if (!loan) return null;

  const companyName = 'TRUCODE CODING SYSTEMS LIMITED';
  const empName = loan.employeeName || loan.user?.name || '-';
  const empCode = loan.employeeCode || loan.user?.employeeIdCode || '-';
  const designation = loan.designation || loan.user?.designation || '-';
  const department = loan.department || loan.user?.department || '-';
  const disbursalDate = loan.accountsApproval?.paidAt || loan.sanctionLetterIssuedAt || loan.createdAt;
  const tenure = Math.max(1, Number(loan.tenureMonths) || 1);
  const istYear = disbursalDate
    ? new Date(new Date(disbursalDate).getTime() + IST_OFFSET_MS).getUTCFullYear()
    : new Date().getFullYear();
  const refNo = loan.sanctionLetterRefNo || `TCL/EL/${loan.applicationNo}/${istYear}`;
  const principal = Math.round(Number(loan.sanctionedAmount || loan.requestedAmount) || 0);
  const emiAmount = summary?.schedule?.[0]?.emi || Math.round(Number(loan.monthlyEmi) || 0);
  const annualRate = Number(loan.interestRate) || 14;

  const particulars = [
    ['Name of Employee', empName],
    ['Employee ID', empCode],
    ['Loan A/c No.', loan.applicationNo || '-'],
    ['Sanctioned Loan Amount', `Rs. ${formatIndianNumber(principal)}`],
    ['Date of Disbursal', fmtDDMMYYYY(disbursalDate)],
    ['Rate of Interest', `${annualRate}% p.a.`],
    ['Tenure of Loan', `${tenure} Months`],
    ['No. of Instalments', `${tenure} EMIs`],
    ['EMI Amount', `Rs. ${formatIndianNumber(emiAmount)}`],
    ['EMI Start Date', fmtDDMMYYYY(disbursalDate)],
    ['Last EMI Date', addMonthsDDMMYYYY(disbursalDate, tenure - 1)],
  ];

  const terms = [
    `1. The loan has been sanctioned under the Employee Loan Policy of ${companyName} as amended from time to time.`,
    '2. The Employee shall repay the loan together with applicable interest through monthly salary deductions as per the repayment schedule attached as Annexure A.',
    '3. In the event of any approved EMI deferment, interest shall continue to accrue on the outstanding principal amount and a deferment charge of Rs. 500 per deferred EMI shall be applicable.',
    '4. The Employee shall not be eligible for any Salary Advance during the period in which the loan remains outstanding.',
    '5. If the salary payable in any month prior to EMI deduction is insufficient to recover the scheduled EMI, the EMI shall be carried forward and charges shall be levied in accordance with the Employee Loan Policy.',
    '6. If the Employee resigns before full repayment of the loan, the entire outstanding principal, accrued interest and all other applicable charges shall become immediately due and payable.',
    '7. The Company shall be entitled to recover any outstanding loan amount, interest, charges, penalties and costs from salary, bonus, leave encashment, full and final settlement dues and any other amounts payable to the Employee, to the extent permitted by law.',
    '8. The Employee confirms that he/she has read, understood and agreed to comply with the Employee Loan Policy and all terms governing the loan.',
  ];

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
        <View style={styles.topBar}>
          <Text style={styles.topTitle}>Sanction Letter</Text>
          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <X size={20} color="#334155" />
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
          <View style={styles.paper}>
            <Text style={styles.companyName}>{companyName}</Text>
            <Text style={styles.companyCity}>Kolhapur</Text>
            <View style={styles.hr} />

            <Text style={styles.docTitle}>EMPLOYEE LOAN SANCTION AND ALLOTMENT LETTER</Text>
            <Text style={styles.metaLine}><Text style={styles.bold}>Ref. No.: </Text>{refNo}</Text>
            <Text style={styles.metaLine}><Text style={styles.bold}>Date: </Text>{fmtDDMMYYYY(disbursalDate)}</Text>

            <View style={styles.toBlock}>
              <Text style={styles.bold}>To,</Text>
              <Text style={styles.bold}>Mr./Ms. {empName}</Text>
              <Text style={styles.bodyText}>Employee ID: {empCode}</Text>
              <Text style={styles.bodyText}>Designation: {designation}</Text>
              <Text style={styles.bodyText}>Department: {department}</Text>
            </View>

            <Text style={[styles.bold, { marginTop: 12, marginBottom: 8 }]}>
              Subject: Sanction of Employee Loan
            </Text>

            <Text style={styles.bodyText}>
              Dear <Text style={styles.bold}>Mr./Ms. {empName}</Text>,
            </Text>
            <Text style={[styles.bodyText, { marginTop: 6 }]}>
              We are pleased to inform you that your application for an Employee Loan has been approved by the Management of {companyName} in accordance with the Company&apos;s Employee Loan Policy.
            </Text>
            <Text style={[styles.bodyText, { marginTop: 8, marginBottom: 8 }]}>
              The details of the sanctioned loan are as follows:
            </Text>

            <View style={styles.table}>
              <View style={[styles.tRow, styles.tHead]}>
                <Text style={[styles.tCell, styles.tCol1, styles.bold]}>Particulars</Text>
                <Text style={[styles.tCell, styles.tCol2, styles.bold]}>Details</Text>
              </View>
              {particulars.map(([label, val], idx) => (
                <View key={label} style={[styles.tRow, idx % 2 === 1 && styles.tAlt]}>
                  <Text style={[styles.tCell, styles.tCol1]}>{label}</Text>
                  <Text style={[styles.tCell, styles.tCol2, styles.bold]}>{val}</Text>
                </View>
              ))}
            </View>

            <Text style={[styles.bold, { marginTop: 18, marginBottom: 8 }]}>Terms and Conditions:</Text>
            {terms.map((t) => (
              <Text key={t} style={styles.termItem}>{t}</Text>
            ))}

            <Text style={[styles.bodyText, { marginTop: 10 }]}>
              Kindly sign and return the duplicate copy of this letter as a token of acceptance.
            </Text>
            <Text style={[styles.bodyText, { marginTop: 4 }]}>We wish you all the best.</Text>

            <Text style={styles.annexureTitle}>ANNEXURE A</Text>
            <Text style={styles.annexureSub}>REPAYMENT SCHEDULE</Text>

            <ScrollView horizontal showsHorizontalScrollIndicator>
              <View style={styles.schedTable}>
                <View style={[styles.sRow, styles.tHead]}>
                  <Text style={[styles.sCell, styles.sNo, styles.bold]}>EMI</Text>
                  <Text style={[styles.sCell, styles.sDate, styles.bold]}>Due Date</Text>
                  <Text style={[styles.sCell, styles.sAmt, styles.bold]}>Opening</Text>
                  <Text style={[styles.sCell, styles.sAmt, styles.bold]}>EMI</Text>
                  <Text style={[styles.sCell, styles.sAmt, styles.bold]}>Interest</Text>
                  <Text style={[styles.sCell, styles.sAmt, styles.bold]}>Principal</Text>
                  <Text style={[styles.sCell, styles.sAmt, styles.bold]}>Closing</Text>
                </View>
                {(summary?.schedule || []).map((r, idx) => (
                  <View key={r.month} style={[styles.sRow, idx % 2 === 1 && styles.tAlt]}>
                    <Text style={[styles.sCell, styles.sNo]}>{r.month}</Text>
                    <Text style={[styles.sCell, styles.sDate]}>{addMonthsDDMMYYYY(disbursalDate, r.month - 1)}</Text>
                    <Text style={[styles.sCell, styles.sAmt]}>{formatIndianNumber(r.opening)}</Text>
                    <Text style={[styles.sCell, styles.sAmt, styles.bold]}>{formatIndianNumber(r.emi)}</Text>
                    <Text style={[styles.sCell, styles.sAmt]}>{formatIndianNumber(r.interest)}</Text>
                    <Text style={[styles.sCell, styles.sAmt]}>{formatIndianNumber(r.principalPart)}</Text>
                    <Text style={[styles.sCell, styles.sAmt]}>{formatIndianNumber(r.closing)}</Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f1f5f9' },
  topBar: {
    height: 58,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topTitle: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dlBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#1e1b4b',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  dlBtnText: { fontSize: 12, fontWeight: '700', color: '#ffffff' },
  closeBtn: { padding: 6, borderRadius: 10, backgroundColor: '#f1f5f9' },
  scroll: { flex: 1 },
  scrollContent: { padding: 14, paddingBottom: 32 },
  paper: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    padding: 16,
  },
  companyName: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  companyCity: { fontSize: 12, color: '#475569', marginTop: 2 },
  hr: { height: 2, backgroundColor: '#0f172a', marginVertical: 10 },
  docTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a', textAlign: 'center', marginBottom: 12 },
  metaLine: { fontSize: 12, color: '#1e293b', marginBottom: 2 },
  toBlock: { marginTop: 12, gap: 2 },
  bold: { fontWeight: '700', color: '#0f172a', fontSize: 12 },
  bodyText: { fontSize: 12, lineHeight: 18, color: '#1e293b' },
  table: { borderWidth: 1, borderColor: '#94a3b8', borderRadius: 6, overflow: 'hidden' },
  tRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#cbd5e1' },
  tHead: { backgroundColor: '#e2e8f0' },
  tAlt: { backgroundColor: '#f8fafc' },
  tCell: { fontSize: 11, paddingVertical: 7, paddingHorizontal: 8, color: '#0f172a' },
  tCol1: { width: '44%', borderRightWidth: 1, borderRightColor: '#cbd5e1' },
  tCol2: { width: '56%' },
  termItem: { fontSize: 11.5, lineHeight: 17, color: '#334155', marginBottom: 6 },
  annexureTitle: { fontSize: 13, fontWeight: '800', color: '#b91c1c', marginTop: 18 },
  annexureSub: { fontSize: 13, fontWeight: '800', color: '#0f172a', marginBottom: 8 },
  schedTable: { borderWidth: 1, borderColor: '#94a3b8', borderRadius: 6, overflow: 'hidden' },
  sRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#cbd5e1' },
  sCell: { fontSize: 11, paddingVertical: 6, paddingHorizontal: 6, color: '#0f172a', textAlign: 'right' },
  sNo: { width: 38, textAlign: 'center' },
  sDate: { width: 78, textAlign: 'center' },
  sAmt: { width: 72 },
});

export default SanctionLetterModal;
