import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  TextInput,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ArrowRightLeft,
  QrCode,
  User,
  Calendar,
  Search,
  Package,
  Tag,
  ArrowRight,
  ShieldCheck,
  FileText,
  CircleAlert,
  Building,
} from 'lucide-react-native';
import MaterialHeader from '../components/MaterialHeader';
import MaterialModuleFooter from '../components/MaterialModuleFooter';
import StatusBadge from '../components/StatusBadge';
import materialApi from '../api/materialApi';
import { formatIndianDateTime } from '../utils/dateFormat';

const safeDateTime = (dateStr) => formatIndianDateTime(dateStr, '');

const getConditionStyle = (cond) => {
  const c = String(cond || 'good').toLowerCase();
  if (c.includes('good')) {
    return { bg: '#ecfdf5', text: '#059669', border: '#a7f3d0', label: 'Good' };
  }
  if (c.includes('damage')) {
    return { bg: '#fef2f2', text: '#dc2626', border: '#fecaca', label: 'Damaged' };
  }
  if (c.includes('repair')) {
    return { bg: '#fffbeb', text: '#d97706', border: '#fde68a', label: 'Needs Repair' };
  }
  return { bg: '#f1f5f9', text: '#475569', border: '#cbd5e1', label: cond || 'Normal' };
};

const getTransferTypeBadge = (type) => {
  const t = String(type || 'internal').toLowerCase();
  if (t === 'cross_department') {
    return { label: 'Cross-Dept', bg: '#eff6ff', text: '#2563eb', border: '#bfdbfe' };
  }
  if (t === 'handler_transfer') {
    return { label: 'Handler', bg: '#f5f3ff', text: '#7c3aed', border: '#ddd6fe' };
  }
  return { label: 'Internal', bg: '#f8fafc', text: '#475569', border: '#e2e8f0' };
};

const FILTER_TABS = [
  { id: 'all', label: 'All' },
  { id: 'outgoing', label: 'Sent by Me' },
  { id: 'incoming', label: 'Received by Me' },
  { id: 'pending', label: 'Pending' },
  { id: 'completed', label: 'Completed' },
  { id: 'rejected', label: 'Rejected' },
];

const cleanDisplayStr = (val) => {
  if (!val) return '';
  const s = typeof val === 'object' ? (val.name || val.fullName || '') : String(val);
  const t = String(s || '').trim();
  if (!t || /^[0-9a-fA-F]{24}$/.test(t)) return '';
  return t;
};

const extractBarcodeList = (item) => {
  if (!item) return [];
  const raw = [];
  if (typeof item.barcode === 'string' && item.barcode.trim()) {
    raw.push(item.barcode.trim());
  } else if (item.barcode && typeof item.barcode === 'object' && item.barcode.barcode) {
    raw.push(String(item.barcode.barcode).trim());
  }
  if (Array.isArray(item.barcodes)) {
    item.barcodes.forEach((b) => {
      const code = typeof b === 'string' ? b.trim() : String(b?.barcode || b?.code || '').trim();
      if (code) raw.push(code);
    });
  }
  return [...new Set(raw.filter(Boolean))];
};

