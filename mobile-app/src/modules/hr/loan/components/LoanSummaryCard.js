import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { theme } from '../../../../theme';
import { formatINR } from '../utils/loanCalculator';

/**
 * Summary card displaying Monthly EMI, Total Interest, and Total Payable.
 */
const LoanSummaryCard = ({ monthlyEmi, totalInterest, totalPayable }) => {
  return (
    <View style={styles.card}>
      <View style={styles.emiBanner}>
        <Text style={styles.emiLabel}>Monthly EMI</Text>
        <Text style={styles.emiValue} numberOfLines={1} adjustsFontSizeToFit>
          {formatINR(monthlyEmi)}
        </Text>
      </View>

      <View style={styles.row}>
        <Text style={styles.rowLabel}>Total Interest</Text>
        <Text style={styles.rowValue}>{formatINR(totalInterest)}</Text>
      </View>

      <View style={[styles.row, styles.rowLast]}>
        <Text style={styles.rowLabel}>Total Payable</Text>
        <Text style={[styles.rowValue, styles.totalValue]}>
          {formatINR(totalPayable)}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.colors.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 16,
    marginBottom: 14,
    ...theme.shadows.light,
  },
  emiBanner: {
    backgroundColor: '#eff6ff',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#dbeafe',
  },
  emiLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: theme.colors.text,
  },
  emiValue: {
    fontSize: 20,
    fontWeight: '800',
    color: theme.colors.primary,
    marginLeft: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  rowLast: {
    borderBottomWidth: 0,
    paddingBottom: 2,
  },
  rowLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.textMuted,
  },
  rowValue: {
    fontSize: 14,
    fontWeight: '700',
    color: theme.colors.text,
  },
  totalValue: {
    color: theme.colors.primary,
  },
});

export default LoanSummaryCard;
