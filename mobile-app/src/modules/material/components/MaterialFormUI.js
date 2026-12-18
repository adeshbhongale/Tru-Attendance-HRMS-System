import React from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export const FORM_UI = {
  canvas: '#f1f5f9',
  card: '#ffffff',
  border: '#e2e8f0',
  inputBg: '#f8fafc',
  inputBorder: '#cbd5e1',
  primary: '#4f46e5',
  primaryDark: '#4338ca',
  primarySoft: '#eef2ff',
  primaryBorder: '#c7d2fe',
  success: '#16a34a',
  successSoft: '#f0fdf4',
  successBorder: '#bbf7d0',
  danger: '#dc2626',
  dangerSoft: '#fef2f2',
  dangerBorder: '#fecaca',
  warning: '#b45309',
  warningSoft: '#fffbeb',
  warningBorder: '#fde68a',
  text: '#0f172a',
  textSecondary: '#334155',
  textMuted: '#64748b',
  placeholder: '#94a3b8',
};

export const FormScreenShell = ({ children, style }) => (
  <SafeAreaView style={[uiStyles.shell, style]} edges={['top', 'bottom']}>
    <KeyboardAvoidingView
      style={uiStyles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}
    >
      {children}
    </KeyboardAvoidingView>
  </SafeAreaView>
);

