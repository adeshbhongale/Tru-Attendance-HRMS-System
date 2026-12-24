import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { theme } from '../../../../theme';
import { formatIndianNumber } from '../utils/loanCalculator';

/**
 * Collapsible month-by-month repayment schedule table (collapsed by default).
 */
const LoanScheduleTable = ({ schedule = [], showStatus = false, title = 'Repayment Schedule' }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <View style={styles.card}>
      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => setExpanded((prev) => !prev)}
        style={styles.headerRow}
      >
        <View style={styles.titleRow}>
          <Text style={styles.title}>{title}</Text>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{schedule.length} mo</Text>
          </View>
        </View>
        {expanded ? (
          <ChevronUp size={20} color={theme.colors.textMuted} />
        ) : (
          <ChevronDown size={20} color={theme.colors.textMuted} />
        )}
      </TouchableOpacity>

      {expanded ? (
        <View style={styles.tableWrapper}>
          <Text style={styles.scrollHint}>Swipe horizontally to view all columns</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator>
            <View>
              {/* Table Header */}
              <View style={styles.tableHeaderRow}>
                <Text style={[styles.headerCell, showStatus ? styles.colMonthWide : styles.colMonth]}>Month</Text>
                <Text style={[styles.headerCell, styles.colAmount]}>Opening</Text>
                <Text style={[styles.headerCell, styles.colAmount]}>EMI</Text>
                <Text style={[styles.headerCell, styles.colSmall]}>Interest</Text>
                <Text style={[styles.headerCell, styles.colAmount]}>Principal</Text>
                <Text style={[styles.headerCell, styles.colAmount]}>Closing</Text>
                {showStatus && <Text style={[styles.headerCell, styles.colStatus]}>Status</Text>}
              </View>

              {/* Table Body */}
              <ScrollView
                style={styles.bodyScroll}
                nestedScrollEnabled
                showsVerticalScrollIndicator
              >
                {schedule.map((row, idx) => {
                  const isLast = idx === schedule.length - 1;
                  return (
                    <View
                      key={row.month}
                      style={[
                        styles.dataRow,
                        idx % 2 === 1 && styles.dataRowAlt,
                        isLast && styles.dataRowLast,
                        showStatus && row.paid && styles.dataRowPaid,
                        showStatus && row.deferred && styles.dataRowDeferred,
                      ]}
                    >
                      <Text style={[styles.dataCell, showStatus ? styles.colMonthWide : styles.colMonth, styles.monthText]}>
                        {row.monthLabel || row.month}
                      </Text>
                      <Text style={[styles.dataCell, styles.colAmount]}>
                        {formatIndianNumber(row.opening)}
                      </Text>
                      <Text style={[styles.dataCell, styles.colAmount, showStatus && row.paid ? styles.emiPaidText : styles.emiText]}>
                        {formatIndianNumber(row.emi)}
                      </Text>
                      <Text style={[styles.dataCell, styles.colSmall]}>
                        {formatIndianNumber(row.interest)}
                      </Text>
                      <Text style={[styles.dataCell, styles.colAmount]}>
                        {formatIndianNumber(row.principalPart)}
                      </Text>
                      <Text style={[styles.dataCell, styles.colAmount]}>
                        {formatIndianNumber(row.closing)}
                      </Text>
                      {showStatus && (
                        <View style={styles.colStatusWrap}>
                          <Text
                            style={[
                              styles.dataCell,
                              styles.colStatus,
                              row.deferred
                                ? styles.statusDeferred
                                : row.paid
                                  ? styles.statusPaid
                                  : styles.statusPending,
                            ]}
                          >
                            {row.deferred ? 'Deferred' : row.paid ? 'Paid' : 'Pending'}
                          </Text>
                          {row.repaymentTag ? (
                            <Text style={styles.repayTagText}>{row.repaymentTag}</Text>
                          ) : null}
                        </View>
                      )}
                    </View>
                  );
                })}
              </ScrollView>
            </View>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.colors.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: 'hidden',
    marginBottom: 14,
    ...theme.shadows.light,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
    color: theme.colors.text,
  },
  badge: {
    backgroundColor: '#eff6ff',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginLeft: 8,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: theme.colors.primary,
  },
  tableWrapper: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingBottom: 8,
  },
  scrollHint: {
    fontSize: 11,
    color: theme.colors.textMuted,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 6,
  },
  tableHeaderRow: {
    flexDirection: 'row',
    backgroundColor: '#f1f5f9',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  headerCell: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    textAlign: 'right',
  },
  bodyScroll: {
    maxHeight: 300,
  },
  dataRow: {
    flexDirection: 'row',
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    backgroundColor: '#ffffff',
  },
  dataRowAlt: {
    backgroundColor: '#f8fafc',
  },
  dataRowLast: {
    backgroundColor: '#eff6ff',
    borderBottomWidth: 0,
  },
  dataRowPaid: {
    backgroundColor: '#dcfce7',
  },
  dataRowDeferred: {
    backgroundColor: '#fef3c7',
  },
  statusDeferred: {
    color: '#b45309',
  },
  emiPaidText: {
    fontWeight: '800',
    color: '#047857',
  },
  dataCell: {
    fontSize: 12,
    fontWeight: '500',
    color: theme.colors.text,
    textAlign: 'right',
  },
  monthText: {
    fontWeight: '700',
    color: theme.colors.textMuted,
  },
  emiText: {
    fontWeight: '700',
    color: theme.colors.primary,
  },
  colMonth: {
    width: 48,
    textAlign: 'center',
  },
  colMonthWide: {
    width: 78,
    textAlign: 'left',
  },
  colStatus: {
    width: 110,
    textAlign: 'right',
    fontWeight: '700',
  },
  colStatusWrap: {
    width: 110,
    alignItems: 'flex-end',
  },
  repayTagText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#4338ca',
    marginTop: 2,
  },
  statusPaid: {
    color: '#047857',
  },
  statusPending: {
    color: '#b45309',
  },
  colSmall: {
    width: 78,
  },
  colAmount: {
    width: 88,
  },
});

export default LoanScheduleTable;