const TransferListScreen = ({ navigation }) => {
  const [transfers, setTransfers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFilter, setSelectedFilter] = useState('all');
  const [currentUser, setCurrentUser] = useState(null);
  const [currentUserId, setCurrentUserId] = useState('');

  const fetchTransfers = async () => {
    try {
      setLoading(true);

      // Load logged-in user (handle both flat and nested user payload)
      let userObj = null;
      try {
        const uStr = await AsyncStorage.getItem('user');
        if (uStr) {
          const parsed = JSON.parse(uStr);
          userObj = parsed?.user || parsed?.data || parsed;
        }
      } catch (_) {}

      const cachedUserId = await AsyncStorage.getItem('userId');
      const targetUserId = userObj?._id || userObj?.id || cachedUserId || '';
      setCurrentUser(userObj);
      setCurrentUserId(String(targetUserId));

      // Fetch only transfers for the logged-in employee
      const res = await materialApi.getTransfersList({
        userOnly: true,
        userId: targetUserId,
      });

      const list = Array.isArray(res?.data)
        ? res.data
        : (Array.isArray(res?.transfers) ? res.transfers : (Array.isArray(res) ? res : []));

      // Client-side guard: strictly match by logged-in employee ID (fallback to employeeId only if userId missing)
      const myId = String(targetUserId).trim();
      const myEmpId = String(userObj?.employeeId || userObj?.employeeIdCode || '').trim().toLowerCase();

      const userTransfers = list.filter((t) => {
        const fromId = String(t.fromUser?._id || t.fromUser?.id || (typeof t.fromUser === 'string' ? t.fromUser : '')).trim();
        const toId = String(t.toUser?._id || t.toUser?.id || (typeof t.toUser === 'string' ? t.toUser : '')).trim();
        const mgtId = String(t.managementApprover?._id || t.managementApprover?.id || (typeof t.managementApprover === 'string' ? t.managementApprover : '')).trim();
        if (myId) {
          return fromId === myId || toId === myId || mgtId === myId;
        }
        if (myEmpId) {
          const fromEmp = String(t.fromUser?.employeeId || t.fromUser?.employeeIdCode || '').trim().toLowerCase();
          const toEmp = String(t.toUser?.employeeId || t.toUser?.employeeIdCode || '').trim().toLowerCase();
          return fromEmp === myEmpId || toEmp === myEmpId;
        }
        return false;
      });

      setTransfers(userTransfers);
    } catch (e) {
      console.warn('Error fetching transfers:', e);
      setTransfers([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchTransfers();
    const unsub = navigation?.addListener ? navigation.addListener('focus', fetchTransfers) : null;
    return () => {
      if (unsub) unsub();
    };
  }, [navigation]);

  // Summary Metrics for user's transfers
  const metrics = useMemo(() => {
    const total = transfers.length;
    const myId = String(currentUserId || '').trim();
    const myEmpId = String(currentUser?.employeeId || currentUser?.employeeIdCode || '').trim().toLowerCase();

    const isOutgoing = (t) => {
      const fromId = String(t.fromUser?._id || t.fromUser?.id || (typeof t.fromUser === 'string' ? t.fromUser : '')).trim();
      if (myId) return fromId === myId;
      const fromEmp = String(t.fromUser?.employeeId || t.fromUser?.employeeIdCode || '').trim().toLowerCase();
      return Boolean(myEmpId) && fromEmp === myEmpId;
    };

    const isIncoming = (t) => {
      const toId = String(t.toUser?._id || t.toUser?.id || (typeof t.toUser === 'string' ? t.toUser : '')).trim();
      if (myId) return toId === myId;
      const toEmp = String(t.toUser?.employeeId || t.toUser?.employeeIdCode || '').trim().toLowerCase();
      return Boolean(myEmpId) && toEmp === myEmpId;
    };

    const sentByMe = transfers.filter(isOutgoing).length;
    const receivedByMe = transfers.filter(isIncoming).length;
    const pending = transfers.filter((t) =>
      ['pending', 'approved', 'pending_acceptance'].includes(String(t.status || '').toLowerCase())
    ).length;
    const completed = transfers.filter((t) =>
      ['completed'].includes(String(t.status || '').toLowerCase())
    ).length;

    return { total, sentByMe, receivedByMe, pending, completed };
  }, [transfers, currentUserId, currentUser]);

  // Filter & Search
  const filteredTransfers = useMemo(() => {
    let list = transfers;

    const myId = String(currentUserId || '').trim();
    const myEmpId = String(currentUser?.employeeId || currentUser?.employeeIdCode || '').trim().toLowerCase();

    const isOutgoing = (t) => {
      const fromId = String(t.fromUser?._id || t.fromUser?.id || (typeof t.fromUser === 'string' ? t.fromUser : '')).trim();
      if (myId) return fromId === myId;
      const fromEmp = String(t.fromUser?.employeeId || t.fromUser?.employeeIdCode || '').trim().toLowerCase();
      return Boolean(myEmpId) && fromEmp === myEmpId;
    };

    const isIncoming = (t) => {
      const toId = String(t.toUser?._id || t.toUser?.id || (typeof t.toUser === 'string' ? t.toUser : '')).trim();
      if (myId) return toId === myId;
      const toEmp = String(t.toUser?.employeeId || t.toUser?.employeeIdCode || '').trim().toLowerCase();
      return Boolean(myEmpId) && toEmp === myEmpId;
    };

    // Filter by tab
    if (selectedFilter !== 'all') {
      list = list.filter((t) => {
        const s = String(t.status || '').toLowerCase();
        if (selectedFilter === 'outgoing') {
          return isOutgoing(t);
        }
        if (selectedFilter === 'incoming') {
          return isIncoming(t);
        }
        if (selectedFilter === 'pending') {
          return ['pending', 'approved', 'pending_acceptance'].includes(s);
        }
        if (selectedFilter === 'completed') {
          return s === 'completed';
        }
        if (selectedFilter === 'rejected') {
          return ['rejected', 'cancelled'].includes(s);
        }
        return s === selectedFilter;
      });
    }

    // Filter by search query
    const q = (searchQuery || '').trim().toLowerCase();
    if (q) {
      list = list.filter((t) => {
        const barcodeMatch = extractBarcodeList(t).join(' ').toLowerCase().includes(q);
        const matMatch = (t.materialName || '').toLowerCase().includes(q);
        const txnMatch = (t.transactionId || '').toLowerCase().includes(q);
        const senderMatch = (
          (t.fromUser?.fullName || t.fromUser?.name || '') +
          ' ' +
          (t.fromUser?.employeeId || '')
        ).toLowerCase().includes(q);
        const receiverMatch = (
          (t.toUser?.fullName || t.toUser?.name || '') +
          ' ' +
          (t.toUser?.employeeId || '')
        ).toLowerCase().includes(q);
        const deptMatch = (
          (t.fromDepartment?.name || (typeof t.fromDepartment === 'string' ? t.fromDepartment : '')) +
          ' ' +
          (t.toDepartment?.name || (typeof t.toDepartment === 'string' ? t.toDepartment : ''))
        ).toLowerCase().includes(q);
        return barcodeMatch || matMatch || txnMatch || senderMatch || receiverMatch || deptMatch;
      });
    }

    return list;
  }, [transfers, selectedFilter, searchQuery, currentUserId, currentUser]);

  const renderTransferCard = ({ item }) => {
    const fromUserName =
      cleanDisplayStr(item.fromUser?.name || item.fromUser?.fullName) || 'Sender';
    const fromUserDept =
      cleanDisplayStr(item.fromDepartment) ||
      cleanDisplayStr(item.fromUser?.department);

    const toUserName =
      cleanDisplayStr(item.toUser?.name || item.toUser?.fullName) || 'Recipient';
    const toUserDept =
      cleanDisplayStr(item.toDepartment) ||
      cleanDisplayStr(item.toUser?.department);

    const approverName =
      cleanDisplayStr(
        item.managementApprover?.name ||
        item.managementApprover?.fullName ||
        item.approvedBy?.name ||
        item.approvedBy?.fullName
      );
    const activeHolderName = cleanDisplayStr(item.currentOwnerName);
    const liveBarcodeStatus = String(item.barcodeStatus || '').trim();
    const typeBadge = getTransferTypeBadge(item.type);
    const condStyle = getConditionStyle(item.materialCondition);
    const dateFormatted = safeDateTime(item.createdAt);
    const barcodeNumbers = extractBarcodeList(item);
    const primaryBarcode = barcodeNumbers[0] || '';
    const displayBarcodeText = barcodeNumbers.length > 0 ? barcodeNumbers.join(', ') : 'N/A';

    return (
      <TouchableOpacity
        style={styles.card}
        activeOpacity={0.7}
        onPress={() => {
          if (primaryBarcode) {
            navigation.navigate('BarcodeDetailScreen', { barcode: primaryBarcode });
          }
        }}
      >
        {/* Top Row: Material Name & Status */}
        <View style={styles.topRow}>
          <View style={styles.materialNameBox}>
            <Package size={17} color="#ea580c" />
            <Text style={styles.materialNameText} numberOfLines={1}>
              {item.materialName || 'Material Item'}
            </Text>
            {Boolean(item.unit) && (
              <Text style={styles.unitText}>({item.unit})</Text>
            )}
          </View>
          <StatusBadge status={item.status || 'pending'} />
        </View>

        {/* Barcode, Transaction ID & Type Badge */}
        <View style={styles.identifierRow}>
          <View style={styles.barcodeBox}>
            <QrCode size={15} color="#ea580c" />
            <Text style={styles.barcodeText}>{displayBarcodeText}</Text>
          </View>

          <View style={styles.badgeGroup}>
            <View
              style={[
                styles.typeBadge,
                { backgroundColor: typeBadge.bg, borderColor: typeBadge.border },
              ]}
            >
              <Text style={[styles.typeBadgeText, { color: typeBadge.text }]}>
                {typeBadge.label}
              </Text>
            </View>

            {Boolean(item.transactionId) && (
              <View style={styles.txnBadge}>
                <Tag size={12} color="#64748b" />
                <Text style={styles.txnText}>{item.transactionId}</Text>
              </View>
            )}
          </View>
        </View>

        <View style={styles.divider} />

        {/* Custody Transfer Flow: From ➔ To */}
        <View style={styles.custodyFlowBox}>
          {/* Sender Column */}
          <View style={styles.custodianCol}>
            <View style={styles.custodianHeader}>
              <User size={12} color="#64748b" />
              <Text style={styles.custodianLabel}>FROM SENDER</Text>
            </View>
            <Text style={styles.custodianName} numberOfLines={1}>
              {fromUserName}
            </Text>
            {Boolean(fromUserDept) && (
              <View style={styles.deptWrap}>
                <Building size={11} color="#94a3b8" />
                <Text style={styles.deptText} numberOfLines={1}>
                  {fromUserDept}
                </Text>
              </View>
            )}
          </View>

          {/* Flow Direction Indicator */}
          <View style={styles.flowArrowWrap}>
            <ArrowRight size={18} color="#ea580c" />
          </View>

          {/* Recipient Column */}
          <View style={styles.custodianCol}>
            <View style={styles.custodianHeader}>
              <User size={12} color="#ea580c" />
              <Text style={[styles.custodianLabel, { color: '#ea580c' }]}>TO RECIPIENT</Text>
            </View>
            <Text style={styles.custodianName} numberOfLines={1}>
              {toUserName}
            </Text>
            {Boolean(toUserDept) && (
              <View style={styles.deptWrap}>
                <Building size={11} color="#94a3b8" />
                <Text style={styles.deptText} numberOfLines={1}>
                  {toUserDept}
                </Text>
              </View>
            )}
          </View>
        </View>

        {/* Management Approver (if required) */}
        {Boolean(approverName) && (
          <View style={styles.approverRow}>
            <ShieldCheck size={14} color="#059669" />
            <Text style={styles.approverLabel}>Approver:</Text>
            <Text style={styles.approverValue} numberOfLines={1}>
              {approverName}
            </Text>
          </View>
        )}

        {/* Live Barcode Status & Current Active Holder */}
        {(Boolean(activeHolderName) || Boolean(liveBarcodeStatus)) && (
          <View style={styles.liveBarcodeRow}>
            {Boolean(activeHolderName) && (
              <View style={styles.liveHolderWrap}>
                <User size={12} color="#0f766e" />
                <Text style={styles.liveHolderText} numberOfLines={1}>
                  Active Holder: {activeHolderName}
                </Text>
              </View>
            )}
            {Boolean(liveBarcodeStatus) && (
              <StatusBadge status={liveBarcodeStatus} />
            )}
          </View>
        )}

        {/* Bottom Meta Row: Condition & Date */}
        <View style={styles.metaRow}>
          <View
            style={[
              styles.condBadge,
              { backgroundColor: condStyle.bg, borderColor: condStyle.border },
            ]}
          >
            <Text style={[styles.condText, { color: condStyle.text }]}>
              Condition: {condStyle.label}
            </Text>
          </View>

          {Boolean(dateFormatted) && (
            <View style={styles.dateBox}>
              <Calendar size={12} color="#94a3b8" />
              <Text style={styles.dateText}>{dateFormatted}</Text>
            </View>
          )}
        </View>

        {/* Remarks (if any) */}
        {Boolean(item.remarks) && (
          <View style={styles.remarksBox}>
            <FileText size={13} color="#64748b" />
            <Text style={styles.remarksText} numberOfLines={2}>
              {item.remarks}
            </Text>
          </View>
        )}

        {/* Rejection Alert (if rejected) */}
        {Boolean(item.rejectionReason) && (
          <View style={styles.rejectBox}>
            <CircleAlert size={13} color="#dc2626" />
            <Text style={styles.rejectText} numberOfLines={2}>
              Rejection Reason: {item.rejectionReason}
            </Text>
          </View>
        )}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <MaterialHeader
        title="My Custody Transfers"
        subtitle="Your incoming and outgoing material transfers"
        navigation={navigation}
      />

      {/* Metrics Summary Strip */}
      <View style={styles.metricsBanner}>
        <View style={styles.metricCol}>
          <Text style={styles.metricVal}>{metrics.total}</Text>
          <Text style={styles.metricLabel}>Total</Text>
        </View>
        <View style={styles.metricDivider} />
        <View style={styles.metricCol}>
          <Text style={[styles.metricVal, { color: '#ea580c' }]}>{metrics.sentByMe}</Text>
          <Text style={styles.metricLabel}>Sent by Me</Text>
        </View>
        <View style={styles.metricDivider} />
        <View style={styles.metricCol}>
          <Text style={[styles.metricVal, { color: '#2563eb' }]}>{metrics.receivedByMe}</Text>
          <Text style={styles.metricLabel}>Received</Text>
        </View>
        <View style={styles.metricDivider} />
        <View style={styles.metricCol}>
          <Text style={[styles.metricVal, { color: '#059669' }]}>{metrics.completed}</Text>
          <Text style={styles.metricLabel}>Completed</Text>
        </View>
      </View>

      {/* Search Input */}
      <View style={styles.searchSection}>
        <View style={styles.searchInputWrap}>
          <Search size={16} color="#94a3b8" />
          <TextInput
            style={styles.searchInput}
            placeholder="Search material, barcode, sender, or recipient..."
            placeholderTextColor="#94a3b8"
            value={searchQuery}
            onChangeText={setSearchQuery}
            clearButtonMode="while-editing"
          />
        </View>
      </View>

      {/* Filter Tabs */}
      <View style={styles.filterTabsRow}>
        <FlatList
          horizontal
          showsHorizontalScrollIndicator={false}
          data={FILTER_TABS}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.filterTabsContent}
          renderItem={({ item }) => {
            const isActive = selectedFilter === item.id;
            return (
              <TouchableOpacity
                style={[styles.filterChip, isActive && styles.filterChipActive]}
                onPress={() => setSelectedFilter(item.id)}
              >
                <Text style={[styles.filterChipText, isActive && styles.filterChipTextActive]}>
                  {item.label}
                </Text>
              </TouchableOpacity>
            );
          }}
        />
      </View>

      {/* Content List */}
      {loading && !refreshing ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color="#ea580c" />
          <Text style={styles.loadingText}>Loading your custody transfers...</Text>
        </View>
      ) : (
        <FlatList
          data={filteredTransfers}
          keyExtractor={(item, idx) => item._id || item.barcode || String(idx)}
          renderItem={renderTransferCard}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                fetchTransfers();
              }}
              colors={['#ea580c']}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <ArrowRightLeft size={42} color="#94a3b8" />
              <Text style={styles.emptyTitle}>No Transfers Found</Text>
              <Text style={styles.emptySubtitle}>
                {searchQuery
                  ? `No transfer logs match query "${searchQuery}".`
                  : 'You have no custody transfers recorded. Transfers where you are sender or recipient will appear here.'}
              </Text>
            </View>
          }
        />
      )}

      {/* Material Module Footer */}
      <MaterialModuleFooter navigation={navigation} currentScreen="transfers" />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  newBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#ea580c',
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 2,
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 3,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  loadingText: {
    marginTop: 10,
    fontSize: 13,
    color: '#64748b',
    fontWeight: '600',
  },
  metricsBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    marginHorizontal: 16,
    marginTop: 10,
    marginBottom: 6,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    elevation: 1,
    shadowColor: '#000',
    shadowOpacity: 0.03,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
  },
  metricCol: {
    flex: 1,
    alignItems: 'center',
  },
  metricVal: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  metricLabel: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '600',
    marginTop: 2,
  },
  metricDivider: {
    width: 1,
    height: 22,
    backgroundColor: '#f1f5f9',
  },
  searchSection: {
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 4,
  },
  searchInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0f172a',
    padding: 0,
  },
  filterTabsRow: {
    paddingVertical: 6,
  },
  filterTabsContent: {
    paddingHorizontal: 16,
    gap: 8,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  filterChipActive: {
    backgroundColor: '#ea580c',
    borderColor: '#ea580c',
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  filterChipTextActive: {
    color: '#ffffff',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 20,
    paddingTop: 4,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    elevation: 1,
    shadowColor: '#000',
    shadowOpacity: 0.03,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 3,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  materialNameBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    marginRight: 8,
  },
  materialNameText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
    flexShrink: 1,
  },
  unitText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  identifierRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    flexWrap: 'wrap',
    gap: 6,
  },
  barcodeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#fff7ed',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#fed7aa',
  },
  barcodeText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#ea580c',
    letterSpacing: 0.5,
  },
  badgeGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  typeBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  typeBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  txnBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  txnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  divider: {
    height: 1,
    backgroundColor: '#f1f5f9',
    marginBottom: 10,
  },
  custodyFlowBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: '#f1f5f9',
    marginBottom: 8,
  },
  custodianCol: {
    flex: 1,
  },
  custodianHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 3,
  },
  custodianLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#64748b',
    letterSpacing: 0.4,
  },
  custodianName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1e293b',
  },
  deptWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginTop: 2,
  },
  deptText: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '500',
  },
  flowArrowWrap: {
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  approverRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#f0fdf4',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#dcfce7',
  },
  approverLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#16a34a',
  },
  approverValue: {
    fontSize: 11,
    fontWeight: '600',
    color: '#1e293b',
    flex: 1,
  },
  liveBarcodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#f0fdfa',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#ccfbf1',
  },
  liveHolderWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flex: 1,
  },
  liveHolderText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0f766e',
    flex: 1,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#f8fafc',
  },
  condBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  condText: {
    fontSize: 11,
    fontWeight: '700',
  },
  dateBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  dateText: {
    fontSize: 11,
    color: '#94a3b8',
    fontWeight: '500',
  },
  remarksBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: '#f8fafc',
    padding: 8,
    borderRadius: 8,
    marginTop: 8,
    borderWidth: 1,
    borderColor: '#f1f5f9',
  },
  remarksText: {
    fontSize: 11,
    color: '#475569',
    fontStyle: 'italic',
    flex: 1,
  },
  rejectBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: '#fef2f2',
    padding: 8,
    borderRadius: 8,
    marginTop: 8,
    borderWidth: 1,
    borderColor: '#fee2e2',
  },
  rejectText: {
    fontSize: 11,
    color: '#dc2626',
    fontWeight: '600',
    flex: 1,
  },
  emptyBox: {
    padding: 40,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#475569',
  },
  emptySubtitle: {
    fontSize: 12,
    color: '#94a3b8',
    textAlign: 'center',
  },
});

export default TransferListScreen;