export const FormHeaderBadge = ({ label, tone = 'indigo' }) => {
  const palette = {
    indigo: { bg: '#eef2ff', border: '#c7d2fe', text: '#4338ca' },
    green: { bg: '#ecfdf5', border: '#a7f3d0', text: '#047857' },
    amber: { bg: '#fffbeb', border: '#fde68a', text: '#b45309' },
    blue: { bg: '#eff6ff', border: '#bfdbfe', text: '#1d4ed8' },
    red: { bg: '#fef2f2', border: '#fecaca', text: '#b91c1c' },
    slate: { bg: '#f1f5f9', border: '#cbd5e1', text: '#475569' },
  }[tone] || { bg: '#eef2ff', border: '#c7d2fe', text: '#4338ca' };

  return (
    <View
      style={[
        uiStyles.headerBadge,
        { backgroundColor: palette.bg, borderColor: palette.border },
      ]}
    >
      <Text style={[uiStyles.headerBadgeText, { color: palette.text }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
};

export const FormContextCard = ({
  title,
  badge,
  badgeTone = 'green',
  accentColor = FORM_UI.primary,
  children,
  style,
}) => (
  <View style={[uiStyles.contextCard, { borderLeftColor: accentColor }, style]}>
    {Boolean(title || badge) && (
      <View style={uiStyles.contextTopRow}>
        {title ? (
          <Text style={uiStyles.contextTitle} numberOfLines={2}>
            {title}
          </Text>
        ) : (
          <View />
        )}
        {badge ? <FormHeaderBadge label={badge} tone={badgeTone} /> : null}
      </View>
    )}
    {children}
  </View>
);

export const FormSectionCard = ({
  step,
  title,
  required = false,
  subtitle,
  rightAction,
  children,
  style,
}) => (
  <View style={[uiStyles.sectionCard, style]}>
    {Boolean(step || title || rightAction) && (
      <View style={uiStyles.sectionHeader}>
        <View style={uiStyles.sectionHeaderLeft}>
          {step ? (
            <View style={uiStyles.stepChip}>
              <Text style={uiStyles.stepChipText}>{step}</Text>
            </View>
          ) : null}
          <View style={{ flex: 1 }}>
            <Text style={uiStyles.sectionTitle} numberOfLines={2}>
              {title}
              {required ? <Text style={uiStyles.reqStar}> *</Text> : null}
            </Text>
            {subtitle ? <Text style={uiStyles.sectionSubtitle}>{subtitle}</Text> : null}
          </View>
        </View>
        {rightAction ? <View style={uiStyles.sectionRight}>{rightAction}</View> : null}
      </View>
    )}
    {children}
  </View>
);

export const FormField = ({
  label,
  required = false,
  hint,
  children,
  style,
  last = false,
}) => (
  <View style={[uiStyles.fieldWrap, last && { marginBottom: 0 }, style]}>
    {Boolean(label || hint) && (
      <View style={uiStyles.fieldLabelRow}>
        <Text style={uiStyles.fieldLabel}>
          {label}
          {required ? <Text style={uiStyles.reqStar}> *</Text> : null}
        </Text>
        {hint ? (
          typeof hint === 'string' || typeof hint === 'number' ? (
            <Text style={uiStyles.fieldHint}>{hint}</Text>
          ) : (
            <View>{hint}</View>
          )
        ) : null}
      </View>
    )}
    {children}
  </View>
);

export const FormStickyFooter = ({
  onCancel,
  cancelLabel = 'Cancel',
  cancelTone = 'default',
  cancelDisabled = false,
  onSubmit,
  submitLabel = 'Submit',
  submitIcon = null,
  submitTone = 'primary',
  submitting = false,
  submitDisabled = false,
  hideCancel = false,
}) => {
  const primaryBg =
    submitTone === 'success'
      ? FORM_UI.success
      : submitTone === 'danger'
        ? FORM_UI.danger
        : FORM_UI.primary;

  const isCancelDanger = cancelTone === 'danger';

  return (
    <View style={uiStyles.footerBar}>
      {!hideCancel && onCancel ? (
        <TouchableOpacity
          style={[
            uiStyles.footerCancelBtn,
            isCancelDanger && uiStyles.footerCancelDanger,
            (cancelDisabled || submitting) && uiStyles.disabledBtn,
          ]}
          onPress={onCancel}
          disabled={cancelDisabled || submitting}
          activeOpacity={0.75}
        >
          <Text
            style={[
              uiStyles.footerCancelText,
              isCancelDanger && uiStyles.footerCancelDangerText,
            ]}
            numberOfLines={1}
          >
            {cancelLabel}
          </Text>
        </TouchableOpacity>
      ) : null}

      <TouchableOpacity
        style={[
          uiStyles.footerPrimaryBtn,
          { backgroundColor: primaryBg },
          (submitDisabled || submitting) && uiStyles.disabledBtn,
        ]}
        onPress={onSubmit}
        disabled={submitDisabled || submitting}
        activeOpacity={0.8}
      >
        {submitting ? (
          <ActivityIndicator size="small" color="#ffffff" />
        ) : (
          <View style={uiStyles.footerPrimaryInner}>
            {submitIcon}
            <Text style={uiStyles.footerPrimaryText} numberOfLines={1}>
              {submitLabel}
            </Text>
          </View>
        )}
      </TouchableOpacity>
    </View>
  );
};

export const formStyles = StyleSheet.create({
  scrollContent: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 28,
  },
  input: {
    minHeight: 44,
    backgroundColor: FORM_UI.inputBg,
    borderWidth: 1,
    borderColor: FORM_UI.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: FORM_UI.text,
  },
  textArea: {
    minHeight: 82,
    backgroundColor: FORM_UI.inputBg,
    borderWidth: 1,
    borderColor: FORM_UI.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: FORM_UI.text,
    textAlignVertical: 'top',
  },
  selectBtn: {
    minHeight: 44,
    backgroundColor: FORM_UI.inputBg,
    borderWidth: 1,
    borderColor: FORM_UI.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  selectText: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '500',
    color: FORM_UI.text,
  },
  selectPlaceholder: {
    flex: 1,
    fontSize: 13.5,
    color: FORM_UI.placeholder,
  },
  segmentedTrack: {
    flexDirection: 'row',
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    padding: 3,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 4,
  },
  segmentedBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  segmentedBtnActive: {
    backgroundColor: FORM_UI.primary,
  },
  segmentedText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#475569',
    textAlign: 'center',
  },
  segmentedTextActive: {
    color: '#ffffff',
    fontWeight: '700',
  },
  pillActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: FORM_UI.primarySoft,
    borderWidth: 1,
    borderColor: FORM_UI.primaryBorder,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  pillActionText: {
    fontSize: 12,
    fontWeight: '700',
    color: FORM_UI.primary,
  },
  noticeAmber: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: FORM_UI.warningSoft,
    borderWidth: 1,
    borderColor: FORM_UI.warningBorder,
    borderRadius: 10,
    padding: 10,
  },
  noticeAmberText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: '#92400e',
    fontWeight: '500',
  },
  noticeBlue: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 10,
    padding: 10,
  },
  noticeBlueText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: '#1e40af',
    fontWeight: '500',
  },
  noticeRed: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: FORM_UI.dangerSoft,
    borderWidth: 1,
    borderColor: FORM_UI.dangerBorder,
    borderRadius: 10,
    padding: 10,
  },
  noticeRedText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    color: '#b91c1c',
    fontWeight: '600',
  },
  photoStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    alignItems: 'center',
  },
  photoThumbWrap: {
    width: 72,
    height: 72,
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#e2e8f0',
    position: 'relative',
  },
  photoThumb: {
    width: '100%',
    height: '100%',
  },
  photoRemoveBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(220, 38, 38, 0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gpsBadge: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  gpsBadgeText: {
    color: '#ffffff',
    fontSize: 8.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  addPhotoTile: {
    width: 72,
    height: 72,
    borderRadius: 10,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: '#818cf8',
    backgroundColor: '#f5f3ff',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  addPhotoText: {
    fontSize: 11,
    fontWeight: '700',
    color: FORM_UI.primary,
  },
  docBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  docBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#c7d2fe',
    backgroundColor: '#eef2ff',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  docBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: FORM_UI.primary,
  },
  docItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: 8,
    gap: 8,
  },
  docItemName: {
    flex: 1,
    fontSize: 12.5,
    color: '#334155',
    fontWeight: '500',
  },
  contextMetaText: {
    fontSize: 12,
    color: '#475569',
    lineHeight: 17,
  },
  contextMetaBold: {
    color: '#0f172a',
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '78%',
    paddingBottom: 20,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  modalSearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    marginHorizontal: 16,
    marginVertical: 10,
    paddingHorizontal: 10,
    height: 42,
    gap: 8,
  },
  modalSearchInput: {
    flex: 1,
    fontSize: 13.5,
    color: '#0f172a',
    paddingVertical: 0,
  },
  modalOption: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  modalOptionActive: {
    backgroundColor: '#eef2ff',
  },
  modalOptionTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0f172a',
  },
  modalOptionSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
});

