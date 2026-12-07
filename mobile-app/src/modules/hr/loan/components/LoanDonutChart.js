import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';
import { theme } from '../../../../theme';
import { formatINR } from '../utils/loanCalculator';

const PRINCIPAL_COLOR = theme.colors.primary; // #2563eb
const INTEREST_COLOR = theme.colors.warning;  // #f59e0b

/**
 * Donut chart showing Principal vs Total Interest with Total Payable in the center
 * and a non-overlapping legend below.
 */
const LoanDonutChart = ({
  principal,
  totalInterest,
  totalPayable,
  principalPercent,
  interestPercent,
}) => {
  const size = 168;
  const strokeWidth = 22;
  const center = size / 2;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  const safeTotal = totalPayable > 0 ? totalPayable : 1;
  const interestRatio = totalPayable > 0 ? Math.min(1, Math.max(0, totalInterest / safeTotal)) : 0;
  const interestStrokeLength = circumference * interestRatio;

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <Text style={styles.sectionTitle}>Payment Breakdown</Text>
        <View style={styles.ratePill}>
          <Text style={styles.ratePillText}>14% p.a. Fixed</Text>
        </View>
      </View>

      <View style={styles.chartWrapper}>
        <View style={styles.svgContainer}>
          <Svg width={size} height={size}>
            <G rotation="-90" origin={`${center}, ${center}`}>
              {/* Principal base ring */}
              <Circle
                cx={center}
                cy={center}
                r={radius}
                stroke={PRINCIPAL_COLOR}
                strokeWidth={strokeWidth}
                fill="none"
              />
              {/* Interest overlay arc */}
              {interestStrokeLength > 0 ? (
                <Circle
                  cx={center}
                  cy={center}
                  r={radius}
                  stroke={INTEREST_COLOR}
                  strokeWidth={strokeWidth}
                  strokeDasharray={`${interestStrokeLength} ${circumference}`}
                  strokeLinecap="butt"
                  fill="none"
                />
              ) : null}
            </G>
          </Svg>

          <View style={styles.centerLabel}>
            <Text style={styles.centerSubtext}>Total Payable</Text>
            <Text
              style={styles.centerAmount}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {formatINR(totalPayable)}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.legendContainer}>
        <View style={styles.legendRow}>
          <View style={styles.legendLeft}>
            <View style={[styles.dot, { backgroundColor: PRINCIPAL_COLOR }]} />
            <Text style={styles.legendLabel}>Principal Amount</Text>
          </View>
          <Text style={styles.legendValue}>
            {formatINR(principal)} ({principalPercent}%)
          </Text>
        </View>

        <View style={[styles.legendRow, styles.legendRowLast]}>
          <View style={styles.legendLeft}>
            <View style={[styles.dot, { backgroundColor: INTEREST_COLOR }]} />
            <Text style={styles.legendLabel}>Total Interest</Text>
          </View>
          <Text style={styles.legendValue}>
            {formatINR(totalInterest)} ({interestPercent}%)
          </Text>
        </View>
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
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: theme.colors.text,
    // marginBottom: 12,
  },
  ratePill: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  ratePillText: {
    fontSize: 11,
    fontWeight: '700',
    color: theme.colors.primary,
  },
  chartWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 4,
  },
  svgContainer: {
    width: 168,
    height: 168,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  centerLabel: {
    position: 'absolute',
    width: 108,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerSubtext: {
    fontSize: 11,
    fontWeight: '600',
    color: theme.colors.textMuted,
    marginBottom: 2,
  },
  centerAmount: {
    fontSize: 15,
    fontWeight: '800',
    color: theme.colors.text,
    textAlign: 'center',
  },
  legendContainer: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  legendRowLast: {
    marginBottom: 0,
  },
  legendLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    paddingRight: 8,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginRight: 8,
  },
  legendLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.textMuted,
  },
  legendValue: {
    fontSize: 13,
    fontWeight: '700',
    color: theme.colors.text,
  },
});

export default LoanDonutChart;
