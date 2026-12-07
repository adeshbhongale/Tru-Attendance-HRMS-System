import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, Text, TextInput, View } from 'react-native';
import { theme } from '../../../../theme';
import { clamp, snapToStep } from '../utils/loanCalculator';

/**
 * Labeled numeric input paired with a smooth PanResponder slider and min/max labels.
 */
const LoanSliderInput = ({
  label,
  prefix = '',
  suffix = '',
  value,
  min,
  max,
  step = 1,
  minLabel,
  maxLabel,
  hint,
  allowDecimal = false,
  formatDisplay,
  onChangeValue,
  onSlidingChange,
  onInputFocus,
}) => {
  const [isFocused, setIsFocused] = useState(false);
  const [inputText, setInputText] = useState('');
  const [trackWidth, setTrackWidth] = useState(0);

  const trackWidthRef = useRef(0);
  const startTouchXRef = useRef(0);

  const formatForInput = (val) => {
    if (!Number.isFinite(Number(val))) return String(min);
    if (formatDisplay && !isFocused) {
      return formatDisplay(val);
    }
    return String(val);
  };

  useEffect(() => {
    if (!isFocused) {
      setInputText(formatDisplay ? formatDisplay(value) : String(value));
    }
  }, [value, isFocused, formatDisplay]);

  const handleFocus = (e) => {
    setIsFocused(true);
    setInputText(String(value));
    if (onInputFocus) onInputFocus(e);
  };

  const handleChangeText = (text) => {
    // Allow only digits (and one decimal point when allowDecimal is true)
    let sanitized = allowDecimal
      ? text.replace(/[^0-9.]/g, '')
      : text.replace(/[^0-9]/g, '');

    if (allowDecimal) {
      const parts = sanitized.split('.');
      if (parts.length > 2) {
        sanitized = `${parts[0]}.${parts.slice(1).join('')}`;
      }
    }

    setInputText(sanitized);

    if (sanitized === '' || sanitized === '.') {
      return;
    }

    const parsed = Number(sanitized);
    if (Number.isFinite(parsed)) {
      const clamped = clamp(parsed, min, max);
      onChangeValue(allowDecimal ? Number(clamped.toFixed(2)) : Math.round(clamped));
    }
  };

  const commitInput = () => {
    setIsFocused(false);
    const parsed = Number(inputText);
    if (!Number.isFinite(parsed) || inputText.trim() === '') {
      const fallback = clamp(value, min, max);
      onChangeValue(fallback);
      setInputText(formatDisplay ? formatDisplay(fallback) : String(fallback));
      return;
    }

    const clamped = clamp(parsed, min, max);
    const finalVal = allowDecimal ? Number(clamped.toFixed(2)) : Math.round(clamped);
    onChangeValue(finalVal);
    setInputText(formatDisplay ? formatDisplay(finalVal) : String(finalVal));
  };

  const updateFromPosition = (xPos) => {
    const width = trackWidthRef.current;
    if (!width || width <= 0) return;
    const thumbSize = 22;
    const usableWidth = Math.max(1, width - thumbSize);
    const ratio = clamp((xPos - thumbSize / 2) / usableWidth, 0, 1);
    const rawVal = min + ratio * (max - min);
    const stepped = snapToStep(rawVal, step, min, max);
    onChangeValue(stepped);
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          if (onSlidingChange) onSlidingChange(true);
          const locX = evt.nativeEvent.locationX;
          startTouchXRef.current = locX;
          updateFromPosition(locX);
        },
        onPanResponderMove: (_evt, gestureState) => {
          const nextX = startTouchXRef.current + gestureState.dx;
          updateFromPosition(nextX);
        },
        onPanResponderRelease: () => {
          if (onSlidingChange) onSlidingChange(false);
        },
        onPanResponderTerminate: () => {
          if (onSlidingChange) onSlidingChange(false);
        },
      }),
    [min, max, step, onChangeValue, onSlidingChange]
  );

  const clampedValue = clamp(value, min, max);
  const progress = max > min ? (clampedValue - min) / (max - min) : 0;
  const thumbSize = 22;
  const usableTrack = Math.max(0, trackWidth - thumbSize);
  const thumbLeft = trackWidth > 0 ? progress * usableTrack : 0;

  return (
    <View style={styles.container}>
      <View style={styles.topRow}>
        <Text style={styles.label}>{label}</Text>
        <View style={[styles.inputBox, isFocused && styles.inputBoxFocused]}>
          {prefix ? <Text style={styles.affix}>{prefix}</Text> : null}
          <TextInput
            style={styles.input}
            value={isFocused ? inputText : formatForInput(value)}
            onChangeText={handleChangeText}
            onFocus={handleFocus}
            onBlur={commitInput}
            onSubmitEditing={commitInput}
            keyboardType={allowDecimal ? 'decimal-pad' : 'number-pad'}
            returnKeyType="done"
            selectTextOnFocus
            maxLength={10}
          />
          {suffix ? <Text style={styles.affix}>{suffix}</Text> : null}
        </View>
      </View>

      <View
        style={styles.sliderTouchArea}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          trackWidthRef.current = w;
          setTrackWidth(w);
        }}
        {...panResponder.panHandlers}
      >
        <View style={styles.trackBg}>
          <View style={[styles.trackFill, { width: `${progress * 100}%` }]} />
        </View>
        {trackWidth > 0 ? (
          <View
            style={[
              styles.thumb,
              { transform: [{ translateX: thumbLeft }] },
            ]}
          />
        ) : null}
      </View>

      <View style={styles.rangeRow}>
        <Text style={styles.rangeText}>{minLabel}</Text>
        <Text style={styles.rangeText}>{maxLabel}</Text>
      </View>

      {hint ? <Text style={styles.hintText}>{hint}</Text> : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginBottom: 18,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  label: {
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.text,
    paddingRight: 10,
  },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 40,
    width: 132,
    flexShrink: 0,
    overflow: 'hidden',
  },
  inputBoxFocused: {
    borderColor: theme.colors.primary,
    backgroundColor: '#ffffff',
  },
  affix: {
    fontSize: 13,
    fontWeight: '700',
    color: theme.colors.primary,
    flexShrink: 0,
  },
  input: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontWeight: '700',
    color: theme.colors.primary,
    textAlign: 'right',
    paddingVertical: 0,
    paddingHorizontal: 4,
  },
  sliderTouchArea: {
    height: 32,
    justifyContent: 'center',
    position: 'relative',
  },
  trackBg: {
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.border,
    overflow: 'hidden',
  },
  trackFill: {
    height: '100%',
    backgroundColor: theme.colors.primary,
    borderRadius: 3,
  },
  thumb: {
    position: 'absolute',
    left: 0,
    pointerEvents: 'none',
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#ffffff',
    borderWidth: 3,
    borderColor: theme.colors.primary,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 3,
    elevation: 3,
  },
  rangeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  rangeText: {
    fontSize: 11,
    fontWeight: '500',
    color: theme.colors.textMuted,
  },
  hintText: {
    fontSize: 11,
    color: theme.colors.textMuted,
    marginTop: 4,
  },
});

export default LoanSliderInput;
