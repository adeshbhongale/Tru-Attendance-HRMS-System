import React from 'react';
import { View, Text, StyleSheet } from 'react-native';

const STATUS_CONFIG = {
  draft: { label: 'Draft', bg: '#f1f5f9', text: '#64748b' },
  submitted: { label: 'Submitted', bg: '#eff6ff', text: '#2563eb' },
  tl_approved: { label: 'TL Approved', bg: '#f0fdf4', text: '#16a34a' },
  mgt_approved: { label: 'Mgt Approved', bg: '#ecfdf5', text: '#059669' },
  store_accepted: { label: 'Store Accepted', bg: '#fef3c7', text: '#d97706' },
  ready_for_dispatch: { label: 'Ready for Dispatch', bg: '#e0f2fe', text: '#0284c7' },
  ready_for_dispatch_checklist: { label: 'Dispatch Checklist', bg: '#fef3c7', text: '#b45309' },
  ready_for_return_checklist: { label: 'Return Checklist', bg: '#fef3c7', text: '#b45309' },
  handler_assigned: { label: 'Handler Assigned', bg: '#fef9c3', text: '#ca8a04' },
  in_transit: { label: 'In Transit', bg: '#f3e8ff', text: '#7c3aed' },
  dispatched: { label: 'Dispatched', bg: '#f3e8ff', text: '#9333ea' },
  partially_returned: { label: 'Partially Returned', bg: '#fef3c7', text: '#b45309' },
  active: { label: 'Active', bg: '#dcfce7', text: '#15803d' },
  issued: { label: 'Active', bg: '#dcfce7', text: '#15803d' },
  closed: { label: 'Closed', bg: '#f1f5f9', text: '#475569' },
  invoice: { label: 'Invoiced', bg: '#ede9fe', text: '#6d28d9' },
  rejected: { label: 'Rejected', bg: '#fef2f2', text: '#dc2626' },
  pending: { label: 'Pending', bg: '#fff7ed', text: '#ea580c' },
  initiated: { label: 'Initiated', bg: '#fff7ed', text: '#ea580c' },
  escalated: { label: 'Escalated', bg: '#fef2f2', text: '#dc2626' },
  pending_acceptance: { label: 'Pending Hand-off', bg: '#ffedd5', text: '#ea580c' },
  pending_accounts_approval: { label: 'Pending Accounts', bg: '#fef3c7', text: '#b45309' },
  pending_store_acceptance: { label: 'Pending Store', bg: '#ffedd5', text: '#c2410c' },
  submitted_for_check: { label: 'Submitted for Check', bg: '#e0e7ff', text: '#4338ca' },
  approved: { label: 'Approved', bg: '#ecfdf5', text: '#059669' },
  completed: { label: 'Completed', bg: '#dcfce7', text: '#15803d' },
  collected: { label: 'Collected by Handler', bg: '#fef3c7', text: '#d97706' },
  store_received: { label: 'Received at Store', bg: '#e0e7ff', text: '#4338ca' },
  exchanged: { label: 'Exchanged', bg: '#f5f3ff', text: '#7c3aed' },
  transferred: { label: 'Transferred', bg: '#ffedd5', text: '#c2410c' },
  split: { label: 'Split Lot', bg: '#e0f2fe', text: '#0284c7' },
  merged: { label: 'Merged', bg: '#f3e8ff', text: '#7e22ce' },
  returned: { label: 'Returned to Store', bg: '#f3f4f6', text: '#4b5563' },
  cancelled: { label: 'Cancelled', bg: '#fef2f2', text: '#991b1b' },
  'transfer pending': { label: 'Transfer Pending', bg: '#ffedd5', text: '#c2410c' },
  'return pending': { label: 'Return Pending', bg: '#fef2f2', text: '#dc2626' },
  'split pending': { label: 'Split Pending', bg: '#e0f2fe', text: '#0369a1' },
  'exchange pending': { label: 'Exchange Pending', bg: '#f5f3ff', text: '#7c3aed' },
  'close pending': { label: 'Conversion Pending', bg: '#fef3c7', text: '#b45309' },
  'merge pending': { label: 'Merge Pending', bg: '#f3e8ff', text: '#7e22ce' },
};

const StatusBadge = ({ status }) => {
  const cfg = STATUS_CONFIG[status?.toLowerCase()] || {
    label: status ? status.replace(/_/g, ' ') : 'Unknown',
    bg: '#f3f4f6',
    text: '#6b7280',
  };

  return (
    <View style={[styles.badge, { backgroundColor: cfg.bg }]}>
      <Text style={[styles.text, { color: cfg.text }]}>{cfg.label}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    alignSelf: 'flex-start',
  },
  text: {
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'capitalize',
  },
});

export default StatusBadge;