const uiStyles = StyleSheet.create({
  shell: {
    flex: 1,
    backgroundColor: FORM_UI.canvas,
  },
  flex: {
    flex: 1,
  },
  headerBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  headerBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  contextCard: {
    backgroundColor: FORM_UI.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: FORM_UI.border,
    borderLeftWidth: 4,
    padding: 13,
    marginBottom: 14,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  contextTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 5,
  },
  contextTitle: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '800',
    color: FORM_UI.text,
  },
  sectionCard: {
    backgroundColor: FORM_UI.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: FORM_UI.border,
    padding: 14,
    marginBottom: 14,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 12,
  },
  sectionHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  stepChip: {
    minWidth: 24,
    height: 22,
    borderRadius: 7,
    backgroundColor: FORM_UI.primarySoft,
    borderWidth: 1,
    borderColor: FORM_UI.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  stepChipText: {
    fontSize: 11,
    fontWeight: '800',
    color: FORM_UI.primary,
  },
  sectionTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: FORM_UI.text,
  },
  sectionSubtitle: {
    fontSize: 11.5,
    color: FORM_UI.textMuted,
    marginTop: 2,
  },
  sectionRight: {
    flexShrink: 0,
  },
  fieldWrap: {
    marginBottom: 12,
  },
  fieldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
    gap: 8,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: FORM_UI.textSecondary,
  },
  fieldHint: {
    fontSize: 11,
    color: FORM_UI.textMuted,
    fontWeight: '500',
  },
  reqStar: {
    color: FORM_UI.danger,
    fontWeight: '800',
  },
  footerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: FORM_UI.border,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  footerCancelBtn: {
    flex: 1,
    height: 46,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  footerCancelDanger: {
    borderColor: '#fecaca',
    backgroundColor: '#fef2f2',
  },
  footerCancelText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#475569',
  },
  footerCancelDangerText: {
    color: FORM_UI.danger,
  },
  footerPrimaryBtn: {
    flex: 1.85,
    height: 46,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  footerPrimaryInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  footerPrimaryText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#ffffff',
  },
  disabledBtn: {
    opacity: 0.55,
  },
});
